import type {
  AuditReport,
  Finding,
  FixAction,
  FixActionResult,
  FixExecutionReport,
  FixTier,
  PowerCurrentSource,
  SchematicAuditReport,
  Severity,
} from "../types/pcb.js";

function formatCurrentSourceBadge(source?: PowerCurrentSource): string {
  return source === "override" ? "手动" : "默认";
}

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
    `- **检出汇总**：共 **${summary.totalFindings}** 项（🔴 严重 ${summary.bySeverity.error} · 🟡 警告 ${summary.bySeverity.warning} · 🔵 提示 ${summary.bySeverity.info}）｜ **健康评分：${summary.healthScore} / 100（等级 ${summary.healthGrade}）**${summary.waivedCount ? ` · 已忽略 ${summary.waivedCount} 项` : ""} ｜ 可写规则 ${summary.byTier.rule_writeback} · 可自动修 ${summary.byTier.safe_autofix} · 人工复核 ${summary.byTier.manual_review}`,
  );
  lines.push("");

  lines.push(`## 一、电源与地网络载流瓶颈核查`);
  lines.push("");
  if (report.powerMetrics.length === 0) {
    lines.push(`未识别到带走线的电源/地网络。`);
  } else {
    lines.push(
      `| 网络 | 类别 | 设定电流 | 外层要求线宽 | 内层要求线宽 | 实测最窄 | 瓶颈载流估算 | 过孔(数/载流) | 总长 (mil) | 隐患段数 |`,
    );
    lines.push(`| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`);
    for (const pm of report.powerMetrics) {
      const minW = pm.minObservedWidthMil !== null ? `${pm.minObservedWidthMil} mil` : "无走线(铺铜)";
      const safeI = pm.maxSafeCurrentA !== null ? `${pm.maxSafeCurrentA} A` : "-";
      const viaInfo =
        pm.viaCount && pm.viaCount > 0
          ? `${pm.viaCount}颗 / ${pm.totalViaCurrentA ?? "-"}A`
          : "-";
      const status = pm.undersizedCount > 0 ? `⚠️ ${pm.undersizedCount} 段` : "✅ 0";
      lines.push(
        `| \`${pm.net}\` | ${pm.category} | ${pm.expectedCurrentA} A (${formatCurrentSourceBadge(pm.currentSource)}) | ${pm.requiredWidthOuterMil} mil | ${pm.requiredWidthInnerMil} mil | ${minW} | ${safeI} | ${viaInfo} | ${pm.totalLengthMil} | ${status} |`,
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
      `| 差分对 | 正/负网络 | 已在 EDA 注册 | 规则非默认 | P 线长 (mil) | N 线长 (mil) | Skew (mil) | 观测线宽 (mil) | 实测间距 / 估算阻抗(Ω) |`,
    );
    lines.push(`| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`);
    for (const dp of report.diffPairMetrics) {
      const reg = dp.declaredInEda ? "✅" : "❌ 未注册";
      const rule = dp.hasRuleConfigured ? "✅" : "⚠️ default";
      const widths = dp.observedWidthsMil.length > 0 ? dp.observedWidthsMil.join(", ") : "-";
      const impText =
        dp.estimatedDiffImpedanceOhm !== undefined
          ? `${dp.observedSpacingMil ?? "-"} mil / ~${dp.estimatedDiffImpedanceOhm}Ω${dp.targetDiffImpedanceOhm ? ` (目标 ${dp.targetDiffImpedanceOhm}Ω)` : ""}`
          : dp.observedSpacingMil !== undefined
            ? `${dp.observedSpacingMil} mil / -`
            : "-";
      lines.push(
        `| \`${dp.name}\` | \`${dp.positiveNet}\` / \`${dp.negativeNet}\` | ${reg} | ${rule} | ${dp.lengthPMil} | ${dp.lengthNMil} | ${dp.skewMil}${dp.maxSkewMil ? ` / ≤${dp.maxSkewMil}` : ""} | ${widths} | ${impText} |`,
      );
    }
  }
  lines.push("");

  if (report.moduleClusters && report.moduleClusters.length > 0) {
    lines.push(`## 二（附）、电路功能模块聚类与芯片去耦分析`);
    lines.push("");
    for (const mc of report.moduleClusters) {
      lines.push(
        `- **${mc.name}（\`${mc.id}\`）**：器件 ${mc.designators.map((d) => `\`${d}\``).join(", ")} ｜ 质心 \`(${mc.centroid.x}, ${mc.centroid.y}) mil\` ｜ 跨度 \`${mc.spanMil} mil\``,
      );
    }
    if (report.decouplingInsights && report.decouplingInsights.length > 0) {
      lines.push("");
      for (const di of report.decouplingInsights) {
        const st =
          di.status === "optimal"
            ? `✅ 紧贴良好 (${di.distanceMil} mil)`
            : di.status === "far"
              ? `⚠️ 偏远 (${di.distanceMil} mil)`
              : `❌ 缺失电容`;
        lines.push(
          `- **去耦核查 \`${di.icDesignator}\` (\`${di.powerNet}\`)**：最近电容 \`${di.capDesignator ?? "无"}\` → ${st}`,
        );
      }
    }
    lines.push("");
  }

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
    case "move_component":
      return `预布局贴靠器件 \`${action.designator}\`（\`${action.primitiveId}\`，(${action.beforeX}, ${action.beforeY}) → (${action.afterX}, ${action.afterY}) mil，目标 ${action.targetAnchorLabel}）`;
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

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Format an `AuditReport` (and optional `FixExecutionReport`) as a self-contained,
 * printable HTML5 engineering report with zero external assets.
 */
