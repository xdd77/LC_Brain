import type { BoardSnapshot, PcbLine, PcbString } from "../../types/pcb.js";
import {
  type BoundingBox2D,
  boxDistanceMil,
  estimateStringBoundingBox,
  getBoardOutlineSegments,
  padBoundingBox,
  padMatchesSilkLayer,
  pointToSegmentDistanceMil,
  sampleArcPolyline,
} from "./primitives.js";

export interface SafeLineWidthOptions {
  boardEdgeClearanceMil?: number;
}

export interface SafeLineWidthResult {
  maxSafeWidthMil: number;
  minEdgeClearanceMil: number;
  limitingObstacleId?: string;
  limitingObstacleType?: "line" | "arc" | "pad" | "via" | "board_edge";
}

export interface SafeSilkscreenCandidate {
  x: number;
  y: number;
  directionLabel: string;
  clearanceMil: number;
}

const EPS = 1e-9;

function orient2d(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function pointOnCollinearSegment(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number,
): boolean {
  return (
    px >= Math.min(ax, bx) - EPS &&
    px <= Math.max(ax, bx) + EPS &&
    py >= Math.min(ay, by) - EPS &&
    py <= Math.max(ay, by) + EPS
  );
}

function segmentsIntersect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
  x4: number,
  y4: number,
): boolean {
  const o1 = orient2d(x1, y1, x2, y2, x3, y3);
  const o2 = orient2d(x1, y1, x2, y2, x4, y4);
  const o3 = orient2d(x3, y3, x4, y4, x1, y1);
  const o4 = orient2d(x3, y3, x4, y4, x2, y2);

  if (((o1 > EPS && o2 < -EPS) || (o1 < -EPS && o2 > EPS)) && ((o3 > EPS && o4 < -EPS) || (o3 < -EPS && o4 > EPS))) {
    return true;
  }
  if (Math.abs(o1) <= EPS && pointOnCollinearSegment(x1, y1, x2, y2, x3, y3)) return true;
  if (Math.abs(o2) <= EPS && pointOnCollinearSegment(x1, y1, x2, y2, x4, y4)) return true;
  if (Math.abs(o3) <= EPS && pointOnCollinearSegment(x3, y3, x4, y4, x1, y1)) return true;
  if (Math.abs(o4) <= EPS && pointOnCollinearSegment(x3, y3, x4, y4, x2, y2)) return true;
  return false;
}

/**
 * Exact 2D Euclidean distance between two line segments in `mil`.
 */
export function segmentToSegmentDistanceMil(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
  x4: number,
  y4: number,
): number {
  if (segmentsIntersect(x1, y1, x2, y2, x3, y3, x4, y4)) {
    return 0;
  }
  return Math.min(
    pointToSegmentDistanceMil(x1, y1, x3, y3, x4, y4),
    pointToSegmentDistanceMil(x2, y2, x3, y3, x4, y4),
    pointToSegmentDistanceMil(x3, y3, x1, y1, x2, y2),
    pointToSegmentDistanceMil(x4, y4, x1, y1, x2, y2),
  );
}

function pointInsideBox(x: number, y: number, box: BoundingBox2D): boolean {
  return x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY;
}

/**
 * Exact 2D Euclidean distance from a segment to an axis-aligned bounding box in `mil`.
 */
export function segmentToBoxDistanceMil(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  box: BoundingBox2D,
): number {
  if (pointInsideBox(x1, y1, box) || pointInsideBox(x2, y2, box)) {
    return 0;
  }
  const dBottom = segmentToSegmentDistanceMil(
    x1,
    y1,
    x2,
    y2,
    box.minX,
    box.minY,
    box.maxX,
    box.minY,
  );
  const dRight = segmentToSegmentDistanceMil(
    x1,
    y1,
    x2,
    y2,
    box.maxX,
    box.minY,
    box.maxX,
    box.maxY,
  );
  const dTop = segmentToSegmentDistanceMil(
    x1,
    y1,
    x2,
    y2,
    box.maxX,
    box.maxY,
    box.minX,
    box.maxY,
  );
  const dLeft = segmentToSegmentDistanceMil(
    x1,
    y1,
    x2,
    y2,
    box.minX,
    box.maxY,
    box.minX,
    box.minY,
  );
  return Math.min(dBottom, dRight, dTop, dLeft);
}

function isSameNonEmptyNet(netA: string, netB: string): boolean {
  return netA.trim().length > 0 && netB.trim().length > 0 && netA === netB;
}

/**
 * Compute the maximum safe trace width (`mil`) for `line` without violating `minClearanceMil`
 * against any foreign-net copper line, arc, pad, or via on the same copper layer.
 */
