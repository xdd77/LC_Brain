import case1Json from "../../examples/case1-power-silkscreen/board.snapshot.json";
import case2Json from "../../examples/case2-usb-hub-diffpair/board.snapshot.json";
import case3Json from "../../examples/case3-dense-conflict-rollback/board.snapshot.json";
import { runBoardAudit } from "../../src/core/audit-engine.js";
import { buildFixPlan } from "../../src/core/fixers/fix-planner.js";
import { executeFixPlanTransactional } from "../../src/core/fixers/transaction-executor.js";
import { listProcessProfiles } from "../../src/core/knowledge/default-db.js";
import {
  formatAuditReportHtml,
  formatAuditReportMarkdown,
  formatFixReportMarkdown,
} from "../../src/core/report-formatter.js";
import {
  calcMicrostripDiffImpedance,
  recommendDiffWidthForTargetOhm,
} from "../../src/rules/impedance.js";
import { calcMinTraceWidthMil, type TraceLayerPosition } from "../../src/rules/ipc2221.js";
import type {
  AuditReport,
  BoardSnapshot,
  FixAction,
  FixActionResult,
  FixExecutionReport,
  FixLevel,
  FixPlan,
} from "../../src/types/pcb.js";
import {
  confirmInEda,
  createEdaMutationAdapter,
  type EdaHostApi,
  extractLiveBoardSnapshotInEda,
  focusPrimitivesInEda,
  resolveEdaGlobal,
  undoAppliedBatchInEda,
} from "./eda-runtime.js";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function parsePowerInput(raw: string): Record<string, number> | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const overrides: Record<string, number> = {};
  for (const part of trimmed.split(",")) {
    const item = part.trim();
    if (!item) continue;
    const eq = item.lastIndexOf("=");
    if (eq <= 0 || eq === item.length - 1) {
      throw new Error(`电流覆盖格式错误 "${item}"，请使用 +5V=2.0,VBAT=3.0`);
    }
    const net = item.slice(0, eq).trim();
    const amps = Number(item.slice(eq + 1).trim());
    if (!Number.isFinite(amps) || amps <= 0) {
      throw new Error(`网络 "${net}" 的电流必须为正数`);
    }
    overrides[net] = amps;
  }
  return overrides;
}

function describeAction(a: FixAction): string {
  switch (a.kind) {
    case "create_diff_pair":
      return `注册差分对 ${a.name}（${a.positiveNet} / ${a.negativeNet}）`;
    case "create_net_class":
      return `创建电源网络类 ${a.name}（${a.nets.join(", ")}）`;
    case "widen_line":
      return `加粗导线 ${a.primitiveId}（${a.net}：${a.beforeWidthMil} → ${a.targetWidthMil} mil）`;
    case "move_silkscreen":
      return `挪移丝印 "${a.text}"（${a.primitiveId} → ${a.directionLabel}，间距 ${a.clearanceAfterMil} mil）`;
  }
}

function getHost(): EdaHostApi | null {
  return resolveEdaGlobal();
}

let currentSnapshot: BoardSnapshot | null = null;
let currentAudit: AuditReport | null = null;
let currentPlan: FixPlan | null = null;
let lastFixReport: FixExecutionReport | null = null;
let lastAppliedBatch: FixActionResult[] = [];
let currentFilter = "all";
let currentFixLevel: FixLevel = "safe";
let isDemoData = false;
const selectedActionIds = new Set<string>();
const waivedFindingIds = new Set<string>();

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

function setStatus(text: string, kind: "normal" | "ok" | "err" = "normal"): void {
  const bar = byId("statusBar");
  bar.classList.remove("ok", "err");
  if (kind !== "normal") bar.classList.add(kind);
  byId("statusText").textContent = text;
}

function refreshConnectionBadge(): void {
  const connPill = byId("connPill");
  const liveHost = getHost();
  if (liveHost) {
    connPill.textContent = "🟢 已连接嘉立创 EDA";
    connPill.classList.remove("offline");
    connPill.classList.add("live");
  } else {
    connPill.textContent = "🧪 离线预览模式";
    connPill.classList.remove("live");
    connPill.classList.add("offline");
  }
}

