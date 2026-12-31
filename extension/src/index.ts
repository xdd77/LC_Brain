import { runSchematicAudit } from "../../src/core/analyzers/schematic-audit.js";
import { runBoardAudit } from "../../src/core/audit-engine.js";
import {
  detectActiveDocumentKindInEda,
  extractLiveBoardSnapshotInEda,
  extractLiveSchematicSnapshotInEda,
  resolveEdaGlobal,
} from "./eda-runtime.js";

const EXTENSION_VERSION = "0.8.0";
const WORKBENCH_IFRAME_ID = "lc-brain-workbench";

export function activate(): void {
  // Lazy activation — workbench opens on demand from header menu.
}

export async function openWorkbench(): Promise<void> {
  const host = resolveEdaGlobal();
  if (!host) return;
  if (!host.sys_IFrame?.openIFrame) {
    host.sys_Dialog?.showInformationMessage(
      "无法打开 LC-Brain 工作台面板：当前客户端版本未提供 sys_IFrame 接口。",
      "LC-Brain",
      "确定",
    );
    return;
  }

  const options = {
    title: `LC-Brain 智能规则体检与事务修板 v${EXTENSION_VERSION}`,
    minimizeButton: true,
    maximizeButton: true,
    grayscaleMask: false,
  };

  try {
    let opened = await host.sys_IFrame.openIFrame(
      "/iframe/index.html",
      660,
      820,
      WORKBENCH_IFRAME_ID,
      options,
    );
    if (!opened) {
      await host.sys_IFrame.closeIFrame?.(WORKBENCH_IFRAME_ID);
      opened = await host.sys_IFrame.openIFrame(
        "/iframe/index.html",
        660,
        820,
        WORKBENCH_IFRAME_ID,
        options,
      );
    }
    if (!opened) {
      host.sys_Message?.showToastMessage(
        "LC-Brain 工作台窗口未能打开，请检查扩展是否已启用或尝试重启编辑器。",
        "warn",
        6,
      );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    host.sys_Message?.showToastMessage(`LC-Brain 打开工作台失败：${message}`, "error", 8);
    host.sys_Dialog?.showInformationMessage(
      `打开 LC-Brain 工作台时发生异常：\n${message}`,
      "LC-Brain 错误提示",
      "确定",
    );
  }
}

export async function quickAudit(): Promise<void> {
  const host = resolveEdaGlobal();
  if (!host) return;

  try {
    const kind = await detectActiveDocumentKindInEda(host);
    if (kind === "sch") {
      const schSnap = await extractLiveSchematicSnapshotInEda(host);
      const schReport = runSchematicAudit(schSnap);
      const { totalFindings, bySeverity, healthScore } = schReport.summary;
      const msg = `LC-Brain 原理图防呆完成：评分 ${healthScore} · 共 ${totalFindings} 项（严重 ${bySeverity.error} / 警告 ${bySeverity.warning}）`;
      host.sys_Message?.showToastMessage(
        msg,
        bySeverity.error > 0 ? "warn" : "success",
        6,
      );
      await openWorkbench();
      return;
    }

    const snapshot = await extractLiveBoardSnapshotInEda(host, { includeDrc: true });
    const report = runBoardAudit(snapshot, { profileId: "jlc-2layer-free-1oz" });
    const { totalFindings, bySeverity, byTier } = report.summary;
    const msg = `LC-Brain 快速体检完成：共 ${totalFindings} 项（严重 ${bySeverity.error} / 警告 ${bySeverity.warning} · 可安全修复 ${byTier.safe_autofix}）`;
    host.sys_Message?.showToastMessage(
      msg,
      bySeverity.error > 0 ? "warn" : "success",
      6,
    );
    await openWorkbench();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    host.sys_Message?.showToastMessage(`LC-Brain 体检提示：${message}`, "error", 6);
  }
}

export function about(): void {
  const host = resolveEdaGlobal();
  host?.sys_Dialog?.showInformationMessage(
    [
      `LC-Brain v${EXTENSION_VERSION}`,
      "面向嘉立创 EDA 专业版的 Rule-as-Code 规则推导与事务式安全修板插件。",
      "",
      "核心特性：",
      "• 深度分析：电源/过孔载流瓶颈、Stub/锐角拓扑、差分长度/Skew/解析阻抗、板边间距/丝印碰撞与 DRC 聚合",
      "• 2D 几何避障预检 + 双对象冲突高亮定位（同时选中瓶颈线与限制障碍物）",
      "• 三档安全修板 + DRC 增量签名自动回滚 + 一键批量撤销（绝不自动保存工程）",
      "",
      "开源地址：https://github.com/xdd77/LC_Brain",
    ].join("\n"),
    "关于 LC-Brain",
    "确定",
  );
}
