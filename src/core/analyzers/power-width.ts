import {
  calcMaxCurrentA,
  calcMinTraceWidthMil,
  calcViaMaxCurrentA,
} from "../../rules/ipc2221.js";
import { classifyNets, inferBoardPowerCurrents } from "../../rules/net-classifier.js";
import type {
  AuditOptions,
  BoardSnapshot,
  Finding,
  PcbVia,
  PowerCurrentSource,
  PowerNetMetric,
  ProcessProfile,
} from "../../types/pcb.js";
import {
  arcLengthMil,
  isCopperLayer,
  isInnerCopperLayer,
  lineLengthMil,
} from "../geometry/primitives.js";

interface CopperSegment {
  primitiveId: string;
  net: string;
  layer: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  lengthMil: number;
  lineWidth: number;
  primitiveLock: boolean;
}

function collectCopperSegments(snapshot: BoardSnapshot): CopperSegment[] {
  const segments: CopperSegment[] = [];
  for (const line of snapshot.lines) {
    if (!isCopperLayer(line.layer)) continue;
    segments.push({
      primitiveId: line.primitiveId,
      net: line.net,
      layer: line.layer,
      startX: line.startX,
      startY: line.startY,
      endX: line.endX,
      endY: line.endY,
      lengthMil: lineLengthMil(line),
      lineWidth: line.lineWidth,
      primitiveLock: line.primitiveLock,
    });
  }
  for (const arc of snapshot.arcs ?? []) {
    if (!isCopperLayer(arc.layer)) continue;
    segments.push({
      primitiveId: arc.primitiveId,
      net: arc.net,
      layer: arc.layer,
      startX: arc.startX,
      startY: arc.startY,
      endX: arc.endX,
      endY: arc.endY,
      lengthMil: arcLengthMil(arc),
      lineWidth: arc.lineWidth,
      primitiveLock: arc.primitiveLock,
    });
  }
  return segments;
}

function collectUniqueNets(snapshot: BoardSnapshot): string[] {
  const set = new Set<string>();
  for (const l of snapshot.lines) if (l.net) set.add(l.net);
  for (const a of snapshot.arcs ?? []) if (a.net) set.add(a.net);
  for (const p of snapshot.pads) if (p.net) set.add(p.net);
  for (const v of snapshot.vias ?? []) if (v.net) set.add(v.net);
  return Array.from(set);
}

/**
 * Analyze power/ground trace ampacity bottlenecks, fab minimum trace width limits,
 * and via drill/annular-ring constraints.
 */
