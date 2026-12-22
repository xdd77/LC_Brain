import {
  calcMicrostripDiffImpedance,
  recommendDiffWidthForTargetOhm,
} from "../../rules/impedance.js";
import { detectDifferentialPairCandidates } from "../../rules/net-classifier.js";
import type {
  BoardSnapshot,
  DiffPairMetric,
  DifferentialPairItem,
  Finding,
  NetRuleEntry,
  PcbLine,
  ProcessProfile,
} from "../../types/pcb.js";
import { segmentToSegmentDistanceMil } from "../geometry/clearance.js";
import { arcLengthMil, isCopperLayer, lineLengthMil } from "../geometry/primitives.js";
import { getInterfaceSpec } from "../knowledge/default-db.js";

function pairKey(a: string, b: string): string {
  return [a.toLowerCase(), b.toLowerCase()].sort().join("\0");
}

function inferInterfaceId(name: string, pos: string, neg: string): string {
  const combined = `${name} ${pos} ${neg}`.toLowerCase();
  if (/(usb3|sstx|ssrx|superspeed)/.test(combined)) return "usb3";
  if (/(eth|rgmii|mdi)/.test(combined)) return "ethernet_100m";
  if (/(lvds|hdmi|mipi|csi|dsi)/.test(combined)) return "lvds_100";
  if (/can/.test(combined)) return "can";
  if (/(485|rs485)/.test(combined)) return "rs485";
  return "usb2";
}

interface ResolvedCouplingStackup {
  topToInner1Mil: number;
  dielectricEr: number;
  copperOz: number;
}

function resolveStackupForImpedance(
  snapshot: BoardSnapshot,
  profile?: ProcessProfile,
): ResolvedCouplingStackup | null {
  if (profile?.stackup) {
    return {
      topToInner1Mil: profile.stackup.topToInner1Mil,
      dielectricEr: profile.stackup.dielectricEr,
      copperOz: profile.copperOz > 0 ? profile.copperOz : 1.0,
    };
  }
  const layers = snapshot.stackup?.layers;
  if (Array.isArray(layers) && layers.length >= 2) {
    const diel = layers.find(
      (l) =>
        typeof l.thickness === "number" &&
        l.thickness > 0 &&
        /dielectric|prepreg|core|fr4/i.test(String(l.type ?? l.material ?? "")),
    );
    if (diel && typeof diel.thickness === "number") {
      return {
        topToInner1Mil: diel.thickness,
        dielectricEr:
          typeof diel.dielectricEr === "number" && diel.dielectricEr >= 1
            ? diel.dielectricEr
            : 4.4,
        copperOz: profile?.copperOz && profile.copperOz > 0 ? profile.copperOz : 1.0,
      };
    }
  }
  return null;
}

function measureParallelCoupling(
  posLines: PcbLine[],
  negLines: PcbLine[],
): { spacingMil: number; nominalWidthMil: number } | null {
  let weightedGap = 0;
  let weightedWidth = 0;
  let totalWeight = 0;

  for (const p of posLines) {
    if (!isCopperLayer(p.layer)) continue;
    const pLen = lineLengthMil(p);
    if (pLen < 1) continue;
    const pdx = (p.endX - p.startX) / pLen;
    const pdy = (p.endY - p.startY) / pLen;

    for (const n of negLines) {
      if (n.layer !== p.layer) continue;
      const nLen = lineLengthMil(n);
      if (nLen < 1) continue;
      const ndx = (n.endX - n.startX) / nLen;
      const ndy = (n.endY - n.startY) / nLen;

      // Parallel within ~5 degrees: |cos(theta)| >= 0.996
      if (Math.abs(pdx * ndx + pdy * ndy) < 0.996) continue;

      // Compute projected overlap along p's unit tangent
      const t1 = (n.startX - p.startX) * pdx + (n.startY - p.startY) * pdy;
      const t2 = (n.endX - p.startX) * pdx + (n.endY - p.startY) * pdy;
      const overlap = Math.min(pLen, Math.max(t1, t2)) - Math.max(0, Math.min(t1, t2));
      if (overlap < 20) continue;

      const centerDist = segmentToSegmentDistanceMil(
        p.startX,
        p.startY,
        p.endX,
        p.endY,
        n.startX,
        n.startY,
        n.endX,
        n.endY,
      );
      const edgeGap = centerDist - p.lineWidth / 2 - n.lineWidth / 2;
      if (edgeGap > 0 && edgeGap <= 50) {
        weightedGap += edgeGap * overlap;
        weightedWidth += ((p.lineWidth + n.lineWidth) / 2) * overlap;
        totalWeight += overlap;
      }
    }
  }

  if (totalWeight <= 0) return null;
  return {
    spacingMil: Number((weightedGap / totalWeight).toFixed(2)),
    nominalWidthMil: Number((weightedWidth / totalWeight).toFixed(2)),
  };
}