function initHeader(): void {
  refreshConnectionBadge();
  if (typeof window !== "undefined") {
    window.addEventListener("load", refreshConnectionBadge);
    setTimeout(refreshConnectionBadge, 300);
  }

  const select = byId<HTMLSelectElement>("profileSelect");
  select.innerHTML = "";
  for (const p of listProcessProfiles()) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.name;
    select.appendChild(opt);
  }
}

function updateKpis(): void {
  const scoreCard = byId("kpiScoreCard");
  scoreCard.classList.remove("grade-a", "grade-b", "grade-c", "grade-d");
  if (!currentAudit || !currentPlan) {
    byId("kpiScore").textContent = "-";
    byId("kpiTotal").textContent = "-";
    byId("kpiErr").textContent = "-";
    byId("kpiWarn").textContent = "-";
    byId("kpiFix").textContent = "-";
    byId("kpiSkip").textContent = "-";
    return;
  }
  const { healthScore, healthGrade } = currentAudit.summary;
  byId("kpiScore").textContent = `${healthScore} · ${healthGrade}`;
  scoreCard.classList.add(`grade-${healthGrade.toLowerCase()}`);
  byId("kpiTotal").textContent = String(currentAudit.summary.totalFindings);
  byId("kpiErr").textContent = String(currentAudit.summary.bySeverity.error);
  byId("kpiWarn").textContent = String(currentAudit.summary.bySeverity.warning);
  byId("kpiFix").textContent = String(currentPlan.actions.length);
  byId("kpiSkip").textContent = String(currentPlan.skipped.length);
}

function renderFindings(): void {
  const wrap = byId("findingsList");
  const clearBtn = byId("btnClearWaivers");
  if (waivedFindingIds.size > 0) {
    clearBtn.classList.remove("hidden");
    clearBtn.textContent = `恢复已忽略 (${waivedFindingIds.size})`;
  } else {
    clearBtn.classList.add("hidden");
  }
  if (!currentAudit) {
    wrap.innerHTML = `<div class="empty">尚未运行体检。</div>`;
    return;
  }
  const items = currentAudit.findings.filter((f) => {
    if (currentFilter === "all") return true;
    return f.severity === currentFilter || f.tier === currentFilter;
  });
  if (items.length === 0) {
    wrap.innerHTML = `<div class="empty">当前筛选条件下无隐患。</div>`;
    return;
  }
  const tierMap: Record<string, string> = {
    rule_writeback: "一档·写规则",
    safe_autofix: "二档·可自动修",
    manual_review: "三档·人工复核",
  };
  wrap.innerHTML = items
    .map((f) => {
      const posText = f.position
        ? `(${f.position.x.toFixed(1)}, ${f.position.y.toFixed(1)}) mil`
        : "";
      const focusBtn = f.primitiveId
        ? `<button class="sm" data-focus-ids="${escapeHtml(f.primitiveId)}">🎯 定位高亮</button>`
        : "";
      const waiveBtn = `<button class="sm" data-waive-id="${escapeHtml(f.id)}">忽略</button>`;
      return `
        <div class="card">
          <div class="card-head">
            <div class="card-meta">
              <span class="badge ${escapeHtml(f.severity)}">${escapeHtml(f.id)}</span>
              <span class="badge tier">${escapeHtml(tierMap[f.tier] ?? f.tier)}</span>
              ${f.net ? `<span>${escapeHtml(f.net)}</span>` : ""}
              ${posText ? `<span>${escapeHtml(posText)}</span>` : ""}
            </div>
            <div class="btn-group">${focusBtn}${waiveBtn}</div>
          </div>
          <div class="card-msg">${escapeHtml(f.message)}</div>
          <div class="card-rec">建议：${escapeHtml(f.recommendation)}</div>
        </div>
      `;
    })
    .join("");
}

