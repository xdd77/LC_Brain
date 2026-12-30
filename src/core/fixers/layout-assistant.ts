import { classifyNets } from "../../rules/net-classifier.js";
import type {
  AuditReport,
  BoardSnapshot,
  FixAction,
  FunctionalModuleCluster,
  PcbComponent,
  PcbPad,
  SkippedFixItem,
} from "../../types/pcb.js";
import {
  findSafeSilkscreenPosition,
  segmentToBoxDistanceMil,
} from "../geometry/clearance.js";
import {
  type BoundingBox2D,
  boxDistanceMil,
  getBoardOutlineSegments,
  isCopperLayer,
  isSilkscreenLayer,
  padBoundingBox,
} from "../geometry/primitives.js";

function normalizeReadableRotation(deg: number | undefined): {
  needsChange: boolean;
  normalizedDeg: number;
} {
  const raw = ((deg ?? 0) % 360 + 360) % 360;
  if (Math.abs(raw - 0) <= 2 || Math.abs(raw - 360) <= 2) {
    return { needsChange: false, normalizedDeg: 0 };
  }
  if (Math.abs(raw - 90) <= 2) {
    return { needsChange: false, normalizedDeg: 90 };
  }
  if (Math.abs(raw - 180) <= 20) {
    return { needsChange: true, normalizedDeg: 0 };
  }
  if (Math.abs(raw - 270) <= 20) {
    return { needsChange: true, normalizedDeg: 90 };
  }
  const dist0 = Math.min(raw, 360 - raw);
  const dist90 = Math.abs(raw - 90);
  return {
    needsChange: true,
    normalizedDeg: dist0 <= dist90 ? 0 : 90,
  };
}

function classifySeedRole(
  c: PcbComponent,
): FunctionalModuleCluster["kind"] | null {
  const des = c.designator.trim();
  const meta = `${c.name ?? ""} ${c.value ?? ""}`;
  if (
    /^(j|cn|usb|con|tvs|esd)\d*/i.test(des) ||
    /\b(type[-_]?c|usb|rj45|esd|tvs|usblc6|srv05|ch340|cp2102)\b/i.test(meta)
  ) {
    return "interface_protection";
  }
  if (
    /^(l)\d+/i.test(des) ||
    /\b(ldo|ams1117|me6211|xc6206|tps\d+|mp\d+|lm2596|buck|boost|dcdc|reg)\b/i.test(meta)
  ) {
    return "power_regulation";
  }
  if (/^(u|ic|y|x|xtal)\d+/i.test(des)) {
    return "mcu_core";
  }
  return null;
}

const CLUSTER_META: Record<
  FunctionalModuleCluster["kind"],
  { id: string; name: string }
> = {
  interface_protection: { id: "MOD-IFACE", name: "接口与静电防护模块" },
  power_regulation: { id: "MOD-POWER", name: "电源稳压与滤波模块" },
  mcu_core: { id: "MOD-CORE", name: "主控核心与时钟模块" },
  peripheral: { id: "MOD-PERIPH", name: "外设与状态指示模块" },
};

/**
 * Partition PCB components into functional circuit modules using netlist signal affinity
 * (excluding global ground nets so components don't collapse into a single blob).
 */