export function formatAuditReportHtml(
  report: AuditReport,
  fixReport?: FixExecutionReport,
): string {
  const { summary, profile } = report;
  const gradeColor: Record<string, string> = {
    A: "#059669",
    B: "#0284c7",
    C: "#d97706",
    D: "#e11d48",
  };
  const gColor = gradeColor[summary.healthGrade] ?? "#475569";

  const powerRows =
    report.powerMetrics.length === 0
      ? `<tr><td colspan="9" class="muted">未识别到带走线的电源/地网络。</td></tr>`
      : report.powerMetrics
          .map((pm) => {
            const minW = pm.minObservedWidthMil !== null ? `${pm.minObservedWidthMil} mil` : "无走线(铺铜)";
            const safeI = pm.maxSafeCurrentA !== null ? `${pm.maxSafeCurrentA} A` : "-";
            const viaInfo =
              pm.viaCount && pm.viaCount > 0
                ? `${pm.viaCount}颗 / ${pm.totalViaCurrentA ?? "-"}A`
                : "-";
            const st = pm.undersizedCount > 0 ? `<span class="tag warn">⚠ ${pm.undersizedCount} 段</span>` : `<span class="tag ok">正常</span>`;
            return `<tr>
              <td><code>${escapeHtml(pm.net)}</code></td>
              <td>${escapeHtml(pm.category)}</td>
              <td title="${escapeHtml(pm.currentReason ?? "")}">${pm.expectedCurrentA} A (${escapeHtml(formatCurrentSourceBadge(pm.currentSource))})</td>
              <td>${pm.requiredWidthOuterMil} / ${pm.requiredWidthInnerMil}</td>
              <td>${escapeHtml(minW)}</td>
              <td>${escapeHtml(safeI)}</td>
              <td>${escapeHtml(viaInfo)}</td>
              <td>${pm.totalLengthMil}</td>
              <td>${st}</td>
            </tr>`;
          })
          .join("");

  const diffRows =
    report.diffPairMetrics.length === 0
      ? `<tr><td colspan="7" class="muted">未发现已注册或可自动配对的差分网络。</td></tr>`
      : report.diffPairMetrics
          .map((dp) => {
            const imp =
              dp.estimatedDiffImpedanceOhm !== undefined
                ? `${dp.observedSpacingMil ?? "-"} mil / ~${dp.estimatedDiffImpedanceOhm}Ω${dp.targetDiffImpedanceOhm ? ` (目标 ${dp.targetDiffImpedanceOhm}Ω)` : ""}`
                : "-";
            return `<tr>
              <td><code>${escapeHtml(dp.name)}</code></td>
              <td><code>${escapeHtml(dp.positiveNet)}</code> / <code>${escapeHtml(dp.negativeNet)}</code></td>
              <td>${dp.declaredInEda ? "已注册" : "未注册"}</td>
              <td>${dp.hasRuleConfigured ? "已配置" : "default"}</td>
              <td>${dp.lengthPMil} / ${dp.lengthNMil}</td>
              <td>${dp.skewMil}${dp.maxSkewMil ? ` / ≤${dp.maxSkewMil}` : ""}</td>
              <td>${escapeHtml(imp)}</td>
            </tr>`;
          })
          .join("");

  const tiers: FixTier[] = ["rule_writeback", "safe_autofix", "manual_review"];
  const findingsHtml =
    report.findings.length === 0
      ? `<p class="empty">✅ 未发现超出当前工艺与规则基线的风险项。</p>`
      : tiers
          .map((tier) => {
            const group = report.findings.filter((f) => f.tier === tier);
            if (group.length === 0) return "";
            const cards = group
              .map((f) => {
                const meta = [
                  `<span class="tag ${escapeHtml(f.severity)}">${escapeHtml(f.id)}</span>`,
                  f.net ? `<code>${escapeHtml(f.net)}</code>` : "",
                  f.primitiveId ? `<code>${escapeHtml(f.primitiveId)}</code>` : "",
                  f.position
                    ? `<span class="mono">(${f.position.x.toFixed(1)}, ${f.position.y.toFixed(1)}) mil</span>`
                    : "",
                ]
                  .filter(Boolean)
                  .join(" · ");
                return `<div class="finding ${escapeHtml(f.severity)}">
                  <div class="finding-meta">${meta}</div>
                  <div class="finding-msg">${escapeHtml(f.message)}</div>
                  <div class="finding-rec">建议：${escapeHtml(f.recommendation)}</div>
                </div>`;
              })
              .join("");
            return `<h3>${escapeHtml(TIER_HEADER[tier])}（${group.length} 项）</h3>${cards}`;
          })
          .join("");

  const fixSectionHtml = fixReport
    ? `<section>
        <h2>四、修复${fixReport.dryRun ? "预演" : "执行"}摘要</h2>
        <p class="meta">模式：${fixReport.dryRun ? "Dry-Run 预演（未修改画布）" : "事务实机执行（DRC 自动回滚）"} ｜ 计划 ${fixReport.summary.totalPlanned} 项 · 应用 ${fixReport.summary.applied} · 回滚 ${fixReport.summary.rolledBack} · 跳过 ${fixReport.summary.skipped}</p>
        <ul>${fixReport.results
          .map(
            (r) =>
              `<li><strong>[${escapeHtml(r.status)}] ${escapeHtml(r.action.id)}</strong>：${escapeHtml(describeFixAction(r.action))} — ${escapeHtml(r.detail)}</li>`,
          )
          .join("")}</ul>
      </section>`
    : "";

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>LC-Brain PCB 深度体检报告 - ${escapeHtml(report.projectName ?? report.documentUuid)}</title>
  <style>
    :root { --bg:#f8fafc; --card:#ffffff; --border:#e2e8f0; --text:#0f172a; --muted:#475569; }
    * { box-sizing: border-box; }
    body { margin:0; padding:24px; background:var(--bg); color:var(--text); font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; font-size:13px; line-height:1.55; }
    .container { max-width:1040px; margin:0 auto; background:var(--card); border:1px solid var(--border); border-radius:12px; padding:24px 28px; box-shadow:0 4px 16px rgba(15,23,42,0.06); }
    header { display:flex; justify-content:space-between; align-items:flex-start; gap:16px; border-bottom:2px solid var(--border); padding-bottom:14px; margin-bottom:18px; }
    h1 { margin:0 0 6px; font-size:20px; }
    h2 { margin:22px 0 10px; font-size:15px; border-left:4px solid #0284c7; padding-left:10px; }
    h3 { margin:14px 0 8px; font-size:13.5px; color:#1e293b; }
    .meta { color:var(--muted); font-size:12px; margin:2px 0; }
    .score-box { text-align:center; border:2px solid ${gColor}; border-radius:10px; padding:8px 16px; min-width:120px; }
    .score-num { font-size:28px; font-weight:800; color:${gColor}; line-height:1.1; font-family:Consolas,monospace; }
    .score-label { font-size:11.5px; color:var(--muted); }
    .kpis { display:grid; grid-template-columns:repeat(6,1fr); gap:10px; margin-bottom:16px; }
    .kpi { border:1px solid var(--border); border-radius:8px; padding:8px 10px; text-align:center; background:#f8fafc; }
    .kpi strong { display:block; font-size:18px; font-family:Consolas,monospace; }
    table { width:100%; border-collapse:collapse; font-size:12px; margin-bottom:12px; }
    th, td { border:1px solid var(--border); padding:7px 8px; text-align:left; }
    th { background:#f1f5f9; font-weight:600; }
    code, .mono { font-family:Consolas,"Cascadia Code",monospace; font-size:11.5px; }
    .finding { border:1px solid var(--border); border-left:4px solid #64748b; border-radius:6px; padding:9px 12px; margin-bottom:8px; break-inside:avoid; }
    .finding.error { border-left-color:#e11d48; background:#fff1f2; }
    .finding.warning { border-left-color:#d97706; background:#fffbeb; }
    .finding.info { border-left-color:#0284c7; background:#f0f9ff; }
    .finding-meta { font-size:11.5px; color:var(--muted); margin-bottom:3px; }
    .finding-rec { font-size:12px; color:#334155; margin-top:3px; }
    .tag { display:inline-block; padding:1px 6px; border-radius:4px; font-size:11px; font-weight:700; }
    .tag.error { background:#ffe4e6; color:#be123c; }
    .tag.warning, .tag.warn { background:#fef3c7; color:#b45309; }
    .tag.info { background:#e0f2fe; color:#0369a1; }
    .tag.ok { background:#d1fae5; color:#047857; }
    .disclaimer { margin-top:20px; padding:10px 12px; background:#f1f5f9; border-radius:6px; font-size:11.5px; color:var(--muted); }
    .muted { color:var(--muted); }
    @media print {
      body { background:#fff; padding:0; }
      .container { border:none; box-shadow:none; padding:8px; }
      .no-print { display:none; }
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div>
        <h1>LC-Brain PCB 深度体检报告</h1>
        <div class="meta">工程名称：<strong>${escapeHtml(report.projectName ?? "<未命名工程>")}</strong>（<code>${escapeHtml(report.documentUuid)}</code>）</div>
        <div class="meta">工艺档位：${escapeHtml(profile.name)}（<code>${escapeHtml(profile.id)}</code>） · 编辑器版本：${escapeHtml(report.editorVersion)} · 时间：${escapeHtml(report.generatedAt)}</div>
      </div>
      <div class="score-box">
        <div class="score-num">${summary.healthScore}</div>
        <div class="score-label">健康评分 · 等级 ${escapeHtml(summary.healthGrade)}</div>
      </div>
    </header>
    <div class="kpis">
      <div class="kpi"><strong>${summary.totalFindings}</strong>总隐患</div>
      <div class="kpi"><strong style="color:#e11d48">${summary.bySeverity.error}</strong>严重</div>
      <div class="kpi"><strong style="color:#d97706">${summary.bySeverity.warning}</strong>警告</div>
      <div class="kpi"><strong style="color:#0284c7">${summary.byTier.rule_writeback}</strong>可写规则</div>
      <div class="kpi"><strong style="color:#059669">${summary.byTier.safe_autofix}</strong>可自动修</div>
      <div class="kpi"><strong>${summary.byTier.manual_review}</strong>人工复核</div>
    </div>
    <section>
      <h2>一、电源与地网络载流瓶颈核查</h2>
      <table>
        <thead><tr><th>网络</th><th>类别</th><th>设定电流</th><th>外/内要求(mil)</th><th>最窄实测</th><th>瓶颈载流</th><th>过孔(数/载流)</th><th>总长(mil)</th><th>状态</th></tr></thead>
        <tbody>${powerRows}</tbody>
      </table>
    </section>
    <section>
      <h2>二、高速差分对长度、Skew 与解析阻抗参考</h2>
      <table>
        <thead><tr><th>差分对</th><th>正/负网络</th><th>注册</th><th>规则</th><th>P/N 线长(mil)</th><th>Skew(mil)</th><th>间距 / 估算阻抗</th></tr></thead>
        <tbody>${diffRows}</tbody>
      </table>
    </section>
    <section>
      <h2>三、分级隐患与整改建议清单</h2>
      ${findingsHtml}
    </section>
    ${fixSectionHtml}
    <div class="disclaimer">
      <strong>工程免责声明</strong>：载流线宽与过孔载流按 IPC-2221 公式计算，差分阻抗按 Hammerstad-Jensen / IPC-2141 解析公式估算，仅作工程参考，不替代全波电磁场仿真或热仿真。投板生产前请结合嘉立创下单审核页面人工最终确认。
    </div>
  </div>
</body>
</html>`;
}

/**
 * Format a `SchematicAuditReport` as a clean Chinese Markdown circuit-semantic audit report.
 */
export function formatSchematicReportMarkdown(report: SchematicAuditReport): string {
  const lines: string[] = [];
  const { summary } = report;

  lines.push(`# LC-Brain 原理图电路防呆深度审查报告`);
  lines.push("");
  lines.push(`- **工程名称**：${report.projectName ?? "<未命名工程>"}（\`${report.documentUuid}\`）`);
  lines.push(`- **编辑器版本**：${report.editorVersion}`);
  lines.push(`- **审查时间**：${report.generatedAt}`);
  lines.push(
    `- **电路规模**：器件 ${summary.componentCount} 颗 ｜ 网络 ${summary.netCount} 个 ｜ **健康评分：${summary.healthScore} / 100（等级 ${summary.healthGrade}）**`,
  );
  lines.push(
    `- **检出汇总**：共 **${summary.totalFindings}** 项（🔴 严重 ${summary.bySeverity.error} · 🟡 警告 ${summary.bySeverity.warning} · 🔵 提示 ${summary.bySeverity.info}）`,
  );
  lines.push("");
  lines.push(`## 电路语义防呆清单`);
  lines.push("");
  if (report.findings.length === 0) {
    lines.push(`✅ 未发现原理图常见电路语义防呆隐患（I2C 上拉 / Type-C CC / 串口交叉 / 晶振负载 / LDO 稳压电容 / 悬空笔误网络均正常）。`);
  } else {
    for (const f of report.findings) {
      lines.push(formatFindingLine(f));
    }
  }
  lines.push("");
  lines.push(`---`);
  lines.push(
    `> **说明**：原理图语义审查覆盖高频硬件防呆项（CC1/CC2 独立下拉、UART TX↔RX 交叉、LDO 环路电容、I2C 上拉、晶振起振电容、单端悬空网络标签），助你在转 PCB 前提前拦截低级硬件 Bug。`,
  );
  return lines.join("\n");
}