function renderFixTab(): void {
  const planWrap = byId("fixPlanList");
  const skipWrap = byId("skippedList");
  const applyBtn = byId<HTMLButtonElement>("btnApplyFix");
  const undoBtn = byId<HTMLButtonElement>("btnUndoFix");

  undoBtn.disabled = !getHost() || lastAppliedBatch.length === 0;

  if (!currentPlan) {
    planWrap.innerHTML = `<div class="empty">运行体检后自动生成分级修复计划。</div>`;
    skipWrap.innerHTML = `<div class="empty">暂无被拦截跳过的图元。</div>`;
    applyBtn.disabled = true;
    return;
  }

  if (currentPlan.actions.length === 0) {
    planWrap.innerHTML = `<div class="empty">当前无需自动修复或规则写回动作。</div>`;
    applyBtn.disabled = true;
  } else {
    planWrap.innerHTML = currentPlan.actions
      .map((a) => {
        const checked = selectedActionIds.has(a.id) ? "checked" : "";
        const primId =
          a.kind === "widen_line" || a.kind === "move_silkscreen" ? a.primitiveId : "";
        const focusBtn = primId
          ? `<button class="sm" data-focus-ids="${escapeHtml(primId)}">🎯 定位</button>`
          : "";
        return `
          <div class="card">
            <div class="card-head">
              <label class="action-item">
                <input type="checkbox" data-action-id="${escapeHtml(a.id)}" ${checked} />
                <span>
                  <span class="badge tier">${escapeHtml(a.id)}</span>
                  <strong>${escapeHtml(describeAction(a))}</strong>
                </span>
              </label>
              ${focusBtn}
            </div>
            <div class="card-rec">${escapeHtml(a.reason)}</div>
          </div>
        `;
      })
      .join("");
    applyBtn.disabled = selectedActionIds.size === 0;
  }

  if (currentPlan.skipped.length === 0) {
    skipWrap.innerHTML = `<div class="empty">无被 2D 几何预检拦截或锁定的图元。</div>`;
  } else {
    skipWrap.innerHTML = currentPlan.skipped
      .map((s) => {
        const dualIds = s.limitingObstacleId
          ? `${s.primitiveId},${s.limitingObstacleId}`
          : s.primitiveId;
        const btnText = s.limitingObstacleId ? "🎯 高亮冲突双方" : "🎯 定位";
        return `
          <div class="card">
            <div class="card-head">
              <div class="card-meta">
                <span class="badge warning">已拦截保护</span>
                <span>${escapeHtml(s.primitiveId)}</span>
                ${s.limitingObstacleId ? `<span>⇄ ${escapeHtml(s.limitingObstacleId)}</span>` : ""}
              </div>
              <button class="sm" data-focus-ids="${escapeHtml(dualIds)}">${btnText}</button>
            </div>
            <div class="card-msg">${escapeHtml(s.reason)}</div>
          </div>
        `;
      })
      .join("");
  }
}

function renderMetricsTab(): void {
  const pWrap = byId("powerTableWrap");
  const dWrap = byId("diffTableWrap");
  if (!currentAudit) {
    pWrap.innerHTML = `<div class="empty">暂无电源网络分析数据。</div>`;
    dWrap.innerHTML = `<div class="empty">暂无差分网络分析数据。</div>`;
    return;
  }

  if (currentAudit.powerMetrics.length === 0) {
    pWrap.innerHTML = `<div class="empty">未识别到带走线的电源/地网络。</div>`;
  } else {
    const srcLabel = (s?: string) =>
      s === "override" ? "手动" : s === "inferred" ? "拓扑推算" : "默认";
    const rows = currentAudit.powerMetrics
      .map(
        (m) => `
        <tr>
          <td>${escapeHtml(m.net)}</td>
          <td title="${escapeHtml(m.currentReason ?? "")}">${m.expectedCurrentA}A <span class="badge tier">${srcLabel(m.currentSource)}</span></td>
          <td>${m.requiredWidthOuterMil} / ${m.requiredWidthInnerMil}</td>
          <td>${m.minObservedWidthMil ?? "-"}</td>
          <td>${m.maxSafeCurrentA !== null ? `${m.maxSafeCurrentA}A` : "-"}</td>
          <td>${m.viaCount ? `${m.viaCount}颗/${m.totalViaCurrentA ?? "-"}A` : "-"}</td>
          <td>${m.undersizedCount > 0 ? `⚠️ ${m.undersizedCount}段` : "✅"}</td>
        </tr>`,
      )
      .join("");
    pWrap.innerHTML = `
      <table>
        <thead><tr><th>网络</th><th>电流</th><th>外/内要求(mil)</th><th>最窄</th><th>瓶颈载流</th><th>过孔(数/载流)</th><th>状态</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    `;
  }

  if (currentAudit.diffPairMetrics.length === 0) {
    dWrap.innerHTML = `<div class="empty">未发现已注册或可自动配对的差分网络。</div>`;
  } else {
    const rows = currentAudit.diffPairMetrics
      .map((dp) => {
        const impText =
          dp.estimatedDiffImpedanceOhm !== undefined
            ? `${dp.observedSpacingMil ?? "-"} / ~${dp.estimatedDiffImpedanceOhm}Ω`
            : dp.observedSpacingMil !== undefined
              ? `${dp.observedSpacingMil} / -`
              : "-";
        return `
        <tr>
          <td>${escapeHtml(dp.name)}</td>
          <td>${escapeHtml(dp.positiveNet)}/${escapeHtml(dp.negativeNet)}</td>
          <td>${dp.declaredInEda ? "✅" : "❌"}</td>
          <td>${dp.hasRuleConfigured ? "✅" : "default"}</td>
          <td>${dp.lengthPMil}/${dp.lengthNMil}</td>
          <td>${dp.skewMil}${dp.maxSkewMil ? ` / ≤${dp.maxSkewMil}` : ""}</td>
          <td>${escapeHtml(impText)}</td>
        </tr>`;
      })
      .join("");
    dWrap.innerHTML = `
      <table>
        <thead><tr><th>差分对</th><th>P/N 网络</th><th>注册</th><th>规则</th><th>线长(mil)</th><th>Skew</th><th>间距/阻抗</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    `;
  }
}

