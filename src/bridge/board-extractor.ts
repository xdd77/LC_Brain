import type { BoardSnapshot } from "../types/pcb.js";
import { invokeScriptInLiveSession } from "./cli-runner.js";

export interface ExtractBoardOptions {
  includeDrc?: boolean;
  sessionId?: string;
  timeoutMs?: number;
}

/**
 * Generate a single self-contained JS async body for `lceda-pro invoke --code-file`
 * to minimize CLI cold-start overhead by extracting the whole PCB in one shot.
 */
export function buildExtractBoardScript(options: { includeDrc: boolean }): string {
  const includeDrcLiteral = options.includeDrc ? "true" : "false";
  return `const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
if (!doc || doc.documentType !== 3) {
  return {
    __lcBrainError: "NOT_PCB_DOCUMENT",
    documentType: doc ? doc.documentType : null,
  };
}

const editorVersion = String(eda.sys_Environment.getEditorCurrentVersion() || "");
let projectInfo = null;
try {
  projectInfo = await eda.dmt_Project.getCurrentProjectInfo();
} catch {
  projectInfo = null;
}

const rawLines = await eda.pcb_PrimitiveLine.getAll();
const lines = (rawLines || []).map((l) => ({
  primitiveId: l.getState_PrimitiveId(),
  primitiveType: l.getState_PrimitiveType(),
  net: l.getState_Net() || "",
  layer: l.getState_Layer(),
  startX: l.getState_StartX(),
  startY: l.getState_StartY(),
  endX: l.getState_EndX(),
  endY: l.getState_EndY(),
  lineWidth: l.getState_LineWidth(),
  primitiveLock: Boolean(l.getState_PrimitiveLock()),
}));

let arcs = [];
try {
  const rawArcs = await eda.pcb_PrimitiveArc.getAll();
  arcs = (rawArcs || []).map((a) => ({
    primitiveId: a.getState_PrimitiveId(),
    primitiveType: a.getState_PrimitiveType(),
    net: a.getState_Net() || "",
    layer: a.getState_Layer(),
    startX: a.getState_StartX(),
    startY: a.getState_StartY(),
    endX: a.getState_EndX(),
    endY: a.getState_EndY(),
    arcAngle: a.getState_ArcAngle(),
    lineWidth: a.getState_LineWidth(),
    primitiveLock: Boolean(a.getState_PrimitiveLock()),
  }));
} catch {
  arcs = [];
}

let vias = [];
try {
  const rawVias = await eda.pcb_PrimitiveVia.getAll();
  vias = (rawVias || []).map((v) => ({
    primitiveId: v.getState_PrimitiveId(),
    primitiveType: v.getState_PrimitiveType(),
    net: v.getState_Net() || "",
    x: v.getState_X(),
    y: v.getState_Y(),
    holeDiameter: v.getState_HoleDiameter(),
    diameter: v.getState_Diameter(),
    viaType: v.getState_ViaType(),
    primitiveLock: Boolean(v.getState_PrimitiveLock()),
  }));
} catch {
  vias = [];
}

const rawPads = await eda.pcb_PrimitivePad.getAll();
const pads = (rawPads || []).map((p) => {
  const padShape = p.getState_Pad();
  let shapeType = undefined;
  let width = undefined;
  let height = undefined;
  if (Array.isArray(padShape) && padShape.length >= 2) {
    shapeType = String(padShape[0] || "");
    if (typeof padShape[1] === "number") width = padShape[1];
    if (typeof padShape[2] === "number") height = padShape[2];
    else if (width !== undefined) height = width;
  }
  const hole = p.getState_Hole();
  const holeDiameter =
    Array.isArray(hole) && typeof hole[1] === "number" ? hole[1] : undefined;

  return {
    primitiveId: p.getState_PrimitiveId(),
    net: p.getState_Net() || "",
    layer: p.getState_Layer(),
    padNumber: p.getState_PadNumber(),
    x: p.getState_X(),
    y: p.getState_Y(),
    rotation: p.getState_Rotation(),
    width,
    height,
    shapeType,
    holeDiameter,
    primitiveLock: Boolean(p.getState_PrimitiveLock()),
  };
});

const rawStrings = await eda.pcb_PrimitiveString.getAll();
const strings = (rawStrings || []).map((s) => ({
  primitiveId: s.getState_PrimitiveId(),
  text: s.getState_Text() || "",
  layer: s.getState_Layer(),
  x: s.getState_X(),
  y: s.getState_Y(),
  fontSize: s.getState_FontSize(),
  lineWidth: s.getState_LineWidth(),
  alignMode: s.getState_AlignMode(),
  rotation: s.getState_Rotation(),
  mirror: Boolean(s.getState_Mirror()),
  primitiveLock: Boolean(s.getState_PrimitiveLock()),
}));

let components = [];
try {
  if (eda.pcb_PrimitiveComponent && eda.pcb_PrimitiveComponent.getAll) {
    const rawComps = (await eda.pcb_PrimitiveComponent.getAll()) || [];
    for (const c of rawComps) {
      let padIds = [];
      try {
        const pins = c.getAllPins
          ? await c.getAllPins()
          : eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId
            ? await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(c.getState_PrimitiveId())
            : [];
        padIds = (pins || []).map((pin) => pin.getState_PrimitiveId()).filter(Boolean);
      } catch {
        padIds = [];
      }
      const other = (c.getState_OtherProperty && c.getState_OtherProperty()) || {};
      const val = other.Value ?? other.value;
      components.push({
        primitiveId: c.getState_PrimitiveId(),
        designator: (c.getState_Designator && c.getState_Designator()) || "",
        name: (c.getState_Name && c.getState_Name()) || undefined,
        value: val !== undefined ? String(val) : undefined,
        supplierId: (c.getState_SupplierId && c.getState_SupplierId()) || undefined,
        layer: c.getState_Layer(),
        x: c.getState_X(),
        y: c.getState_Y(),
        rotation: (c.getState_Rotation && c.getState_Rotation()) || 0,
        primitiveLock: Boolean(c.getState_PrimitiveLock && c.getState_PrimitiveLock()),
        padIds,
      });
    }
  }
} catch {
  components = [];
}

let boardOutline = [];
try {
  let rawPolys = [];
  if (eda.pcb_PrimitivePolyline && eda.pcb_PrimitivePolyline.getAll) {
    try {
      rawPolys = (await eda.pcb_PrimitivePolyline.getAll("", 11)) || [];
    } catch {
      const allPolys = (await eda.pcb_PrimitivePolyline.getAll()) || [];
      rawPolys = allPolys.filter((pl) => pl.getState_Layer() === 11);
    }
  }
  const parseOutlineSource = (src) => {
    if (!Array.isArray(src) || src.length === 0) return [];
    if (src[0] === "R" && src.length >= 5) {
      const x = Number(src[1]), y = Number(src[2]), w = Number(src[3]), h = Number(src[4]);
      const rot = Number(src[5] || 0);
      const pts = [{ x, y }, { x: x + w, y }, { x: x + w, y: y - h }, { x, y: y - h }];
      if (Math.abs(rot) > 1e-6) {
        const rad = (rot * Math.PI) / 180, c = Math.cos(rad), s = Math.sin(rad);
        return pts.map((p) => ({ x: x + (p.x - x) * c - (p.y - y) * s, y: y + (p.x - x) * s + (p.y - y) * c }));
      }
      return pts;
    }
    if (src[0] === "CIRCLE" && src.length >= 4) {
      const cx = Number(src[1]), cy = Number(src[2]), r = Number(src[3]);
      const out = [];
      for (let i = 0; i < 16; i += 1) {
        const a = (2 * Math.PI * i) / 16;
        out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
      }
      return out;
    }
    const pts = [];
    let i = 0, mode = "L";
    while (i < src.length) {
      const tok = src[i];
      if (typeof tok === "string") {
        if (tok === "L" || tok === "ARC" || tok === "CARC") { mode = tok; i += 1; continue; }
        break;
      }
      if (mode === "L" && i + 1 < src.length) {
        pts.push({ x: Number(src[i]), y: Number(src[i + 1]) });
        i += 2;
      } else if ((mode === "ARC" || mode === "CARC") && i + 2 < src.length) {
        pts.push({ x: Number(src[i + 1]), y: Number(src[i + 2]) });
        i += 3;
        mode = "L";
      } else {
        break;
      }
    }
    return pts;
  };
  for (const pl of rawPolys) {
    if (pl.getState_Layer && pl.getState_Layer() !== 11) continue;
    const poly = pl.getState_Polygon ? pl.getState_Polygon() : null;
    if (!poly) continue;
    let points = [];
    if (poly.discretize) {
      try {
        const disc = poly.discretize({ step: 50 });
        if (Array.isArray(disc) && disc.length >= 2) {
          points = disc.map((pt) => ({ x: pt.x, y: pt.y }));
        }
      } catch {
        points = [];
      }
    }
    if (points.length < 2 && poly.getSource) {
      points = parseOutlineSource(poly.getSource());
    }
    if (points.length >= 2) {
      boardOutline.push({
        primitiveId: pl.getState_PrimitiveId(),
        points,
        closed: true,
      });
    }
  }
} catch {
  boardOutline = [];
}

let netRules = [];
try {
  netRules = (await eda.pcb_Drc.getNetRules()) || [];
} catch {
  netRules = [];
}

let differentialPairs = [];
try {
  const rawPairs = await eda.pcb_Drc.getAllDifferentialPairs();
  differentialPairs = Array.isArray(rawPairs)
    ? rawPairs
    : Object.values(rawPairs || {});
} catch {
  differentialPairs = [];
}

let stackup = undefined;
try {
  stackup = await eda.pcb_Layer.getStackup();
} catch {
  stackup = undefined;
}

let drc = undefined;
if (${includeDrcLiteral}) {
  try {
    drc = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
  } catch (err) {
    drc = {
      state: "incomplete",
      totalCount: 0,
      failedItems: 1,
      violations: [],
    };
  }
}

return {
  capturedAt: new Date().toISOString(),
  editorVersion,
  projectUuid: doc.parentProjectUuid || projectInfo?.uuid,
  projectName: projectInfo?.friendlyName || projectInfo?.name,
  documentUuid: doc.uuid,
  lines,
  arcs,
  vias,
  pads,
  strings,
  components,
  boardOutline,
  stackup,
  netRules,
  differentialPairs,
  drc,
};
`;
}

/**
 * Extract a complete read-only `BoardSnapshot` from the running JLCEDA Pro / EasyEDA Pro PCB tab.
 */
export async function extractBoardSnapshot(
  options: ExtractBoardOptions = {},
): Promise<BoardSnapshot> {
  const includeDrc = options.includeDrc ?? true;
  return invokeScriptInLiveSession<BoardSnapshot>(
    buildExtractBoardScript({ includeDrc }),
    {
      sessionId: options.sessionId,
      timeoutMs: options.timeoutMs ?? 120_000,
    },
  );
}
