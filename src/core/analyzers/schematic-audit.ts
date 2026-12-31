import { classifyNets, type NetCategory } from "../../rules/net-classifier.js";
import type {
  Finding,
  HealthGrade,
  SchematicAuditReport,
  SchematicComponent,
  SchematicPin,
  SchematicSnapshot,
  Severity,
} from "../../types/pcb.js";
export { parseJlcedaNetlistToPinMap } from "./netlist-parser.js";

function isResistor(c: SchematicComponent): boolean {
  return /^(r|rn|rp)\d+/i.test(c.designator.trim());
}

function isCapacitor(c: SchematicComponent): boolean {
  return /^c\d+/i.test(c.designator.trim());
}

function isCrystal(c: SchematicComponent): boolean {
  const des = c.designator.trim();
  const meta = `${c.name ?? ""} ${c.value ?? ""}`;
  return /^(y|x|xtal)\d+/i.test(des) || /\b\d+(\.\d+)?\s*(mhz|khz)\b|crystal|xtal/i.test(meta);
}

function isConnector(c: SchematicComponent): boolean {
  const des = c.designator.trim();
  const meta = `${c.name ?? ""} ${c.value ?? ""}`;
  return /^(j|cn|usb|con|p)\d+/i.test(des) || /type[-_]?c|usb[-_]?a|rj45|header|conn/i.test(meta);
}

function isTestPoint(c: SchematicComponent): boolean {
  return /^(tp|h|mh|fid)\d*/i.test(c.designator.trim());
}

function isIc(c: SchematicComponent): boolean {
  return /^(u|ic)\d+/i.test(c.designator.trim()) && c.pins.length >= 3;
}

function isLdoRegulator(c: SchematicComponent): boolean {
  const meta = `${c.name ?? ""} ${c.value ?? ""}`;
  return /\b(ams1117|lm1117|me6211|xc6206|rt9013|ap2112|ht7333|78m?05|78m?33|ldo|reg)\b/i.test(
    meta,
  );
}

function isSimpleLed(c: SchematicComponent): boolean {
  const des = c.designator.trim();
  const meta = `${c.name ?? ""} ${c.value ?? ""}`;
  if (/ws2812|sk6812|apa102|neopixel/i.test(meta)) return false;
  if (c.pins.length !== 2) return false;
  return /^led\d+/i.test(des) || (/^d\d+/i.test(des) && /\bled\b|发光/i.test(meta));
}

function isTxPin(pin: SchematicPin): boolean {
  const name = (pin.pinName ?? "").trim();
  return /\b(?:uart\d*[_-]?|usart\d*[_-]?)?txd?\d*\b/i.test(name);
}

function isRxPin(pin: SchematicPin): boolean {
  const name = (pin.pinName ?? "").trim();
  return /\b(?:uart\d*[_-]?|usart\d*[_-]?)?rxd?\d*\b/i.test(name);
}

/**
 * Run 7 universal pre-PCB schematic circuit semantic checks (zero Node dependencies):
 * 1. I2C missing pull-up resistor
 * 2. Type-C CC1/CC2 floating OR shorted together on a single shared resistor
 * 3. 2-pin LED missing series current-limiting resistor
 * 4. Crystal oscillator missing load capacitors to GND
 * 5. Linear LDO missing input or output bypass capacitor to GND
 * 6. UART TX-to-TX or RX-to-RX uncrossed wiring between two ICs/bridges
 * 7. Single-pin dangling named signal net (net-label typo detector)
 */