function renderReport(): void {
  const pre = byId("mdPreview");
  const copyBtn = byId<HTMLButtonElement>("btnCopyMd");
  const dlBtn = byId<HTMLButtonElement>("btnDownloadMd");
  const htmlBtn = byId<HTMLButtonElement>("btnDownloadHtml");
  if (!currentAudit) {
    pre.textContent = "运行体检后将在此生成完整可归档报告。";
    copyBtn.disabled = true;
    dlBtn.disabled = true;
    htmlBtn.disabled = true;
    return;
  }
  const md = lastFixReport
    ? `${formatAuditReportMarkdown(currentAudit)}\n\n${formatFixReportMarkdown(lastFixReport)}`
    : formatAuditReportMarkdown(currentAudit);
  pre.textContent = md;
  copyBtn.disabled = false;
  dlBtn.disabled = false;
  htmlBtn.disabled = false;
}

function renderAll(): void {
  updateKpis();
  renderFindings();
  renderFixTab();
  renderMetricsTab();
  renderReport();
}

function applySnapshotAnalysis(
  snapshot: BoardSnapshot,
  demoMode: boolean,
  resetWaivers = false,
): void {
  if (resetWaivers) {
    waivedFindingIds.clear();
  }
  isDemoData = demoMode;
  currentSnapshot = snapshot;
  const profileId = byId<HTMLSelectElement>("profileSelect").value;
  const powerOverrides = parsePowerInput(byId<HTMLInputElement>("powerInput").value);
  currentAudit = runBoardAudit(snapshot, {
    profileId,
    powerOverrides,
    ignoreFindingIds: waivedFindingIds.size > 0 ? Array.from(waivedFindingIds) : undefined,
  });
  currentPlan = buildFixPlan(snapshot, currentAudit, { level: currentFixLevel });
  selectedActionIds.clear();
  for (const a of currentPlan.actions) {
    selectedActionIds.add(a.id);
  }
  lastFixReport = null;
  byId("execLog").classList.add("hidden");
  byId("boardMeta").textContent = `${snapshot.projectName ?? snapshot.documentUuid} · ${snapshot.lines.length} 线 / ${snapshot.pads.length} 焊盘`;
  renderAll();
  setStatus(
    `${demoMode ? "[演示/离线] " : ""}体检完成：评分 ${currentAudit.summary.healthScore}/100 (${currentAudit.summary.healthGrade}) · 共 ${currentAudit.summary.totalFindings} 项隐患，修复计划 ${currentPlan.actions.length} 项，几何拦截 ${currentPlan.skipped.length} 项。`,
    currentAudit.summary.bySeverity.error > 0 ? "normal" : "ok",
  );
}

async function runLiveAudit(): Promise<void> {
  const host = getHost();
  if (!host) {
    setStatus("当前为离线预览环境，请点击上方“演示快照”按钮体验，或导入到嘉立创 EDA 中运行。", "err");
    return;
  }
  try {
    setStatus("正在读取当前 PCB 拓扑与 DRC 状态...");
    const snapshot = await extractLiveBoardSnapshotInEda(host, { includeDrc: true });
    applySnapshotAnalysis(snapshot, false);
  } catch (err) {
    setStatus(err instanceof Error ? err.message : String(err), "err");
  }
}

