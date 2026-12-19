import type {
  AuditReport,
  Finding,
  FixAction,
  FixActionResult,
  FixExecutionReport,
  FixTier,
  Severity,
} from "../types/pcb.js";

const SEVERITY_LABEL: Record<Severity, string> = {
  error: "🔴 严重",
  warning: "🟡 警告",
  info: "🔵 提示",
};

const TIER_HEADER: Record<FixTier, string> = {
  rule_writeback: "一档：建议自动写回设计规则（无图形改动，零破坏）",
  safe_autofix: "二档：可安全原地微调候选（需几何避障 + DRC 事务回滚护栏）",
  manual_review: "三档：建议人工精确复核（高风险或拓扑/等长调整）",
};

function formatFindingLine(f: Finding): string {
  const parts: string[] = [`- **${SEVERITY_LABEL[f.severity]} \`[${f.id}]\`**`];
  if (f.net) parts.push(`网络 \`${f.net}\``);
  if (f.primitiveId) parts.push(`图元 \`${f.primitiveId}\``);
  if (f.position) {
    parts.push(`坐标 \`(${f.position.x.toFixed(1)}, ${f.position.y.toFixed(1)}) mil\``);
  }
  return `${parts.join(" · ")}：${f.message}\n  - **建议**：${f.recommendation}`;
}

/**
 * Format an `AuditReport` as a clean Chinese Markdown engineering audit report.
 */
export function formatAuditReportMarkdown(report: AuditReport): string {
  const lines: string[] = [];
  const { summary, profile } = report;

  lines.push(`# LC-Brain PCB 深度体检报告`);
  lines.push("");
  lines.push(`- **工程名称**：${report.projectName ?? "<未命名工程>"}（\`${report.documentUuid}\`）`);
  lines.push(`- **编辑器版本**：${report.editorVersion}`);
  lines.push(`- **所选工艺档位**：${profile.name}（\`${profile.id}\`）`);
  lines.push(`- **体检时间**：${report.generatedAt}`);
  lines.push(
    `- **图元统计**：直线 ${summary.counts.lines} ｜ 圆弧 ${summary.counts.arcs} ｜ 过孔 ${summary.counts.vias} ｜ 焊盘 ${summary.counts.pads} ｜ 丝印 ${summary.counts.strings} ｜ 官方 DRC 违例 ${summary.counts.drcViolations}`,
  );
  lines.push(
    `- **检出汇总**：共 **${summary.totalFindings}** 项（🔴 严重 ${summary.bySeverity.error} · 🟡 警告 ${summary.bySeverity.warning} · 🔵 提示 ${summary.bySeverity.info}）｜ 可写规则 ${summary.byTier.rule_writeback} · 可自动修 ${summary.byTier.safe_autofix} · 人工复核 ${summary.byTier.manual_review}`,
  );
  lines.push("");

  lines.push(`## 一、电源与地网络载流瓶颈核查`);
  lines.push("");
  if (report.powerMetrics.length === 0) {
    lines.push(`未识别到带走线的电源/地网络。`);
  } else {
    lines.push(
      `| 网络 | 类别 | 设定电流 | 外层要求线宽 | 内层要求线宽 | 实测最窄 | 瓶颈载流估算 | 总长 (mil) | 隐患段数 |`,
    );
    lines.push(`| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`);
    for (const pm of report.powerMetrics) {
      const minW = pm.minObservedWidthMil !== null ? `${pm.minObservedWidthMil} mil` : "无走线(铺铜)";
      const safeI = pm.maxSafeCurrentA !== null ? `${pm.maxSafeCurrentA} A` : "-";
      const status = pm.undersizedCount > 0 ? `⚠️ ${pm.undersizedCount} 段` : "✅ 0";
      lines.push(
        `| \`${pm.net}\` | ${pm.category} | ${pm.expectedCurrentA} A | ${pm.requiredWidthOuterMil} mil | ${pm.requiredWidthInnerMil} mil | ${minW} | ${safeI} | ${pm.totalLengthMil} | ${status} |`,
      );
    }
  }
  lines.push("");

  lines.push(`## 二、高速差分对长度、Skew 与规则状态`);
  lines.push("");
  if (report.diffPairMetrics.length === 0) {
    lines.push(`未发现已注册或可自动配对的差分网络。`);
  } else {
    lines.push(
      `| 差分对 | 正/负网络 | 已在 EDA 注册 | 规则非默认 | P 线长 (mil) | N 线长 (mil) | Skew (mil) | 观测线宽 (mil) |`,
    );
    lines.push(`| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |`);
    for (const dp of report.diffPairMetrics) {
      const reg = dp.declaredInEda ? "✅" : "❌ 未注册";
      const rule = dp.hasRuleConfigured ? "✅" : "⚠️ default";
      const widths = dp.observedWidthsMil.length > 0 ? dp.observedWidthsMil.join(", ") : "-";
      lines.push(
        `| \`${dp.name}\` | \`${dp.positiveNet}\` / \`${dp.negativeNet}\` | ${reg} | ${rule} | ${dp.lengthPMil} | ${dp.lengthNMil} | ${dp.skewMil}${dp.maxSkewMil ? ` / ≤${dp.maxSkewMil}` : ""} | ${widths} |`,
      );
    }
  }
  lines.push("");

  lines.push(`## 三、分级隐患与整改建议清单`);
  lines.push("");
  if (report.findings.length === 0) {
    lines.push(`✅ 未发现超出当前工艺与规则基线的风险项。`);
  } else {
    const tiers: FixTier[] = ["rule_writeback", "safe_autofix", "manual_review"];
    for (const tier of tiers) {
      const group = report.findings.filter((f) => f.tier === tier);
      if (group.length === 0) continue;
      lines.push(`### ${TIER_HEADER[tier]}（${group.length} 项）`);
      lines.push("");
      for (const f of group) {
        lines.push(formatFindingLine(f));
      }
      lines.push("");
    }
  }

  lines.push(`---`);
  lines.push(
    `> **工程免责声明**：本报告中的载流线宽按 IPC-2221 公式计算，高速差分约束为基于公开协议与层叠参数的参考提示，不替代全波电磁场仿真或热仿真。投板生产前请结合嘉立创下单审核页面进行人工最终确认。`,
  );

  return lines.join("\n");
}