function flattenNetRules(entries: NetRuleEntry[]): Map<string, NetRuleEntry> {
  const map = new Map<string, NetRuleEntry>();
  for (const entry of entries) {
    if (entry.type === "net") {
      map.set(entry.name, entry);
    } else if (entry.type === "netClass" && Array.isArray(entry.sub)) {
      for (const sub of entry.sub) {
        map.set(sub.name, {
          ...sub,
          Track: sub.Track && sub.Track !== "default" ? sub.Track : entry.Track,
          "Safe Spacing":
            sub["Safe Spacing"] && sub["Safe Spacing"] !== "default"
              ? sub["Safe Spacing"]
              : entry["Safe Spacing"],
          "Differential Pair":
            sub["Differential Pair"] && sub["Differential Pair"] !== "default"
              ? sub["Differential Pair"]
              : entry["Differential Pair"],
        });
      }
    }
  }
  return map;
}

function hasExplicitDiffRule(rule: NetRuleEntry | undefined): boolean {
  if (!rule) return false;
  const diffVal = rule["Differential Pair"];
  const trackVal = rule.Track;
  const hasDiff = typeof diffVal === "string" && diffVal.trim().length > 0 && diffVal !== "default";
  const hasTrack =
    typeof trackVal === "string" && trackVal.trim().length > 0 && trackVal !== "default";
  return hasDiff || hasTrack;
}

/**
 * Analyze declared & inferred differential pairs for:
 * - Missing EDA differential pair declaration
 * - Missing explicit rule configuration (still on "default")
 * - Routed length skew exceeding protocol threshold
 * - Trace width discontinuity within the same pair
 */
