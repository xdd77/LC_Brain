import {
  arcLengthMil,
  estimateStringBoundingBox,
  isCopperLayer,
  isSilkscreenLayer,
  padBoundingBox,
  sampleArcPolyline,
} from "../../src/core/geometry/primitives.ts";
import type {
  AuditReport,
  BoardSnapshot,
  FixAction,
  SchematicAuditReport,
  SchematicSnapshot,
} from "../../src/types/pcb.js";

export interface MinimapLayerVisibility {
  top?: boolean;
  bottom?: boolean;
  pads?: boolean;
  silk?: boolean;
  clusters?: boolean;
}

export interface MinimapRenderOptions {
  snapshot: BoardSnapshot;
  audit?: AuditReport | null;
  highlightedIds?: Set<string>;
  repairedIds?: Set<string>;
  layers?: MinimapLayerVisibility;
}

function esc(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Pure immutable sandbox applier so demo / offline snapshot mode can execute
 * real visual Before -> After auto-fixes and 1-click undo on the 2D PCB minimap.
 */
export function applyFixActionsToSnapshot(
  snapshot: BoardSnapshot,
  actions: FixAction[],
): { nextSnapshot: BoardSnapshot; touchedIds: string[] } {
  const next: BoardSnapshot = {
    ...snapshot,
    lines: snapshot.lines.map((l) => ({ ...l })),
    arcs: (snapshot.arcs ?? []).map((a) => ({ ...a })),
    vias: (snapshot.vias ?? []).map((v) => ({ ...v })),
    pads: snapshot.pads.map((p) => ({ ...p })),
    strings: snapshot.strings.map((s) => ({ ...s })),
    components: snapshot.components?.map((c) => ({ ...c, padIds: [...c.padIds] })),
    netRules: snapshot.netRules.map((r) => ({
      ...r,
      ...(Array.isArray(r.sub) ? { sub: r.sub.map((s) => ({ ...s })) } : {}),
    })),
    differentialPairs: snapshot.differentialPairs.map((dp) => ({ ...dp })),
    boardOutline: snapshot.boardOutline?.map((o) => ({
      ...o,
      points: o.points.map((pt) => ({ ...pt })),
    })),
  };

  const touchedIds: string[] = [];

  for (const action of actions) {
    if (action.kind === "create_diff_pair") {
      const exists = next.differentialPairs.some(
        (dp) =>
          dp.name.toLowerCase() === action.name.toLowerCase() ||
          (dp.positiveNet === action.positiveNet && dp.negativeNet === action.negativeNet),
      );
      if (!exists) {
        next.differentialPairs.push({
          name: action.name,
          positiveNet: action.positiveNet,
          negativeNet: action.negativeNet,
        });
      }
      // Mark diff rule configured in sandbox representation
      for (const netName of [action.positiveNet, action.negativeNet]) {
        const rule = next.netRules.find((r) => r.type === "net" && r.name === netName);
        if (rule) {
          rule["Differential Pair"] = action.name;
        }
      }
    } else if (action.kind === "create_net_class") {
      const subEntries = action.nets.map((net) => ({
        type: "net" as const,
        name: net,
        Track: "LC_BRAIN_PWR_RULE",
        "Safe Spacing": "LC_BRAIN_PWR_SPACING",
      }));
      next.netRules = next.netRules.filter(
        (r) => !(r.type === "net" && action.nets.includes(r.name)),
      );
      const existingClass = next.netRules.find(
        (r) => r.type === "netClass" && r.name === action.name,
      );
      if (existingClass) {
        existingClass.Track = "LC_BRAIN_PWR_RULE";
        existingClass["Safe Spacing"] = "LC_BRAIN_PWR_SPACING";
        existingClass.sub = [...(existingClass.sub ?? []), ...subEntries];
      } else {
        next.netRules.push({
          type: "netClass",
          name: action.name,
          Track: "LC_BRAIN_PWR_RULE",
          "Safe Spacing": "LC_BRAIN_PWR_SPACING",
          sub: subEntries,
        });
      }
    } else if (action.kind === "widen_line") {
      const line = next.lines.find((l) => l.primitiveId === action.primitiveId);
      if (line) {
        line.lineWidth = action.targetWidthMil;
        touchedIds.push(line.primitiveId);
      }
    } else if (action.kind === "move_silkscreen") {
      const str = next.strings.find((s) => s.primitiveId === action.primitiveId);
      if (str) {
        str.x = action.afterX;
        str.y = action.afterY;
        if (action.afterLineWidth !== undefined) str.lineWidth = action.afterLineWidth;
        if (action.afterFontSize !== undefined) str.fontSize = action.afterFontSize;
        if (action.afterRotation !== undefined) str.rotation = action.afterRotation;
        touchedIds.push(str.primitiveId);
      }
    } else if (action.kind === "move_component") {
      const comp = next.components?.find((c) => c.primitiveId === action.primitiveId);
      if (comp) {
        const dx = action.afterX - comp.x;
        const dy = action.afterY - comp.y;
        comp.x = action.afterX;
        comp.y = action.afterY;
        if (action.afterRotation !== undefined) comp.rotation = action.afterRotation;
        const padIdSet = new Set(comp.padIds);
        for (const pad of next.pads) {
          if (padIdSet.has(pad.primitiveId)) {
            pad.x = Number((pad.x + dx).toFixed(2));
            pad.y = Number((pad.y + dy).toFixed(2));
            touchedIds.push(pad.primitiveId);
          }
        }
        touchedIds.push(comp.primitiveId);
      }
    }
  }

  return { nextSnapshot: next, touchedIds };
}

/**
 * Render an interactive 2D SVG vector PCB radar minimap from `BoardSnapshot`.
 * Uses SVG Y = -PCB_Y so Cartesian Y-up matches JLCEDA Pro's visual canvas orientation.
 */
export function renderPcbMinimapSvg(options: MinimapRenderOptions): string {
  const { snapshot, audit } = options;
  const highlighted = options.highlightedIds ?? new Set<string>();
  const repaired = options.repairedIds ?? new Set<string>();
  const showTop = options.layers?.top ?? true;
  const showBottom = options.layers?.bottom ?? true;
  const showPads = options.layers?.pads ?? true;
  const showSilk = options.layers?.silk ?? true;
  const showClusters = options.layers?.clusters ?? true;

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const includePt = (x: number, y: number, pad = 0): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const sx = x;
    const sy = -y;
    if (sx - pad < minX) minX = sx - pad;
    if (sy - pad < minY) minY = sy - pad;
    if (sx + pad > maxX) maxX = sx + pad;
    if (sy + pad > maxY) maxY = sy + pad;
  };

  for (const o of snapshot.boardOutline ?? []) {
    for (const pt of o.points) includePt(pt.x, pt.y, 8);
  }
  for (const l of snapshot.lines) {
    const hw = Math.max(4, l.lineWidth / 2);
    includePt(l.startX, l.startY, hw);
    includePt(l.endX, l.endY, hw);
  }
  for (const a of snapshot.arcs ?? []) {
    if (arcLengthMil(a) <= 0) continue;
    for (const pt of sampleArcPolyline(a, 6)) {
      includePt(pt.x, pt.y, Math.max(4, a.lineWidth / 2));
    }
  }
  for (const p of snapshot.pads) {
    const b = padBoundingBox(p);
    includePt(b.minX, b.minY, 4);
    includePt(b.maxX, b.maxY, 4);
  }
  for (const v of snapshot.vias ?? []) {
    includePt(v.x, v.y, Math.max(8, v.diameter / 2));
  }
  for (const s of snapshot.strings) {
    if (!isSilkscreenLayer(s.layer)) continue;
    const b = estimateStringBoundingBox(s);
    includePt(b.minX, b.minY, 4);
    includePt(b.maxX, b.maxY, 4);
  }
  for (const c of snapshot.components ?? []) {
    includePt(c.x, c.y, 45);
  }

  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) {
    return `<svg class="pcb-svg" viewBox="0 0 400 150" xmlns="http://www.w3.org/2000/svg">
      <text x="200" y="78" text-anchor="middle" fill="#64748b" font-size="12">载入工程或演示快照以预览 2D PCB 拓扑雷达</text>
    </svg>`;
  }

  const rawW = Math.max(120, maxX - minX);
  const rawH = Math.max(90, maxY - minY);
  const marginX = rawW * 0.11;
  const marginY = rawH * 0.14;
  const vbX = minX - marginX;
  const vbY = minY - marginY;
  const vbW = rawW + marginX * 2;
  const vbH = rawH + marginY * 2;
  const gridStep = Math.max(25, Math.pow(10, Math.floor(Math.log10(Math.max(vbW, vbH) / 8))));
  const strokeUnit = Math.max(1.2, Math.min(vbW, vbH) * 0.008);

  const errorPrimIds = new Set<string>();
  const warnPrimIds = new Set<string>();
  for (const f of audit?.findings ?? []) {
    if (!f.primitiveId) continue;
    if (f.severity === "error") errorPrimIds.add(f.primitiveId);
    else if (f.severity === "warning") warnPrimIds.add(f.primitiveId);
  }

  const parts: string[] = [];
  parts.push(
    `<svg class="pcb-svg" viewBox="${vbX.toFixed(1)} ${vbY.toFixed(1)} ${vbW.toFixed(1)} ${vbH.toFixed(1)}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">`,
  );
  parts.push(`<defs>
    <pattern id="pcbGrid" width="${gridStep}" height="${gridStep}" patternUnits="userSpaceOnUse">
      <path d="M ${gridStep} 0 L 0 0 0 ${gridStep}" fill="none" stroke="rgba(148,163,184,0.08)" stroke-width="${(strokeUnit * 0.45).toFixed(2)}" />
    </pattern>
    <filter id="neonGlow" x="-35%" y="-35%" width="170%" height="170%">
      <feGaussianBlur stdDeviation="${(strokeUnit * 1.8).toFixed(2)}" result="blur" />
      <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
    </filter>
  </defs>`);

  // Grid backdrop
  parts.push(
    `<rect x="${vbX.toFixed(1)}" y="${vbY.toFixed(1)}" width="${vbW.toFixed(1)}" height="${vbH.toFixed(1)}" fill="url(#pcbGrid)" />`,
  );

  // Board outline (explicit or soft inferred boundary)
  if (snapshot.boardOutline && snapshot.boardOutline.length > 0) {
    for (const o of snapshot.boardOutline) {
      if (o.points.length < 2) continue;
      const pts = o.points.map((pt) => `${pt.x.toFixed(1)},${(-pt.y).toFixed(1)}`).join(" ");
      const tag = o.closed !== false ? "polygon" : "polyline";
      parts.push(
        `<${tag} points="${pts}" fill="rgba(15,23,42,0.55)" stroke="#f59e0b" stroke-width="${(strokeUnit * 1.1).toFixed(2)}" stroke-dasharray="${(strokeUnit * 3).toFixed(1)} ${(strokeUnit * 1.8).toFixed(1)}" data-prim-id="${esc(o.primitiveId)}" data-prim-info="板框 ${esc(o.primitiveId)}" />`,
      );
    }
  } else {
    const bx = minX - rawW * 0.04;
    const by = minY - rawH * 0.05;
    const bw = rawW * 1.08;
    const bh = rawH * 1.1;
    parts.push(
      `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="${(strokeUnit * 3).toFixed(1)}" fill="rgba(15,23,42,0.48)" stroke="rgba(100,116,139,0.32)" stroke-width="${(strokeUnit * 0.7).toFixed(2)}" stroke-dasharray="${(strokeUnit * 3).toFixed(1)} ${(strokeUnit * 2).toFixed(1)}" />`,
    );
  }

  // Functional Module Cluster soft zone halos
  if (showClusters) {
    const clusterPalette: Record<string, string> = {
      mcu_core: "rgba(56,189,248,0.18)",
      interface_protection: "rgba(245,158,11,0.16)",
      power_regulation: "rgba(16,185,129,0.16)",
      peripheral: "rgba(168,85,247,0.15)",
    };
    for (const mc of audit?.moduleClusters ?? []) {
      if (mc.componentIds.length < 2) continue;
      const r = Math.max(strokeUnit * 18, mc.spanMil * 0.42);
      const strokeCol = clusterPalette[mc.kind] ?? "rgba(148,163,184,0.14)";
      parts.push(
        `<circle class="cluster-halo" cx="${mc.centroid.x.toFixed(1)}" cy="${(-mc.centroid.y).toFixed(1)}" r="${r.toFixed(1)}" fill="none" stroke="${strokeCol}" stroke-width="${(strokeUnit * 0.85).toFixed(2)}" stroke-dasharray="${(strokeUnit * 2.5).toFixed(1)} ${(strokeUnit * 2).toFixed(1)}" pointer-events="none" />`,
      );
    }
  }

  // Component courtyards & designator labels
  const padLookup = new Map(snapshot.pads.map((p) => [p.primitiveId, p]));
  for (const c of snapshot.components ?? []) {
    let cMinX = Number.POSITIVE_INFINITY;
    let cMinY = Number.POSITIVE_INFINITY;
    let cMaxX = Number.NEGATIVE_INFINITY;
    let cMaxY = Number.NEGATIVE_INFINITY;
    for (const pid of c.padIds) {
      const p = padLookup.get(pid);
      if (!p) continue;
      const b = padBoundingBox(p);
      if (b.minX < cMinX) cMinX = b.minX;
      if (-b.maxY < cMinY) cMinY = -b.maxY;
      if (b.maxX > cMaxX) cMaxX = b.maxX;
      if (-b.minY > cMaxY) cMaxY = -b.minY;
    }
    if (!Number.isFinite(cMinX)) {
      cMinX = c.x - 35;
      cMaxX = c.x + 35;
      cMinY = -c.y - 25;
      cMaxY = -c.y + 25;
    } else {
      const padM = Math.max(10, strokeUnit * 2.2);
      cMinX -= padM;
      cMinY -= padM;
      cMaxX += padM;
      cMaxY += padM;
    }
    const isHi = highlighted.has(c.primitiveId);
    const isRep = repaired.has(c.primitiveId);
    const isErr = errorPrimIds.has(c.primitiveId);
    const isWarn = warnPrimIds.has(c.primitiveId);
    const stroke = isRep
      ? "#10b981"
      : isHi
        ? "#38bdf8"
        : isErr
          ? "rgba(251,113,133,0.85)"
          : isWarn
            ? "rgba(251,191,36,0.8)"
            : "rgba(148,163,184,0.38)";
    const info = `器件 ${c.designator}${c.name ? ` (${c.name})` : ""} · (${c.x}, ${c.y}) mil`;
    const fontSz = Math.max(strokeUnit * 3.2, Math.min((cMaxY - cMinY) * 0.28, vbH * 0.085));
    parts.push(
      `<g class="pcb-prim ${isHi ? "is-hi" : ""} ${isRep ? "is-repaired" : ""}" data-prim-id="${esc(c.primitiveId)}" data-prim-info="${esc(info)}">
        <rect x="${cMinX.toFixed(1)}" y="${cMinY.toFixed(1)}" width="${(cMaxX - cMinX).toFixed(1)}" height="${(cMaxY - cMinY).toFixed(1)}" rx="${(strokeUnit * 1.6).toFixed(1)}" fill="${isRep ? "rgba(16,185,129,0.14)" : isHi ? "rgba(56,189,248,0.12)" : "rgba(30,41,59,0.28)"}" stroke="${stroke}" stroke-width="${(strokeUnit * (isHi || isRep ? 1.2 : 0.65)).toFixed(2)}" />
        <text x="${((cMinX + cMaxX) / 2).toFixed(1)}" y="${(cMinY - strokeUnit * 1.1).toFixed(1)}" text-anchor="middle" fill="${isRep ? "#6ee7b7" : isHi ? "#7dd3fc" : "#94a3b8"}" font-size="${fontSz.toFixed(1)}" font-family="Consolas, monospace" font-weight="700">${esc(c.designator)}</text>
      </g>`,
    );
  }

  // Copper lines (bottom & inner first, then top)
  const orderedLines = [...snapshot.lines]
    .filter((l) => {
      if (!isCopperLayer(l.layer)) return false;
      if (l.layer === 1) return showTop;
      return showBottom;
    })
    .sort((a, b) => (a.layer === 1 ? 1 : 0) - (b.layer === 1 ? 1 : 0));

  for (const l of orderedLines) {
    const isHi = highlighted.has(l.primitiveId);
    const isRep = repaired.has(l.primitiveId);
    const isErr = errorPrimIds.has(l.primitiveId);
    const isWarn = warnPrimIds.has(l.primitiveId);

    let color = l.layer === 1 ? "#0ea5e9" : l.layer === 2 ? "#6366f1" : "#a855f7";
    if (isRep) color = "#10b981";
    else if (isErr) color = "#fb7185";
    else if (isWarn) color = "#fbbf24";
    if (isHi) color = "#38bdf8";

    const w = Math.max(l.lineWidth, strokeUnit * 1.35);
    const info = `导线 ${l.primitiveId} · 网络 ${l.net || "-"} · 线宽 ${l.lineWidth} mil · 层 L${l.layer}`;
    parts.push(
      `<line class="pcb-prim ${isHi ? "is-hi" : ""} ${isRep ? "is-repaired" : ""}" x1="${l.startX.toFixed(1)}" y1="${(-l.startY).toFixed(1)}" x2="${l.endX.toFixed(1)}" y2="${(-l.endY).toFixed(1)}" stroke="${color}" stroke-width="${w.toFixed(2)}" stroke-linecap="round" stroke-opacity="${isHi || isRep || isErr ? "0.96" : "0.78"}" ${isHi || isRep ? 'filter="url(#neonGlow)"' : ""} data-prim-id="${esc(l.primitiveId)}" data-prim-info="${esc(info)}" />`,
    );
  }

  // Copper arcs
  for (const a of snapshot.arcs ?? []) {
    if (!isCopperLayer(a.layer)) continue;
    if (a.layer === 1 && !showTop) continue;
    if (a.layer !== 1 && !showBottom) continue;
    const pts = sampleArcPolyline(a, 8)
      .map((pt) => `${pt.x.toFixed(1)},${(-pt.y).toFixed(1)}`)
      .join(" ");
    const isHi = highlighted.has(a.primitiveId);
    const color = isHi
      ? "#38bdf8"
      : errorPrimIds.has(a.primitiveId)
        ? "#fb7185"
        : a.layer === 1
          ? "#0ea5e9"
          : "#6366f1";
    const w = Math.max(a.lineWidth, strokeUnit * 1.35);
    const info = `圆弧 ${a.primitiveId} · 网络 ${a.net || "-"} · 线宽 ${a.lineWidth} mil`;
    parts.push(
      `<polyline class="pcb-prim ${isHi ? "is-hi" : ""}" points="${pts}" fill="none" stroke="${color}" stroke-width="${w.toFixed(2)}" stroke-linecap="round" data-prim-id="${esc(a.primitiveId)}" data-prim-info="${esc(info)}" />`,
    );
  }

  // Pads
  if (showPads) {
    for (const p of snapshot.pads) {
      const b = padBoundingBox(p);
      const w = Math.max(8, b.maxX - b.minX);
      const h = Math.max(8, b.maxY - b.minY);
      const x = p.x - w / 2;
      const y = -p.y - h / 2;
      const isHi = highlighted.has(p.primitiveId);
      const fill = isHi
        ? "#38bdf8"
        : p.layer === 12
          ? "#eab308"
          : p.layer === 1
            ? "#f59e0b"
            : "#818cf8";
      const info = `焊盘 ${p.padNumber ?? p.primitiveId} (${p.primitiveId}) · 网络 ${p.net || "-"} · (${p.x}, ${p.y}) mil`;
      parts.push(
        `<rect class="pcb-prim ${isHi ? "is-hi" : ""}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${Math.min(w, h, 8).toFixed(1)}" fill="${fill}" fill-opacity="${isHi ? "0.98" : "0.86"}" stroke="${isHi ? "#fff" : "rgba(15,23,42,0.8)"}" stroke-width="${(strokeUnit * 0.6).toFixed(2)}" ${isHi ? 'filter="url(#neonGlow)"' : ""} data-prim-id="${esc(p.primitiveId)}" data-prim-info="${esc(info)}" />`,
      );
    }

    // Vias
    for (const v of snapshot.vias ?? []) {
      const rOuter = Math.max(v.diameter / 2, strokeUnit * 2.1);
      const rHole = Math.max(v.holeDiameter / 2, rOuter * 0.45);
      const isHi = highlighted.has(v.primitiveId);
      const isErr = errorPrimIds.has(v.primitiveId);
      const ringColor = isHi ? "#38bdf8" : isErr ? "#fb7185" : "#fbbf24";
      const info = `过孔 ${v.primitiveId} · 网络 ${v.net || "-"} · 孔径/外径 ${v.holeDiameter}/${v.diameter} mil`;
      parts.push(
        `<g class="pcb-prim ${isHi ? "is-hi" : ""}" data-prim-id="${esc(v.primitiveId)}" data-prim-info="${esc(info)}">
          <circle cx="${v.x.toFixed(1)}" cy="${(-v.y).toFixed(1)}" r="${rOuter.toFixed(1)}" fill="${ringColor}" ${isHi || isErr ? 'filter="url(#neonGlow)"' : ""} />
          <circle cx="${v.x.toFixed(1)}" cy="${(-v.y).toFixed(1)}" r="${rHole.toFixed(1)}" fill="#090d16" />
        </g>`,
      );
    }
  }

  // Silkscreen labels
  if (showSilk) {
    for (const s of snapshot.strings) {
      if (!isSilkscreenLayer(s.layer)) continue;
      const b = estimateStringBoundingBox(s);
      const bw = Math.max(12, b.maxX - b.minX);
      const bh = Math.max(10, b.maxY - b.minY);
      const sx = b.minX;
      const sy = -b.maxY;
      const isHi = highlighted.has(s.primitiveId);
      const isRep = repaired.has(s.primitiveId);
      const isWarn = warnPrimIds.has(s.primitiveId) || errorPrimIds.has(s.primitiveId);
      const color = isRep ? "#34d399" : isHi ? "#38bdf8" : isWarn ? "#fcd34d" : "#e2e8f0";
      const fontSz = Math.max(strokeUnit * 3.8, Math.min(bh * 0.85, vbH * 0.11));
      const info = `丝印 "${s.text}" (${s.primitiveId}) · (${s.x}, ${s.y}) mil`;
      parts.push(
        `<g class="pcb-prim ${isHi ? "is-hi" : ""} ${isRep ? "is-repaired" : ""}" data-prim-id="${esc(s.primitiveId)}" data-prim-info="${esc(info)}">
          <rect x="${sx.toFixed(1)}" y="${sy.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="${(strokeUnit * 0.9).toFixed(1)}" fill="rgba(255,255,255,0.06)" stroke="${color}" stroke-width="${(strokeUnit * 0.55).toFixed(2)}" stroke-dasharray="${isWarn && !isRep ? `${(strokeUnit * 1.4).toFixed(1)} ${(strokeUnit * 1.1).toFixed(1)}` : "none"}" />
          <text x="${(sx + bw / 2).toFixed(1)}" y="${(sy + bh / 2 + fontSz * 0.34).toFixed(1)}" text-anchor="middle" fill="${color}" font-size="${fontSz.toFixed(1)}" font-family="Consolas, monospace" font-weight="700">${esc(s.text)}</text>
        </g>`,
      );
    }
  }

  // Finding radar markers + dual-highlight conflict link
  const hiCenters: Array<{ x: number; y: number }> = [];
  for (const id of highlighted) {
    const l = snapshot.lines.find((x) => x.primitiveId === id);
    if (l) hiCenters.push({ x: (l.startX + l.endX) / 2, y: -(l.startY + l.endY) / 2 });
    const p = snapshot.pads.find((x) => x.primitiveId === id);
    if (p) hiCenters.push({ x: p.x, y: -p.y });
    const v = (snapshot.vias ?? []).find((x) => x.primitiveId === id);
    if (v) hiCenters.push({ x: v.x, y: -v.y });
    const s = snapshot.strings.find((x) => x.primitiveId === id);
    if (s) hiCenters.push({ x: s.x, y: -s.y });
    const comp = (snapshot.components ?? []).find((x) => x.primitiveId === id);
    if (comp) hiCenters.push({ x: comp.x, y: -comp.y });
  }

  if (hiCenters.length >= 2) {
    parts.push(
      `<line x1="${hiCenters[0].x.toFixed(1)}" y1="${hiCenters[0].y.toFixed(1)}" x2="${hiCenters[1].x.toFixed(1)}" y2="${hiCenters[1].y.toFixed(1)}" stroke="#38bdf8" stroke-width="${(strokeUnit * 1.1).toFixed(2)}" stroke-dasharray="${(strokeUnit * 2.2).toFixed(1)} ${(strokeUnit * 1.5).toFixed(1)}" />`,
    );
  }

  const pulseR = Math.max(strokeUnit * 4.5, Math.min(vbW, vbH) * 0.048);
  for (const f of audit?.findings ?? []) {
    if (!f.position) continue;
    const fx = f.position.x;
    const fy = -f.position.y;
    const isHi = Boolean(f.primitiveId && highlighted.has(f.primitiveId));
    const col = f.severity === "error" ? "#fb7185" : f.severity === "warning" ? "#fbbf24" : "#38bdf8";
    parts.push(
      `<g class="radar-marker" data-prim-id="${esc(f.primitiveId ?? "")}" data-prim-info="${esc(`[${f.id}] ${f.message}`)}">
        <circle class="radar-ring ${isHi ? "is-hi" : ""}" cx="${fx.toFixed(1)}" cy="${fy.toFixed(1)}" r="${(isHi ? pulseR * 1.35 : pulseR).toFixed(1)}" fill="none" stroke="${isHi ? "#38bdf8" : col}" stroke-width="${(strokeUnit * 0.85).toFixed(2)}" />
        <circle cx="${fx.toFixed(1)}" cy="${fy.toFixed(1)}" r="${(strokeUnit * 1.45).toFixed(1)}" fill="${col}" />
      </g>`,
    );
  }

  for (const c of hiCenters) {
    parts.push(
      `<circle class="radar-focus" cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${(pulseR * 1.55).toFixed(1)}" fill="none" stroke="#38bdf8" stroke-width="${(strokeUnit * 1.15).toFixed(2)}" />`,
    );
  }

  parts.push(`</svg>`);
  return parts.join("\n");
}

