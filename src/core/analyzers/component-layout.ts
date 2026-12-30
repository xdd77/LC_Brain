import { classifyNets, type NetCategory } from "../../rules/net-classifier.js";
import type {
  AuditOptions,
  BoardSnapshot,
  DecouplingInsight,
  Finding,
  PcbComponent,
  PcbPad,
} from "../../types/pcb.js";
import { segmentToBoxDistanceMil } from "../geometry/clearance.js";
import {
  type BoundingBox2D,
  isCopperLayer,
  padBoundingBox,
  pointToSegmentDistanceMil,
} from "../geometry/primitives.js";

const DECAP_WARN_DIST_MIL = 240; // ~6.1 mm
const DECAP_ERROR_DIST_MIL = 480; // ~12.2 mm
const XTAL_WARN_DIST_MIL = 360; // ~9.1 mm
const ESD_OFF_AXIS_MAX_MIL = 150;

function isResistor(c: PcbComponent): boolean {
  return /^(r|rn|rp)\d+/i.test(c.designator.trim());
}

function isCapacitor(c: PcbComponent): boolean {
  return /^c\d+/i.test(c.designator.trim());
}

function isCrystal(c: PcbComponent): boolean {
  const des = c.designator.trim();
  const meta = `${c.name ?? ""} ${c.value ?? ""}`;
  return /^(y|x|xtal)\d+/i.test(des) || /\b\d+(\.\d+)?\s*(mhz|khz)\b|crystal|xtal/i.test(meta);
}

function isConnector(c: PcbComponent): boolean {
  const des = c.designator.trim();
  const meta = `${c.name ?? ""} ${c.value ?? ""} ${c.footprint ?? ""}`;
  return /^(j|cn|usb|con|p)\d+/i.test(des) || /type[-_]?c|usb[-_]?a|rj45|header|conn/i.test(meta);
}

function isEsdDevice(c: PcbComponent): boolean {
  const des = c.designator.trim();
  const meta = `${c.name ?? ""} ${c.value ?? ""}`;
  return (
    /^(tvs|esd)\d*/i.test(des) ||
    /\b(esd|tvs|usblc6|srv05|prtr5v|pesd|tpd\d|smf\d|smaj\d)/i.test(meta)
  );
}

function isIcComponent(c: PcbComponent): boolean {
  const des = c.designator.trim();
  if (!/^(u|ic)\d+/i.test(des)) return false;
  if (isEsdDevice(c)) return false;
  return c.padIds.length >= 3;
}

function isSimpleLed(c: PcbComponent): boolean {
  const des = c.designator.trim();
  const meta = `${c.name ?? ""} ${c.value ?? ""}`;
  if (/ws2812|sk6812|apa102|neopixel/i.test(meta)) return false;
  if (c.padIds.length !== 2) return false;
  return /^led\d+/i.test(des) || (/^d\d+/i.test(des) && /\bled\b|发光/i.test(meta));
}

function componentBounds(comp: PcbComponent, padMap: Map<string, PcbPad>, marginMil = 20): BoundingBox2D {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const pid of comp.padIds) {
    const p = padMap.get(pid);
    if (!p) continue;
    const b = padBoundingBox(p);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  if (!Number.isFinite(minX)) {
    return {
      minX: comp.x - 40,
      minY: comp.y - 40,
      maxX: comp.x + 40,
      maxY: comp.y + 40,
    };
  }
  return {
    minX: minX - marginMil,
    minY: minY - marginMil,
    maxX: maxX + marginMil,
    maxY: maxY + marginMil,
  };
}

/**
 * Beyond-DRC "Hardware Brain" analyzer:
 * 1. IC Decoupling Capacitor Proximity & Missing Bypass Cap diagnosis
 * 2. Crystal Oscillator MCU distance & Under-Crystal Crosstalk Trace isolation
 * 3. Connector -> ESD/TVS -> IC physical protection topology ordering
 * 4. Universal Circuit Semantic Checks (I2C missing pull-up, LED missing series resistor, Type-C CC floating)
 */
