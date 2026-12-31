import { parseJlcedaNetlistToPinMap } from "../core/analyzers/schematic-audit.js";
import type { SchematicSnapshot } from "../types/pcb.js";
import { invokeScriptInLiveSession } from "./cli-runner.js";

export interface ExtractSchematicOptions {
  sessionId?: string;
  timeoutMs?: number;
}

/**
 * Generate a self-contained JS async body for `lceda-pro invoke --code-file`
 * to extract active Schematic components, pin metadata, and raw JLCEDA netlist.
 */
export function buildExtractSchematicScript(): string {
  return `const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
if (!doc || doc.documentType !== 1) {
  return {
    __lcBrainError: "NOT_SCHEMATIC_DOCUMENT",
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

let rawNetlist = "";
try {
  if (eda.sch_Netlist && eda.sch_Netlist.getNetlist) {
    rawNetlist = (await eda.sch_Netlist.getNetlist("JLCEDA")) || "";
  }
} catch {
  rawNetlist = "";
}

const rawComps = (await eda.sch_PrimitiveComponent.getAll()) || [];
const components = [];
for (const c of rawComps) {
  const pid = c.getState_PrimitiveId ? c.getState_PrimitiveId() : "";
  const other = (c.getState_OtherProperty && c.getState_OtherProperty()) || {};
  const val = other.Value ?? other.value;
  let pins = [];
  try {
    const rawPins = c.getAllPins
      ? await c.getAllPins()
      : eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId
        ? await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(pid)
        : [];
    pins = (rawPins || []).map((p) => ({
      primitiveId: p.getState_PrimitiveId ? p.getState_PrimitiveId() : undefined,
      pinNumber: String((p.getState_PinNumber && p.getState_PinNumber()) || ""),
      pinName: String((p.getState_PinName && p.getState_PinName()) || ""),
      noConnected: Boolean(p.getState_NoConnected && p.getState_NoConnected()),
      net: "",
    }));
  } catch {
    pins = [];
  }
  components.push({
    primitiveId: pid,
    designator: String((c.getState_Designator && c.getState_Designator()) || ""),
    name: String((c.getState_Name && c.getState_Name()) || "") || undefined,
    value: val !== undefined ? String(val) : undefined,
    supplierId: (c.getState_SupplierId && c.getState_SupplierId()) || undefined,
    x: c.getState_X ? c.getState_X() : undefined,
    y: c.getState_Y ? c.getState_Y() : undefined,
    pins,
  });
}

return {
  capturedAt: new Date().toISOString(),
  editorVersion,
  projectUuid: doc.parentProjectUuid || projectInfo?.uuid,
  projectName: projectInfo?.friendlyName || projectInfo?.name,
  documentUuid: doc.uuid,
  rawNetlist,
  components,
};
`;
}

/**
 * Extract a complete read-only `SchematicSnapshot` from the active JLCEDA Pro Schematic tab.
 */
export async function extractSchematicSnapshot(
  options: ExtractSchematicOptions = {},
): Promise<SchematicSnapshot> {
  const raw = await invokeScriptInLiveSession<SchematicSnapshot & { rawNetlist?: string }>(
    buildExtractSchematicScript(),
    {
      sessionId: options.sessionId,
      timeoutMs: options.timeoutMs ?? 120_000,
    },
  );

  const pinNetMap = parseJlcedaNetlistToPinMap(raw.rawNetlist ?? "");
  const components = (raw.components ?? []).map((comp) => {
    const compNets = pinNetMap.get(comp.designator.trim());
    return {
      ...comp,
      pins: comp.pins.map((p) => ({
        ...p,
        net: p.net || compNets?.get(p.pinNumber.trim()) || "",
      })),
    };
  });

  return {
    capturedAt: raw.capturedAt,
    editorVersion: raw.editorVersion,
    projectUuid: raw.projectUuid,
    projectName: raw.projectName,
    documentUuid: raw.documentUuid,
    components,
  };
}
