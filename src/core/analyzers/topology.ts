import type { BoardSnapshot, Finding, PcbPad, PcbVia } from "../../types/pcb.js";
import {
  angleBetweenVectorsDeg,
  isCopperLayer,
  lineLengthMil,
  padBoundingBox,
  pointToBoxDistanceMil,
  pointToSegmentDistanceMil,
} from "../geometry/primitives.js";

interface TraceSegment {
  primitiveId: string;
  isStraight: boolean;
  net: string;
  layer: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  lengthMil: number;
}

interface EndpointRef {
  seg: TraceSegment;
  x: number;
  y: number;
  /** Outgoing unit-like direction vector pointing into the segment from this endpoint. */
  dirX: number;
  dirY: number;
}

const ENDPOINT_SNAP_MIL = 1.0;
const MIN_CHECK_LEN_MIL = 0.5;
const MIN_ANGLE_SEG_LEN_MIL = 2.0;
const ACUTE_ANGLE_THRESHOLD_DEG = 75;

function padMatchesCopperLayer(padLayer: number, traceLayer: number): boolean {
  return padLayer === 12 || padLayer === traceLayer;
}

function isConnectedToPadOrVia(
  x: number,
  y: number,
  layer: number,
  pads: PcbPad[],
  vias: PcbVia[],
): boolean {
  for (const pad of pads) {
    if (!padMatchesCopperLayer(pad.layer, layer)) continue;
    const box = padBoundingBox(pad);
    if (pointToBoxDistanceMil(x, y, box) <= 2.0) {
      return true;
    }
  }
  for (const via of vias) {
    if (Math.hypot(x - via.x, y - via.y) <= via.diameter / 2 + 2.0) {
      return true;
    }
  }
  return false;
}

/**
 * Analyze electrical copper routing topology per `(net, layer)`:
 * 1. Dangling stubs (degree-1 trace ends that do not terminate on a pad, via, or T-junction).
 * 2. Acute angles (< 75°) between straight trace segments (acid traps / EMI discontinuities).
 */