async function handleApplySelectedFixes(): Promise<void> {
  if (!currentPlan) return;
  const pickedActions = currentPlan.actions.filter((a) => selectedActionIds.has(a.id));
  if (pickedActions.length === 0) return;
  const subPlan: FixPlan = { ...currentPlan, actions: pickedActions };

  const logBox = byId("execLog");
  logBox.classList.remove("hidden");

  const host = getHost();
  if (!host || isDemoData) {
    const dryReport = await executeFixPlanTransactional(
      subPlan,
      {
        async runDrc() {
          throw new Error("dry-run");
        },
        async createDifferentialPair() {
          return false;
        },
        async createNetClass() {
          return false;
        },
        async modifyLineWidth() {
          return null;
        },
        async modifySilkscreen() {
          return null;
        },
      },
      { dryRun: true },
    );
    lastFixReport = dryReport;
    logBox.textContent = `🧪 [Dry-Run 预演] 已验证 ${dryReport.summary.totalPlanned} 项计划动作（演示快照或离线环境不修改画布）。`;
    renderReport();
    setStatus("已完成预演计划校验（在实机 PCB 上点击将触发真实事务写入与 DRC 回滚护栏）。", "ok");
    return;
  }

  const confirmed = await confirmInEda(
    host,
    `即将在当前 PCB 上执行 ${pickedActions.length} 项安全修复（每条图形修改都会经过 DRC 增量复核，引入任何新错误将自动回滚，且不会自动保存工程）。是否继续？`,
    "LC-Brain 安全修板确认",
    "开始执行",
    "取消",
  );
  if (!confirmed) {
    setStatus("已取消执行修复。");
    return;
  }

  try {
    setStatus("正在执行事务式修复并逐项复核 DRC...");
    const adapter = createEdaMutationAdapter(host);
    const report = await executeFixPlanTransactional(subPlan, adapter, { dryRun: false });
    lastFixReport = report;
    lastAppliedBatch = report.results.filter((r) => r.status === "applied");
    logBox.textContent = `执行完成：应用 ${report.summary.applied} 项 · 自动回滚 ${report.summary.rolledBack} 项 · 失败 ${report.summary.failed} 项 · DRC ${report.drcBeforeCount} → ${report.drcAfterCount}`;
    renderFixTab();
    renderReport();
    setStatus("事务修复完成，可随时点击“一键撤销上次修复”还原图形改动。", "ok");
  } catch (err) {
    setStatus(`修复执行失败：${err instanceof Error ? err.message : String(err)}`, "err");
  }
}

async function handleUndoLastBatch(): Promise<void> {
  const host = getHost();
  if (!host || lastAppliedBatch.length === 0) return;
  try {
    setStatus("正在批量撤销上次图形修改并回读校验...");
    const undoRes = await undoAppliedBatchInEda(host, lastAppliedBatch);
    byId("execLog").classList.remove("hidden");
    byId("execLog").textContent = `批量撤销完成：成功还原 ${undoRes.revertedCount} 项，失败 ${undoRes.failedCount} 项。\n${undoRes.details.join("；")}`;
    lastAppliedBatch = [];
    renderFixTab();
    setStatus(`已撤销 ${undoRes.revertedCount} 项图形修改。`, undoRes.failedCount > 0 ? "err" : "ok");
  } catch (err) {
    setStatus(`撤销失败：${err instanceof Error ? err.message : String(err)}`, "err");
  }
}

function updateCalc(): void {
  const out = byId("calcOutput");
  try {
    const currentA = Number(byId<HTMLInputElement>("calcCurrent").value);
    const copperOz = Number(byId<HTMLInputElement>("calcCopper").value);
    const tempRiseC = Number(byId<HTMLInputElement>("calcTemp").value);
    const layer = byId<HTMLSelectElement>("calcLayer").value as TraceLayerPosition;
    const res = calcMinTraceWidthMil({ currentA, copperOz, tempRiseC, layer });
    out.textContent = `最小安全线宽：${res.minWidthMil.toFixed(2)} mil（${res.minWidthMm.toFixed(4)} mm）｜ 铜截面积：${res.areaMil2.toFixed(2)} mil² ｜ 铜厚：${res.copperThicknessMil.toFixed(3)} mil`;
  } catch (err) {
    out.textContent = `输入有误：${err instanceof Error ? err.message : String(err)}`;
  }
}