export interface SchematicMapRenderOptions {
  snapshot: SchematicSnapshot;
  audit?: SchematicAuditReport | null;
  highlightedIds?: Set<string>;
}

/**
 * Render an interactive 2D SVG schematic circuit-topology fault map from `SchematicSnapshot`.
 * Highlights error/warning components, faulty net links (e.g. UART TX-TX short), and pulsing radar rings.
 */
export function renderSchematicMapSvg(options: SchematicMapRenderOptions): string {
  const { snapshot, audit } = options;
  const highlighted = options.highlightedIds ?? new Set<string>();
  const comps = snapshot.components ?? [];

  if (comps.length === 0) {
    return `<svg class="pcb-svg" viewBox="0 0 400 150" xmlns="http://www.w3.org/2000/svg">
      <text x="200" y="78" text-anchor="middle" fill="#64748b" font-size="12">暂无原理图器件数据</text>
    </svg>`;
  }

  // Assign deterministic layout positions for any component lacking (x, y)
  const positions = new Map<string, { x: number; y: number }>();
  comps.forEach((c, i) => {
    const cx = Number.isFinite(c.x) ? Number(c.x) : 140 + (i % 4) * 180;
    const cy = Number.isFinite(c.y) ? Number(c.y) : 180 + Math.floor(i / 4) * 160;
    positions.set(c.primitiveId, { x: cx, y: cy });
  });

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const pos of positions.values()) {
    const sx = pos.x;
    const sy = -pos.y;
    if (sx - 70 < minX) minX = sx - 70;
    if (sy - 45 < minY) minY = sy - 45;
    if (sx + 70 > maxX) maxX = sx + 70;
    if (sy + 45 > maxY) maxY = sy + 45;
  }

  const rawW = Math.max(240, maxX - minX);
  const rawH = Math.max(140, maxY - minY);
  const marginX = rawW * 0.1;
  const marginY = rawH * 0.16;
  const vbX = minX - marginX;
  const vbY = minY - marginY;
  const vbW = rawW + marginX * 2;
  const vbH = rawH + marginY * 2;
  const strokeUnit = Math.max(1.2, Math.min(vbW, vbH) * 0.008);

  const errSet = new Set<string>();
  const warnSet = new Set<string>();
  const faultNets = new Map<string, "error" | "warning" | "info">();
  for (const f of audit?.findings ?? []) {
    if (f.primitiveId) {
      if (f.severity === "error") errSet.add(f.primitiveId);
      else if (f.severity === "warning") warnSet.add(f.primitiveId);
    }
    if (f.secondaryPrimitiveId) {
      if (f.severity === "error") errSet.add(f.secondaryPrimitiveId);
      else if (f.severity === "warning") warnSet.add(f.secondaryPrimitiveId);
    }
    if (f.net) {
      const prev = faultNets.get(f.net);
      if (!prev || f.severity === "error" || (f.severity === "warning" && prev === "info")) {
        faultNets.set(f.net, f.severity);
      }
    }
  }

  const gridStep = Math.max(40, Math.pow(10, Math.floor(Math.log10(Math.max(vbW, vbH) / 7))));
  const parts: string[] = [];
  parts.push(
    `<svg class="pcb-svg" viewBox="${vbX.toFixed(1)} ${vbY.toFixed(1)} ${vbW.toFixed(1)} ${vbH.toFixed(1)}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">`,
  );
  parts.push(`<defs>
    <pattern id="schGrid" width="${gridStep}" height="${gridStep}" patternUnits="userSpaceOnUse">
      <path d="M ${gridStep} 0 L 0 0 0 ${gridStep}" fill="none" stroke="rgba(56,189,248,0.08)" stroke-width="${(strokeUnit * 0.45).toFixed(2)}" />
    </pattern>
    <filter id="schGlow" x="-35%" y="-35%" width="170%" height="170%">
      <feGaussianBlur stdDeviation="${(strokeUnit * 1.6).toFixed(2)}" result="blur" />
      <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
    </filter>
  </defs>`);
  parts.push(
    `<rect x="${vbX.toFixed(1)}" y="${vbY.toFixed(1)}" width="${vbW.toFixed(1)}" height="${vbH.toFixed(1)}" fill="url(#schGrid)" />`,
  );

  // Draw links between components sharing faulted non-ground/non-power nets or explicit finding pairs
  const drawnLinks = new Set<string>();
  for (const [net, sev] of faultNets.entries()) {
    if (/^(gnd|vss|agnd|pgnd|dgnd|\+5v|\+3v3|vdd|vcc|vbus|vin)$/i.test(net)) continue;
    const owners = comps.filter((c) => c.pins.some((p) => p.net.trim() === net));
    for (let i = 0; i < owners.length; i += 1) {
      for (let j = i + 1; j < owners.length; j += 1) {
        const a = owners[i];
        const b = owners[j];
        const key = `${a.primitiveId}|${b.primitiveId}|${net}`;
        if (drawnLinks.has(key)) continue;
        drawnLinks.add(key);
        const pa = positions.get(a.primitiveId)!;
        const pb = positions.get(b.primitiveId)!;
        const col = sev === "error" ? "#fb7185" : "#fbbf24";
        parts.push(
          `<line x1="${pa.x.toFixed(1)}" y1="${(-pa.y).toFixed(1)}" x2="${pb.x.toFixed(1)}" y2="${(-pb.y).toFixed(1)}" stroke="${col}" stroke-width="${(strokeUnit * 1.05).toFixed(2)}" stroke-dasharray="${(strokeUnit * 2.5).toFixed(1)} ${(strokeUnit * 1.5).toFixed(1)}" stroke-opacity="0.82" />`,
        );
        parts.push(
          `<text x="${((pa.x + pb.x) / 2).toFixed(1)}" y="${((-(pa.y + pb.y) / 2) - strokeUnit * 1.4).toFixed(1)}" text-anchor="middle" fill="${col}" font-size="${(strokeUnit * 3.8).toFixed(1)}" font-family="Consolas, monospace">${esc(net)}</text>`,
        );
      }
    }
  }

  // Draw explicit secondaryPrimitiveId conflict links
  for (const f of audit?.findings ?? []) {
    if (!f.primitiveId || !f.secondaryPrimitiveId) continue;
    const pa = positions.get(f.primitiveId);
    const pb = positions.get(f.secondaryPrimitiveId);
    if (!pa || !pb) continue;
    const col = f.severity === "error" ? "#fb7185" : "#fbbf24";
    parts.push(
      `<line x1="${pa.x.toFixed(1)}" y1="${(-pa.y).toFixed(1)}" x2="${pb.x.toFixed(1)}" y2="${(-pb.y).toFixed(1)}" stroke="${col}" stroke-width="${(strokeUnit * 1.4).toFixed(2)}" stroke-dasharray="${(strokeUnit * 2.2).toFixed(1)} ${(strokeUnit * 1.3).toFixed(1)}" />`,
    );
  }

  // Render component blocks
  const boxW = Math.max(82, rawW * 0.13);
  const boxH = Math.max(42, rawH * 0.135);
  for (const c of comps) {
    const pos = positions.get(c.primitiveId)!;
    const sx = pos.x;
    const sy = -pos.y;
    const isHi = highlighted.has(c.primitiveId);
    const isErr = errSet.has(c.primitiveId);
    const isWarn = warnSet.has(c.primitiveId);
    const stroke = isHi ? "#38bdf8" : isErr ? "#fb7185" : isWarn ? "#fbbf24" : "rgba(148,163,184,0.45)";
    const fill = isHi
      ? "rgba(56,189,248,0.18)"
      : isErr
        ? "rgba(244,63,94,0.12)"
        : isWarn
          ? "rgba(245,158,11,0.10)"
          : "rgba(19,28,49,0.85)";
    const label = c.name || c.value || "";
    const shortLabel = label.length > 13 ? `${label.slice(0, 12)}…` : label;
    const info = `器件 ${c.designator}${label ? ` (${label})` : ""} · ${c.pins.length} 引脚`;
    parts.push(
      `<g class="pcb-prim ${isHi ? "is-hi" : ""}" data-prim-id="${esc(c.primitiveId)}" data-prim-info="${esc(info)}">
        <rect x="${(sx - boxW / 2).toFixed(1)}" y="${(sy - boxH / 2).toFixed(1)}" width="${boxW.toFixed(1)}" height="${boxH.toFixed(1)}" rx="${(strokeUnit * 2.2).toFixed(1)}" fill="${fill}" stroke="${stroke}" stroke-width="${(strokeUnit * (isHi || isErr ? 1.3 : 0.85)).toFixed(2)}" ${isHi || isErr ? 'filter="url(#schGlow)"' : ""} />
        <text x="${sx.toFixed(1)}" y="${(sy - boxH * 0.08).toFixed(1)}" text-anchor="middle" fill="${isHi ? "#7dd3fc" : "#f1f5f9"}" font-size="${(strokeUnit * 4.8).toFixed(1)}" font-family="Consolas, monospace" font-weight="700">${esc(c.designator)}</text>
        <text x="${sx.toFixed(1)}" y="${(sy + boxH * 0.28).toFixed(1)}" text-anchor="middle" fill="#94a3b8" font-size="${(strokeUnit * 3.3).toFixed(1)}" font-family="Consolas, monospace">${esc(shortLabel)}</text>
      </g>`,
    );
    if (isErr || isWarn || isHi) {
      parts.push(
        `<circle class="radar-ring ${isHi ? "is-hi" : ""}" cx="${(sx + boxW / 2 - strokeUnit * 2).toFixed(1)}" cy="${(sy - boxH / 2 + strokeUnit * 2).toFixed(1)}" r="${(strokeUnit * 3.2).toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="${(strokeUnit * 0.9).toFixed(2)}" pointer-events="none" />`,
      );
      parts.push(
        `<circle cx="${(sx + boxW / 2 - strokeUnit * 2).toFixed(1)}" cy="${(sy - boxH / 2 + strokeUnit * 2).toFixed(1)}" r="${(strokeUnit * 1.4).toFixed(1)}" fill="${stroke}" pointer-events="none" />`,
      );
    }
  }

  parts.push(`</svg>`);
  return parts.join("\n");
}