export function analyzeFunctionalModules(
  snapshot: BoardSnapshot,
): FunctionalModuleCluster[] {
  const components = snapshot.components ?? [];
  if (components.length === 0) return [];

  const padMap = new Map<string, PcbPad>(
    snapshot.pads.map((p) => [p.primitiveId, p]),
  );
  const allNets = Array.from(
    new Set(snapshot.pads.map((p) => p.net).filter(Boolean)),
  );
  const netCats = new Map(
    classifyNets(allNets).map((c) => [c.net, c.category]),
  );

  const netsByComp = new Map<string, string[]>();
  for (const c of components) {
    const nets = Array.from(
      new Set(
        c.padIds
          .map((id) => padMap.get(id)?.net ?? "")
          .filter((n) => n.length > 0 && netCats.get(n) !== "ground"),
      ),
    );
    netsByComp.set(c.primitiveId, nets);
  }

  const assigned = new Map<string, FunctionalModuleCluster["kind"]>();
  for (const c of components) {
    const role = classifySeedRole(c);
    if (role) assigned.set(c.primitiveId, role);
  }

  // Assign remaining passives/LEDs by strongest signal-net affinity to seeded anchors
  for (const c of components) {
    if (assigned.has(c.primitiveId)) continue;
    const des = c.designator.trim();
    if (/^(led|sw|key|bz|spk)\d*/i.test(des)) {
      assigned.set(c.primitiveId, "peripheral");
      continue;
    }

    const myNets = netsByComp.get(c.primitiveId) ?? [];
    const scores: Record<FunctionalModuleCluster["kind"], number> = {
      interface_protection: 0,
      power_regulation: 0,
      mcu_core: 0,
      peripheral: 0,
    };

    for (const other of components) {
      if (other.primitiveId === c.primitiveId) continue;
      const otherRole = assigned.get(other.primitiveId);
      if (!otherRole) continue;
      const otherNets = new Set(netsByComp.get(other.primitiveId) ?? []);
      for (const n of myNets) {
        if (!otherNets.has(n)) continue;
        // Signal nets bind tighter than shared global power rails
        const weight = netCats.get(n) === "power" ? 1 : 4;
        scores[otherRole] += weight;
      }
    }

    let bestRole: FunctionalModuleCluster["kind"] = "peripheral";
    let bestScore = 0;
    for (const role of [
      "interface_protection",
      "power_regulation",
      "mcu_core",
      "peripheral",
    ] as const) {
      if (scores[role] > bestScore) {
        bestScore = scores[role];
        bestRole = role;
      }
    }
    assigned.set(c.primitiveId, bestRole);
  }

  const grouped = new Map<FunctionalModuleCluster["kind"], PcbComponent[]>();
  for (const c of components) {
    const role = assigned.get(c.primitiveId) ?? "peripheral";
    const list = grouped.get(role) ?? [];
    list.push(c);
    grouped.set(role, list);
  }

  const clusters: FunctionalModuleCluster[] = [];
  for (const kind of [
    "mcu_core",
    "interface_protection",
    "power_regulation",
    "peripheral",
  ] as const) {
    const list = grouped.get(kind);
    if (!list || list.length === 0) continue;

    let sumX = 0;
    let sumY = 0;
    for (const c of list) {
      sumX += c.x;
      sumY += c.y;
    }
    const cx = Number((sumX / list.length).toFixed(1));
    const cy = Number((sumY / list.length).toFixed(1));
    let maxDist = 0;
    const netSet = new Set<string>();
    for (const c of list) {
      const d = Math.hypot(c.x - cx, c.y - cy);
      if (d > maxDist) maxDist = d;
      for (const n of netsByComp.get(c.primitiveId) ?? []) {
        netSet.add(n);
      }
    }

    clusters.push({
      id: CLUSTER_META[kind].id,
      name: CLUSTER_META[kind].name,
      kind,
      componentIds: list.map((c) => c.primitiveId),
      designators: list.map((c) => c.designator),
      keyNets: Array.from(netSet).slice(0, 6),
      centroid: { x: cx, y: cy },
      spanMil: Number((maxDist * 2).toFixed(1)),
    });
  }

  return clusters;
}

function computeComponentAabbAt(
  comp: PcbComponent,
  padMap: Map<string, PcbPad>,
  targetX: number,
  targetY: number,
): BoundingBox2D {
  const dx = targetX - comp.x;
  const dy = targetY - comp.y;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const pid of comp.padIds) {
    const p = padMap.get(pid);
    if (!p) continue;
    const b = padBoundingBox(p);
    if (b.minX + dx < minX) minX = b.minX + dx;
    if (b.minY + dy < minY) minY = b.minY + dy;
    if (b.maxX + dx > maxX) maxX = b.maxX + dx;
    if (b.maxY + dy > maxY) maxY = b.maxY + dy;
  }

  if (!Number.isFinite(minX)) {
    return {
      minX: targetX - 35,
      minY: targetY - 25,
      maxX: targetX + 35,
      maxY: targetY + 25,
    };
  }
  return { minX, minY, maxX, maxY };
}

function isComponentAlreadyRouted(
  comp: PcbComponent,
  padMap: Map<string, PcbPad>,
  snapshot: BoardSnapshot,
): string | null {
  const pads = comp.padIds
    .map((id) => padMap.get(id))
    .filter((p): p is PcbPad => Boolean(p));
  for (const pad of pads) {
    const box = padBoundingBox(pad);
    const expanded: BoundingBox2D = {
      minX: box.minX - 12,
      minY: box.minY - 12,
      maxX: box.maxX + 12,
      maxY: box.maxY + 12,
    };
    for (const line of snapshot.lines) {
      if (!isCopperLayer(line.layer)) continue;
      if (pad.layer !== 12 && line.layer !== pad.layer) continue;
      const startTouches =
        line.startX >= expanded.minX &&
        line.startX <= expanded.maxX &&
        line.startY >= expanded.minY &&
        line.startY <= expanded.maxY;
      const endTouches =
        line.endX >= expanded.minX &&
        line.endX <= expanded.maxX &&
        line.endY >= expanded.minY &&
        line.endY <= expanded.maxY;
      if (startTouches || endTouches) {
        return line.primitiveId;
      }
    }
  }
  return null;
}