export function analyzeDifferentialPairs(
  snapshot: BoardSnapshot,
  profile?: ProcessProfile,
): {
  diffPairMetrics: DiffPairMetric[];
  findings: Finding[];
} {
  const findings: Finding[] = [];
  const diffPairMetrics: DiffPairMetric[] = [];

  const allNetsSet = new Set<string>();
  for (const l of snapshot.lines) if (l.net) allNetsSet.add(l.net);
  for (const a of snapshot.arcs ?? []) if (a.net) allNetsSet.add(a.net);
  for (const p of snapshot.pads) if (p.net) allNetsSet.add(p.net);
  for (const r of snapshot.netRules) if (r.type === "net" && r.name) allNetsSet.add(r.name);
  for (const dp of snapshot.differentialPairs) {
    if (dp.positiveNet) allNetsSet.add(dp.positiveNet);
    if (dp.negativeNet) allNetsSet.add(dp.negativeNet);
  }

  const pairs: Array<DifferentialPairItem & { declaredInEda: boolean }> = [];
  const seenKeys = new Set<string>();

  for (const dp of snapshot.differentialPairs) {
    const key = pairKey(dp.positiveNet, dp.negativeNet);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    pairs.push({ ...dp, declaredInEda: true });
  }

  for (const cand of detectDifferentialPairCandidates(Array.from(allNetsSet))) {
    const key = pairKey(cand.positiveNet, cand.negativeNet);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    pairs.push({ ...cand, declaredInEda: false });
  }

  const lengthByNet = new Map<string, number>();
  const widthsByNet = new Map<string, Set<number>>();
  const linesByNet = new Map<string, PcbLine[]>();
  const firstAnchorByNet = new Map<string, { primitiveId: string; x: number; y: number }>();

  const recordSeg = (
    net: string,
    layer: number,
    len: number,
    width: number,
    primitiveId: string,
    sx: number,
    sy: number,
    ex: number,
    ey: number,
  ): void => {
    if (!net || !isCopperLayer(layer)) return;
    lengthByNet.set(net, (lengthByNet.get(net) ?? 0) + len);
    if (width > 0) {
      const wSet = widthsByNet.get(net);
      if (wSet) wSet.add(Number(width.toFixed(2)));
      else widthsByNet.set(net, new Set([Number(width.toFixed(2))]));
    }
    if (!firstAnchorByNet.has(net)) {
      firstAnchorByNet.set(net, {
        primitiveId,
        x: Number(((sx + ex) / 2).toFixed(2)),
        y: Number(((sy + ey) / 2).toFixed(2)),
      });
    }
  };

  for (const l of snapshot.lines) {
    if (l.net && isCopperLayer(l.layer)) {
      const list = linesByNet.get(l.net);
      if (list) list.push(l);
      else linesByNet.set(l.net, [l]);
    }
    recordSeg(
      l.net,
      l.layer,
      lineLengthMil(l),
      l.lineWidth,
      l.primitiveId,
      l.startX,
      l.startY,
      l.endX,
      l.endY,
    );
  }
  for (const a of snapshot.arcs ?? []) {
    recordSeg(
      a.net,
      a.layer,
      arcLengthMil(a),
      a.lineWidth,
      a.primitiveId,
      a.startX,
      a.startY,
      a.endX,
      a.endY,
    );
  }

  const ruleMap = flattenNetRules(snapshot.netRules);
  const stackupForZ = resolveStackupForImpedance(snapshot, profile);
  let idx = 0;

  for (const pair of pairs) {
    const ifaceId = inferInterfaceId(pair.name, pair.positiveNet, pair.negativeNet);
    const spec = getInterfaceSpec(ifaceId);
    const maxSkewMil = spec?.maxSkewMil ?? 50;

    const lengthPMil = Number((lengthByNet.get(pair.positiveNet) ?? 0).toFixed(2));
    const lengthNMil = Number((lengthByNet.get(pair.negativeNet) ?? 0).toFixed(2));
    const skewMil = Number(Math.abs(lengthPMil - lengthNMil).toFixed(2));

    const widthSet = new Set<number>([
      ...(widthsByNet.get(pair.positiveNet) ?? []),
      ...(widthsByNet.get(pair.negativeNet) ?? []),
    ]);
    const observedWidthsMil = Array.from(widthSet).sort((a, b) => a - b);

    const hasRuleConfigured =
      hasExplicitDiffRule(ruleMap.get(pair.positiveNet)) &&
      hasExplicitDiffRule(ruleMap.get(pair.negativeNet));

    const anchor =
      firstAnchorByNet.get(pair.positiveNet) ?? firstAnchorByNet.get(pair.negativeNet);

    const coupling = measureParallelCoupling(
      linesByNet.get(pair.positiveNet) ?? [],
      linesByNet.get(pair.negativeNet) ?? [],
    );
    const observedSpacingMil = coupling?.spacingMil;
    let estimatedDiffImpedanceOhm: number | undefined;
    if (coupling && stackupForZ && coupling.nominalWidthMil > 0) {
      estimatedDiffImpedanceOhm = Number(
        calcMicrostripDiffImpedance({
          traceWidthMil: coupling.nominalWidthMil,
          spacingMil: coupling.spacingMil,
          dielectricHeightMil: stackupForZ.topToInner1Mil,
          dielectricEr: stackupForZ.dielectricEr,
          copperOz: stackupForZ.copperOz,
        }).differentialOhm.toFixed(1),
      );
    }

    diffPairMetrics.push({
      name: pair.name,
      positiveNet: pair.positiveNet,
      negativeNet: pair.negativeNet,
      declaredInEda: pair.declaredInEda,
      hasRuleConfigured,
      inferredInterfaceId: ifaceId,
      maxSkewMil,
      lengthPMil,
      lengthNMil,
      skewMil,
      observedWidthsMil,
      observedSpacingMil,
      estimatedDiffImpedanceOhm,
      targetDiffImpedanceOhm: spec?.targetDiffImpedanceOhm ?? null,
    });

    if (!pair.declaredInEda) {
      idx += 1;
      findings.push({
        id: `DIFF-DECL-${idx}`,
        category: "diff_pair",
        severity: "warning",
        tier: "rule_writeback",
        net: pair.positiveNet,
        primitiveId: anchor?.primitiveId,
        position: anchor ? { x: anchor.x, y: anchor.y } : undefined,
        message: `检测到未在 EDA 注册的差分对 ${pair.name}（${pair.positiveNet} / ${pair.negativeNet}）`,
        recommendation: `建议通过规则写回创建差分对 ${pair.name}，纳入 DRC 等长与耦合间距约束。`,
      });
    }

    if (!hasRuleConfigured) {
      idx += 1;
      const zNote =
        spec?.targetDiffImpedanceOhm != null
          ? `参考目标差分阻抗 ${spec.targetDiffImpedanceOhm}Ω±${spec.impedanceTolerancePct ?? 10}%（解析估算）`
          : "需配置专用差分线宽/间距";
      findings.push({
        id: `DIFF-RULE-${idx}`,
        category: "diff_pair",
        severity: "warning",
        tier: "rule_writeback",
        net: pair.positiveNet,
        primitiveId: anchor?.primitiveId,
        position: anchor ? { x: anchor.x, y: anchor.y } : undefined,
        message: `差分对 ${pair.name}（${pair.positiveNet}/${pair.negativeNet}）设计规则仍为 "default"，未配置专用线宽或差分约束`,
        recommendation: `建议绑定专用差分规则（${zNote}），避免自带 DRC 漏检。`,
      });
    }

    if (lengthPMil > 0 && lengthNMil > 0 && skewMil > maxSkewMil) {
      idx += 1;
      findings.push({
        id: `DIFF-SKEW-${idx}`,
        category: "diff_pair",
        severity: "warning",
        tier: "manual_review",
        net: pair.positiveNet,
        primitiveId: anchor?.primitiveId,
        position: anchor ? { x: anchor.x, y: anchor.y } : undefined,
        message: `差分对 ${pair.name} 长度差 ${skewMil.toFixed(1)} mil 超过 ${spec?.name ?? ifaceId} 建议阈值 ${maxSkewMil} mil（P=${lengthPMil} / N=${lengthNMil} mil）`,
        recommendation: `建议对较短端进行等长蛇形绕线补偿（仅提示，不自动强改高速走线）。`,
      });
    }

    if (
      observedWidthsMil.length > 1 &&
      observedWidthsMil[observedWidthsMil.length - 1] - observedWidthsMil[0] > 0.5
    ) {
      idx += 1;
      findings.push({
        id: `DIFF-WIDTH-${idx}`,
        category: "diff_pair",
        severity: "warning",
        tier: "manual_review",
        net: pair.positiveNet,
        primitiveId: anchor?.primitiveId,
        position: anchor ? { x: anchor.x, y: anchor.y } : undefined,
        message: `差分对 ${pair.name} 沿途存在多种线宽 [${observedWidthsMil.join(", ")}] mil，可能造成阻抗不连续`,
        recommendation: `核查是否仅在器件引脚扇出区降宽；主干段建议统一线宽。`,
      });
    }

    if (
      estimatedDiffImpedanceOhm !== undefined &&
      stackupForZ &&
      coupling &&
      spec?.targetDiffImpedanceOhm != null
    ) {
      const tolPct = spec.impedanceTolerancePct ?? 10;
      const targetOhm = spec.targetDiffImpedanceOhm;
      const devPct = Math.abs(estimatedDiffImpedanceOhm - targetOhm) / targetOhm * 100;
      if (devPct > tolPct) {
        idx += 1;
        const rec = recommendDiffWidthForTargetOhm({
          targetDiffOhm: targetOhm,
          spacingMil: coupling.spacingMil,
          dielectricHeightMil: stackupForZ.topToInner1Mil,
          dielectricEr: stackupForZ.dielectricEr,
          copperOz: stackupForZ.copperOz,
        });
        findings.push({
          id: `DIFF-IMP-${idx}`,
          category: "diff_pair",
          severity: "warning",
          tier: "manual_review",
          net: pair.positiveNet,
          primitiveId: anchor?.primitiveId,
          position: anchor ? { x: anchor.x, y: anchor.y } : undefined,
          message: `差分对 ${pair.name} 解析估算差分阻抗约 ${estimatedDiffImpedanceOhm}Ω（线宽 ~${coupling.nominalWidthMil} mil / 边缘间距 ~${coupling.spacingMil} mil），偏离 ${spec.name} 目标 ${targetOhm}Ω±${tolPct}%（偏差 ${devPct.toFixed(1)}%）`,
          recommendation: `解析参考估算：在当前间距 ${coupling.spacingMil} mil 与层叠介质高度 ${stackupForZ.topToInner1Mil} mil (Er=${stackupForZ.dielectricEr}) 下，建议参考线宽约 ${rec.recommendedWidthMil} mil（估算约 ${rec.achievedDiffOhm.toFixed(1)}Ω）；投板前请以板厂阻抗计算为准。`,
        });
      }
    }
  }

  return { diffPairMetrics, findings };
}
