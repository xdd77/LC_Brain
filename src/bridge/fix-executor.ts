import type { FixExecutionReport, FixPlan } from "../types/pcb.js";
import { invokeScriptInLiveSession } from "./cli-runner.js";

export interface LiveFixOptions {
  sessionId?: string;
  timeoutMs?: number;
}

/**
 * Generate a single self-contained JS async body that applies a `FixPlan`
 * transactionally inside JLCEDA Pro with DRC delta verification and automatic rollback.
 * Never calls `save()`.
 */
export function buildExecuteFixScript(plan: FixPlan): string {
  const serializedPlan = JSON.stringify(plan);
  return `const plan = ${serializedPlan};

const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
if (!doc || doc.documentType !== 3) {
  return {
    __lcBrainError: "NOT_PCB_DOCUMENT",
    documentType: doc ? doc.documentType : null,
  };
}

function violationSignature(v) {
  const x = Number.isFinite(v?.position?.x) ? v.position.x.toFixed(2) : "0.00";
  const y = Number.isFinite(v?.position?.y) ? v.position.y.toFixed(2) : "0.00";
  const layers = Array.isArray(v?.layerIds) ? [...v.layerIds].sort((a, b) => a - b).join(",") : "";
  return [
    v?.errorType ?? "",
    v?.ruleName ?? "",
    v?.obj1 ?? "",
    v?.obj2 ?? "",
    layers,
    x + "," + y,
  ].join("|");
}

function diffDrcViolations(before, after) {
  const beforeMap = new Map();
  for (const v of before || []) {
    const sig = violationSignature(v);
    const list = beforeMap.get(sig);
    if (list) list.push(v);
    else beforeMap.set(sig, [v]);
  }
  const introduced = [];
  for (const v of after || []) {
    const sig = violationSignature(v);
    const rem = beforeMap.get(sig);
    if (rem && rem.length > 0) {
      rem.pop();
    } else {
      introduced.push(v);
    }
  }
  return { introduced, safeToCommit: introduced.length === 0 };
}

async function safeCheckDrc() {
  try {
    const res = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
    return res || { state: "passed", totalCount: 0, failedItems: 0, violations: [] };
  } catch (err) {
    throw new Error("DRC checkDetailed failed: " + String(err));
  }
}

const baseline = await safeCheckDrc();
let committedViolations = baseline.violations || [];
const drcBeforeCount = baseline.totalCount ?? committedViolations.length;
const results = [];

for (const action of plan.actions || []) {
  if (action.kind === "create_diff_pair") {
    try {
      const ok = await eda.pcb_Drc.createDifferentialPair(
        action.name,
        action.positiveNet,
        action.negativeNet,
      );
      results.push({
        action,
        status: ok ? "applied" : "failed",
        detail: ok
          ? "已写入差分对 " + action.name + " (" + action.positiveNet + "/" + action.negativeNet + ")"
          : "写入差分对 " + action.name + " 返回 false",
      });
    } catch (err) {
      results.push({
        action,
        status: "failed",
        detail: "写入差分对异常: " + String(err),
      });
    }
    continue;
  }

  if (action.kind === "create_net_class") {
    try {
      const ok = await eda.pcb_Drc.createNetClass(action.name, action.nets, action.color);
      results.push({
        action,
        status: ok ? "applied" : "failed",
        detail: ok
          ? "已创建电源网络类 " + action.name + "，包含 [" + action.nets.join(", ") + "]"
          : "创建网络类 " + action.name + " 返回 false",
      });
    } catch (err) {
      results.push({
        action,
        status: "failed",
        detail: "创建网络类异常: " + String(err),
      });
    }
    continue;
  }

  if (action.kind === "widen_line") {
    try {
      await eda.pcb_PrimitiveLine.modify(action.primitiveId, { lineWidth: action.targetWidthMil });
      const refreshed = await eda.pcb_PrimitiveLine.get(action.primitiveId);
      const readWidth = refreshed ? refreshed.getState_LineWidth() : null;
      if (readWidth === null || Math.abs(readWidth - action.targetWidthMil) > 1e-2) {
        results.push({
          action,
          status: "failed",
          detail: "修改后回读线宽不匹配（期望 " + action.targetWidthMil + "，实读 " + String(readWidth) + "）",
          readBack: { lineWidth: readWidth },
        });
        continue;
      }

      const afterDrc = await safeCheckDrc();
      const delta = diffDrcViolations(committedViolations, afterDrc.violations || []);
      if (!delta.safeToCommit) {
        await eda.pcb_PrimitiveLine.modify(action.primitiveId, { lineWidth: action.beforeWidthMil });
        const revObj = await eda.pcb_PrimitiveLine.get(action.primitiveId);
        const revWidth = revObj ? revObj.getState_LineWidth() : null;
        const revertedExact = revWidth !== null && Math.abs(revWidth - action.beforeWidthMil) <= 1e-2;
        results.push({
          action,
          status: "rolled_back",
          detail: "加粗至 " + action.targetWidthMil + " mil 触发 " + delta.introduced.length + " 条新增 DRC 违例，已自动回滚至 " + action.beforeWidthMil + " mil",
          readBack: { lineWidth: revWidth },
          introducedViolations: delta.introduced,
          revertedExact,
        });
      } else {
        committedViolations = afterDrc.violations || [];
        results.push({
          action,
          status: "applied",
          detail: "线宽已安全加粗 " + action.beforeWidthMil + " → " + readWidth + " mil（DRC 零新增违例）",
          readBack: { lineWidth: readWidth },
        });
      }
    } catch (err) {
      results.push({
        action,
        status: "failed",
        detail: "修改导线异常: " + String(err),
      });
    }
    continue;
  }

  if (action.kind === "move_silkscreen") {
    try {
      const targetOpts = { x: action.afterX, y: action.afterY };
      if (action.afterLineWidth !== undefined) targetOpts.lineWidth = action.afterLineWidth;
      if (action.afterFontSize !== undefined) targetOpts.fontSize = action.afterFontSize;
      if (action.afterRotation !== undefined) targetOpts.rotation = action.afterRotation;

      await eda.pcb_PrimitiveString.modify(action.primitiveId, targetOpts);
      const refreshed = await eda.pcb_PrimitiveString.get(action.primitiveId);
      const rx = refreshed ? refreshed.getState_X() : undefined;
      const ry = refreshed ? refreshed.getState_Y() : undefined;
      if (rx === undefined || ry === undefined || Math.abs(rx - action.afterX) > 1e-1 || Math.abs(ry - action.afterY) > 1e-1) {
        results.push({
          action,
          status: "failed",
          detail: "修改丝印后回读坐标不匹配（期望 (" + action.afterX + ", " + action.afterY + ")）",
          readBack: { x: rx, y: ry },
        });
        continue;
      }

      const afterDrc = await safeCheckDrc();
      const delta = diffDrcViolations(committedViolations, afterDrc.violations || []);
      if (!delta.safeToCommit) {
        const revertOpts = { x: action.beforeX, y: action.beforeY };
        if (action.beforeLineWidth !== undefined) revertOpts.lineWidth = action.beforeLineWidth;
        if (action.beforeFontSize !== undefined) revertOpts.fontSize = action.beforeFontSize;
        if (action.beforeRotation !== undefined) revertOpts.rotation = action.beforeRotation;

        await eda.pcb_PrimitiveString.modify(action.primitiveId, revertOpts);
        const revObj = await eda.pcb_PrimitiveString.get(action.primitiveId);
        const vx = revObj ? revObj.getState_X() : undefined;
        const vy = revObj ? revObj.getState_Y() : undefined;
        const revertedExact =
          vx !== undefined &&
          vy !== undefined &&
          Math.abs(vx - action.beforeX) <= 1e-1 &&
          Math.abs(vy - action.beforeY) <= 1e-1;

        results.push({
          action,
          status: "rolled_back",
          detail: "挪移丝印触发 " + delta.introduced.length + " 条新增 DRC 违例，已自动回滚至 (" + action.beforeX + ", " + action.beforeY + ")",
          readBack: { x: vx, y: vy },
          introducedViolations: delta.introduced,
          revertedExact,
        });
      } else {
        committedViolations = afterDrc.violations || [];
        results.push({
          action,
          status: "applied",
          detail: "丝印已安全挪移至 (" + rx + ", " + ry + ") mil（" + action.directionLabel + "，DRC 零新增违例）",
          readBack: { x: rx, y: ry },
        });
      }
    } catch (err) {
      results.push({
        action,
        status: "failed",
        detail: "修改丝印异常: " + String(err),
      });
    }
    continue;
  }

  if (action.kind === "move_component") {
    try {
      if (!eda.pcb_PrimitiveComponent || typeof eda.pcb_PrimitiveComponent.modify !== "function") {
        results.push({
          action,
          status: "failed",
          detail: "当前客户端未提供 pcb_PrimitiveComponent.modify 接口",
        });
        continue;
      }
      const targetOpts = { x: action.afterX, y: action.afterY };
      if (action.afterRotation !== undefined) targetOpts.rotation = action.afterRotation;

      await eda.pcb_PrimitiveComponent.modify(action.primitiveId, targetOpts);
      const refreshed = eda.pcb_PrimitiveComponent.get
        ? await eda.pcb_PrimitiveComponent.get(action.primitiveId)
        : null;
      const rx = refreshed ? refreshed.getState_X() : undefined;
      const ry = refreshed ? refreshed.getState_Y() : undefined;
      if (rx === undefined || ry === undefined || Math.abs(rx - action.afterX) > 1e-1 || Math.abs(ry - action.afterY) > 1e-1) {
        results.push({
          action,
          status: "failed",
          detail: "贴靠器件后回读坐标不匹配（期望 (" + action.afterX + ", " + action.afterY + ")）",
          readBack: { x: rx, y: ry },
        });
        continue;
      }

      const afterDrc = await safeCheckDrc();
      const delta = diffDrcViolations(committedViolations, afterDrc.violations || []);
      if (!delta.safeToCommit) {
        const revertOpts = { x: action.beforeX, y: action.beforeY };
        if (action.beforeRotation !== undefined) revertOpts.rotation = action.beforeRotation;
        await eda.pcb_PrimitiveComponent.modify(action.primitiveId, revertOpts);
        const revObj = eda.pcb_PrimitiveComponent.get
          ? await eda.pcb_PrimitiveComponent.get(action.primitiveId)
          : null;
        const vx = revObj ? revObj.getState_X() : undefined;
        const vy = revObj ? revObj.getState_Y() : undefined;
        const revertedExact =
          vx !== undefined &&
          vy !== undefined &&
          Math.abs(vx - action.beforeX) <= 1e-1 &&
          Math.abs(vy - action.beforeY) <= 1e-1;

        results.push({
          action,
          status: "rolled_back",
          detail: "贴靠器件 " + action.designator + " 触发 " + delta.introduced.length + " 条新增 DRC 违例，已自动回滚至 (" + action.beforeX + ", " + action.beforeY + ")",
          readBack: { x: vx, y: vy },
          introducedViolations: delta.introduced,
          revertedExact,
        });
      } else {
        committedViolations = afterDrc.violations || [];
        results.push({
          action,
          status: "applied",
          detail: "器件 " + action.designator + " 已安全贴靠至 (" + rx + ", " + ry + ") mil（DRC 零新增违例）",
          readBack: { x: rx, y: ry },
        });
      }
    } catch (err) {
      results.push({
        action,
        status: "failed",
        detail: "移动器件异常: " + String(err),
      });
    }
  }
}

let applied = 0;
let rolledBack = 0;
let failed = 0;
for (const r of results) {
  if (r.status === "applied") applied += 1;
  else if (r.status === "rolled_back") rolledBack += 1;
  else if (r.status === "failed") failed += 1;
}

return {
  executedAt: new Date().toISOString(),
  dryRun: false,
  profileId: plan.profileId,
  level: plan.level,
  drcBeforeCount,
  drcAfterCount: committedViolations.length,
  summary: {
    totalPlanned: results.length,
    applied,
    rolledBack,
    failed,
    dryRun: 0,
    skipped: (plan.skipped || []).length,
  },
  results,
  skipped: plan.skipped || [],
};
`;
}

/**
 * Execute a `FixPlan` live inside the active JLCEDA Pro PCB window in a single `invoke`.
 * Never calls `save()`.
 */
export async function executeFixPlanLive(
  plan: FixPlan,
  options: LiveFixOptions = {},
): Promise<FixExecutionReport> {
  return invokeScriptInLiveSession<FixExecutionReport>(
    buildExecuteFixScript(plan),
    {
      sessionId: options.sessionId,
      timeoutMs: options.timeoutMs ?? 120_000,
    },
  );
}