export function runSchematicAudit(snapshot: SchematicSnapshot): SchematicAuditReport {
  const components = snapshot.components ?? [];
  const findings: Finding[] = [];

  const allNets = new Set<string>();
  const pinsByNet = new Map<string, Array<{ comp: SchematicComponent; pin: SchematicPin }>>();

  for (const comp of components) {
    for (const pin of comp.pins) {
      const net = (pin.net ?? "").trim();
      if (!net) continue;
      allNets.add(net);
      const list = pinsByNet.get(net);
      if (list) list.push({ comp, pin });
      else pinsByNet.set(net, [{ comp, pin }]);
    }
  }

  const netCatMap = new Map<string, NetCategory>(
    classifyNets(Array.from(allNets)).map((c) => [c.net, c.category]),
  );

  const hasCapToGnd = (net: string): boolean => {
    const peers = pinsByNet.get(net) ?? [];
    return peers.some(({ comp, pin }) => {
      if (!isCapacitor(comp)) return false;
      const otherPins = comp.pins.filter((p) => p.pinNumber !== pin.pinNumber);
      return otherPins.some((op) => netCatMap.get(op.net.trim()) === "ground");
    });
  };

  let idx = 0;

  // 1. I2C Pull-up check
  for (const [net, peers] of pinsByNet.entries()) {
    if (!/^(?:i2c\d*[_-]?)?(scl|sda)\d*$/i.test(net)) continue;
    if (!peers.some((p) => isIc(p.comp))) continue;

    const hasPullUp = peers.some(({ comp, pin }) => {
      if (!isResistor(comp)) return false;
      return comp.pins
        .filter((p) => p.pinNumber !== pin.pinNumber)
        .some((op) => netCatMap.get(op.net.trim()) === "power");
    });
    if (!hasPullUp) {
      idx += 1;
      const anchor = peers[0];
      findings.push({
        id: `SCH-I2C-PULLUP-${idx}`,
        category: "circuit_semantic",
        severity: "warning",
        tier: "manual_review",
        net,
        primitiveId: anchor.comp.primitiveId,
        message: `原理图开漏总线 ${net} 仅连接器件（${peers.map((p) => p.comp.designator).join(", ")}），未检测到上拉至电源的电阻`,
        recommendation: `请确认外部模块是否自带上拉；若无，请为 ${net} 增加 2.2kΩ~4.7kΩ 上拉电阻至逻辑供电轨。`,
      });
    }
  }

  // 2. USB Type-C CC1 / CC2 floating OR shorted together on same net
  for (const comp of components) {
    if (!isConnector(comp)) continue;
    const cc1Pin = comp.pins.find(
      (p) =>
        /^(?:usb[_-]?)?cc1$/i.test(p.net.trim()) ||
        /^cc1$/i.test((p.pinName ?? "").trim()),
    );
    const cc2Pin = comp.pins.find(
      (p) =>
        /^(?:usb[_-]?)?cc2$/i.test(p.net.trim()) ||
        /^cc2$/i.test((p.pinName ?? "").trim()),
    );

    if (cc1Pin && cc2Pin && cc1Pin.net.trim() && cc1Pin.net.trim() === cc2Pin.net.trim()) {
      idx += 1;
      findings.push({
        id: `SCH-TYPEC-CC-SHORT-${idx}`,
        category: "circuit_semantic",
        severity: "error",
        tier: "manual_review",
        net: cc1Pin.net.trim(),
        primitiveId: comp.primitiveId,
        message: `Type-C 接口 ${comp.designator} 的 CC1 与 CC2 被短接至同一网络 ${cc1Pin.net.trim()}（共用下拉电阻），插接带 E-Marker 芯片的 C-to-C 线时将无法触发 5V 供电`,
        recommendation: `将 CC1 与 CC2 拆分为两个独立网络，分别串联一颗独立的 5.1kΩ 电阻下拉至 GND。`,
      });
      continue;
    }

    for (const ccPin of [cc1Pin, cc2Pin]) {
      if (!ccPin) continue;
      const net = ccPin.net.trim();
      const peers = net ? pinsByNet.get(net) ?? [] : [];
      const hasRdOrPd = peers.some(
        (p) => p.comp.primitiveId !== comp.primitiveId && (isResistor(p.comp) || isIc(p.comp)),
      );
      if (!hasRdOrPd) {
        idx += 1;
        findings.push({
          id: `SCH-TYPEC-CC-${idx}`,
          category: "circuit_semantic",
          severity: "error",
          tier: "manual_review",
          net: net || ccPin.pinName || "CC",
          primitiveId: comp.primitiveId,
          message: `Type-C 接口 ${comp.designator} 引脚 ${ccPin.pinName ?? ccPin.pinNumber}（网络 ${net || "未连接"}）未接 5.1kΩ 下拉电阻或 PD 芯片`,
          recommendation: `若作为受电端（Sink），请为 CC1/CC2 分别独立接 5.1kΩ 下拉电阻至 GND。`,
        });
      }
    }
  }

  // 3. Simple 2-pin LED missing series resistor
  for (const led of components) {
    if (!isSimpleLed(led)) continue;
    const [p0, p1] = led.pins;
    if (!p0?.net?.trim() || !p1?.net?.trim()) continue;
    const hasRes = [p0, p1].some((p) => {
      const cat = netCatMap.get(p.net.trim());
      if (cat === "power" || cat === "ground") return false;
      return (pinsByNet.get(p.net.trim()) ?? []).some((peer) => isResistor(peer.comp));
    });
    if (!hasRes) {
      idx += 1;
      const directRail =
        (netCatMap.get(p0.net.trim()) === "power" && netCatMap.get(p1.net.trim()) === "ground") ||
        (netCatMap.get(p1.net.trim()) === "power" && netCatMap.get(p0.net.trim()) === "ground");
      findings.push({
        id: `SCH-LED-RES-${idx}`,
        category: "circuit_semantic",
        severity: directRail ? "error" : "warning",
        tier: "manual_review",
        net: p0.net.trim(),
        primitiveId: led.primitiveId,
        message: `发光二极管 ${led.designator}（${p0.net.trim()} / ${p1.net.trim()}）支路缺少串联限流电阻`,
        recommendation: `在 ${led.designator} 回路串联 330Ω~2.2kΩ 限流电阻保护 LED 与驱动口。`,
      });
    }
  }

  // 4. Crystal oscillator missing load capacitors to GND
  for (const xtal of components) {
    if (!isCrystal(xtal)) continue;
    const sigPins = xtal.pins.filter((p) => {
      const n = p.net.trim();
      return n.length > 0 && netCatMap.get(n) !== "ground" && netCatMap.get(n) !== "power";
    });
    if (sigPins.length !== 2) continue;
    const missingNets = sigPins.filter((p) => !hasCapToGnd(p.net.trim())).map((p) => p.net.trim());
    if (missingNets.length > 0) {
      idx += 1;
      findings.push({
        id: `SCH-XTAL-CAP-${idx}`,
        category: "circuit_semantic",
        severity: "warning",
        tier: "manual_review",
        net: missingNets[0],
        primitiveId: xtal.primitiveId,
        message: `无源晶振 ${xtal.designator}（${xtal.value ?? xtal.name ?? ""}）引脚网络 [${missingNets.join(", ")}] 未检测到对地起振负载电容`,
        recommendation: `按晶振规格书负载电容 C_L 在两脚分别并联 12pF~22pF 贴片电容至 GND（若为自带电容的 4 脚有源晶振请忽略）。`,
      });
    }
  }

  // 5. LDO linear regulator missing input / output filter capacitor
  for (const ldo of components) {
    if (!isLdoRegulator(ldo)) continue;
    const inPin = ldo.pins.find((p) => /^(?:v?in|input)$/i.test((p.pinName ?? "").trim()));
    const outPin = ldo.pins.find((p) => /^(?:v?out|output)$/i.test((p.pinName ?? "").trim()));
    if (inPin && inPin.net.trim() && !hasCapToGnd(inPin.net.trim())) {
      idx += 1;
      findings.push({
        id: `SCH-LDO-CAP-${idx}`,
        category: "circuit_semantic",
        severity: "warning",
        tier: "manual_review",
        net: inPin.net.trim(),
        primitiveId: ldo.primitiveId,
        message: `稳压芯片 ${ldo.designator}（${ldo.name ?? ldo.value ?? "LDO"}）输入端 ${inPin.net.trim()} 缺少对地滤波电容`,
        recommendation: `在 ${ldo.designator} 输入引脚就近放置 1uF~10uF 滤波电容至 GND。`,
      });
    }
    if (outPin && outPin.net.trim() && !hasCapToGnd(outPin.net.trim())) {
      idx += 1;
      findings.push({
        id: `SCH-LDO-CAP-${idx}`,
        category: "circuit_semantic",
        severity: "error",
        tier: "manual_review",
        net: outPin.net.trim(),
        primitiveId: ldo.primitiveId,
        message: `稳压芯片 ${ldo.designator}（${ldo.name ?? ldo.value ?? "LDO"}）输出端 ${outPin.net.trim()} 缺少对地稳压电容，LDO 环路极易自激振荡`,
        recommendation: `在 ${ldo.designator} 输出引脚就近放置 10uF（或规格书推荐容值）电容至 GND 以保证环路相位裕度。`,
      });
    }
  }

  // 6. UART TX-to-TX / RX-to-RX uncrossed wiring between two ICs
  for (const [net, peers] of pinsByNet.entries()) {
    const icPeers = peers.filter((p) => isIc(p.comp));
    if (icPeers.length < 2) continue;
    const txPeers = icPeers.filter((p) => isTxPin(p.pin));
    const rxPeers = icPeers.filter((p) => isRxPin(p.pin));

    if (txPeers.length >= 2 && rxPeers.length === 0) {
      idx += 1;
      findings.push({
        id: `SCH-UART-CROSS-${idx}`,
        category: "circuit_semantic",
        severity: "error",
        tier: "manual_review",
        net,
        primitiveId: txPeers[0].comp.primitiveId,
        secondaryPrimitiveId: txPeers[1].comp.primitiveId,
        message: `串口网络 ${net} 将两个发送端引脚直接短接（${txPeers.map((p) => `${p.comp.designator}.${p.pin.pinName}`).join(" ↔ ")}），未交叉连接 TX↔RX，存在总线冲突与通信失败风险`,
        recommendation: `请将其中一侧的 TX 与 RX 交叉互连（${txPeers[0].comp.designator}.TX → ${txPeers[1].comp.designator}.RX）。`,
      });
    } else if (rxPeers.length >= 2 && txPeers.length === 0) {
      idx += 1;
      findings.push({
        id: `SCH-UART-CROSS-${idx}`,
        category: "circuit_semantic",
        severity: "warning",
        tier: "manual_review",
        net,
        primitiveId: rxPeers[0].comp.primitiveId,
        secondaryPrimitiveId: rxPeers[1].comp.primitiveId,
        message: `串口网络 ${net} 仅连接了两个接收端引脚（${rxPeers.map((p) => `${p.comp.designator}.${p.pin.pinName}`).join(" ↔ ")}），缺少发送源驱动`,
        recommendation: `请核对串口交叉连线，确保 TX 对 RX 正确配对。`,
      });
    }
  }

  // 7. Single-pin dangling named signal net (net-label typo detector)
  for (const [net, peers] of pinsByNet.entries()) {
    if (peers.length !== 1) continue;
    const cat = netCatMap.get(net);
    if (cat === "power" || cat === "ground") continue;
    if (/^\$|^net[-_]|^nc\b/i.test(net)) continue;
    const sole = peers[0];
    if (sole.pin.noConnected || isTestPoint(sole.comp)) continue;

    idx += 1;
    findings.push({
      id: `SCH-DANGLING-NET-${idx}`,
      category: "circuit_semantic",
      severity: "warning",
      tier: "manual_review",
      net,
      primitiveId: sole.comp.primitiveId,
      message: `命名信号网络 "${net}" 在全图仅连接了 1 个引脚（${sole.comp.designator}.${sole.pin.pinName ?? sole.pin.pinNumber}），疑似网络标签拼写不一致或遗漏连线`,
      recommendation: `检查是否存在相似名称的网络标签拼写笔误；若确认悬空请为该引脚添加非连接标识（No Connect X）。`,
    });
  }

  const sevOrder: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
  findings.sort((a, b) => sevOrder[a.severity] - sevOrder[b.severity] || a.id.localeCompare(b.id));

  const bySeverity: Record<Severity, number> = { error: 0, warning: 0, info: 0 };
  for (const f of findings) bySeverity[f.severity] += 1;
  const healthScore = Math.max(
    0,
    100 - bySeverity.error * 15 - bySeverity.warning * 6 - bySeverity.info * 1,
  );
  const healthGrade: HealthGrade =
    healthScore >= 90 ? "A" : healthScore >= 75 ? "B" : healthScore >= 55 ? "C" : "D";

  return {
    generatedAt: new Date().toISOString(),
    projectName: snapshot.projectName,
    documentUuid: snapshot.documentUuid,
    editorVersion: snapshot.editorVersion,
    summary: {
      totalFindings: findings.length,
      healthScore,
      healthGrade,
      bySeverity,
      componentCount: components.length,
      netCount: allNets.size,
    },
    findings,
  };
}