const SNAP_DIRECTIONS = [
  { dx: 0, dy: 1 },
  { dx: 0, dy: -1 },
  { dx: -1, dy: 0 },
  { dx: 1, dy: 0 },
  { dx: Math.SQRT1_2, dy: Math.SQRT1_2 },
  { dx: -Math.SQRT1_2, dy: Math.SQRT1_2 },
  { dx: Math.SQRT1_2, dy: -Math.SQRT1_2 },
  { dx: -Math.SQRT1_2, dy: -Math.SQRT1_2 },
];

const SNAP_RADII_MIL = [75, 100, 128, 160, 195];

/**
 * Plan active layout improvements (`level === "layout"`):
 * 1. Safe pre-layout decoupling capacitor snap-to-IC-pin (skips routed or locked caps to never tear copper!)
 * 2. Full-board silkscreen rotation readability normalization (180°/270° -> 0°/90°) with 2D obstacle avoidance.
 */
export function planActiveLayoutAssistance(
  snapshot: BoardSnapshot,
  auditReport: AuditReport,
  alreadyPlannedSilkIds: Set<string>,
): { actions: FixAction[]; skipped: SkippedFixItem[] } {
  const actions: FixAction[] = [];
  const skipped: SkippedFixItem[] = [];
  const profile = auditReport.profile;

  const padMap = new Map<string, PcbPad>(
    snapshot.pads.map((p) => [p.primitiveId, p]),
  );
  const compMap = new Map<string, PcbComponent>(
    (snapshot.components ?? []).map((c) => [c.primitiveId, c]),
  );

  // ---------------------------------------------------------------------------
  // 1. Pre-layout Unrouted Decoupling Capacitor Snap
  // ---------------------------------------------------------------------------
  let decapActionIdx = 0;
  const scheduledCapIds = new Set<string>();
  const outlineSegs = getBoardOutlineSegments(snapshot.boardOutline);

  for (const insight of auditReport.decouplingInsights ?? []) {
    if (insight.status !== "far" || !insight.capPrimitiveId) continue;
    if (scheduledCapIds.has(insight.capPrimitiveId)) continue;

    const cap = compMap.get(insight.capPrimitiveId);
    const icPad = padMap.get(insight.icPadId);
    if (!cap || !icPad) continue;

    if (cap.primitiveLock) {
      skipped.push({
        primitiveId: cap.primitiveId,
        kind: "move_component",
        net: insight.powerNet,
        reason: `去耦电容 ${cap.designator} 已锁定（primitiveLock=true），跳过预布局吸附`,
      });
      continue;
    }

    const attachedLineId = isComponentAlreadyRouted(cap, padMap, snapshot);
    if (attachedLineId) {
      skipped.push({
        primitiveId: cap.primitiveId,
        kind: "move_component",
        net: insight.powerNet,
        limitingObstacleId: attachedLineId,
        limitingObstacleType: "line",
        reason: `去耦电容 ${cap.designator} 已连接走线 (${attachedLineId})，保护已有铜皮不自动拖拽器件；建议拆线后手动贴近 ${insight.icDesignator} 电源脚`,
      });
      continue;
    }

    const capPadSet = new Set(cap.padIds);
    const obstacleBoxes: BoundingBox2D[] = [];
    for (const p of snapshot.pads) {
      if (capPadSet.has(p.primitiveId)) continue;
      if (p.layer !== 12 && p.layer !== cap.layer) continue;
      obstacleBoxes.push(padBoundingBox(p));
    }
    for (const v of snapshot.vias ?? []) {
      const r = Math.max(0, v.diameter) / 2;
      obstacleBoxes.push({ minX: v.x - r, minY: v.y - r, maxX: v.x + r, maxY: v.y + r });
    }

    const clearanceReq = Math.max(16, profile.minClearanceMil * 2.5);
    let chosen: { x: number; y: number; distMil: number } | null = null;

    for (const radius of SNAP_RADII_MIL) {
      for (const dir of SNAP_DIRECTIONS) {
        const candX = Number((icPad.x + dir.dx * radius).toFixed(1));
        const candY = Number((icPad.y + dir.dy * radius).toFixed(1));
        const candBox = computeComponentAabbAt(cap, padMap, candX, candY);

        let safe = true;
        for (const obs of obstacleBoxes) {
          if (boxDistanceMil(candBox, obs) < clearanceReq) {
            safe = false;
            break;
          }
        }
        if (!safe) continue;

        for (const line of snapshot.lines) {
          if (!isCopperLayer(line.layer)) continue;
          if (line.layer !== cap.layer) continue;
          if (
            segmentToBoxDistanceMil(line.startX, line.startY, line.endX, line.endY, candBox) <
            line.lineWidth / 2 + profile.minClearanceMil + 6
          ) {
            safe = false;
            break;
          }
        }
        if (!safe) continue;

        for (const edge of outlineSegs) {
          if (
            segmentToBoxDistanceMil(edge.x1, edge.y1, edge.x2, edge.y2, candBox) <
            profile.minBoardEdgeClearanceMil + 8
          ) {
            safe = false;
            break;
          }
        }
        if (!safe) continue;

        chosen = {
          x: candX,
          y: candY,
          distMil: Number(Math.hypot(candX - icPad.x, candY - icPad.y).toFixed(1)),
        };
        break;
      }
      if (chosen) break;
    }

    if (chosen) {
      scheduledCapIds.add(cap.primitiveId);
      decapActionIdx += 1;
      actions.push({
        id: `FIX-DECAP-${decapActionIdx}`,
        tier: "safe_autofix",
        kind: "move_component",
        primitiveId: cap.primitiveId,
        designator: cap.designator,
        beforeX: cap.x,
        beforeY: cap.y,
        afterX: chosen.x,
        afterY: chosen.y,
        beforeRotation: cap.rotation ?? 0,
        afterRotation: cap.rotation ?? 0,
        targetAnchorLabel: `${insight.icDesignator} (${insight.powerNet})`,
        distanceAfterMil: chosen.distMil,
        reason: `预布局自动贴靠：将未布线去耦电容 ${cap.designator} 从 ${insight.distanceMil} mil 吸附至 ${insight.icDesignator} 电源引脚旁（新间距 ${chosen.distMil} mil，已避开周边焊盘与走线）`,
      });
    } else {
      skipped.push({
        primitiveId: cap.primitiveId,
        kind: "move_component",
        net: insight.powerNet,
        reason: `${insight.icDesignator} 电源脚周围 195 mil 内无充足空位放置 ${cap.designator}，需人工微调周边元件`,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Full-Board Silkscreen Orientation & Readability Normalization
  // ---------------------------------------------------------------------------
  let normSilkIdx = 0;
  for (const str of snapshot.strings) {
    if (!isSilkscreenLayer(str.layer)) continue;
    if (alreadyPlannedSilkIds.has(str.primitiveId)) continue;

    const rotCheck = normalizeReadableRotation(str.rotation);
    if (!rotCheck.needsChange) continue;

    if (str.primitiveLock) {
      skipped.push({
        primitiveId: str.primitiveId,
        kind: "move_silkscreen",
        reason: `丝印 "${str.text}" 已锁定，跳过朝向规范化`,
      });
      continue;
    }

    const candidate = findSafeSilkscreenPosition(
      str,
      snapshot,
      profile.silkToPadClearanceMil,
      { rotation: rotCheck.normalizedDeg },
    );
    if (!candidate) continue;

    normSilkIdx += 1;
    actions.push({
      id: `FIX-SILK-NORM-${normSilkIdx}`,
      tier: "safe_autofix",
      kind: "move_silkscreen",
      primitiveId: str.primitiveId,
      text: str.text,
      beforeX: str.x,
      beforeY: str.y,
      afterX: candidate.x,
      afterY: candidate.y,
      beforeRotation: str.rotation ?? 0,
      afterRotation: rotCheck.normalizedDeg,
      directionLabel: `${candidate.directionLabel} (${str.rotation ?? 0}°→${rotCheck.normalizedDeg}°)`,
      clearanceAfterMil: candidate.clearanceMil,
      reason: `全板丝印朝向规范化：将倒置/斜向位号 "${str.text}" 旋转 ${str.rotation ?? 0}° → ${rotCheck.normalizedDeg}° 易读方向，并保持 >= ${candidate.clearanceMil} mil 安全间距`,
    });
  }

  return { actions, skipped };
}
