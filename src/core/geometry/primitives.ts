import type {
  LayerId,
  PcbArc,
  PcbBoardOutline,
  PcbLine,
  PcbPad,
  PcbPoint2D,
  PcbString,
} from "../../types/pcb.js";

export interface BoundingBox2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Return true if `layer` is an electrical copper layer in JLCEDA Pro (`EPCB_LayerId`).
 * TOP = 1, BOTTOM = 2, INNER_1..INNER_30 = 15..44.
 */
export function isCopperLayer(layer: LayerId): boolean {
  return layer === 1 || layer === 2 || (layer >= 15 && layer <= 44);
}

/**
 * Return true if `layer` is an internal copper layer (15..44).
 */
export function isInnerCopperLayer(layer: LayerId): boolean {
  return layer >= 15 && layer <= 44;
}

/**
 * Return true if `layer` is top or bottom silkscreen (3 or 4).
 */
export function isSilkscreenLayer(layer: LayerId): boolean {
  return layer === 3 || layer === 4;
}

/**
 * Return true if a pad on `padLayer` sits on the same board side as `silkLayer`.
 * Multi-layer pads (layer 12) appear on both sides.
 */
export function padMatchesSilkLayer(padLayer: LayerId, silkLayer: LayerId): boolean {
  if (padLayer === 12) return true;
  if (silkLayer === 3 && padLayer === 1) return true;
  if (silkLayer === 4 && padLayer === 2) return true;
  return false;
}

export function lineLengthMil(line: Pick<PcbLine, "startX" | "startY" | "endX" | "endY">): number {
  return Math.hypot(line.endX - line.startX, line.endY - line.startY);
}

/**
 * Exact arc length in mil from chord endpoints and included sweep angle in degrees.
 */
export function arcLengthMil(
  arc: Pick<PcbArc, "startX" | "startY" | "endX" | "endY" | "arcAngle">,
): number {
  const chord = Math.hypot(arc.endX - arc.startX, arc.endY - arc.startY);
  const absDeg = Math.abs(arc.arcAngle);
  if (chord === 0 || !Number.isFinite(absDeg) || absDeg < 1e-3) {
    return chord;
  }
  const clampedDeg = Math.min(absDeg, 359.999);
  const theta = (clampedDeg * Math.PI) / 180;
  const sinHalf = Math.sin(theta / 2);
  if (sinHalf < 1e-6) {
    return chord;
  }
  const radius = chord / (2 * sinHalf);
  return radius * theta;
}

/**
 * Sample an arc into `segments + 1` 2D polyline points from start to end.
 * Positive `arcAngle` sweeps counter-clockwise in standard Cartesian coords (Y-up).
 */
export function sampleArcPolyline(
  arc: Pick<PcbArc, "startX" | "startY" | "endX" | "endY" | "arcAngle">,
  segments = 6,
): PcbPoint2D[] {
  const n = Math.max(1, Math.floor(segments));
  const dx = arc.endX - arc.startX;
  const dy = arc.endY - arc.startY;
  const chord = Math.hypot(dx, dy);
  const absDeg = Math.abs(arc.arcAngle);

  if (chord <= 1e-6 || !Number.isFinite(absDeg) || absDeg < 1e-3) {
    return [
      { x: arc.startX, y: arc.startY },
      { x: arc.endX, y: arc.endY },
    ];
  }

  const clampedDeg = Math.min(absDeg, 359.999);
  const signedTheta = (Math.sign(arc.arcAngle) * clampedDeg * Math.PI) / 180;
  const halfTheta = Math.abs(signedTheta) / 2;
  const tanHalf = Math.tan(halfTheta);
  if (Math.abs(tanHalf) < 1e-6) {
    return [
      { x: arc.startX, y: arc.startY },
      { x: arc.endX, y: arc.endY },
    ];
  }

  const midX = (arc.startX + arc.endX) / 2;
  const midY = (arc.startY + arc.endY) / 2;
  // Center offset perpendicular to chord: for CCW (positive angle), center lies to the left for <180° and right for >180°.
  const hSigned = (chord / (2 * tanHalf)) * Math.sign(signedTheta);
  const perpX = -dy / chord;
  const perpY = dx / chord;
  const cx = midX + hSigned * perpX;
  const cy = midY + hSigned * perpY;

  const startAngle = Math.atan2(arc.startY - cy, arc.startX - cx);
  const radius = Math.hypot(arc.startX - cx, arc.startY - cy);

  const pts: PcbPoint2D[] = [{ x: arc.startX, y: arc.startY }];
  for (let i = 1; i < n; i += 1) {
    const a = startAngle + (signedTheta * i) / n;
    pts.push({
      x: cx + radius * Math.cos(a),
      y: cy + radius * Math.sin(a),
    });
  }
  pts.push({ x: arc.endX, y: arc.endY });
  return pts;
}