function updateImpedanceCalc(): void {
  const out = byId("impOutput");
  try {
    const traceWidthMil = Number(byId<HTMLInputElement>("impW").value);
    const spacingMil = Number(byId<HTMLInputElement>("impS").value);
    const dielectricHeightMil = Number(byId<HTMLInputElement>("impH").value);
    const dielectricEr = Number(byId<HTMLInputElement>("impEr").value);
    const targetRaw = byId<HTMLInputElement>("impTarget").value.trim();
    const res = calcMicrostripDiffImpedance({
      traceWidthMil,
      spacingMil,
      dielectricHeightMil,
      dielectricEr,
      copperOz: 1.0,
    });
    let text = `单端 Z0 ≈ ${res.singleEndedOhm.toFixed(1)}Ω ｜ 差分 Zdiff ≈ ${res.differentialOhm.toFixed(1)}Ω ｜ 有效介电常数 Er_eff ≈ ${res.effectiveEr.toFixed(2)}`;
    if (targetRaw) {
      const targetDiffOhm = Number(targetRaw);
      if (Number.isFinite(targetDiffOhm) && targetDiffOhm > 0) {
        const rec = recommendDiffWidthForTargetOhm({
          targetDiffOhm,
          spacingMil,
          dielectricHeightMil,
          dielectricEr,
          copperOz: 1.0,
        });
        text += ` ｜ 目标 ${targetDiffOhm}Ω 推荐线宽 ≈ ${rec.recommendedWidthMil} mil（≈${rec.achievedDiffOhm.toFixed(1)}Ω）`;
      }
    }
    out.textContent = `${text}（解析公式参考估算，非全波 EM 仿真）`;
  } catch (err) {
    out.textContent = `输入有误：${err instanceof Error ? err.message : String(err)}`;
  }
}

