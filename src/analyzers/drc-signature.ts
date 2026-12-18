import type { DeltaDrcReport, DrcViolation } from "../types/pcb.js";

/**
 * Build a stable signature for a DRC violation.
 *
 * Deliberately excludes `globalIndex` because JLCEDA Pro regenerates
 * incremental `err0`, `err1`, ... indices on every `checkDetailed()` call.
 */
export function violationSignature(v: DrcViolation): string {
  const x = Number.isFinite(v.position?.x) ? v.position.x.toFixed(2) : "0.00";
  const y = Number.isFinite(v.position?.y) ? v.position.y.toFixed(2) : "0.00";
  const layers = Array.isArray(v.layerIds) ? [...v.layerIds].sort((a, b) => a - b).join(",") : "";
  return [
    v.errorType ?? "",
    v.ruleName ?? "",
    v.obj1 ?? "",
    v.obj2 ?? "",
    layers,
    `${x},${y}`,
  ].join("|");
}

function buildMultiset(violations: DrcViolation[]): Map<string, DrcViolation[]> {
  const map = new Map<string, DrcViolation[]>();
  for (const v of violations) {
    const sig = violationSignature(v);
    const list = map.get(sig);
    if (list) {
      list.push(v);
    } else {
      map.set(sig, [v]);
    }
  }
  return map;
}

/**
 * Compare DRC violations before and after an automated modification.
 * Uses multiset matching on stable violation signatures so duplicate
 * violations at distinct counts are still caught accurately.
 */
export function diffDrcViolations(
  before: DrcViolation[],
  after: DrcViolation[],
): DeltaDrcReport {
  const beforeMap = buildMultiset(before);
  const introduced: DrcViolation[] = [];
  let unchangedCount = 0;

  for (const v of after) {
    const sig = violationSignature(v);
    const remaining = beforeMap.get(sig);
    if (remaining && remaining.length > 0) {
      remaining.pop();
      unchangedCount += 1;
    } else {
      introduced.push(v);
    }
  }

  const resolved: DrcViolation[] = [];
  for (const remaining of beforeMap.values()) {
    resolved.push(...remaining);
  }

  return {
    introduced,
    resolved,
    unchangedCount,
    safeToCommit: introduced.length === 0,
  };
}
