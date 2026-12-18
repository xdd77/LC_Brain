import { detectDifferentialPairCandidates } from "../../rules/net-classifier.js";
import type {
  BoardSnapshot,
  DiffPairMetric,
  DifferentialPairItem,
  Finding,
  NetRuleEntry,
} from "../../types/pcb.js";
import { arcLengthMil, isCopperLayer, lineLengthMil } from "../geometry/primitives.js";
import { getInterfaceSpec } from "../knowledge/default-db.js";

function pairKey(a: string, b: string): string {
  return [a.toLowerCase(), b.toLowerCase()].sort().join("\0");
}

function inferInterfaceId(name: string, pos: string, neg: string): string {
  const combined = `${name} ${pos} ${neg}`.toLowerCase();
  if (/(usb3|sstx|ssrx|superspeed)/.test(combined)) return "usb3";
  if (/(eth|rgmii|mdi)/.test(combined)) return "ethernet_100m";
  if (/can/.test(combined)) return "can";
  if (/(485|rs485)/.test(combined)) return "rs485";
  return "usb2";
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
export function analyzeDifferentialPairs(snapshot: BoardSnapshot): {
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
  }

  return { diffPairMetrics, findings };
}