function describeFixAction(action: FixAction): string {
  switch (action.kind) {
    case "create_diff_pair":
      return `注册差分对 \`${action.name}\`（\`${action.positiveNet}\` / \`${action.negativeNet}\`）`;
    case "create_net_class":
      return `创建电源网络类 \`${action.name}\`（包含 ${action.nets.map((n) => `\`${n}\``).join(", ")}）`;
    case "widen_line":
      return `加粗导线 \`${action.primitiveId}\`（网络 \`${action.net}\`，${action.beforeWidthMil} → ${action.targetWidthMil} mil）`;
    case "move_silkscreen":
      return `调整丝印 "${action.text}"（\`${action.primitiveId}\`，(${action.beforeX}, ${action.beforeY}) → (${action.afterX}, ${action.afterY}) mil，${action.directionLabel}）`;
  }
}

const STATUS_BADGE: Record<FixActionResult["status"], string> = {
  dry_run: "🧪 预演 (Dry-Run)",
  applied: "✅ 已应用",
  rolled_back: "↩️ 已自动回滚",
  failed: "❌ 失败",
};

/**
 * Format a `FixExecutionReport` (dry-run preview or live transactional apply) as Chinese Markdown.
 */
export function formatFixReportMarkdown(report: FixExecutionReport): string {
  const lines: string[] = [];
  const { summary } = report;
  const modeLabel = report.dryRun ? "预演模式（未改动画布，加 --apply 实机执行）" : "事务实机执行（带 DRC 签名比对自动回滚）";

  lines.push(`# LC-Brain 修复${report.dryRun ? "预演" : "执行"}报告`);
  lines.push("");
  lines.push(`- **运行模式**：${modeLabel}`);
  lines.push(`- **工艺档位**：\`${report.profileId}\` ｜ **修复级别**：\`${report.level}\``);
  lines.push(`- **执行时间**：${report.executedAt}`);
  if (!report.dryRun) {
    lines.push(`- **DRC 违例变化**：执行前 ${report.drcBeforeCount} → 执行后 ${report.drcAfterCount}`);
  }
  lines.push(
    `- **动作汇总**：计划 ${summary.totalPlanned} 项（已应用 ${summary.applied} · 自动回滚 ${summary.rolledBack} · 失败 ${summary.failed} · 预演 ${summary.dryRun}）｜ 几何/锁定拦截跳过 ${summary.skipped} 项`,
  );
  lines.push("");

  lines.push(`## 一、计划与执行明细`);
  lines.push("");
  if (report.results.length === 0) {
    lines.push(`当前无需执行的自动修复或规则写回动作。`);
  } else {
    for (const r of report.results) {
      lines.push(
        `- **${STATUS_BADGE[r.status]} \`[${r.action.id}]\`** ${describeFixAction(r.action)}`,
      );
      lines.push(`  - **依据**：${r.action.reason}`);
      lines.push(`  - **状态说明**：${r.detail}`);
      if (r.introducedViolations && r.introducedViolations.length > 0) {
        lines.push(
          `  - **触发回滚的违例**：${r.introducedViolations.map((v) => `${v.errorType}@(${v.position.x},${v.position.y})`).join("；")}（精确还原：${r.revertedExact ? "是" : "请人工核查"}）`,
        );
      }
    }
  }
  lines.push("");

  lines.push(`## 二、几何避障拦截 / 锁定跳过清单（保护现有拓扑）`);
  lines.push("");
  if (report.skipped.length === 0) {
    lines.push(`无被拦截跳过的图元。`);
  } else {
    for (const item of report.skipped) {
      const obs = item.limitingObstacleId
        ? ` · 限制障碍物 \`${item.limitingObstacleId}\` (${item.limitingObstacleType ?? "unknown"})`
        : "";
      lines.push(
        `- **🛡️ 跳过 \`${item.primitiveId}\`**（${item.kind}${item.net ? ` · 网络 \`${item.net}\`` : ""}${obs}）：${item.reason}`,
      );
    }
  }
  lines.push("");

  lines.push(`---`);
  lines.push(
    `> **安全提示**：LC-Brain 默认不会自动保存（save）工程。实机应用修复后请先在嘉立创 EDA 中目视确认，确认无误再手动保存或 Ctrl+Z 撤销。`,
  );

  return lines.join("\n");
}