export function analyzePowerAndProcess(
  snapshot: BoardSnapshot,
  profile: ProcessProfile,
  options: AuditOptions = {},
): { powerMetrics: PowerNetMetric[]; findings: Finding[] } {
  const findings: Finding[] = [];
  const powerMetrics: PowerNetMetric[] = [];
  const segments = collectCopperSegments(snapshot);
  const tempRiseC = options.tempRiseC ?? profile.defaultTempRiseC;
  const innerCopperOz =
    profile.innerCopperOz > 0 ? profile.innerCopperOz : profile.copperOz;

  const uniqueNets = collectUniqueNets(snapshot);
  const inferredHints = inferBoardPowerCurrents(uniqueNets);
  const classified = classifyNets(uniqueNets, {
    powerOverrides: options.powerOverrides,
  });

  const segsByNet = new Map<string, CopperSegment[]>();
  for (const seg of segments) {
    if (!seg.net) continue;
    const list = segsByNet.get(seg.net);
    if (list) list.push(seg);
    else segsByNet.set(seg.net, [seg]);
  }

  const viasByNet = new Map<string, PcbVia[]>();
  for (const via of snapshot.vias ?? []) {
    if (!via.net) continue;
    const list = viasByNet.get(via.net);
    if (list) list.push(via);
    else viasByNet.set(via.net, [via]);
  }

  let idx = 0;
  let viaAmpIdx = 0;

  for (const item of classified) {
    if (item.category !== "power" && item.category !== "ground") continue;
    let expectedCurrentA: number;
    let currentSource: PowerCurrentSource;
    let currentReason: string;
    if (options.powerOverrides?.[item.net] !== undefined) {
      expectedCurrentA = options.powerOverrides[item.net];
      currentSource = "override";
      currentReason = "用户手动覆盖";
    } else if (item.category === "power" && inferredHints[item.net]) {
      expectedCurrentA = inferredHints[item.net].currentA;
      currentSource = "inferred";
      currentReason = inferredHints[item.net].reason;
    } else {
      expectedCurrentA = item.expectedCurrentA ?? 1.0;
      currentSource = "default";
      currentReason = "内置常规默认值";
    }
    const reqOuter = calcMinTraceWidthMil({
      currentA: expectedCurrentA,
      copperOz: profile.copperOz,
      tempRiseC,
      layer: "external",
    }).minWidthMil;
    const reqInner = calcMinTraceWidthMil({
      currentA: expectedCurrentA,
      copperOz: innerCopperOz,
      tempRiseC,
      layer: "internal",
    }).minWidthMil;

    const netSegs = segsByNet.get(item.net) ?? [];
    let totalLengthMil = 0;
    let minObservedWidthMil: number | null = null;
    let minSafeCurrentA: number | null = null;
    let undersizedCount = 0;
    let worstRatio = 0;
    let bottleneckSeg: CopperSegment | undefined;
    let bottleneckReqWidth = reqOuter;

    for (const seg of netSegs) {
      totalLengthMil += seg.lengthMil;
      if (seg.lineWidth <= 0) continue;

      const isInner = isInnerCopperLayer(seg.layer);
      const segCopperOz = isInner ? innerCopperOz : profile.copperOz;
      const segReqWidth = isInner ? reqInner : reqOuter;
      const safeCurrent = calcMaxCurrentA({
        widthMil: seg.lineWidth,
        copperOz: segCopperOz,
        tempRiseC,
        layer: isInner ? "internal" : "external",
      });

      if (minObservedWidthMil === null || seg.lineWidth < minObservedWidthMil) {
        minObservedWidthMil = seg.lineWidth;
      }
      if (minSafeCurrentA === null || safeCurrent < minSafeCurrentA) {
        minSafeCurrentA = safeCurrent;
      }

      if (seg.lineWidth < segReqWidth * 0.95) {
        undersizedCount += 1;
        const ratio = segReqWidth / seg.lineWidth;
        if (ratio > worstRatio) {
          worstRatio = ratio;
          bottleneckSeg = seg;
          bottleneckReqWidth = segReqWidth;
        }
      }
    }

    const bottleneckPos = bottleneckSeg
      ? {
          x: Number(((bottleneckSeg.startX + bottleneckSeg.endX) / 2).toFixed(2)),
          y: Number(((bottleneckSeg.startY + bottleneckSeg.endY) / 2).toFixed(2)),
        }
      : undefined;

    const netVias = viasByNet.get(item.net) ?? [];
    const viaCount = netVias.length;
    let totalViaCurrentA: number | null = null;
    if (viaCount > 0) {
      let sumA = 0;
      for (const v of netVias) {
        if (v.holeDiameter > 0) {
          sumA += calcViaMaxCurrentA({ holeDiameterMil: v.holeDiameter, tempRiseC }).maxCurrentA;
        }
      }
      totalViaCurrentA = Number(sumA.toFixed(2));
    }

    powerMetrics.push({
      net: item.net,
      category: item.category,
      expectedCurrentA,
      currentSource,
      currentReason,
      requiredWidthOuterMil: Number(reqOuter.toFixed(2)),
      requiredWidthInnerMil: Number(reqInner.toFixed(2)),
      segmentCount: netSegs.length,
      totalLengthMil: Number(totalLengthMil.toFixed(2)),
      minObservedWidthMil,
      maxSafeCurrentA: minSafeCurrentA !== null ? Number(minSafeCurrentA.toFixed(2)) : null,
      bottleneckPrimitiveId: bottleneckSeg?.primitiveId,
      bottleneckLayer: bottleneckSeg?.layer,
      bottleneckPosition: bottleneckPos,
      undersizedCount,
      viaCount,
      totalViaCurrentA,
    });

    if (
      item.category === "power" &&
      viaCount > 0 &&
      totalViaCurrentA !== null &&
      totalViaCurrentA < expectedCurrentA * 0.95
    ) {
      viaAmpIdx += 1;
      const refHoleMil = Math.max(profile.minViaDrillMil, 12);
      const singleRefA = calcViaMaxCurrentA({ holeDiameterMil: refHoleMil, tempRiseC }).maxCurrentA;
      const recViaCount = Math.max(viaCount + 1, Math.ceil(expectedCurrentA / singleRefA));
      const firstVia = netVias[0];
      findings.push({
        id: `VIA-AMP-${viaAmpIdx}`,
        category: "via",
        severity: "warning",
        tier: "manual_review",
        net: item.net,
        primitiveId: firstVia.primitiveId,
        position: { x: Number(firstVia.x.toFixed(2)), y: Number(firstVia.y.toFixed(2)) },
        message: `电源网 ${item.net} 换层过孔载流不足：当前 ${viaCount} 颗过孔总载流估算 ${totalViaCurrentA.toFixed(2)}A，低于设定电流 ${expectedCurrentA}A（${tempRiseC}°C 温升，按 0.8mil 孔壁铜厚估算）`,
        recommendation: `建议并联至少 ${recViaCount} 颗孔径 >= ${refHoleMil} mil 的换层过孔分流（每颗估算 ${singleRefA.toFixed(2)}A），降低局部温升与寄生电感。`,
      });
    }

    if (bottleneckSeg) {
      idx += 1;
      const isPower = item.category === "power";
      const safeMaxText =
        minSafeCurrentA !== null ? `${minSafeCurrentA.toFixed(2)}A` : "未知";
      const inferredNote = currentSource === "inferred" ? `（${currentReason}）` : "";
      findings.push({
        id: `PWR-${idx}`,
        category: "trace_width",
        severity: isPower ? "error" : "warning",
        tier: bottleneckSeg.primitiveLock ? "manual_review" : "safe_autofix",
        net: item.net,
        primitiveId: bottleneckSeg.primitiveId,
        position: bottleneckPos,
        message: `${item.category === "ground" ? "地网" : "电源网"} ${item.net} 存在 ${undersizedCount} 段载流瓶颈：最窄处 ${bottleneckSeg.lineWidth} mil（约可承载 ${safeMaxText}），低于 ${expectedCurrentA}A / ${tempRiseC}°C 温升所需 ${bottleneckReqWidth.toFixed(1)} mil${inferredNote}`,
        recommendation:
          item.category === "ground"
            ? `若该局部未覆铜/未就近打地孔，建议将导线加粗至 >= ${Math.ceil(bottleneckReqWidth)} mil 或补充地过孔。`
            : `建议在几何净空允许下将 ${item.net} 瓶颈线段加粗至 >= ${Math.ceil(bottleneckReqWidth)} mil，并同步更新网络规则。`,
      });
    }
  }

  // Global process trace width boundary scan
  for (const seg of segments) {
    if (seg.lineWidth <= 0) continue;
    const mid = {
      x: Number(((seg.startX + seg.endX) / 2).toFixed(2)),
      y: Number(((seg.startY + seg.endY) / 2).toFixed(2)),
    };
    if (seg.lineWidth < profile.minTraceWidthMil) {
      idx += 1;
      findings.push({
        id: `FAB-W-${idx}`,
        category: "trace_width",
        severity: "error",
        tier: seg.primitiveLock ? "manual_review" : "safe_autofix",
        net: seg.net || undefined,
        primitiveId: seg.primitiveId,
        position: mid,
        message: `导线 ${seg.primitiveId}（网络 ${seg.net || "<未命名>"}）线宽 ${seg.lineWidth} mil 低于所选工艺极限 ${profile.minTraceWidthMil} mil`,
        recommendation: `加粗至 >= ${profile.minTraceWidthMil} mil，否则板厂将无法制板或拒单。`,
      });
    } else if (
      profile.freeMinTraceWidthMil > profile.minTraceWidthMil &&
      seg.lineWidth < profile.freeMinTraceWidthMil
    ) {
      idx += 1;
      findings.push({
        id: `COST-W-${idx}`,
        category: "trace_width",
        severity: "warning",
        tier: "manual_review",
        net: seg.net || undefined,
        primitiveId: seg.primitiveId,
        position: mid,
        message: `导线 ${seg.primitiveId}（网络 ${seg.net || "<未命名>"}）线宽 ${seg.lineWidth} mil 进入加价/精密区间（经济线宽 >= ${profile.freeMinTraceWidthMil} mil）`,
        recommendation: `若非 BGA 密集扇出或特定阻抗要求，建议放宽至 >= ${profile.freeMinTraceWidthMil} mil 以降低制板成本与提升良率。`,
      });
    }
  }

  // Via drill, diameter, and annular ring scan
  let viaIdx = 0;
  for (const via of snapshot.vias ?? []) {
    const pos = { x: Number(via.x.toFixed(2)), y: Number(via.y.toFixed(2)) };
    const annularRing = (via.diameter - via.holeDiameter) / 2;

    if (via.holeDiameter < profile.minViaDrillMil) {
      viaIdx += 1;
      findings.push({
        id: `VIA-DRILL-${viaIdx}`,
        category: "via",
        severity: "error",
        tier: "manual_review",
        net: via.net || undefined,
        primitiveId: via.primitiveId,
        position: pos,
        message: `过孔 ${via.primitiveId}（网络 ${via.net || "<未命名>"}）钻孔 ${via.holeDiameter} mil 低于工艺最小孔径 ${profile.minViaDrillMil} mil`,
        recommendation: `将过孔孔径调整为 >= ${profile.minViaDrillMil} mil、外径 >= ${profile.minViaDiameterMil} mil。`,
      });
    } else if (via.diameter < profile.minViaDiameterMil) {
      viaIdx += 1;
      findings.push({
        id: `VIA-DIA-${viaIdx}`,
        category: "via",
        severity: "warning",
        tier: "manual_review",
        net: via.net || undefined,
        primitiveId: via.primitiveId,
        position: pos,
        message: `过孔 ${via.primitiveId}（网络 ${via.net || "<未命名>"}）外径 ${via.diameter} mil 小于推荐外径 ${profile.minViaDiameterMil} mil`,
        recommendation: `建议将过孔外径增至 >= ${profile.minViaDiameterMil} mil，保证焊环可靠性。`,
      });
    }

    if (annularRing < 3.5) {
      viaIdx += 1;
      findings.push({
        id: `VIA-RING-${viaIdx}`,
        category: "via",
        severity: "error",
        tier: "manual_review",
        net: via.net || undefined,
        primitiveId: via.primitiveId,
        position: pos,
        message: `过孔 ${via.primitiveId} 单边焊环宽度仅 ${annularRing.toFixed(2)} mil（< 3.5 mil），存在破环/虚连风险`,
        recommendation: `增大过孔外径或适当减小孔径，确保单边焊环 >= 4 mil。`,
      });
    }
  }

  return { powerMetrics, findings };
}
