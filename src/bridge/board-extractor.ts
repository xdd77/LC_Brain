import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardSnapshot } from "../types/pcb.js";
import {
  detectCliExecutable,
  invokeCodeFile,
  listSessions,
  runDoctor,
} from "./cli-runner.js";

export interface ExtractBoardOptions {
  includeDrc?: boolean;
  sessionId?: string;
  timeoutMs?: number;
}

interface ExtractorErrorPayload {
  __lcBrainError: string;
  documentType?: number | null;
  message?: string;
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
  stackup,
  netRules,
  differentialPairs,
  drc,
};
`;
}

function isExtractorError(val: unknown): val is ExtractorErrorPayload {
  return (
    typeof val === "object" &&
    val !== null &&
    "__lcBrainError" in val &&
    typeof (val as ExtractorErrorPayload).__lcBrainError === "string"
  );
}

/**
 * Extract a complete read-only `BoardSnapshot` from the running JLCEDA Pro / EasyEDA Pro PCB tab.
 */
export async function extractBoardSnapshot(
  options: ExtractBoardOptions = {},
): Promise<BoardSnapshot> {
  const includeDrc = options.includeDrc ?? true;
  const timeoutMs = options.timeoutMs ?? 120_000;

  const detected = await detectCliExecutable();
  if (!detected) {
    throw new Error(
      "未检测到嘉立创 EDA 专业版（lceda-pro / easyeda-pro v4.1.70+），请先安装并开启客户端。",
    );
  }

  const doctor = await runDoctor(detected.executable);
  if (!doctor.ok || !doctor.value?.connected) {
    throw new Error(
      "嘉立创 EDA 专业版未运行或本地桥接未连接，请先打开嘉立创 EDA 客户端并打开需要体检的 PCB 工程。",
    );
  }

  const sessEnv = await listSessions(detected.executable);
  const sessions = sessEnv.ok && Array.isArray(sessEnv.value) ? sessEnv.value : [];
  if (sessions.length === 0) {
    throw new Error("未找到已打开的编辑器会话，请先在嘉立创 EDA 中打开 PCB 工程。");
  }

  const targetSession = options.sessionId
    ? sessions.find((s) => s.sessionId === options.sessionId)
    : sessions.find((s) => s.origin === "user") ?? sessions[0];

  if (!targetSession) {
    throw new Error(`未找到指定的编辑器会话：${options.sessionId}`);
  }

  const tempScriptPath = join(tmpdir(), `lc-brain-extract-${randomUUID()}.js`);
  try {
    await writeFile(tempScriptPath, buildExtractBoardScript({ includeDrc }), "utf-8");
    const envelope = await invokeCodeFile<BoardSnapshot | ExtractorErrorPayload>(
      detected.executable,
      targetSession.sessionId,
      tempScriptPath,
      timeoutMs,
    );

    if (!envelope.ok) {
      throw new Error(
        `JLCEDA CLI invoke 失败 [${envelope.error?.code ?? "UNKNOWN"}]: ${envelope.error?.message ?? "未知错误"}`,
      );
    }

    if (isExtractorError(envelope.value)) {
      if (envelope.value.__lcBrainError === "NOT_PCB_DOCUMENT") {
        throw new Error(
          `当前焦点文档不是 PCB（documentType=${String(envelope.value.documentType)}），请在嘉立创 EDA 中切换到 PCB 标签页后再执行体检。`,
        );
      }
      throw new Error(
        `提取板卡失败 [${envelope.value.__lcBrainError}]: ${envelope.value.message ?? ""}`,
      );
    }

    if (!envelope.value || typeof envelope.value !== "object") {
      throw new Error("JLCEDA CLI invoke 返回了空的板卡数据。");
    }

    return envelope.value;
  } finally {
    await rm(tempScriptPath, { force: true }).catch(() => {});
  }
}