/**
 * Parse a JLCEDA `TPCB_PolygonSourceArray` into ordered 2D polyline points in PCB coordinates.
 * Handles `'R'` (top-left x,y with bottom edge y-h per JLCEDA `createPolygon` docs), `'CIRCLE'`, `'L'`, `'ARC'`, and `'CARC'`.
 */
export function parsePolygonSourceToPoints(source: Array<number | string>): PcbPoint2D[] {
  if (!Array.isArray(source) || source.length === 0) return [];

  if (source[0] === "R" && source.length >= 5) {
    const x = Number(source[1]);
    const y = Number(source[2]);
    const w = Number(source[3]);
    const h = Number(source[4]);
    const rotDeg = Number(source[5] ?? 0);
    if (![x, y, w, h].every(Number.isFinite)) return [];
    const corners: PcbPoint2D[] = [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y - h },
      { x, y: y - h },
    ];
    if (Number.isFinite(rotDeg) && Math.abs(rotDeg) > 1e-6) {
      const rad = (rotDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      return corners.map((c) => {
        const dx = c.x - x;
        const dy = c.y - y;
        return {
          x: x + dx * cos - dy * sin,
          y: y + dx * sin + dy * cos,
        };
      });
    }
    return corners;
  }

  if (source[0] === "CIRCLE" && source.length >= 4) {
    const cx = Number(source[1]);
    const cy = Number(source[2]);
    const r = Number(source[3]);
    if (![cx, cy, r].every(Number.isFinite) || r <= 0) return [];
    const segs = 16;
    const pts: PcbPoint2D[] = [];
    for (let i = 0; i < segs; i += 1) {
      const a = (2 * Math.PI * i) / segs;
      pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
    return pts;
  }

  const pts: PcbPoint2D[] = [];
  let i = 0;
  let mode: "L" | "ARC" | "CARC" = "L";

  while (i < source.length) {
    const token = source[i];
    if (typeof token === "string") {
      if (token === "L" || token === "ARC" || token === "CARC") {
        mode = token;
      } else {
        break;
      }
      i += 1;
      continue;
    }

    if (mode === "L") {
      if (i + 1 >= source.length) break;
      const x = Number(source[i]);
      const y = Number(source[i + 1]);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        pts.push({ x, y });
      }
      i += 2;
    } else {
      // ARC / CARC: arcAngle endX endY (following current start point)
      if (i + 2 >= source.length) break;
      const arcAngle = Number(source[i]);
      const endX = Number(source[i + 1]);
      const endY = Number(source[i + 2]);
      const prev = pts[pts.length - 1];
      if (prev && [arcAngle, endX, endY].every(Number.isFinite)) {
        const sampled = sampleArcPolyline(
          { startX: prev.x, startY: prev.y, endX, endY, arcAngle },
          6,
        );
        for (let k = 1; k < sampled.length; k += 1) {
          pts.push(sampled[k]);
        }
      } else if (Number.isFinite(endX) && Number.isFinite(endY)) {
        pts.push({ x: endX, y: endY });
      }
      i += 3;
      mode = "L";
    }
  }

  return pts;
}