export function computeMaxSafeLineWidthMil(
  line: PcbLine,
  snapshot: BoardSnapshot,
  minClearanceMil: number,
  options?: SafeLineWidthOptions,
): SafeLineWidthResult {
  let minAllowedWidth = Number.POSITIVE_INFINITY;
  let minEdgeClearance = Number.POSITIVE_INFINITY;
  let limitingObstacleId: string | undefined;
  let limitingObstacleType: SafeLineWidthResult["limitingObstacleType"];

  const recordCandidate = (
    allowedWidth: number,
    currentEdgeGap: number,
    id: string,
    kind: NonNullable<SafeLineWidthResult["limitingObstacleType"]>,
  ): void => {
    if (allowedWidth < minAllowedWidth) {
      minAllowedWidth = allowedWidth;
      minEdgeClearance = currentEdgeGap;
      limitingObstacleId = id;
      limitingObstacleType = kind;
    }
  };

  for (const other of snapshot.lines) {
    if (other.primitiveId === line.primitiveId) continue;
    if (other.layer !== line.layer) continue;
    if (isSameNonEmptyNet(line.net, other.net)) continue;

    const segDist = segmentToSegmentDistanceMil(
      line.startX,
      line.startY,
      line.endX,
      line.endY,
      other.startX,
      other.startY,
      other.endX,
      other.endY,
    );
    const halfOther = Math.max(0, other.lineWidth) / 2;
    const allowed = 2 * (segDist - halfOther - minClearanceMil);
    const currentGap = segDist - halfOther - Math.max(0, line.lineWidth) / 2;
    recordCandidate(allowed, currentGap, other.primitiveId, "line");
  }

  for (const arc of snapshot.arcs ?? []) {
    if (arc.primitiveId === line.primitiveId) continue;
    if (arc.layer !== line.layer) continue;
    if (isSameNonEmptyNet(line.net, arc.net)) continue;

    const pts = sampleArcPolyline(arc, 6);
    let minArcDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const d = segmentToSegmentDistanceMil(
        line.startX,
        line.startY,
        line.endX,
        line.endY,
        pts[i].x,
        pts[i].y,
        pts[i + 1].x,
        pts[i + 1].y,
      );
      if (d < minArcDist) minArcDist = d;
    }
    const halfArc = Math.max(0, arc.lineWidth) / 2;
    const allowed = 2 * (minArcDist - halfArc - minClearanceMil);
    const currentGap = minArcDist - halfArc - Math.max(0, line.lineWidth) / 2;
    recordCandidate(allowed, currentGap, arc.primitiveId, "arc");
  }

  for (const pad of snapshot.pads) {
    if (pad.layer !== 12 && pad.layer !== line.layer) continue;
    if (isSameNonEmptyNet(line.net, pad.net)) continue;

    const padDist = segmentToBoxDistanceMil(
      line.startX,
      line.startY,
      line.endX,
      line.endY,
      padBoundingBox(pad),
    );
    const allowed = 2 * (padDist - minClearanceMil);
    const currentGap = padDist - Math.max(0, line.lineWidth) / 2;
    recordCandidate(allowed, currentGap, pad.primitiveId, "pad");
  }

  for (const via of snapshot.vias ?? []) {
    if (isSameNonEmptyNet(line.net, via.net)) continue;

    const viaCenterDist = pointToSegmentDistanceMil(
      via.x,
      via.y,
      line.startX,
      line.startY,
      line.endX,
      line.endY,
    );
    const viaRadius = Math.max(0, via.diameter) / 2;
    const allowed = 2 * (viaCenterDist - viaRadius - minClearanceMil);
    const currentGap = viaCenterDist - viaRadius - Math.max(0, line.lineWidth) / 2;
    recordCandidate(allowed, currentGap, via.primitiveId, "via");
  }

  const edgeClearance = options?.boardEdgeClearanceMil ?? 0;
  if (edgeClearance > 0 && snapshot.boardOutline?.length) {
    const edgeSegs = getBoardOutlineSegments(snapshot.boardOutline);
    for (const seg of edgeSegs) {
      const edgeDist = segmentToSegmentDistanceMil(
        line.startX,
        line.startY,
        line.endX,
        line.endY,
        seg.x1,
        seg.y1,
        seg.x2,
        seg.y2,
      );
      const allowed = 2 * (edgeDist - edgeClearance);
      const currentGap = edgeDist - Math.max(0, line.lineWidth) / 2;
      recordCandidate(allowed, currentGap, seg.primitiveId, "board_edge");
    }
  }

  if (!Number.isFinite(minAllowedWidth)) {
    return {
      maxSafeWidthMil: Number.POSITIVE_INFINITY,
      minEdgeClearanceMil: Number.POSITIVE_INFINITY,
    };
  }

  return {
    maxSafeWidthMil: Math.max(0, Math.floor(minAllowedWidth * 10) / 10),
    minEdgeClearanceMil: Number(minEdgeClearance.toFixed(2)),
    limitingObstacleId,
    limitingObstacleType,
  };
}

