import { diffDrcViolations } from "../../analyzers/drc-signature.js";
import type {
  DrcResult,
  DrcViolation,
  FixActionResult,
  FixExecutionReport,
  FixPlan,
  RgbaColor,
} from "../../types/pcb.js";

export interface SilkscreenModifyPayload {
  x?: number;
  y?: number;
  lineWidth?: number;
  fontSize?: number;
  rotation?: number;
}

export interface ComponentModifyPayload {
  x: number;
  y: number;
  rotation?: number;
}

export interface BoardMutationAdapter {
  runDrc(): Promise<DrcResult>;
  createDifferentialPair(name: string, positiveNet: string, negativeNet: string): Promise<boolean>;
  createNetClass(name: string, nets: string[], color: RgbaColor): Promise<boolean>;
  modifyLineWidth(primitiveId: string, lineWidth: number): Promise<number | null>;
  modifySilkscreen(
    primitiveId: string,
    options: SilkscreenModifyPayload,
  ): Promise<SilkscreenModifyPayload | null>;
  modifyComponent?(
    primitiveId: string,
    options: ComponentModifyPayload,
  ): Promise<ComponentModifyPayload | null>;
}

export interface ExecuteFixOptions {
  dryRun?: boolean;
}

function summarizeResults(
  results: FixActionResult[],
  skippedCount: number,
): FixExecutionReport["summary"] {
  let applied = 0;
  let rolledBack = 0;
  let failed = 0;
  let dryRun = 0;

  for (const r of results) {
    if (r.status === "applied") applied += 1;
    else if (r.status === "rolled_back") rolledBack += 1;
    else if (r.status === "failed") failed += 1;
    else if (r.status === "dry_run") dryRun += 1;
  }

  return {
    totalPlanned: results.length,
    applied,
    rolledBack,
    failed,
    dryRun,
    skipped: skippedCount,
  };
}

/**
 * Execute a `FixPlan` transactionally against any `BoardMutationAdapter`:
 * - Dry-run mode performs zero writes.
 * - Live mode runs baseline DRC, verifies `get()` read-back after every graphic edit,
 *   re-runs DRC via signature diffing, and automatically rolls back any action that
 *   introduces a single new violation.
 */
