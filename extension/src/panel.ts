import case1Json from "../../examples/case1-power-silkscreen/board.snapshot.json";
import case2Json from "../../examples/case2-usb-hub-diffpair/board.snapshot.json";
import case3Json from "../../examples/case3-dense-conflict-rollback/board.snapshot.json";
import case4Json from "../../examples/case4-mcu-layout-brain/board.snapshot.json";
import case5Json from "../../examples/case5-schematic-circuit-audit/schematic.snapshot.json";
import { runSchematicAudit } from "../../src/core/analyzers/schematic-audit.js";
import { runBoardAudit } from "../../src/core/audit-engine.js";
import { buildFixPlan } from "../../src/core/fixers/fix-planner.js";
import { executeFixPlanTransactional } from "../../src/core/fixers/transaction-executor.js";
import { listProcessProfiles } from "../../src/core/knowledge/default-db.js";
import {
  formatAuditReportHtml,
  formatAuditReportMarkdown,
  formatFixReportMarkdown,
  formatSchematicReportMarkdown,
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
  SchematicAuditReport,
  SchematicSnapshot,
} from "../../src/types/pcb.js";
import {
  confirmInEda,
  createEdaMutationAdapter,
  detectActiveDocumentKindInEda,
  type EdaHostApi,
  extractLiveBoardSnapshotInEda,
  extractLiveSchematicSnapshotInEda,
  focusPrimitivesInEda,
  focusSchematicPrimitivesInEda,
  resolveEdaGlobal,
  undoAppliedBatchInEda,
} from "./eda-runtime.js";
import {
  applyFixActionsToSnapshot,
  type MinimapLayerVisibility,
  renderPcbMinimapSvg,
  renderSchematicMapSvg,
} from "./pcb-minimap.js";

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
      return `挪移丝印 "${a.text}"（${a.primitiveId} → ${a.directionLabel}，净空 ${a.clearanceAfterMil} mil）`;
    case "move_component":
      return `预布局贴靠 ${a.designator} → ${a.targetAnchorLabel}（新间距 ${a.distanceAfterMil} mil）`;
  }
}

function getHost(): EdaHostApi | null {
  return resolveEdaGlobal();
}

let currentDocMode: "pcb" | "sch" = "pcb";
let currentSnapshot: BoardSnapshot | null = null;
let currentAudit: AuditReport | null = null;
let currentPlan: FixPlan | null = null;
let currentSchSnapshot: SchematicSnapshot | null = null;
let currentSchAudit: SchematicAuditReport | null = null;
let lastFixReport: FixExecutionReport | null = null;
let lastAppliedBatch: FixActionResult[] = [];
let sandboxUndoSnapshot: BoardSnapshot | null = null;
let currentFilter = "all";
let searchQuery = "";
let currentFixLevel: FixLevel = "safe";
let isDemoData = false;
let displayedScore = 0;
let scoreAnimFrame = 0;
const selectedActionIds = new Set<string>();
const waivedFindingIds = new Set<string>();
const highlightedPrimIds = new Set<string>();
const repairedPrimIds = new Set<string>();
const layerVisibility: Required<MinimapLayerVisibility> = {
  top: true,
  bottom: true,
  pads: true,
  silk: true,
  clusters: true,
};
let radarScale = 1;
let radarPanX = 0;
let radarPanY = 0;
let radarDragging = false;
let radarDragStartX = 0;
let radarDragStartY = 0;
let lastScoreDelta: number | null = null;

function byId<T extends Element = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as unknown as T;
}

function showToast(message: string, kind: "normal" | "ok" | "err" = "normal"): void {
  const stack = byId("toastStack");
  const item = document.createElement("div");
  item.className = `toast ${kind === "normal" ? "" : kind}`;
  item.textContent = message;
  stack.appendChild(item);
  setTimeout(() => {
    item.style.opacity = "0";
    item.style.transform = "translateY(6px)";
    item.style.transition = "all 0.22s ease";
    setTimeout(() => item.remove(), 240);
  }, 2600);
}

function setStatus(
  text: string,
  kind: "normal" | "ok" | "err" | "scanning" = "normal",
): void {
  const bar = byId("statusBar");
  bar.classList.remove("ok", "err", "scanning");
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
    connPill.textContent = "🧪 离线沙盒模式";
    connPill.classList.remove("live");
    connPill.classList.add("offline");
  }
}

function updateTabIndicator(): void {
  const activeBtn = document.querySelector<HTMLButtonElement>(".tab-btn.active");
  const indicator = byId("tabIndicator");
  if (!activeBtn) return;
  indicator.style.width = `${activeBtn.offsetWidth}px`;
  indicator.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
}

function switchTab(target: string): void {
  document.querySelectorAll<HTMLButtonElement>(".tab-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === target);
  });
  ["findings", "fix", "metrics", "tools"].forEach((t) => {
    byId(`tab-${t}`).classList.toggle("hidden", t !== target);
  });
  updateTabIndicator();
}