export interface OutlineSegment2D {
  primitiveId: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/**
 * Flatten board outline polylines into individual 2D edge segments.
 */
export function getBoardOutlineSegments(outlines?: PcbBoardOutline[]): OutlineSegment2D[] {
  const segs: OutlineSegment2D[] = [];
  for (const outline of outlines ?? []) {
    const pts = outline.points;
    if (!pts || pts.length < 2) continue;
    for (let i = 0; i < pts.length - 1; i += 1) {
      segs.push({
        primitiveId: outline.primitiveId,
        x1: pts[i].x,
        y1: pts[i].y,
        x2: pts[i + 1].x,
        y2: pts[i + 1].y,
      });
    }
    const closed = outline.closed !== false;
    if (closed && pts.length >= 3) {
      const first = pts[0];
      const last = pts[pts.length - 1];
      if (Math.hypot(first.x - last.x, first.y - last.y) > 1e-4) {
        segs.push({
          primitiveId: outline.primitiveId,
          x1: last.x,
          y1: last.y,
          x2: first.x,
          y2: first.y,
        });
      }
    }
  }
  return segs;
}

export function pointToSegmentDistanceMil(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) {
    return Math.hypot(px - x1, py - y1);
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

/**
 * Interior angle between two 2D vectors in degrees [0, 180].
 */
export function angleBetweenVectorsDeg(
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const magA = Math.hypot(ax, ay);
  const magB = Math.hypot(bx, by);
  if (magA <= 1e-9 || magB <= 1e-9) {
    return 180;
  }
  const dot = ax * bx + ay * by;
  const cos = Math.max(-1, Math.min(1, dot / (magA * magB)));
  return (Math.acos(cos) * 180) / Math.PI;
}

function rotatedRectAabb(
  cx: number,
  cy: number,
  width: number,
  height: number,
  rotationDeg: number,
): BoundingBox2D {
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const hw = (width * cos + height * sin) / 2;
  const hh = (width * sin + height * cos) / 2;
  return {
    minX: cx - hw,
    minY: cy - hh,
    maxX: cx + hw,
    maxY: cy + hh,
  };
}

/**
 * Axis-aligned bounding box of a pad in `mil`.
 */
export function padBoundingBox(pad: PcbPad): BoundingBox2D {
  const w =
    pad.width && pad.width > 0
      ? pad.width
      : pad.holeDiameter && pad.holeDiameter > 0
        ? pad.holeDiameter + 16
        : 30;
  const h = pad.height && pad.height > 0 ? pad.height : w;
  return rotatedRectAabb(pad.x, pad.y, w, h, pad.rotation ?? 0);
}

/**
 * Conservative axis-aligned bounding box estimate for a silkscreen text string in `mil`.
 * Accounts for `EPCB_PrimitiveStringAlignMode` (1..9) and `rotation`.
 */
export function estimateStringBoundingBox(s: PcbString): BoundingBox2D {
  const fontH = s.fontSize && s.fontSize > 0 ? s.fontSize : 45;
  const textLen = Math.max(1, (s.text ?? "").trim().length);
  const w = textLen * fontH * 0.65;
  const h = fontH;

  // AlignMode 1..9:
  // 1: LEFT_TOP, 2: LEFT_MIDDLE, 3: LEFT_BOTTOM
  // 4: CENTER_TOP, 5: CENTER, 6: CENTER_BOTTOM
  // 7: RIGHT_TOP, 8: RIGHT_MIDDLE, 9: RIGHT_BOTTOM
  const align = typeof s.alignMode === "number" ? s.alignMode : 3;
  let dx = 0;
  let dy = 0;
  if (align >= 1 && align <= 3) dx = w / 2;
  else if (align >= 7 && align <= 9) dx = -w / 2;

  if (align === 1 || align === 4 || align === 7) dy = -h / 2;
  else if (align === 3 || align === 6 || align === 9) dy = h / 2;

  const rad = ((s.rotation ?? 0) * Math.PI) / 180;
  const cx = s.x + dx * Math.cos(rad) - dy * Math.sin(rad);
  const cy = s.y + dx * Math.sin(rad) + dy * Math.cos(rad);
  return rotatedRectAabb(cx, cy, w, h, s.rotation ?? 0);
}

/**
 * Euclidean edge-to-edge distance between two 2D AABBs (0 when overlapping or touching).
 */
export function boxDistanceMil(a: BoundingBox2D, b: BoundingBox2D): number {
  const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
  return Math.hypot(dx, dy);
}

export function pointToBoxDistanceMil(px: number, py: number, box: BoundingBox2D): number {
  const dx = Math.max(0, box.minX - px, px - box.maxX);
  const dy = Math.max(0, box.minY - py, py - box.maxY);
  return Math.hypot(dx, dy);
}
