import type { AuditReport, Finding, FixTier, Severity } from "../types/pcb.js";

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