function bindEvents(): void {
  byId("btnAudit").addEventListener("click", () => void runLiveAudit());
  byId("btnDemo1").addEventListener("click", () => {
    try {
      applySnapshotAnalysis(case1Json as unknown as BoardSnapshot, true, true);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), "err");
    }
  });
  byId("btnDemo2").addEventListener("click", () => {
    try {
      byId<HTMLSelectElement>("profileSelect").value = "jlc-4layer-std-1oz";
      applySnapshotAnalysis(case2Json as unknown as BoardSnapshot, true, true);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), "err");
    }
  });
  byId("btnDemo3").addEventListener("click", () => {
    try {
      applySnapshotAnalysis(case3Json as unknown as BoardSnapshot, true, true);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), "err");
    }
  });
  byId("btnImportSnapshot").addEventListener("click", () => {
    byId<HTMLInputElement>("fileSnapshotInput").click();
  });
  byId<HTMLInputElement>("fileSnapshotInput").addEventListener("change", async (ev) => {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as BoardSnapshot;
      if (!parsed || !Array.isArray(parsed.lines) || !Array.isArray(parsed.pads)) {
        throw new Error("无效的 BoardSnapshot JSON（缺少 lines 或 pads 数组）。");
      }
      applySnapshotAnalysis(parsed, true, true);
    } catch (err) {
      setStatus(`导入快照失败：${err instanceof Error ? err.message : String(err)}`, "err");
    } finally {
      input.value = "";
    }
  });
  byId("btnApplyFix").addEventListener("click", () => void handleApplySelectedFixes());
  byId("btnUndoFix").addEventListener("click", () => void handleUndoLastBatch());

  byId<HTMLSelectElement>("fixLevelSelect").addEventListener("change", (ev) => {
    currentFixLevel = (ev.target as HTMLSelectElement).value as FixLevel;
    if (currentSnapshot && currentAudit) {
      currentPlan = buildFixPlan(currentSnapshot, currentAudit, { level: currentFixLevel });
      selectedActionIds.clear();
      for (const a of currentPlan.actions) selectedActionIds.add(a.id);
      updateKpis();
      renderFixTab();
    }
  });
  byId("btnSelectAllFixes").addEventListener("click", () => {
    if (!currentPlan) return;
    for (const a of currentPlan.actions) selectedActionIds.add(a.id);
    renderFixTab();
  });
  byId("btnSelectNoneFixes").addEventListener("click", () => {
    selectedActionIds.clear();
    renderFixTab();
  });

  byId("btnClearWaivers").addEventListener("click", () => {
    waivedFindingIds.clear();
    if (currentSnapshot) {
      applySnapshotAnalysis(currentSnapshot, isDemoData, false);
    }
  });

  byId("profileSelect").addEventListener("change", () => {
    if (currentSnapshot) {
      try {
        applySnapshotAnalysis(currentSnapshot, isDemoData);
      } catch (err) {
        setStatus(err instanceof Error ? err.message : String(err), "err");
      }
    }
  });

  document.querySelectorAll<HTMLButtonElement>(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      ["findings", "fix", "metrics", "tools"].forEach((t) => {
        byId(`tab-${t}`).classList.toggle("hidden", t !== target);
      });
    });
  });

  byId("filterRow").addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-filter]");
    if (!btn || !btn.dataset.filter) return;
    currentFilter = btn.dataset.filter;
    document.querySelectorAll("#filterRow .chip").forEach((c) => c.classList.remove("active"));
    btn.classList.add("active");
    renderFindings();
  });

  document.addEventListener("click", (ev) => {
    const waiveBtn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-waive-id]");
    if (waiveBtn?.dataset.waiveId) {
      waivedFindingIds.add(waiveBtn.dataset.waiveId);
      if (currentSnapshot) {
        applySnapshotAnalysis(currentSnapshot, isDemoData, false);
      }
      return;
    }
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-focus-ids]");
    if (!btn || !btn.dataset.focusIds) return;
    const ids = btn.dataset.focusIds.split(",");
    const host = getHost();
    if (!host || isDemoData) {
      setStatus(`[离线预览] 将在嘉立创 EDA 画布高亮选中：${ids.join(" ⇄ ")}`, "ok");
      return;
    }
    void focusPrimitivesInEda(host, ids).then((r) => {
      setStatus(r.message, r.ok ? "ok" : "err");
    });
  });

  byId("fixPlanList").addEventListener("change", (ev) => {
    const cb = ev.target as HTMLInputElement;
    if (!cb.dataset.actionId) return;
    if (cb.checked) selectedActionIds.add(cb.dataset.actionId);
    else selectedActionIds.delete(cb.dataset.actionId);
    byId<HTMLButtonElement>("btnApplyFix").disabled = selectedActionIds.size === 0;
  });

  ["calcCurrent", "calcCopper", "calcTemp", "calcLayer"].forEach((id) => {
    byId(id).addEventListener("input", updateCalc);
    byId(id).addEventListener("change", updateCalc);
  });

  ["impW", "impS", "impH", "impEr", "impTarget"].forEach((id) => {
    byId(id).addEventListener("input", updateImpedanceCalc);
    byId(id).addEventListener("change", updateImpedanceCalc);
  });

  byId("btnPresetJlc4L").addEventListener("click", () => {
    byId<HTMLInputElement>("impW").value = "10";
    byId<HTMLInputElement>("impS").value = "6";
    byId<HTMLInputElement>("impH").value = "8.28";
    byId<HTMLInputElement>("impEr").value = "4.4";
    byId<HTMLInputElement>("impTarget").value = "90";
    updateImpedanceCalc();
  });

  byId("btnCopyMd").addEventListener("click", async () => {
    const text = byId("mdPreview").textContent ?? "";
    try {
      await navigator.clipboard.writeText(text);
      setStatus("报告 Markdown 已复制到剪贴板。", "ok");
    } catch {
      setStatus("复制失败，请手动选中报告文本复制。", "err");
    }
  });

  byId("btnDownloadMd").addEventListener("click", () => {
    const text = byId("mdPreview").textContent ?? "";
    const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "lc-brain-audit-report.md";
    a.click();
    URL.revokeObjectURL(url);
  });

  byId("btnDownloadHtml").addEventListener("click", () => {
    if (!currentAudit) return;
    const html = formatAuditReportHtml(currentAudit, lastFixReport ?? undefined);
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "lc-brain-audit-report.html";
    a.click();
    URL.revokeObjectURL(url);
    setStatus("已导出可打印 HTML5 报告 lc-brain-audit-report.html。", "ok");
  });
}

initHeader();
bindEvents();
updateCalc();
updateImpedanceCalc();