export function analyzeTopology(snapshot: BoardSnapshot): Finding[] {
  const findings: Finding[] = [];
  const padsByNet = new Map<string, PcbPad[]>();
  const viasByNet = new Map<string, PcbVia[]>();

  for (const pad of snapshot.pads) {
    if (!pad.net) continue;
    const list = padsByNet.get(pad.net);
    if (list) list.push(pad);
    else padsByNet.set(pad.net, [pad]);
  }
  for (const via of snapshot.vias ?? []) {
    if (!via.net) continue;
    const list = viasByNet.get(via.net);
    if (list) list.push(via);
    else viasByNet.set(via.net, [via]);
  }

  const groups = new Map<string, TraceSegment[]>();
  for (const line of snapshot.lines) {
    if (!isCopperLayer(line.layer) || !line.net.trim()) continue;
    const len = lineLengthMil(line);
    if (len < MIN_CHECK_LEN_MIL) continue;
    const key = `${line.net}\0${line.layer}`;
    const seg: TraceSegment = {
      primitiveId: line.primitiveId,
      isStraight: true,
      net: line.net,
      layer: line.layer,
      startX: line.startX,
      startY: line.startY,
      endX: line.endX,
      endY: line.endY,
      lengthMil: len,
    };
    const list = groups.get(key);
    if (list) list.push(seg);
    else groups.set(key, [seg]);
  }

  for (const arc of snapshot.arcs ?? []) {
    if (!isCopperLayer(arc.layer) || !arc.net.trim()) continue;
    const len = Math.hypot(arc.endX - arc.startX, arc.endY - arc.startY);
    if (len < MIN_CHECK_LEN_MIL) continue;
    const key = `${arc.net}\0${arc.layer}`;
    const seg: TraceSegment = {
      primitiveId: arc.primitiveId,
      isStraight: false,
      net: arc.net,
      layer: arc.layer,
      startX: arc.startX,
      startY: arc.startY,
      endX: arc.endX,
      endY: arc.endY,
      lengthMil: len,
    };
    const list = groups.get(key);
    if (list) list.push(seg);
    else groups.set(key, [seg]);
  }

  let stubIdx = 0;
  let angleIdx = 0;

  for (const segs of groups.values()) {
    const net = segs[0].net;
    const layer = segs[0].layer;
    const netPads = padsByNet.get(net) ?? [];
    const netVias = viasByNet.get(net) ?? [];

    const endpoints: EndpointRef[] = [];
    for (const seg of segs) {
      endpoints.push({
        seg,
        x: seg.startX,
        y: seg.startY,
        dirX: seg.endX - seg.startX,
        dirY: seg.endY - seg.startY,
      });
      endpoints.push({
        seg,
        x: seg.endX,
        y: seg.endY,
        dirX: seg.startX - seg.endX,
        dirY: seg.startY - seg.endY,
      });
    }

    // 1. Dangling stubs
    for (const ep of endpoints) {
      let touchesOtherSegment = false;
      for (const other of segs) {
        if (other === ep.seg) continue;
        if (!other.isStraight) {
          if (
            Math.hypot(ep.x - other.startX, ep.y - other.startY) <= ENDPOINT_SNAP_MIL ||
            Math.hypot(ep.x - other.endX, ep.y - other.endY) <= ENDPOINT_SNAP_MIL
          ) {
            touchesOtherSegment = true;
            break;
          }
          continue;
        }
        const dist = pointToSegmentDistanceMil(
          ep.x,
          ep.y,
          other.startX,
          other.startY,
          other.endX,
          other.endY,
        );
        if (dist <= ENDPOINT_SNAP_MIL) {
          touchesOtherSegment = true;
          break;
        }
      }

      if (touchesOtherSegment) continue;
      if (isConnectedToPadOrVia(ep.x, ep.y, layer, netPads, netVias)) continue;

      stubIdx += 1;
      findings.push({
        id: `TOPO-STUB-${stubIdx}`,
        category: "topology",
        severity: "warning",
        tier: "manual_review",
        net,
        primitiveId: ep.seg.primitiveId,
        position: { x: Number(ep.x.toFixed(2)), y: Number(ep.y.toFixed(2)) },
        message: `网络 ${net} 存在悬空线头（Stub），端点 (${ep.x.toFixed(1)}, ${ep.y.toFixed(1)}) 未连接焊盘、过孔或其它导线`,
        recommendation: `确认是否为多余残段或漏打过孔；建议清理悬空线头以消除 EMI 天线隐患。`,
      });
    }

    // 2. Acute angles (< 75 deg) between straight segments
    const straightEps = endpoints.filter(
      (ep) => ep.seg.isStraight && ep.seg.lengthMil >= MIN_ANGLE_SEG_LEN_MIL,
    );
    const seenPairs = new Set<string>();

    for (let i = 0; i < straightEps.length; i += 1) {
      for (let j = i + 1; j < straightEps.length; j += 1) {
        const a = straightEps[i];
        const b = straightEps[j];
        if (a.seg === b.seg) continue;
        if (Math.hypot(a.x - b.x, a.y - b.y) > ENDPOINT_SNAP_MIL) continue;

        const pairKey = [a.seg.primitiveId, b.seg.primitiveId].sort().join("|");
        if (seenPairs.has(pairKey)) continue;

        const angle = angleBetweenVectorsDeg(a.dirX, a.dirY, b.dirX, b.dirY);
        if (angle > 1.0 && angle < ACUTE_ANGLE_THRESHOLD_DEG) {
          seenPairs.add(pairKey);
          angleIdx += 1;
          const vx = Number(((a.x + b.x) / 2).toFixed(2));
          const vy = Number(((a.y + b.y) / 2).toFixed(2));
          findings.push({
            id: `TOPO-ACUTE-${angleIdx}`,
            category: "topology",
            severity: "warning",
            tier: "manual_review",
            net,
            primitiveId: a.seg.primitiveId,
            position: { x: vx, y: vy },
            message: `网络 ${net} 导线 ${a.seg.primitiveId} 与 ${b.seg.primitiveId} 形成 ${angle.toFixed(1)}° 锐角（< ${ACUTE_ANGLE_THRESHOLD_DEG}°）`,
            recommendation: `建议改为 135° 钝角或圆弧过渡，避免酸蚀陷阱与高频信号反射。`,
          });
        }
      }
    }
  }

  return findings;
}