export function analyzeComponentLayoutAndCircuit(
  snapshot: BoardSnapshot,
  options: AuditOptions = {},
): { decouplingInsights: DecouplingInsight[]; findings: Finding[] } {
  const components = snapshot.components ?? [];
  if (components.length === 0) {
    return { decouplingInsights: [], findings: [] };
  }

  const findings: Finding[] = [];
  const decouplingInsights: DecouplingInsight[] = [];

  const padMap = new Map<string, PcbPad>();
  for (const p of snapshot.pads) {
    padMap.set(p.primitiveId, p);
  }

  const allNets = new Set<string>();
  for (const p of snapshot.pads) if (p.net) allNets.add(p.net);
  for (const l of snapshot.lines) if (l.net) allNets.add(l.net);

  const netCatMap = new Map<string, NetCategory>();
  for (const item of classifyNets(Array.from(allNets), { powerOverrides: options.powerOverrides })) {
    netCatMap.set(item.net, item.category);
  }

  const getCompPads = (c: PcbComponent): PcbPad[] =>
    c.padIds.map((id) => padMap.get(id)).filter((p): p is PcbPad => Boolean(p));

  const compsByNet = new Map<string, Array<{ comp: PcbComponent; pad: PcbPad }>>();
  for (const comp of components) {
    for (const pad of getCompPads(comp)) {
      if (!pad.net) continue;
      const list = compsByNet.get(pad.net);
      if (list) list.push({ comp, pad });
      else compsByNet.set(pad.net, [{ comp, pad }]);
    }
  }

  // Collect bypass capacitors: 2-pin C* connecting a Power rail and a Ground rail
  const bypassCapsByPowerNet = new Map<
    string,
    Array<{ comp: PcbComponent; powerPad: PcbPad; gndPad: PcbPad }>
  >();
  for (const comp of components) {
    if (!isCapacitor(comp)) continue;
    const pads = getCompPads(comp);
    if (pads.length !== 2) continue;
    const cat0 = netCatMap.get(pads[0].net);
    const cat1 = netCatMap.get(pads[1].net);
    if (cat0 === "power" && cat1 === "ground") {
      const list = bypassCapsByPowerNet.get(pads[0].net) ?? [];
      list.push({ comp, powerPad: pads[0], gndPad: pads[1] });
      bypassCapsByPowerNet.set(pads[0].net, list);
    } else if (cat1 === "power" && cat0 === "ground") {
      const list = bypassCapsByPowerNet.get(pads[1].net) ?? [];
      list.push({ comp, powerPad: pads[1], gndPad: pads[0] });
      bypassCapsByPowerNet.set(pads[1].net, list);
    }
  }

  // ---------------------------------------------------------------------------
  // 1. IC Decoupling Capacitor Proximity & Missing Bypass Cap Check
  // ---------------------------------------------------------------------------
  let decapIdx = 0;
  for (const ic of components) {
    if (!isIcComponent(ic)) continue;
    const icPads = getCompPads(ic);
    const hasGnd = icPads.some((p) => netCatMap.get(p.net) === "ground");
    if (!hasGnd) continue;

    for (const pwrPad of icPads) {
      if (netCatMap.get(pwrPad.net) !== "power") continue;
      const candidates = bypassCapsByPowerNet.get(pwrPad.net) ?? [];
      const icLabel = `${ic.designator}${ic.name ? ` (${ic.name})` : ""}`;

      if (candidates.length === 0) {
        decapIdx += 1;
        decouplingInsights.push({
          icPrimitiveId: ic.primitiveId,
          icDesignator: ic.designator,
          icName: ic.name,
          powerNet: pwrPad.net,
          icPadId: pwrPad.primitiveId,
          capDesignator: null,
          distanceMil: null,
          status: "missing",
        });
        findings.push({
          id: `CKT-NO-DECAP-${decapIdx}`,
          category: "circuit_semantic",
          severity: "warning",
          tier: "manual_review",
          net: pwrPad.net,
          primitiveId: pwrPad.primitiveId,
          position: { x: Number(pwrPad.x.toFixed(2)), y: Number(pwrPad.y.toFixed(2)) },
          message: `芯片 ${icLabel} 的电源引脚 #${pwrPad.padNumber ?? pwrPad.primitiveId}（网络 ${pwrPad.net}）在全板未找到对地去耦/滤波电容`,
          recommendation: `建议在 ${ic.designator} 的 ${pwrPad.net} 引脚就近（<= 150 mil）并联 100nF（必要时加 4.7~10uF）去耦电容到地，抑制开关噪声。`,
        });
        continue;
      }

      let best = candidates[0];
      let minDist = Math.hypot(pwrPad.x - best.powerPad.x, pwrPad.y - best.powerPad.y);
      for (let i = 1; i < candidates.length; i += 1) {
        const d = Math.hypot(pwrPad.x - candidates[i].powerPad.x, pwrPad.y - candidates[i].powerPad.y);
        if (d < minDist) {
          minDist = d;
          best = candidates[i];
        }
      }

      const roundedDist = Number(minDist.toFixed(1));
      const isFar = roundedDist > DECAP_WARN_DIST_MIL;
      decouplingInsights.push({
        icPrimitiveId: ic.primitiveId,
        icDesignator: ic.designator,
        icName: ic.name,
        powerNet: pwrPad.net,
        icPadId: pwrPad.primitiveId,
        capPrimitiveId: best.comp.primitiveId,
        capDesignator: best.comp.designator,
        capPadId: best.powerPad.primitiveId,
        distanceMil: roundedDist,
        status: isFar ? "far" : "optimal",
      });

      if (isFar) {
        decapIdx += 1;
        const mm = (roundedDist * 0.0254).toFixed(1);
        findings.push({
          id: `LAYOUT-DECAP-${decapIdx}`,
          category: "layout_brain",
          severity: roundedDist > DECAP_ERROR_DIST_MIL ? "error" : "warning",
          tier: "manual_review",
          net: pwrPad.net,
          primitiveId: best.comp.primitiveId,
          secondaryPrimitiveId: pwrPad.primitiveId,
          position: { x: Number(best.comp.x.toFixed(2)), y: Number(best.comp.y.toFixed(2)) },
          message: `去耦电容 ${best.comp.designator} 距芯片 ${icLabel} 电源脚 #${pwrPad.padNumber ?? ""} 达 ${roundedDist} mil（${mm} mm > 建议 240 mil），高频去耦环路电感过大`,
          recommendation: `将 ${best.comp.designator} 紧贴 ${ic.designator} 电源引脚摆放（优先 <= 150 mil），确保电源先经电容焊盘再进入芯片引脚。`,
        });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Crystal Proximity & Under-Crystal Crosstalk Check
  // ---------------------------------------------------------------------------
  let xtalIdx = 0;
  for (const xtal of components) {
    if (!isCrystal(xtal)) continue;
    const xPads = getCompPads(xtal);
    const xNets = new Set(xPads.map((p) => p.net).filter(Boolean));

    // Distance to connected MCU pins
    for (const xPad of xPads) {
      if (!xPad.net || netCatMap.get(xPad.net) === "ground") continue;
      for (const peer of compsByNet.get(xPad.net) ?? []) {
        if (peer.comp.primitiveId === xtal.primitiveId) continue;
        if (!isIcComponent(peer.comp)) continue;
        const dist = Math.hypot(xPad.x - peer.pad.x, xPad.y - peer.pad.y);
        if (dist > XTAL_WARN_DIST_MIL) {
          xtalIdx += 1;
          findings.push({
            id: `LAYOUT-XTAL-DIST-${xtalIdx}`,
            category: "layout_brain",
            severity: "warning",
            tier: "manual_review",
            net: xPad.net,
            primitiveId: xtal.primitiveId,
            secondaryPrimitiveId: peer.pad.primitiveId,
            position: { x: Number(xtal.x.toFixed(2)), y: Number(xtal.y.toFixed(2)) },
            message: `晶振 ${xtal.designator} 距主控 ${peer.comp.designator} 时钟引脚达 ${dist.toFixed(1)} mil（> ${XTAL_WARN_DIST_MIL} mil），易引入时钟抖动与辐射`,
            recommendation: `缩短 ${xtal.designator} 至 ${peer.comp.designator} 的摆放距离，匹配电容紧靠晶振并做包地隔离。`,
          });
        }
      }
    }

    // Foreign traces crossing directly beneath crystal body
    const xBox = componentBounds(xtal, padMap, 15);
    const reportedForeignNets = new Set<string>();
    for (const line of snapshot.lines) {
      if (!isCopperLayer(line.layer)) continue;
      if (!line.net || xNets.has(line.net) || netCatMap.get(line.net) === "ground") continue;
      if (reportedForeignNets.has(line.net)) continue;
      if (segmentToBoxDistanceMil(line.startX, line.startY, line.endX, line.endY, xBox) === 0) {
        reportedForeignNets.add(line.net);
        xtalIdx += 1;
        findings.push({
          id: `LAYOUT-XTAL-CROSS-${xtalIdx}`,
          category: "layout_brain",
          severity: "warning",
          tier: "manual_review",
          net: line.net,
          primitiveId: line.primitiveId,
          secondaryPrimitiveId: xtal.primitiveId,
          position: {
            x: Number(((line.startX + line.endX) / 2).toFixed(2)),
            y: Number(((line.startY + line.endY) / 2).toFixed(2)),
          },
          message: `异网络走线 ${line.primitiveId}（网络 ${line.net}）直接穿越晶振 ${xtal.designator} 投影下方，存在串扰与时钟相噪隐患`,
          recommendation: `将 ${line.net} 绕开晶振 ${xtal.designator} 本体投影区，并在晶振投影层保持完整参考地或净空。`,
        });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 3. ESD / TVS Protection Physical Topology Order (Connector -> ESD -> IC)
  // ---------------------------------------------------------------------------
  let esdIdx = 0;
  for (const esd of components) {
    if (!isEsdDevice(esd)) continue;
    for (const ePad of getCompPads(esd)) {
      if (!ePad.net || netCatMap.get(ePad.net) === "ground") continue;
      const peers = compsByNet.get(ePad.net) ?? [];
      const connPeer = peers.find((p) => p.comp.primitiveId !== esd.primitiveId && isConnector(p.comp));
      const icPeer = peers.find((p) => p.comp.primitiveId !== esd.primitiveId && isIcComponent(p.comp));
      if (!connPeer || !icPeer) continue;

      const dConnEsd = Math.hypot(connPeer.pad.x - ePad.x, connPeer.pad.y - ePad.y);
      const dConnIc = Math.hypot(connPeer.pad.x - icPeer.pad.x, connPeer.pad.y - icPeer.pad.y);
      const offAxis = pointToSegmentDistanceMil(
        ePad.x,
        ePad.y,
        connPeer.pad.x,
        connPeer.pad.y,
        icPeer.pad.x,
        icPeer.pad.y,
      );

      if (dConnEsd > dConnIc + 35 || offAxis > ESD_OFF_AXIS_MAX_MIL) {
        esdIdx += 1;
        findings.push({
          id: `LAYOUT-ESD-${esdIdx}`,
          category: "layout_brain",
          severity: "warning",
          tier: "manual_review",
          net: ePad.net,
          primitiveId: esd.primitiveId,
          secondaryPrimitiveId: connPeer.comp.primitiveId,
          position: { x: Number(esd.x.toFixed(2)), y: Number(esd.y.toFixed(2)) },
          message: `防护器件 ${esd.designator} 在网络 ${ePad.net} 上未处于「接口 ${connPeer.comp.designator} → 防护管 → 芯片 ${icPeer.comp.designator}」顺流位置（接口至ESD ${dConnEsd.toFixed(0)} mil vs 接口至芯片 ${dConnIc.toFixed(0)} mil，偏离主路径 ${offAxis.toFixed(0)} mil）`,
          recommendation: `将 ${esd.designator} 紧靠接口 ${connPeer.comp.designator} 放置，让外部浪涌/静电信号先流经 TVS 焊盘再进入 ${icPeer.comp.designator}，消除残压支路电感。`,
        });
        break; // One finding per ESD device is cleaner than spamming every channel pin
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 4. Universal Circuit Semantic Checks (I2C Pull-Up, LED Series Resistor, Type-C CC)
  // ---------------------------------------------------------------------------
  let cktIdx = 0;

  // 4a. I2C SCL/SDA missing pull-up resistor to power rail
  for (const [net, peers] of compsByNet.entries()) {
    if (!/^(?:i2c\d*[_-]?)?(scl|sda)\d*$/i.test(net)) continue;
    const hasIc = peers.some((p) => isIcComponent(p.comp));
    if (!hasIc) continue;

    const hasPullUp = peers.some((p) => {
      if (!isResistor(p.comp)) return false;
      const otherPads = getCompPads(p.comp).filter((op) => op.primitiveId !== p.pad.primitiveId);
      return otherPads.some((op) => netCatMap.get(op.net) === "power");
    });

    if (!hasPullUp) {
      cktIdx += 1;
      const anchor = peers[0];
      findings.push({
        id: `CKT-I2C-PULLUP-${cktIdx}`,
        category: "circuit_semantic",
        severity: "warning",
        tier: "manual_review",
        net,
        primitiveId: anchor.pad.primitiveId,
        position: { x: Number(anchor.pad.x.toFixed(2)), y: Number(anchor.pad.y.toFixed(2)) },
        message: `开漏总线网络 ${net} 未检测到上拉至电源网络的电阻（R*），I2C 总线可能无法拉高通信`,
        recommendation: `确认板外模块是否已含上拉；若无，请为 ${net} 增加 2.2kΩ~4.7kΩ 上拉电阻至对应逻辑电源（如 +3V3）。`,
      });
    }
  }

  // 4b. Simple 2-pin LED missing series current-limiting resistor
  for (const led of components) {
    if (!isSimpleLed(led)) continue;
    const pads = getCompPads(led);
    if (pads.length !== 2 || !pads[0].net || !pads[1].net) continue;

    const hasSeriesRes = pads.some((p) => {
      const cat = netCatMap.get(p.net);
      if (cat === "power" || cat === "ground") return false;
      return (compsByNet.get(p.net) ?? []).some((peer) => isResistor(peer.comp));
    });

    if (!hasSeriesRes) {
      cktIdx += 1;
      const directAcrossRail =
        (netCatMap.get(pads[0].net) === "power" && netCatMap.get(pads[1].net) === "ground") ||
        (netCatMap.get(pads[1].net) === "power" && netCatMap.get(pads[0].net) === "ground");
      findings.push({
        id: `CKT-LED-RES-${cktIdx}`,
        category: "circuit_semantic",
        severity: directAcrossRail ? "error" : "warning",
        tier: "manual_review",
        net: pads[0].net,
        primitiveId: led.primitiveId,
        position: { x: Number(led.x.toFixed(2)), y: Number(led.y.toFixed(2)) },
        message: `发光二极管 ${led.designator}（连接 ${pads[0].net} / ${pads[1].net}）回路未检测到串联限流电阻，上电有烧毁 LED 或过流风险`,
        recommendation: `在 ${led.designator} 串联支路增加 330Ω~2.2kΩ 限流电阻（除非确认使用了恒流驱动引脚）。`,
      });
    }
  }

  // 4c. USB Type-C CC1/CC2 floating on connector (neither Rd resistor nor PD IC attached)
  for (const [net, peers] of compsByNet.entries()) {
    if (!/^(?:usb[_-]?)?cc[12]$/i.test(net)) continue;
    const connPeer = peers.find((p) => isConnector(p.comp));
    if (!connPeer) continue;
    const hasRdOrPd = peers.some(
      (p) => p.comp.primitiveId !== connPeer.comp.primitiveId && (isResistor(p.comp) || isIcComponent(p.comp)),
    );
    if (!hasRdOrPd) {
      cktIdx += 1;
      findings.push({
        id: `CKT-TYPEC-CC-${cktIdx}`,
        category: "circuit_semantic",
        severity: "error",
        tier: "manual_review",
        net,
        primitiveId: connPeer.pad.primitiveId,
        position: { x: Number(connPeer.pad.x.toFixed(2)), y: Number(connPeer.pad.y.toFixed(2)) },
        message: `Type-C 接口 ${connPeer.comp.designator} 的配置引脚网络 ${net} 悬空（既未接 5.1kΩ 下拉电阻也未接 PD 协议芯片），使用 C-to-C 线供电时将无 5V 输出`,
        recommendation: `若作为受电端（Sink），请为 CC1 与 CC2 分别独立接一颗 5.1kΩ 电阻下拉至 GND（不可两脚共用一颗电阻）。`,
      });
    }
  }

  return { decouplingInsights, findings };
}