function animateScoreRing(targetScore: number, grade: string): void {
  const ringBar = byId<SVGCircleElement>("scoreRingBar");
  const numEl = byId("kpiScoreNum");
  const gradeEl = byId("kpiScore");
  const circumference = 2 * Math.PI * 18; // ~113.1
  const clamped = Math.max(0, Math.min(100, targetScore));
  const offset = circumference * (1 - clamped / 100);

  const colorMap: Record<string, string> = {
    A: "#10b981",
    B: "#38bdf8",
    C: "#f59e0b",
    D: "#f43f5e",
  };
  ringBar.style.stroke = colorMap[grade] ?? "#38bdf8";
  ringBar.style.strokeDasharray = `${circumference.toFixed(2)}`;
  ringBar.style.strokeDashoffset = `${offset.toFixed(2)}`;
  gradeEl.textContent = `${clamped} · 等级 ${grade}`;

  if (scoreAnimFrame) cancelAnimationFrame(scoreAnimFrame);
  const startVal = displayedScore;
  const startTime = performance.now();
  const duration = 560;

  const step = (now: number): void => {
    const t = Math.min(1, (now - startTime) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    const cur = Math.round(startVal + (clamped - startVal) * eased);
    displayedScore = cur;
    numEl.textContent = String(cur);
    if (t < 1) {
      scoreAnimFrame = requestAnimationFrame(step);
    }
  };
  scoreAnimFrame = requestAnimationFrame(step);
}

function initHeader(): void {
  refreshConnectionBadge();
  if (typeof window !== "undefined") {
    window.addEventListener("load", () => {
      refreshConnectionBadge();
      updateTabIndicator();
    });
    window.addEventListener("resize", updateTabIndicator);
    setTimeout(() => {
      refreshConnectionBadge();
      updateTabIndicator();
    }, 260);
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

function updateRadarTransform(): void {
  const el = byId("minimapTransform");
  el.style.transform = `translate(${radarPanX.toFixed(1)}px, ${radarPanY.toFixed(1)}px) scale(${radarScale.toFixed(2)})`;
}

function resetRadarView(): void {
  radarScale = 1;
  radarPanX = 0;
  radarPanY = 0;
  updateRadarTransform();
}

function updateSevBar(bySeverity: { error: number; warning: number; info: number } | null): void {
  const eEl = byId("sevSegErr");
  const wEl = byId("sevSegWarn");
  const iEl = byId("sevSegInfo");
  const oEl = byId("sevSegOk");
  if (!bySeverity) {
    eEl.style.width = "0%";
    wEl.style.width = "0%";
    iEl.style.width = "0%";
    oEl.style.width = "0%";
    return;
  }
  const total = bySeverity.error + bySeverity.warning + bySeverity.info;
  if (total === 0) {
    eEl.style.width = "0%";
    wEl.style.width = "0%";
    iEl.style.width = "0%";
    oEl.style.width = "100%";
    return;
  }
  eEl.style.width = `${((bySeverity.error / total) * 100).toFixed(1)}%`;
  wEl.style.width = `${((bySeverity.warning / total) * 100).toFixed(1)}%`;
  iEl.style.width = `${((bySeverity.info / total) * 100).toFixed(1)}%`;
  oEl.style.width = "0%";
}

function updateScoreDeltaBadge(): void {
  const badge = byId("scoreDeltaBadge");
  if (lastScoreDelta !== null && lastScoreDelta > 0) {
    badge.textContent = `+${lastScoreDelta} 分`;
    badge.classList.remove("hidden");
  } else {
    badge.textContent = "";
    badge.classList.add("hidden");
  }
}

function updateKpis(): void {
  const scoreCard = byId("kpiScoreCard");
  scoreCard.classList.remove("grade-a", "grade-b", "grade-c", "grade-d");
  updateScoreDeltaBadge();
  if (currentDocMode === "sch" && currentSchAudit) {
    const { healthScore, healthGrade, totalFindings, bySeverity } = currentSchAudit.summary;
    scoreCard.classList.add(`grade-${healthGrade.toLowerCase()}`);
    animateScoreRing(healthScore, healthGrade);
    updateSevBar(bySeverity);
    byId("kpiTotal").textContent = String(totalFindings);
    byId("kpiErr").textContent = String(bySeverity.error);
    byId("kpiWarn").textContent = String(bySeverity.warning);
    byId("kpiFix").textContent = "0";
    byId("kpiSkip").textContent = "0";
    byId("badgeFindings").textContent = String(totalFindings);
    byId("badgeFixes").textContent = "0";
    updateTabIndicator();
    return;
  }
  if (!currentAudit || !currentPlan) {
    updateSevBar(null);
    byId("kpiScoreNum").textContent = "-";
    byId("kpiScore").textContent = "待体检";
    byId("kpiTotal").textContent = "-";
    byId("kpiErr").textContent = "-";
    byId("kpiWarn").textContent = "-";
    byId("kpiFix").textContent = "-";
    byId("kpiSkip").textContent = "-";
    byId("badgeFindings").textContent = "0";
    byId("badgeFixes").textContent = "0";
    return;
  }
  const { healthScore, healthGrade, bySeverity } = currentAudit.summary;
  scoreCard.classList.add(`grade-${healthGrade.toLowerCase()}`);
  animateScoreRing(healthScore, healthGrade);
  updateSevBar(bySeverity);

  byId("kpiTotal").textContent = String(currentAudit.summary.totalFindings);
  byId("kpiErr").textContent = String(currentAudit.summary.bySeverity.error);
  byId("kpiWarn").textContent = String(currentAudit.summary.bySeverity.warning);
  byId("kpiFix").textContent = String(currentPlan.actions.length);
  byId("kpiSkip").textContent = String(currentPlan.skipped.length);
  byId("badgeFindings").textContent = String(currentAudit.summary.totalFindings);
  byId("badgeFixes").textContent = String(currentPlan.actions.length);
  updateTabIndicator();
}

function renderMinimap(): void {
  const wrap = byId("minimapTransform");
  const toggles = byId("layerToggles");
  if (currentDocMode === "sch" && currentSchSnapshot) {
    toggles.classList.add("hidden");
    wrap.innerHTML = renderSchematicMapSvg({
      snapshot: currentSchSnapshot,
      audit: currentSchAudit,
      highlightedIds: highlightedPrimIds,
    });
    updateRadarTransform();
    return;
  }
  toggles.classList.remove("hidden");
  if (!currentSnapshot) {
    wrap.innerHTML = `<div style="color:var(--muted);font-size:11.5px;">载入 PCB / 原理图或示例沙盒后显示 2D 矢量拓扑雷达</div>`;
    return;
  }
  wrap.innerHTML = renderPcbMinimapSvg({
    snapshot: currentSnapshot,
    audit: currentAudit,
    highlightedIds: highlightedPrimIds,
    repairedIds: repairedPrimIds,
    layers: layerVisibility,
  });
  updateRadarTransform();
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
  const activeFindings =
    currentDocMode === "sch" ? currentSchAudit?.findings : currentAudit?.findings;
  if (!activeFindings) {
    wrap.innerHTML = `<div class="empty">尚未运行体检。点击上方「⚡ 开始体检」或载入示例沙盒。</div>`;
    return;
  }
  const q = searchQuery.trim().toLowerCase();
  const items = activeFindings.filter((f) => {
    const passFilter =
      currentFilter === "all" ||
      (currentFilter === "brain" &&
        (f.category === "layout_brain" || f.category === "circuit_semantic")) ||
      f.severity === currentFilter ||
      f.tier === currentFilter;
    if (!passFilter) return false;
    if (!q) return true;
    const hay = `${f.id} ${f.net ?? ""} ${f.primitiveId ?? ""} ${f.message} ${f.recommendation}`.toLowerCase();
    return hay.includes(q);
  });
  if (items.length === 0) {
    wrap.innerHTML = `<div class="empty">当前筛选条件下无隐患 🎉</div>`;
    return;
  }
  const tierMap: Record<string, string> = {
    rule_writeback: "一档·写规则",
    safe_autofix: "二档·可自动修",
    manual_review: "三档·人工复核",
  };
  wrap.innerHTML = items
    .map((f, idx) => {
      const posText = f.position
        ? `(${f.position.x.toFixed(1)}, ${f.position.y.toFixed(1)}) mil`
        : "";
      const isSelected = Boolean(
        (f.primitiveId && highlightedPrimIds.has(f.primitiveId)) ||
          (f.secondaryPrimitiveId && highlightedPrimIds.has(f.secondaryPrimitiveId)),
      );
      const focusTarget = f.primitiveId
        ? f.secondaryPrimitiveId
          ? `${f.primitiveId},${f.secondaryPrimitiveId}`
          : f.primitiveId
        : "";
      const focusLabel = f.secondaryPrimitiveId ? "🎯 双高亮关联对" : "🎯 定位高亮";
      const focusBtn = focusTarget
        ? `<button class="sm" data-focus-ids="${escapeHtml(focusTarget)}">${focusLabel}</button>`
        : "";
      const brainTag =
        f.category === "layout_brain"
          ? `<span class="badge info">布局大脑</span>`
          : f.category === "circuit_semantic"
            ? `<span class="badge info">电路防呆</span>`
            : "";
      const waiveBtn = `<button class="sm ghost" data-waive-id="${escapeHtml(f.id)}">忽略</button>`;
      return `
        <div class="card sev-${escapeHtml(f.severity)} ${isSelected ? "is-selected" : ""}" style="--idx:${Math.min(idx, 12)}" data-card-prim="${escapeHtml(focusTarget)}">
          <div class="card-head">
            <div class="card-meta">
              <span class="badge ${escapeHtml(f.severity)}">${escapeHtml(f.id)}</span>
              ${brainTag}
              <span class="badge tier">${escapeHtml(tierMap[f.tier] ?? f.tier)}</span>
              ${f.net ? `<span>${escapeHtml(f.net)}</span>` : ""}
              ${f.primitiveId ? `<span>#${escapeHtml(f.primitiveId)}</span>` : ""}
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

  const canLiveUndo = Boolean(getHost() && !isDemoData && lastAppliedBatch.length > 0);
  const canSandboxUndo = Boolean((!getHost() || isDemoData) && sandboxUndoSnapshot !== null);
  undoBtn.disabled = !(canLiveUndo || canSandboxUndo);

  if (currentDocMode === "sch") {
    planWrap.innerHTML = `<div class="empty">当前为原理图语义防呆审查模式。原理图电气错误（如 CC1/CC2 拆分、UART 交叉、补 LDO 电容）建议人工核对修改，转 PCB 后即可使用三档事务自动修板。</div>`;
    skipWrap.innerHTML = `<div class="empty">原理图模式不执行自动画布改动。</div>`;
    applyBtn.disabled = true;
    undoBtn.disabled = true;
    return;
  }

  if (!currentPlan) {
    planWrap.innerHTML = `<div class="empty">运行体检后自动生成分级修复计划。</div>`;
    skipWrap.innerHTML = `<div class="empty">暂无被拦截跳过的图元。</div>`;
    applyBtn.disabled = true;
    return;
  }

  if (currentPlan.actions.length === 0) {
    planWrap.innerHTML = `<div class="empty">✅ 当前无待执行的自动修复或规则写回动作。</div>`;
    applyBtn.disabled = true;
  } else {
    planWrap.innerHTML = currentPlan.actions
      .map((a, idx) => {
        const checked = selectedActionIds.has(a.id) ? "checked" : "";
        const primId =
          a.kind === "widen_line" || a.kind === "move_silkscreen" || a.kind === "move_component"
            ? a.primitiveId
            : "";
        const focusBtn = primId
          ? `<button class="sm" data-focus-ids="${escapeHtml(primId)}">🎯 定位</button>`
          : "";
        return `
          <div class="card sev-info" style="--idx:${Math.min(idx, 10)}" data-card-prim="${escapeHtml(primId)}">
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
      .map((s, idx) => {
        const dualIds = s.limitingObstacleId
          ? `${s.primitiveId},${s.limitingObstacleId}`
          : s.primitiveId;
        const btnText = s.limitingObstacleId ? "🎯 双高亮冲突双方" : "🎯 定位";
        return `
          <div class="card sev-warning" style="--idx:${Math.min(idx, 10)}" data-card-prim="${escapeHtml(dualIds)}">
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
  const clusterWrap = byId("moduleClusterWrap");
  const decapWrap = byId("decapTableWrap");
  const pWrap = byId("powerTableWrap");
  const dWrap = byId("diffTableWrap");
  if (currentDocMode === "sch" && currentSchSnapshot && currentSchAudit) {
    const rows = currentSchSnapshot.components
      .map(
        (c) =>
          `<tr><td>${escapeHtml(c.designator)}</td><td>${escapeHtml(c.name ?? c.value ?? "-")}</td><td>${c.pins.length}</td><td>${escapeHtml(c.pins.map((p) => p.net).filter(Boolean).slice(0, 6).join(", "))}</td><td><button class="sm" data-focus-ids="${escapeHtml(c.primitiveId)}">🎯 定位</button></td></tr>`,
      )
      .join("");
    clusterWrap.innerHTML = `<div class="card sev-info"><div class="card-msg">原理图器件总数：<strong>${currentSchAudit.summary.componentCount}</strong> 颗 ｜ 识别网络：<strong>${currentSchAudit.summary.netCount}</strong> 个 ｜ 评分：<strong>${currentSchAudit.summary.healthScore}/100 (${currentSchAudit.summary.healthGrade})</strong></div></div>`;
    decapWrap.innerHTML = `<table><thead><tr><th>位号</th><th>器件名/型号</th><th>引脚数</th><th>关联网络（节选）</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table>`;
    pWrap.innerHTML = `<div class="empty">载入 PCB 或切换至 PCB 标签页后显示电源载流瓶颈。</div>`;
    dWrap.innerHTML = `<div class="empty">载入 PCB 或切换至 PCB 标签页后显示高速差分阻抗与 Skew。</div>`;
    return;
  }
  if (!currentAudit) {
    clusterWrap.innerHTML = `<div class="empty">暂无功能模块聚类数据。</div>`;
    decapWrap.innerHTML = `<div class="empty">暂无芯片去耦分析数据。</div>`;
    pWrap.innerHTML = `<div class="empty">暂无电源网络分析数据。</div>`;
    dWrap.innerHTML = `<div class="empty">暂无差分网络分析数据。</div>`;
    return;
  }

  const clusters = currentAudit.moduleClusters ?? [];
  if (clusters.length === 0) {
    clusterWrap.innerHTML = `<div class="empty">当前快照未包含器件连接拓扑信息。</div>`;
  } else {
    clusterWrap.innerHTML = clusters
      .map((mc, idx) => {
        const focusIds = mc.componentIds.join(",");
        return `
          <div class="card sev-info" style="--idx:${Math.min(idx, 6)}">
            <div class="card-head">
              <div class="card-meta">
                <span class="badge info">${escapeHtml(mc.id)}</span>
                <strong style="color:var(--text);font-family:var(--font);">${escapeHtml(mc.name)}</strong>
                <span>质心 (${mc.centroid.x}, ${mc.centroid.y}) mil · 跨度 ${mc.spanMil} mil</span>
              </div>
              <button class="sm" data-focus-ids="${escapeHtml(focusIds)}">🎯 高亮整组模块 (${mc.designators.length})</button>
            </div>
            <div class="card-msg">器件：<code>${escapeHtml(mc.designators.join(", "))}</code></div>
            ${mc.keyNets.length > 0 ? `<div class="card-rec">核心关联网络：${escapeHtml(mc.keyNets.join(" · "))}</div>` : ""}
          </div>
        `;
      })
      .join("");
  }

  const decaps = currentAudit.decouplingInsights ?? [];
  if (decaps.length === 0) {
    decapWrap.innerHTML = `<div class="empty">当前快照未包含 IC 器件去耦拓扑信息。</div>`;
  } else {
    const rows = decaps
      .map((item) => {
        const statusText =
          item.status === "optimal"
            ? "✅ 紧贴良好"
            : item.status === "far"
              ? `⚠️ 过远 (${item.distanceMil} mil)`
              : "❌ 缺失电容";
        const focusIds = item.capPrimitiveId
          ? `${item.icPadId},${item.capPrimitiveId}`
          : item.icPadId;
        return `<tr>
          <td>${escapeHtml(item.icDesignator)}${item.icName ? ` <span style="color:var(--muted)">(${escapeHtml(item.icName)})</span>` : ""}</td>
          <td>${escapeHtml(item.powerNet)}</td>
          <td>${escapeHtml(item.capDesignator ?? "-")}</td>
          <td>${item.distanceMil !== null ? `${item.distanceMil} mil` : "-"}</td>
          <td>${statusText}</td>
          <td><button class="sm" data-focus-ids="${escapeHtml(focusIds)}">🎯 定位</button></td>
        </tr>`;
      })
      .join("");
    decapWrap.innerHTML = `
      <table>
        <thead><tr><th>芯片</th><th>电源网络</th><th>最近电容</th><th>引脚间距</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    `;
  }

  if (currentAudit.powerMetrics.length === 0) {
    pWrap.innerHTML = `<div class="empty">未识别到带走线的电源/地网络。</div>`;
  } else {
    const srcLabel = (s?: string) => (s === "override" ? "手动" : "默认");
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
  const aiBtn = byId<HTMLButtonElement>("btnCopyAiPrompt");
  const dlBtn = byId<HTMLButtonElement>("btnDownloadMd");
  const htmlBtn = byId<HTMLButtonElement>("btnDownloadHtml");
  if (currentDocMode === "sch" && currentSchAudit) {
    pre.textContent = formatSchematicReportMarkdown(currentSchAudit);
    copyBtn.disabled = false;
    aiBtn.disabled = false;
    dlBtn.disabled = false;
    htmlBtn.disabled = true;
    return;
  }
  if (!currentAudit) {
    pre.textContent = "运行体检后将在此生成完整可归档报告。";
    copyBtn.disabled = true;
    aiBtn.disabled = true;
    dlBtn.disabled = true;
    htmlBtn.disabled = true;
    return;
  }
  const md = lastFixReport
    ? `${formatAuditReportMarkdown(currentAudit)}\n\n${formatFixReportMarkdown(lastFixReport)}`
    : formatAuditReportMarkdown(currentAudit);
  pre.textContent = md;
  copyBtn.disabled = false;
  aiBtn.disabled = false;
  dlBtn.disabled = false;
  htmlBtn.disabled = false;
}

function buildDeterministicAiPrompt(): string {
  if (currentDocMode === "sch" && currentSchAudit) {
    const top = currentSchAudit.findings
      .slice(0, 10)
      .map(
        (f) =>
          `- [${f.severity.toUpperCase()}][${f.id}] ${f.net ? `网络 ${f.net} · ` : ""}${f.message}\n  建议：${f.recommendation}`,
      )
      .join("\n");
    return [
      `请作为资深硬件工程师，基于以下 LC-Brain 确定性原理图审查结果，帮我按故障风险从高到低梳理修改清单并补充排查盲区（不要编造未列出的引脚）：`,
      `工程：${currentSchAudit.projectName ?? currentSchAudit.documentUuid}｜器件 ${currentSchAudit.summary.componentCount} 颗｜网络 ${currentSchAudit.summary.netCount} 个｜健康评分 ${currentSchAudit.summary.healthScore}/100 (${currentSchAudit.summary.healthGrade})`,
      top || "当前无异常项。",
    ].join("\n\n");
  }
  if (!currentAudit) return "";
  const top = currentAudit.findings
    .slice(0, 12)
    .map(
      (f) =>
        `- [${f.severity.toUpperCase()}][${f.id}] ${f.net ? `网络 ${f.net} · ` : ""}${f.primitiveId ? `#${f.primitiveId} · ` : ""}${f.message}`,
    )
    .join("\n");
  return [
    `请作为资深 PCB 工程师，基于以下 LC-Brain 确定性体检结果（工艺 ${currentAudit.profile.name}），帮我梳理最高优整改顺序、分析潜在连锁风险，并注明需人工复核的拓扑/热设计要点：`,
    `工程：${currentAudit.projectName ?? currentAudit.documentUuid}｜健康评分 ${currentAudit.summary.healthScore}/100 (${currentAudit.summary.healthGrade})｜总隐患 ${currentAudit.summary.totalFindings}（严重 ${currentAudit.summary.bySeverity.error} / 警告 ${currentAudit.summary.bySeverity.warning} / 可安全修复 ${currentPlan?.actions.length ?? 0} / 几何拦截 ${currentPlan?.skipped.length ?? 0}）`,
    top || "当前无异常项。",
  ].join("\n\n");
}

function renderAll(): void {
  updateKpis();
  renderMinimap();
  renderFindings();
  renderFixTab();
  renderMetricsTab();
  renderReport();
}

function applySnapshotAnalysis(
  snapshot: BoardSnapshot,
  demoMode: boolean,
  options: { resetWaivers?: boolean; preserveUndo?: boolean } = {},
): void {
  if (options.resetWaivers) {
    waivedFindingIds.clear();
    highlightedPrimIds.clear();
  }
  if (!options.preserveUndo) {
    sandboxUndoSnapshot = null;
    repairedPrimIds.clear();
    lastScoreDelta = null;
    resetRadarView();
  }
  currentDocMode = "pcb";
  currentSchSnapshot = null;
  currentSchAudit = null;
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
  if (!options.preserveUndo) {
    lastFixReport = null;
    byId("execLog").classList.add("hidden");
  }
  byId("boardMeta").textContent = `${snapshot.projectName ?? snapshot.documentUuid} · ${snapshot.lines.length} 线 / ${snapshot.pads.length} 焊盘`;
  renderAll();
  setStatus(
    `${demoMode ? "[沙盒] " : ""}体检完成：评分 ${currentAudit.summary.healthScore}/100 (${currentAudit.summary.healthGrade}) · ${currentAudit.summary.totalFindings} 项隐患 · 可安全修复 ${currentPlan.actions.length} 项 · 几何拦截 ${currentPlan.skipped.length} 项`,
    currentAudit.summary.bySeverity.error > 0 ? "normal" : "ok",
  );
}

function applySchematicAnalysis(
  snapshot: SchematicSnapshot,
  demoMode: boolean,
): void {
  currentDocMode = "sch";
  currentSchSnapshot = snapshot;
  currentSchAudit = runSchematicAudit(snapshot);
  currentSnapshot = null;
  currentAudit = null;
  currentPlan = null;
  lastFixReport = null;
  sandboxUndoSnapshot = null;
  lastScoreDelta = null;
  highlightedPrimIds.clear();
  repairedPrimIds.clear();
  waivedFindingIds.clear();
  resetRadarView();
  isDemoData = demoMode;
  byId("execLog").classList.add("hidden");
  byId("boardMeta").textContent = `[原理图] ${snapshot.projectName ?? snapshot.documentUuid} · ${currentSchAudit.summary.componentCount} 器件 / ${currentSchAudit.summary.netCount} 网络`;
  renderAll();
  setStatus(
    `${demoMode ? "[沙盒] " : ""}原理图防呆完成：评分 ${currentSchAudit.summary.healthScore}/100 (${currentSchAudit.summary.healthGrade}) · 共 ${currentSchAudit.summary.totalFindings} 项（严重 ${currentSchAudit.summary.bySeverity.error} / 警告 ${currentSchAudit.summary.bySeverity.warning}）`,
    currentSchAudit.summary.bySeverity.error > 0 ? "normal" : "ok",
  );
}

async function runLiveAudit(): Promise<void> {
  const host = getHost();
  if (!host) {
    setStatus("当前为离线沙盒环境，请点击上方“示例沙盒”按钮体验实时自动修板与 2D 雷达，或在嘉立创 EDA 中打开。", "err");
    showToast("离线模式下请点击「样例 1~5」或导入快照 JSON", "err");
    return;
  }
  try {
    const kind = await detectActiveDocumentKindInEda(host);
    if (kind === "sch") {
      setStatus("正在扫描当前原理图器件引脚与网表语义...", "scanning");
      const schSnap = await extractLiveSchematicSnapshotInEda(host);
      applySchematicAnalysis(schSnap, false);
      showToast(`已完成 ${schSnap.projectName ?? "当前原理图"} 防呆审查`, "ok");
      return;
    }
    setStatus("正在扫描当前 PCB 几何拓扑与 DRC 状态...", "scanning");
    const snapshot = await extractLiveBoardSnapshotInEda(host, { includeDrc: true });
    applySnapshotAnalysis(snapshot, false, { resetWaivers: true });
    showToast(`已完成 ${snapshot.projectName ?? "当前 PCB"} 深度体检`, "ok");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setStatus(msg, "err");
    showToast(msg, "err");
  }
}

async function handleApplySelectedFixes(): Promise<void> {
  if (!currentPlan || !currentSnapshot) return;
  const pickedActions = currentPlan.actions.filter((a) => selectedActionIds.has(a.id));
  if (pickedActions.length === 0) return;
  const subPlan: FixPlan = { ...currentPlan, actions: pickedActions };

  const logBox = byId("execLog");
  logBox.classList.remove("hidden");

  const host = getHost();
  if (!host || isDemoData) {
    // Live Interactive Sandbox Auto-Fix: visually mutate the in-memory board, update 2D SVG minimap & health score, and allow 1-click undo!
    const scoreBefore = currentAudit?.summary.healthScore ?? 0;
    sandboxUndoSnapshot = currentSnapshot;
    const { nextSnapshot, touchedIds } = applyFixActionsToSnapshot(currentSnapshot, pickedActions);

    repairedPrimIds.clear();
    highlightedPrimIds.clear();
    for (const id of touchedIds) {
      repairedPrimIds.add(id);
      highlightedPrimIds.add(id);
    }

    const sandboxResults: FixActionResult[] = pickedActions.map((action) => ({
      action,
      status: "applied",
      detail: "[沙盒实时应用] 已更新内存拓扑与 2D 雷达视图（实机运行将执行 DRC 事务自动回滚校验）",
    }));
    const sandboxReport: FixExecutionReport = {
      executedAt: new Date().toISOString(),
      dryRun: false,
      profileId: subPlan.profileId,
      level: subPlan.level,
      drcBeforeCount: currentSnapshot.drc?.violations.length ?? 0,
      drcAfterCount: currentSnapshot.drc?.violations.length ?? 0,
      summary: {
        totalPlanned: pickedActions.length,
        applied: pickedActions.length,
        rolledBack: 0,
        failed: 0,
        dryRun: 0,
        skipped: subPlan.skipped.length,
      },
      results: sandboxResults,
      skipped: subPlan.skipped,
    };

    applySnapshotAnalysis(nextSnapshot, true, { preserveUndo: true });
    lastFixReport = sandboxReport;
    const scoreAfter = currentAudit?.summary.healthScore ?? scoreBefore;
    lastScoreDelta = scoreAfter > scoreBefore ? scoreAfter - scoreBefore : null;
    updateScoreDeltaBadge();
    logBox.textContent = `✨ [沙盒实时修板完成] 已应用 ${pickedActions.length} 项修复！健康评分 ${scoreBefore} → ${scoreAfter} 分（上方 2D 雷达图中绿色发光处即为自动加粗/避障挪移后的图元；点击「↩️ 一键撤销」可瞬时还原）。`;
    renderFixTab();
    renderReport();
    setStatus(`沙盒修板完成：应用 ${pickedActions.length} 项，评分 ${scoreBefore} → ${scoreAfter}。`, "ok");
    showToast(`已自动修复 ${pickedActions.length} 项（评分 ${scoreBefore} → ${scoreAfter}）`, "ok");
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
    setStatus("正在执行事务式修复并逐项复核 DRC...", "scanning");
    const adapter = createEdaMutationAdapter(host);
    const report = await executeFixPlanTransactional(subPlan, adapter, { dryRun: false });
    lastAppliedBatch = report.results.filter((r) => r.status === "applied");

    repairedPrimIds.clear();
    for (const r of lastAppliedBatch) {
      if (
        r.action.kind === "widen_line" ||
        r.action.kind === "move_silkscreen" ||
        r.action.kind === "move_component"
      ) {
        repairedPrimIds.add(r.action.primitiveId);
      }
    }

    // Re-extract live board so 2D minimap & health score immediately reflect real canvas changes!
    const scoreBefore = currentAudit?.summary.healthScore ?? 0;
    const refreshedSnap = await extractLiveBoardSnapshotInEda(host, { includeDrc: true });
    applySnapshotAnalysis(refreshedSnap, false, { preserveUndo: true });
    const scoreAfter = currentAudit?.summary.healthScore ?? scoreBefore;
    lastScoreDelta = scoreAfter > scoreBefore ? scoreAfter - scoreBefore : null;
    updateScoreDeltaBadge();
    lastFixReport = report;
    logBox.classList.remove("hidden");
    logBox.textContent = `✅ 实机事务执行完成：应用 ${report.summary.applied} 项 · 自动回滚 ${report.summary.rolledBack} 项 · 失败 ${report.summary.failed} 项 · DRC ${report.drcBeforeCount} → ${report.drcAfterCount}`;
    renderFixTab();
    renderReport();
    setStatus("实机事务修复完成，可随时点击“一键撤销上次修复”还原图形改动。", "ok");
    showToast(`实机修复完成：成功应用 ${report.summary.applied} 项`, "ok");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setStatus(`修复执行失败：${msg}`, "err");
    showToast(`修复失败：${msg}`, "err");
  }
}

async function handleUndoLastBatch(): Promise<void> {
  const host = getHost();
  if ((!host || isDemoData) && sandboxUndoSnapshot) {
    const prev = sandboxUndoSnapshot;
    sandboxUndoSnapshot = null;
    lastScoreDelta = null;
    repairedPrimIds.clear();
    highlightedPrimIds.clear();
    applySnapshotAnalysis(prev, true, { preserveUndo: false });
    const logBox = byId("execLog");
    logBox.classList.remove("hidden");
    logBox.textContent = "↩️ 已一键撤销沙盒修改，所有导线宽度、丝印坐标与规则已精确还原。";
    setStatus("已撤销沙盒修改并还原至修复前状态。", "ok");
    showToast("已一键撤销修复并还原状态", "ok");
    return;
  }

  if (!host || lastAppliedBatch.length === 0) return;
  try {
    setStatus("正在批量撤销上次图形修改并回读校验...", "scanning");
    const undoRes = await undoAppliedBatchInEda(host, lastAppliedBatch);
    lastAppliedBatch = [];
    repairedPrimIds.clear();
    const refreshedSnap = await extractLiveBoardSnapshotInEda(host, { includeDrc: true });
    applySnapshotAnalysis(refreshedSnap, false, { preserveUndo: true });
    byId("execLog").classList.remove("hidden");
    byId("execLog").textContent = `↩️ 批量撤销完成：成功还原 ${undoRes.revertedCount} 项，失败 ${undoRes.failedCount} 项。\n${undoRes.details.join("；")}`;
    renderFixTab();
    setStatus(`已撤销 ${undoRes.revertedCount} 项图形修改。`, undoRes.failedCount > 0 ? "err" : "ok");
    showToast(`已撤销 ${undoRes.revertedCount} 项图形修改`, undoRes.failedCount > 0 ? "err" : "ok");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setStatus(`撤销失败：${msg}`, "err");
    showToast(`撤销失败：${msg}`, "err");
  }
}

function focusAndHighlightIds(ids: string[]): void {
  const cleanIds = ids.map((x) => x.trim()).filter(Boolean);
  if (cleanIds.length === 0) return;
  highlightedPrimIds.clear();
  for (const id of cleanIds) highlightedPrimIds.add(id);
  renderMinimap();
  renderFindings();

  const host = getHost();
  if (!host || isDemoData) {
    const targetLabel = currentDocMode === "sch" ? "原理图" : "PCB";
    const msg = `已在 2D 雷达高亮定位：${cleanIds.join(" ⇄ ")}（实机模式下同步飞屏框选 ${targetLabel} 画布）`;
    setStatus(msg, "ok");
    byId("minimapHud").textContent = `🎯 已锁定：${cleanIds.join(" ⇄ ")}`;
    return;
  }
  const focusPromise =
    currentDocMode === "sch"
      ? focusSchematicPrimitivesInEda(host, cleanIds)
      : focusPrimitivesInEda(host, cleanIds);
  void focusPromise.then((r) => {
    setStatus(r.message, r.ok ? "ok" : "err");
    byId("minimapHud").textContent = r.message;
  });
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
  byId("btnToggleRadar").addEventListener("click", () => {
    const drawer = byId("radarDrawer");
    drawer.classList.toggle("collapsed");
  });

  byId("btnDemo1").addEventListener("click", () => {
    try {
      byId<HTMLSelectElement>("profileSelect").value = "jlc-2layer-free-1oz";
      byId<HTMLInputElement>("powerInput").value = "+5V=2.0";
      applySnapshotAnalysis(case1Json as unknown as BoardSnapshot, true, { resetWaivers: true });
      showToast("已载入样例 1（可切到「安全修板」点击应用体验实时加粗与避障动画）", "ok");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), "err");
    }
  });
  byId("btnDemo2").addEventListener("click", () => {
    try {
      byId<HTMLSelectElement>("profileSelect").value = "jlc-4layer-std-1oz";
      byId<HTMLInputElement>("powerInput").value = "";
      applySnapshotAnalysis(case2Json as unknown as BoardSnapshot, true, { resetWaivers: true });
      showToast("已载入样例 2（四层板 7628 差分阻抗与 Skew 分析）", "ok");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), "err");
    }
  });
  byId("btnDemo3").addEventListener("click", () => {
    try {
      byId<HTMLSelectElement>("profileSelect").value = "jlc-2layer-free-1oz";
      byId<HTMLInputElement>("powerInput").value = "+5V=2.0";
      applySnapshotAnalysis(case3Json as unknown as BoardSnapshot, true, { resetWaivers: true });
      showToast("已载入样例 3（2D 几何避障拦截 + 双对象冲突高亮）", "ok");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), "err");
    }
  });
  byId("btnDemo4").addEventListener("click", () => {
    try {
      byId<HTMLSelectElement>("profileSelect").value = "jlc-2layer-free-1oz";
      byId<HTMLInputElement>("powerInput").value = "";
      currentFixLevel = "layout";
      byId<HTMLSelectElement>("fixLevelSelect").value = "layout";
      applySnapshotAnalysis(case4Json as unknown as BoardSnapshot, true, { resetWaivers: true });
      showToast("已载入样例 4（可切到「安全修板」一键将未布线去耦电容 C1 自动吸附至 U1 电源脚旁 + 扶正倒置丝印 R1）", "ok");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), "err");
    }
  });
  byId("btnDemo5").addEventListener("click", () => {
    try {
      applySchematicAnalysis(case5Json as unknown as SchematicSnapshot, true);
      showToast("已载入样例 5（原理图 CC1/CC2 短接、UART 未交叉、LDO 缺输出电容、悬空标签防呆）", "ok");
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
      applySnapshotAnalysis(parsed, true, { resetWaivers: true });
      showToast(`已导入快照 ${file.name}`, "ok");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatus(`导入快照失败：${msg}`, "err");
      showToast(`导入失败：${msg}`, "err");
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
      applySnapshotAnalysis(currentSnapshot, isDemoData, { preserveUndo: true });
      showToast("已恢复全部忽略项", "ok");
    }
  });

  byId<HTMLInputElement>("findingSearchInput").addEventListener("input", (ev) => {
    searchQuery = (ev.target as HTMLInputElement).value;
    renderFindings();
  });

  byId("profileSelect").addEventListener("change", () => {
    if (currentSnapshot) {
      try {
        applySnapshotAnalysis(currentSnapshot, isDemoData, { preserveUndo: true });
      } catch (err) {
        setStatus(err instanceof Error ? err.message : String(err), "err");
      }
    }
  });

  document.querySelectorAll<HTMLButtonElement>(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.tab) switchTab(btn.dataset.tab);
    });
  });

  byId("filterRow").addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-filter]");
    if (!btn || !btn.dataset.filter) return;
    currentFilter = btn.dataset.filter;
    document.querySelectorAll("#filterRow .chip[data-filter]").forEach((c) => c.classList.remove("active"));
    btn.classList.add("active");
    renderFindings();
  });

  // Layer toggles & pan/zoom controls on 2D Radar
  byId("layerToggles").addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-layer-toggle]");
    if (!btn?.dataset.layerToggle) return;
    const key = btn.dataset.layerToggle as keyof Required<MinimapLayerVisibility>;
    layerVisibility[key] = !layerVisibility[key];
    btn.classList.toggle("active", layerVisibility[key]);
    renderMinimap();
  });

  byId("btnZoomIn").addEventListener("click", () => {
    radarScale = Math.min(4.5, radarScale * 1.25);
    updateRadarTransform();
  });
  byId("btnZoomOut").addEventListener("click", () => {
    radarScale = Math.max(0.6, radarScale / 1.25);
    updateRadarTransform();
  });
  byId("btnZoomReset").addEventListener("click", () => {
    resetRadarView();
  });

  // Minimap hover, click, wheel-zoom & drag-pan interactivity
  const stage = byId("minimapStage");
  stage.addEventListener(
    "wheel",
    (ev) => {
      ev.preventDefault();
      const factor = ev.deltaY < 0 ? 1.15 : 1 / 1.15;
      radarScale = Math.max(0.6, Math.min(4.5, radarScale * factor));
      updateRadarTransform();
    },
    { passive: false },
  );
  stage.addEventListener("mousedown", (ev) => {
    if ((ev.target as Element).closest(".radar-zoom-ctrl")) return;
    radarDragging = true;
    radarDragStartX = ev.clientX - radarPanX;
    radarDragStartY = ev.clientY - radarPanY;
    stage.classList.add("is-panning");
  });
  window.addEventListener("mousemove", (ev) => {
    if (!radarDragging) return;
    radarPanX = ev.clientX - radarDragStartX;
    radarPanY = ev.clientY - radarDragStartY;
    updateRadarTransform();
  });
  window.addEventListener("mouseup", () => {
    if (!radarDragging) return;
    radarDragging = false;
    stage.classList.remove("is-panning");
  });
  stage.addEventListener("mouseover", (ev) => {
    const target = (ev.target as Element).closest("[data-prim-info]");
    if (target) {
      const info = target.getAttribute("data-prim-info");
      if (info) byId("minimapHud").textContent = info;
    }
  });
  stage.addEventListener("click", (ev) => {
    if ((ev.target as Element).closest(".radar-zoom-ctrl")) return;
    const target = (ev.target as Element).closest("[data-prim-id]");
    const id = target?.getAttribute("data-prim-id");
    if (id) {
      focusAndHighlightIds([id]);
    }
  });

  document.addEventListener("click", (ev) => {
    const waiveBtn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-waive-id]");
    if (waiveBtn?.dataset.waiveId) {
      const id = waiveBtn.dataset.waiveId;
      waivedFindingIds.add(id);
      if (currentSnapshot) {
        applySnapshotAnalysis(currentSnapshot, isDemoData, { preserveUndo: true });
        showToast(`已忽略 ${id}`, "normal");
      }
      return;
    }
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-focus-ids]");
    if (!btn || !btn.dataset.focusIds) return;
    focusAndHighlightIds(btn.dataset.focusIds.split(","));
  });

  byId("fixPlanList").addEventListener("change", (ev) => {
    const cb = ev.target as HTMLInputElement;
    if (!cb.dataset.actionId) return;
    if (cb.checked) selectedActionIds.add(cb.dataset.actionId);
    else selectedActionIds.delete(cb.dataset.actionId);
    byId<HTMLButtonElement>("btnApplyFix").disabled = selectedActionIds.size === 0;
  });

  // Keyboard shortcuts (1..4 tabs, / search)
  document.addEventListener("keydown", (ev) => {
    const tag = (ev.target as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") {
      if (ev.key === "Escape") (ev.target as HTMLElement).blur();
      return;
    }
    if (ev.key === "1") switchTab("findings");
    else if (ev.key === "2") switchTab("fix");
    else if (ev.key === "3") switchTab("metrics");
    else if (ev.key === "4") switchTab("tools");
    else if (ev.key === "/") {
      ev.preventDefault();
      switchTab("findings");
      byId<HTMLInputElement>("findingSearchInput").focus();
    }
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
    showToast("已套用嘉立创四层板 JLC04161H-7628 参数", "ok");
  });

  byId("btnCopyMd").addEventListener("click", async () => {
    const text = byId("mdPreview").textContent ?? "";
    try {
      await navigator.clipboard.writeText(text);
      setStatus("报告 Markdown 已复制到剪贴板。", "ok");
      showToast("Markdown 报告已复制到剪贴板", "ok");
    } catch {
      setStatus("复制失败，请手动选中报告文本复制。", "err");
      showToast("复制失败，请手动选中复制", "err");
    }
  });

  byId("btnCopyAiPrompt").addEventListener("click", async () => {
    const prompt = buildDeterministicAiPrompt();
    if (!prompt) return;
    try {
      await navigator.clipboard.writeText(prompt);
      setStatus("已复制结构化 AI 诊断提示词（零联网、无需 API Key）。", "ok");
      showToast("已复制 AI 诊断提示词，可直接粘贴给任意大模型", "ok");
    } catch {
      setStatus("复制失败，请手动复制报告内容。", "err");
      showToast("复制失败，请手动复制", "err");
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
    showToast("已导出 lc-brain-audit-report.md", "ok");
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
    showToast("已导出可打印 HTML5 报告", "ok");
  });
}

initHeader();
bindEvents();
updateCalc();
updateImpedanceCalc();
renderMinimap();