export async function executeFixPlanTransactional(
  plan: FixPlan,
  adapter: BoardMutationAdapter,
  options: ExecuteFixOptions = {},
): Promise<FixExecutionReport> {
  const dryRun = options.dryRun ?? false;

  if (dryRun) {
    const results: FixActionResult[] = plan.actions.map((action) => ({
      action,
      status: "dry_run",
      detail: "[Dry-Run] 预演计划，未实际写入画布",
    }));
    return {
      executedAt: new Date().toISOString(),
      dryRun: true,
      profileId: plan.profileId,
      level: plan.level,
      drcBeforeCount: 0,
      drcAfterCount: 0,
      summary: summarizeResults(results, plan.skipped.length),
      results,
      skipped: plan.skipped,
    };
  }

  const baselineDrc = await adapter.runDrc();
  let committedViolations: DrcViolation[] = baselineDrc.violations ?? [];
  const drcBeforeCount = baselineDrc.totalCount ?? committedViolations.length;
  const results: FixActionResult[] = [];

  for (const action of plan.actions) {
    if (action.kind === "create_diff_pair") {
      try {
        const ok = await adapter.createDifferentialPair(
          action.name,
          action.positiveNet,
          action.negativeNet,
        );
        results.push({
          action,
          status: ok ? "applied" : "failed",
          detail: ok
            ? `已写入差分对 ${action.name} (${action.positiveNet}/${action.negativeNet})`
            : `写入差分对 ${action.name} 返回 false`,
        });
      } catch (err) {
        results.push({
          action,
          status: "failed",
          detail: `写入差分对异常: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      continue;
    }

    if (action.kind === "create_net_class") {
      try {
        const ok = await adapter.createNetClass(action.name, action.nets, action.color);
        results.push({
          action,
          status: ok ? "applied" : "failed",
          detail: ok
            ? `已创建电源网络类 ${action.name}，包含 [${action.nets.join(", ")}]`
            : `创建网络类 ${action.name} 返回 false`,
        });
      } catch (err) {
        results.push({
          action,
          status: "failed",
          detail: `创建网络类异常: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      continue;
    }

    if (action.kind === "widen_line") {
      try {
        const readBackWidth = await adapter.modifyLineWidth(
          action.primitiveId,
          action.targetWidthMil,
        );
        if (
          readBackWidth === null ||
          Math.abs(readBackWidth - action.targetWidthMil) > 1e-2
        ) {
          results.push({
            action,
            status: "failed",
            detail: `修改后回读线宽不匹配（期望 ${action.targetWidthMil}，实读 ${String(readBackWidth)}）`,
            readBack: { lineWidth: readBackWidth },
          });
          continue;
        }

        const afterDrc = await adapter.runDrc();
        const delta = diffDrcViolations(committedViolations, afterDrc.violations ?? []);
        if (!delta.safeToCommit) {
          const revertedWidth = await adapter.modifyLineWidth(
            action.primitiveId,
            action.beforeWidthMil,
          );
          const revertedExact =
            revertedWidth !== null && Math.abs(revertedWidth - action.beforeWidthMil) < 1e-2;
          results.push({
            action,
            status: "rolled_back",
            detail: `加粗至 ${action.targetWidthMil} mil 触发 ${delta.introduced.length} 条新增 DRC 违例，已自动回滚至 ${action.beforeWidthMil} mil`,
            readBack: { lineWidth: revertedWidth },
            introducedViolations: delta.introduced,
            revertedExact,
          });
        } else {
          committedViolations = afterDrc.violations ?? [];
          results.push({
            action,
            status: "applied",
            detail: `线宽已安全加粗 ${action.beforeWidthMil} → ${readBackWidth} mil（DRC 零新增违例）`,
            readBack: { lineWidth: readBackWidth },
          });
        }
      } catch (err) {
        results.push({
          action,
          status: "failed",
          detail: `修改导线异常: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      continue;
    }

    if (action.kind === "move_silkscreen") {
      try {
        const targetOpts: SilkscreenModifyPayload = {
          x: action.afterX,
          y: action.afterY,
          ...(action.afterLineWidth !== undefined ? { lineWidth: action.afterLineWidth } : {}),
          ...(action.afterFontSize !== undefined ? { fontSize: action.afterFontSize } : {}),
          ...(action.afterRotation !== undefined ? { rotation: action.afterRotation } : {}),
        };
        const readBack = await adapter.modifySilkscreen(action.primitiveId, targetOpts);
        const xMatch =
          readBack?.x !== undefined && Math.abs(readBack.x - action.afterX) < 1e-1;
        const yMatch =
          readBack?.y !== undefined && Math.abs(readBack.y - action.afterY) < 1e-1;

        if (!readBack || !xMatch || !yMatch) {
          results.push({
            action,
            status: "failed",
            detail: `修改丝印后回读坐标不匹配（期望 (${action.afterX}, ${action.afterY})）`,
            readBack: (readBack ?? undefined) as Record<string, unknown> | undefined,
          });
          continue;
        }

        const afterDrc = await adapter.runDrc();
        const delta = diffDrcViolations(committedViolations, afterDrc.violations ?? []);
        if (!delta.safeToCommit) {
          const revertOpts: SilkscreenModifyPayload = {
            x: action.beforeX,
            y: action.beforeY,
            ...(action.beforeLineWidth !== undefined ? { lineWidth: action.beforeLineWidth } : {}),
            ...(action.beforeFontSize !== undefined ? { fontSize: action.beforeFontSize } : {}),
            ...(action.beforeRotation !== undefined ? { rotation: action.beforeRotation } : {}),
          };
          const reverted = await adapter.modifySilkscreen(action.primitiveId, revertOpts);
          const revertedExact =
            reverted !== null &&
            reverted.x !== undefined &&
            reverted.y !== undefined &&
            Math.abs(reverted.x - action.beforeX) < 1e-1 &&
            Math.abs(reverted.y - action.beforeY) < 1e-1;

          results.push({
            action,
            status: "rolled_back",
            detail: `挪移丝印触发 ${delta.introduced.length} 条新增 DRC 违例，已自动回滚至 (${action.beforeX}, ${action.beforeY})`,
            readBack: (reverted ?? undefined) as Record<string, unknown> | undefined,
            introducedViolations: delta.introduced,
            revertedExact,
          });
        } else {
          committedViolations = afterDrc.violations ?? [];
          results.push({
            action,
            status: "applied",
            detail: `丝印 "${action.text}" 已挪移至 (${readBack.x}, ${readBack.y}) mil（${action.directionLabel}，DRC 零新增违例）`,
            readBack: readBack as Record<string, unknown>,
          });
        }
      } catch (err) {
        results.push({
          action,
          status: "failed",
          detail: `修改丝印异常: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      continue;
    }

    if (action.kind === "move_component") {
      if (!adapter.modifyComponent) {
        results.push({
          action,
          status: "failed",
          detail: `当前宿主未实现器件坐标写入接口 modifyComponent`,
        });
        continue;
      }
      try {
        const targetOpts: ComponentModifyPayload = {
          x: action.afterX,
          y: action.afterY,
          ...(action.afterRotation !== undefined ? { rotation: action.afterRotation } : {}),
        };
        const readBack = await adapter.modifyComponent(action.primitiveId, targetOpts);
        const xMatch =
          readBack?.x !== undefined && Math.abs(readBack.x - action.afterX) < 1e-1;
        const yMatch =
          readBack?.y !== undefined && Math.abs(readBack.y - action.afterY) < 1e-1;

        if (!readBack || !xMatch || !yMatch) {
          results.push({
            action,
            status: "failed",
            detail: `移动器件 ${action.designator} 后回读坐标不匹配（期望 (${action.afterX}, ${action.afterY})）`,
            readBack: (readBack ?? undefined) as Record<string, unknown> | undefined,
          });
          continue;
        }

        const afterDrc = await adapter.runDrc();
        const delta = diffDrcViolations(committedViolations, afterDrc.violations ?? []);
        if (!delta.safeToCommit) {
          const reverted = await adapter.modifyComponent(action.primitiveId, {
            x: action.beforeX,
            y: action.beforeY,
            ...(action.beforeRotation !== undefined ? { rotation: action.beforeRotation } : {}),
          });
          const revertedExact =
            reverted !== null &&
            reverted.x !== undefined &&
            reverted.y !== undefined &&
            Math.abs(reverted.x - action.beforeX) < 1e-1 &&
            Math.abs(reverted.y - action.beforeY) < 1e-1;

          results.push({
            action,
            status: "rolled_back",
            detail: `贴靠器件 ${action.designator} 触发 ${delta.introduced.length} 条新增 DRC 违例，已自动回滚至 (${action.beforeX}, ${action.beforeY})`,
            readBack: (reverted ?? undefined) as Record<string, unknown> | undefined,
            introducedViolations: delta.introduced,
            revertedExact,
          });
        } else {
          committedViolations = afterDrc.violations ?? [];
          results.push({
            action,
            status: "applied",
            detail: `器件 ${action.designator} 已自动贴靠至 ${action.targetAnchorLabel} 旁 (${readBack.x}, ${readBack.y}) mil（间距 ${action.distanceAfterMil} mil，DRC 零新增违例）`,
            readBack: readBack as unknown as Record<string, unknown>,
          });
        }
      } catch (err) {
        results.push({
          action,
          status: "failed",
          detail: `移动器件异常: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
  }

  return {
    executedAt: new Date().toISOString(),
    dryRun: false,
    profileId: plan.profileId,
    level: plan.level,
    drcBeforeCount,
    drcAfterCount: committedViolations.length,
    summary: summarizeResults(results, plan.skipped.length),
    results,
    skipped: plan.skipped,
  };
}
