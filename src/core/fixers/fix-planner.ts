import type {
  AuditReport,
  BoardSnapshot,
  FixAction,
  FixLevel,
  FixPlan,
  NetRuleEntry,
  PowerNetMetric,
  SkippedFixItem,
} from "../../types/pcb.js";
import { computeMaxSafeLineWidthMil, findSafeSilkscreenPosition } from "../geometry/clearance.js";
import { isCopperLayer, isInnerCopperLayer, isSilkscreenLayer } from "../geometry/primitives.js";
import { planActiveLayoutAssistance } from "./layout-assistant.js";

export interface BuildFixPlanOptions {
  level?: FixLevel;
}

function collectNetsAlreadyInNetClass(entries: NetRuleEntry[]): Set<string> {
  const classed = new Set<string>();
  for (const entry of entries) {
    if (entry.type === "netClass" && Array.isArray(entry.sub)) {
      for (const sub of entry.sub) {
        if (sub.name) classed.add(sub.name);
      }
    }
  }
  return classed;
}

/**
 * Build a deterministic, 2D-clearance-checked three-tier `FixPlan` from a `BoardSnapshot` and `AuditReport`.
 */
export function buildFixPlan(
  snapshot: BoardSnapshot,
  auditReport: AuditReport,
  options: BuildFixPlanOptions = {},
): FixPlan {
  const level: FixLevel = options.level ?? "safe";
  const profile = auditReport.profile;
  const actions: FixAction[] = [];
  const skipped: SkippedFixItem[] = [];

  // ---------------------------------------------------------------------------
  // Tier 1: Rule Writeback (Zero graphic mutations)
  // ---------------------------------------------------------------------------
  let dpIdx = 0;
  for (const dp of auditReport.diffPairMetrics) {
    if (!dp.declaredInEda) {
      dpIdx += 1;
      actions.push({
        id: `FIX-DP-${dpIdx}`,
        tier: "rule_writeback",
        kind: "create_diff_pair",
        name: dp.name,
        positiveNet: dp.positiveNet,
        negativeNet: dp.negativeNet,
        reason: `自动注册未声明差分对 ${dp.name}（${dp.positiveNet} / ${dp.negativeNet}）`,
      });
    }
  }

  const classedNets = collectNetsAlreadyInNetClass(snapshot.netRules);
  const unclassedPowerNets = auditReport.powerMetrics
    .filter((m) => m.category === "power" && !classedNets.has(m.net))
    .map((m) => m.net);

  if (unclassedPowerNets.length > 0) {
    actions.push({
      id: "FIX-NETCLASS-1",
      tier: "rule_writeback",
      kind: "create_net_class",
      name: "LC_BRAIN_POWER",
      nets: unclassedPowerNets,
      color: { r: 255, g: 120, b: 0, alpha: 1 },
      reason: `为电源网络 [${unclassedPowerNets.join(", ")}] 建立统一电源网络类以便规则管理`,
    });
  }

  if (level === "rules") {
    return {
      generatedAt: new Date().toISOString(),
      profileId: profile.id,
      level,
      actions,
      skipped,
    };
  }

  // ---------------------------------------------------------------------------
  // Tier 2: Safe Auto-Fix (2D Geometric Clearance Checked + DRC Rollback Guarded)
  // ---------------------------------------------------------------------------
  const powerByNet = new Map<string, PowerNetMetric>();
  for (const pm of auditReport.powerMetrics) {
    if (pm.category === "power") {
      powerByNet.set(pm.net, pm);
    }
  }

  let lineFixIdx = 0;
  const seenLineIds = new Set<string>();

  for (const line of snapshot.lines) {
    if (!isCopperLayer(line.layer)) continue;
    if (seenLineIds.has(line.primitiveId)) continue;

    const pm = line.net ? powerByNet.get(line.net) : undefined;
    const reqForPower = pm
      ? isInnerCopperLayer(line.layer)
        ? pm.requiredWidthInnerMil
        : pm.requiredWidthOuterMil
      : 0;
    const fabFloor = profile.minTraceWidthMil;

    const failsPower = pm !== undefined && line.lineWidth > 0 && line.lineWidth < reqForPower * 0.95;
    const failsFab = line.lineWidth > 0 && line.lineWidth < fabFloor;
    if (!failsPower && !failsFab) continue;

    seenLineIds.add(line.primitiveId);
    const desired = Math.ceil(Math.max(fabFloor, reqForPower));

    if (line.primitiveLock) {
      skipped.push({
        primitiveId: line.primitiveId,
        kind: "widen_line",
        net: line.net || undefined,
        reason: "图元已锁定（primitiveLock=true），跳过自动修改",
      });
      continue;
    }

    const clearance = computeMaxSafeLineWidthMil(line, snapshot, profile.minClearanceMil, {
      boardEdgeClearanceMil: profile.minBoardEdgeClearanceMil,
    });
    const maxSafe = Number.isFinite(clearance.maxSafeWidthMil)
      ? clearance.maxSafeWidthMil
      : desired;
    const target = Number(Math.min(desired, maxSafe).toFixed(1));

    if (target >= line.lineWidth + 0.5) {
      lineFixIdx += 1;
      const partial = target < desired;
      actions.push({
        id: `FIX-LINE-${lineFixIdx}`,
        tier: "safe_autofix",
        kind: "widen_line",
        primitiveId: line.primitiveId,
        net: line.net,
        layer: line.layer,
        beforeWidthMil: line.lineWidth,
        targetWidthMil: target,
        requiredWidthMil: desired,
        maxSafeWidthMil: maxSafe,
        partial,
        reason: partial
          ? `2D 几何避障限制：需求 ${desired} mil，邻域最大安全宽度 ${maxSafe} mil，安全加粗 ${line.lineWidth} → ${target} mil`
          : `满足载流与工艺需求，安全加粗 ${line.lineWidth} → ${target} mil`,
      });
    } else {
      skipped.push({
        primitiveId: line.primitiveId,
        kind: "widen_line",
        net: line.net || undefined,
        limitingObstacleId: clearance.limitingObstacleId,
        limitingObstacleType: clearance.limitingObstacleType,
        maxSafeWidthMil: Number.isFinite(clearance.maxSafeWidthMil)
          ? clearance.maxSafeWidthMil
          : undefined,
        reason: clearance.limitingObstacleId
          ? `2D 几何预检拦截：紧邻异网络${clearance.limitingObstacleType ?? "障碍物"} (${clearance.limitingObstacleId})，最大允许线宽仅 ${clearance.maxSafeWidthMil} mil，无足够净空安全加粗`
          : "无足够净空安全加粗",
      });
    }
  }

  // Silkscreen collisions & legibility
  const padHitIds = new Set<string>();
  const sizeHitIds = new Set<string>();
  for (const f of auditReport.findings) {
    if (!f.primitiveId) continue;
    if (f.id.startsWith("SILK-PAD-")) padHitIds.add(f.primitiveId);
    if (f.id.startsWith("SILK-SIZE-")) sizeHitIds.add(f.primitiveId);
  }

  let silkFixIdx = 0;
  for (const str of snapshot.strings) {
    if (!isSilkscreenLayer(str.layer)) continue;
    const needsMove = padHitIds.has(str.primitiveId);
    const needsSize = sizeHitIds.has(str.primitiveId);
    if (!needsMove && !needsSize) continue;

    if (str.primitiveLock) {
      skipped.push({
        primitiveId: str.primitiveId,
        kind: "move_silkscreen",
        reason: "图元已锁定（primitiveLock=true），跳过丝印自动调整",
      });
      continue;
    }

    const afterLineWidth =
      str.lineWidth !== undefined && str.lineWidth > 0 && str.lineWidth < profile.minSilkWidthMil
        ? profile.minSilkWidthMil
        : undefined;
    const afterFontSize =
      str.fontSize !== undefined && str.fontSize > 0 && str.fontSize < profile.minSilkHeightMil
        ? profile.minSilkHeightMil
        : undefined;

    if (needsMove) {
      const candidate = findSafeSilkscreenPosition(
        str,
        snapshot,
        profile.silkToPadClearanceMil,
        { lineWidth: afterLineWidth, fontSize: afterFontSize },
      );

      if (!candidate) {
        skipped.push({
          primitiveId: str.primitiveId,
          kind: "move_silkscreen",
          reason: `周围 145 mil 搜索半径内未找到满足 ${profile.silkToPadClearanceMil} mil 净空的丝印位置，需人工调整`,
        });
        continue;
      }

      silkFixIdx += 1;
      actions.push({
        id: `FIX-SILK-${silkFixIdx}`,
        tier: "safe_autofix",
        kind: "move_silkscreen",
        primitiveId: str.primitiveId,
        text: str.text,
        beforeX: str.x,
        beforeY: str.y,
        afterX: candidate.x,
        afterY: candidate.y,
        ...(afterLineWidth !== undefined
          ? { beforeLineWidth: str.lineWidth, afterLineWidth }
          : {}),
        ...(afterFontSize !== undefined
          ? { beforeFontSize: str.fontSize, afterFontSize }
          : {}),
        directionLabel: candidate.directionLabel,
        clearanceAfterMil: candidate.clearanceMil,
        reason: `8 方向几何避障挪移至 ${candidate.directionLabel}，距焊盘/过孔最小间距 ${candidate.clearanceMil} mil`,
      });
    } else if (afterLineWidth !== undefined || afterFontSize !== undefined) {
      silkFixIdx += 1;
      actions.push({
        id: `FIX-SILK-${silkFixIdx}`,
        tier: "safe_autofix",
        kind: "move_silkscreen",
        primitiveId: str.primitiveId,
        text: str.text,
        beforeX: str.x,
        beforeY: str.y,
        afterX: str.x,
        afterY: str.y,
        ...(afterLineWidth !== undefined
          ? { beforeLineWidth: str.lineWidth, afterLineWidth }
          : {}),
        ...(afterFontSize !== undefined
          ? { beforeFontSize: str.fontSize, afterFontSize }
          : {}),
        directionLabel: "原地规格调整",
        clearanceAfterMil: profile.silkToPadClearanceMil,
        reason: `调整丝印线宽/字高至清晰印刷标准 (>= ${profile.minSilkWidthMil}/${profile.minSilkHeightMil} mil)`,
      });
    }
  }

  if (level === "layout") {
    const alreadySilk = new Set<string>(
      actions
        .filter((a): a is Extract<FixAction, { kind: "move_silkscreen" }> => a.kind === "move_silkscreen")
        .map((a) => a.primitiveId),
    );
    const activeLayout = planActiveLayoutAssistance(snapshot, auditReport, alreadySilk);
    actions.push(...activeLayout.actions);
    skipped.push(...activeLayout.skipped);
  }

  return {
    generatedAt: new Date().toISOString(),
    profileId: profile.id,
    level,
    actions,
    skipped,
  };
}