const SEARCH_DIRECTIONS: Array<{ label: string; dx: number; dy: number }> = [
  { label: "右 (E)", dx: 1, dy: 0 },
  { label: "左 (W)", dx: -1, dy: 0 },
  { label: "上 (N)", dx: 0, dy: 1 },
  { label: "下 (S)", dx: 0, dy: -1 },
  { label: "右上 (NE)", dx: Math.SQRT1_2, dy: Math.SQRT1_2 },
  { label: "左上 (NW)", dx: -Math.SQRT1_2, dy: Math.SQRT1_2 },
  { label: "右下 (SE)", dx: Math.SQRT1_2, dy: -Math.SQRT1_2 },
  { label: "左下 (SW)", dx: -Math.SQRT1_2, dy: -Math.SQRT1_2 },
];

const SEARCH_RADII_MIL = [12, 24, 36, 50, 68, 90, 115, 145];

/**
 * Search 8 radial directions around `str` for the closest collision-free position
 * clearing all same-side pads, vias, and other same-layer silkscreen strings by `requiredClearanceMil`.
 */
export function findSafeSilkscreenPosition(
  str: PcbString,
  snapshot: BoardSnapshot,
  requiredClearanceMil: number,
  overrideDims?: { lineWidth?: number; fontSize?: number; rotation?: number },
): SafeSilkscreenCandidate | null {
  const obstacleBoxes: BoundingBox2D[] = [];

  for (const pad of snapshot.pads) {
    if (!padMatchesSilkLayer(pad.layer, str.layer)) continue;
    obstacleBoxes.push(padBoundingBox(pad));
  }

  for (const via of snapshot.vias ?? []) {
    const r = Math.max(0, via.diameter) / 2;
    obstacleBoxes.push({
      minX: via.x - r,
      minY: via.y - r,
      maxX: via.x + r,
      maxY: via.y + r,
    });
  }

  for (const other of snapshot.strings) {
    if (other.primitiveId === str.primitiveId) continue;
    if (other.layer !== str.layer) continue;
    obstacleBoxes.push(estimateStringBoundingBox(other));
  }

  // First check if in-place (0 shift) already satisfies clearance under new dimensions/rotation
  if (overrideDims?.rotation !== undefined || overrideDims?.fontSize !== undefined || overrideDims?.lineWidth !== undefined) {
    const inPlaceBox = estimateStringBoundingBox({
      ...str,
      lineWidth: overrideDims?.lineWidth ?? str.lineWidth,
      fontSize: overrideDims?.fontSize ?? str.fontSize,
      rotation: overrideDims?.rotation ?? str.rotation,
    });
    let minInPlace = Number.POSITIVE_INFINITY;
    for (const obs of obstacleBoxes) {
      const d = boxDistanceMil(inPlaceBox, obs);
      if (d < minInPlace) minInPlace = d;
      if (minInPlace < requiredClearanceMil) break;
    }
    if (minInPlace >= requiredClearanceMil) {
      return {
        x: Number(str.x.toFixed(2)),
        y: Number(str.y.toFixed(2)),
        directionLabel: "原地朝向规整",
        clearanceMil: Number.isFinite(minInPlace)
          ? Number(minInPlace.toFixed(2))
          : requiredClearanceMil,
      };
    }
  }

  for (const radius of SEARCH_RADII_MIL) {
    let bestAtRadius: SafeSilkscreenCandidate | null = null;

    for (const dir of SEARCH_DIRECTIONS) {
      const candX = Number((str.x + dir.dx * radius).toFixed(2));
      const candY = Number((str.y + dir.dy * radius).toFixed(2));
      const shiftedBox = estimateStringBoundingBox({
        ...str,
        x: candX,
        y: candY,
        lineWidth: overrideDims?.lineWidth ?? str.lineWidth,
        fontSize: overrideDims?.fontSize ?? str.fontSize,
        rotation: overrideDims?.rotation ?? str.rotation,
      });

      let minClearance = Number.POSITIVE_INFINITY;
      for (const obs of obstacleBoxes) {
        const d = boxDistanceMil(shiftedBox, obs);
        if (d < minClearance) {
          minClearance = d;
        }
        if (minClearance < requiredClearanceMil) {
          break;
        }
      }

      if (minClearance >= requiredClearanceMil) {
        if (!bestAtRadius || minClearance > bestAtRadius.clearanceMil) {
          bestAtRadius = {
            x: candX,
            y: candY,
            directionLabel: dir.label,
            clearanceMil: Number.isFinite(minClearance)
              ? Number(minClearance.toFixed(2))
              : requiredClearanceMil,
          };
        }
      }
    }

    if (bestAtRadius) {
      return bestAtRadius;
    }
  }

  return null;
}
