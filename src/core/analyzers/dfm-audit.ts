import { classifyNets } from "../../rules/net-classifier.js";
import type {
  AuditOptions,
  BoardSnapshot,
  Finding,
  NetRuleEntry,
  PcbPad,
  ProcessProfile,
} from "../../types/pcb.js";
import {
  boxDistanceMil,
  estimateStringBoundingBox,
  isSilkscreenLayer,
  padBoundingBox,
  padMatchesSilkLayer,
} from "../geometry/primitives.js";

function flattenRuleMap(entries: NetRuleEntry[]): Map<string, NetRuleEntry> {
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
        });
      }
    }
  }
  return map;
}

function isRuleDefaultOrUnset(val: string | null | undefined): boolean {
  return val === undefined || val === null || val === "" || val === "default";
}

/**
 * Audit power-net default-rule blind spots, silkscreen legibility/pad collisions,
 * and aggregate native JLCEDA DRC violations.
 */
export function analyzeDfmAndRules(
  snapshot: BoardSnapshot,
  profile: ProcessProfile,
  options: AuditOptions = {},
): Finding[] {
  const findings: Finding[] = [];
  const ruleMap = flattenRuleMap(snapshot.netRules);

  const allNets = new Set<string>();
  for (const l of snapshot.lines) if (l.net) allNets.add(l.net);
  for (const p of snapshot.pads) if (p.net) allNets.add(p.net);
  for (const r of snapshot.netRules) if (r.type === "net" && r.name) allNets.add(r.name);

  const classified = classifyNets(Array.from(allNets), {
    powerOverrides: options.powerOverrides,
  });

  // 1. Power/Ground nets still left on "default" rules (diff pairs are already handled by diff-pair analyzer)
  let ruleIdx = 0;
  for (const item of classified) {
    if (item.category !== "power" && item.category !== "ground") continue;
    const rule = ruleMap.get(item.net);
    if (!rule) continue;
    if (isRuleDefaultOrUnset(rule.Track) || isRuleDefaultOrUnset(rule["Safe Spacing"])) {
      ruleIdx += 1;
      findings.push({
        id: `RULE-DEF-${ruleIdx}`,
        category: "dfm",
        severity: "warning",
        tier: "rule_writeback",
        net: item.net,
        message: `${item.category === "ground" ? "地网" : "电源网"} ${item.net} 的线宽/间距规则仍为 "default"，存在 DRC 假绿灯盲区`,
        recommendation: `建议自动创建电源网络类（NetClass）并写入基于 IPC-2221 推导的最小线宽规则。`,
      });
    }
  }

  // 2. Silkscreen font/lineWidth and silk-to-pad collision check
  let silkIdx = 0;
  for (const str of snapshot.strings) {
    if (!isSilkscreenLayer(str.layer)) continue;
    const pos = { x: Number(str.x.toFixed(2)), y: Number(str.y.toFixed(2)) };

    if (
      (str.lineWidth !== undefined && str.lineWidth > 0 && str.lineWidth < profile.minSilkWidthMil) ||
      (str.fontSize !== undefined && str.fontSize > 0 && str.fontSize < profile.minSilkHeightMil)
    ) {
      silkIdx += 1;
      findings.push({
        id: `SILK-SIZE-${silkIdx}`,
        category: "dfm",
        severity: "warning",
        tier: str.primitiveLock ? "manual_review" : "safe_autofix",
        primitiveId: str.primitiveId,
        position: pos,
        message: `丝印 "${str.text}"（${str.primitiveId}）线宽/字高 (${str.lineWidth ?? "-"} / ${str.fontSize ?? "-"} mil) 低于清晰印刷建议 (${profile.minSilkWidthMil} / ${profile.minSilkHeightMil} mil)`,
        recommendation: `建议调整丝印线宽 >= ${profile.minSilkWidthMil} mil、字高 >= ${profile.minSilkHeightMil} mil 以防印刷模糊或断线。`,
      });
    }

    const sBox = estimateStringBoundingBox(str);
    let minPadDist = Number.POSITIVE_INFINITY;
    let closestPad: PcbPad | null = null;

    for (const pad of snapshot.pads) {
      if (!padMatchesSilkLayer(pad.layer, str.layer)) continue;
      const dist = boxDistanceMil(sBox, padBoundingBox(pad));
      if (dist < minPadDist) {
        minPadDist = dist;
        closestPad = pad;
      }
    }

    if (closestPad && minPadDist < profile.silkToPadClearanceMil) {
      silkIdx += 1;
      const overlapText =
        minPadDist === 0 ? "直接压盖焊盘" : `距焊盘仅 ${minPadDist.toFixed(1)} mil（< ${profile.silkToPadClearanceMil} mil）`;
      findings.push({
        id: `SILK-PAD-${silkIdx}`,
        category: "dfm",
        severity: "warning",
        tier: str.primitiveLock ? "manual_review" : "safe_autofix",
        primitiveId: str.primitiveId,
        position: pos,
        message: `丝印 "${str.text}"（${str.primitiveId}）${overlapText}（最近焊盘 ${closestPad.padNumber ?? closestPad.primitiveId}）`,
        recommendation: `建议在 8 方向避障搜索后将丝印原地挪开，防止丝印上焊盘导致虚焊或板厂直接削切丝印。`,
      });
    }
  }

  // 3. Native JLCEDA DRC violations
  let drcIdx = 0;
  for (const v of snapshot.drc?.violations ?? []) {
    drcIdx += 1;
    findings.push({
      id: `DRC-${drcIdx}`,
      category: "drc",
      severity: "error",
      tier: "manual_review",
      primitiveId: v.obj1 || undefined,
      position: v.position,
      message: `[官方 DRC / ${v.errorType}] ${v.ruleName}: ${v.explanation}`,
      recommendation:
        v.errorType === "Netlist Error"
          ? `请在编辑器确认原理图与 PCB 网表同步（导入变更），确保设计一致性。`
          : `在画布定位 (${v.position.x.toFixed(1)}, ${v.position.y.toFixed(1)}) mil 处按 DRC 说明核查并修正。`,
    });
  }

  return findings;
}
