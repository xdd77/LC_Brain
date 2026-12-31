import { parseJlcedaNetlistToPinMap } from "../../src/core/analyzers/netlist-parser.ts";
import type {
  BoardMutationAdapter,
  ComponentModifyPayload,
  SilkscreenModifyPayload,
} from "../../src/core/fixers/transaction-executor.js";
import { parsePolygonSourceToPoints } from "../../src/core/geometry/primitives.ts";
import type {
  BoardSnapshot,
  BoardStackup,
  DifferentialPairItem,
  DrcResult,
  FixActionResult,
  NetRuleEntry,
  PcbArc,
  PcbBoardOutline,
  PcbComponent,
  PcbLine,
  PcbPad,
  PcbPoint2D,
  PcbString,
  PcbVia,
  RgbaColor,
  SchematicComponent,
  SchematicSnapshot,
} from "../../src/types/pcb.js";

/**
 * Minimal structural typing of JLCEDA Pro (`lceda-pro` v4.1.128) host APIs
 * used by LC-Brain inside `.eext` extension & `SYS_IFrame` contexts.
 * Zero Node dependencies.
 */
export interface EdaLineObject {
  getState_PrimitiveId(): string;
  getState_PrimitiveType(): string;
  getState_Net(): string;
  getState_Layer(): number;
  getState_StartX(): number;
  getState_StartY(): number;
  getState_EndX(): number;
  getState_EndY(): number;
  getState_LineWidth(): number;
  getState_PrimitiveLock(): boolean;
}

export interface EdaArcObject {
  getState_PrimitiveId(): string;
  getState_PrimitiveType(): string;
  getState_Net(): string;
  getState_Layer(): number;
  getState_StartX(): number;
  getState_StartY(): number;
  getState_EndX(): number;
  getState_EndY(): number;
  getState_ArcAngle(): number;
  getState_LineWidth(): number;
  getState_PrimitiveLock(): boolean;
}

export interface EdaViaObject {
  getState_PrimitiveId(): string;
  getState_PrimitiveType(): string;
  getState_Net(): string;
  getState_X(): number;
  getState_Y(): number;
  getState_HoleDiameter(): number;
  getState_Diameter(): number;
  getState_ViaType(): string | number;
  getState_PrimitiveLock(): boolean;
}

export interface EdaPadObject {
  getState_PrimitiveId(): string;
  getState_Net(): string;
  getState_Layer(): number;
  getState_PadNumber(): string;
  getState_X(): number;
  getState_Y(): number;
  getState_Rotation(): number;
  getState_Pad(): unknown;
  getState_Hole(): unknown;
  getState_PrimitiveLock(): boolean;
}

export interface EdaStringObject {
  getState_PrimitiveId(): string;
  getState_Text(): string;
  getState_Layer(): number;
  getState_X(): number;
  getState_Y(): number;
  getState_FontSize(): number;
  getState_LineWidth(): number;
  getState_AlignMode(): number | string;
  getState_Rotation(): number;
  getState_Mirror(): boolean;
  getState_PrimitiveLock(): boolean;
}

export interface EdaPolygonObject {
  getSource?(): Array<number | string>;
  discretize?(options?: { step?: number }): Array<{ x: number; y: number }>;
}

export interface EdaPolylineObject {
  getState_PrimitiveId(): string;
  getState_Layer(): number;
  getState_Polygon(): EdaPolygonObject | undefined;
}

/**
 * JLCEDA Pro injects `eda` as a lexical binding in extension script scopes
 * rather than attaching it to `globalThis` (verified live on V4.1.128).
 */
declare const eda: EdaHostApi | undefined;

export interface EdaComponentPinObject {
  getState_PrimitiveId(): string;
}

export interface EdaComponentObject {
  getState_PrimitiveId(): string;
  getState_Designator?(): string;
  getState_Name?(): string;
  getState_SupplierId?(): string;
  getState_OtherProperty?(): Record<string, unknown> | undefined;
  getState_Layer(): number;
  getState_X(): number;
  getState_Y(): number;
  getState_Rotation?(): number;
  getState_PrimitiveLock?(): boolean;
  getAllPins?(): Promise<EdaComponentPinObject[]>;
}

export interface EdaSchPinObject {
  getState_PrimitiveId?(): string;
  getState_PinNumber?(): string;
  getState_PinName?(): string;
  getState_NoConnected?(): boolean;
}

export interface EdaSchComponentObject {
  getState_PrimitiveId(): string;
  getState_Designator?(): string;
  getState_Name?(): string;
  getState_SupplierId?(): string;
  getState_OtherProperty?(): Record<string, unknown> | undefined;
  getState_X?(): number;
  getState_Y?(): number;
  getAllPins?(): Promise<EdaSchPinObject[]>;
}

export interface EdaHostApi {
  sys_Environment?: {
    getEditorCurrentVersion(): string;
  };
  dmt_SelectControl: {
    getCurrentDocumentInfo(): Promise<{
      documentType: number;
      uuid: string;
      tabId?: string;
      parentProjectUuid?: string;
    } | undefined>;
  };
  dmt_Project?: {
    getCurrentProjectInfo(): Promise<{
      uuid?: string;
      friendlyName?: string;
      name?: string;
    } | undefined>;
  };
  dmt_EditorControl?: {
    zoomToSelectedPrimitives(tabId?: string): Promise<unknown>;
  };
  pcb_SelectControl?: {
    clearSelected(): Promise<unknown>;
    doSelectPrimitives(primitiveIds: string[]): Promise<unknown>;
  };
  sch_PrimitiveComponent?: {
    getAll(): Promise<EdaSchComponentObject[]>;
    getAllPinsByPrimitiveId?(id: string): Promise<EdaSchPinObject[]>;
  };
  sch_Netlist?: {
    getNetlist(type?: string): Promise<string>;
  };
  sch_SelectControl?: {
    clearSelected?(): Promise<unknown>;
    doSelectPrimitives(primitiveIds: string[]): Promise<unknown>;
  };
  pcb_PrimitiveLine: {
    getAll(): Promise<EdaLineObject[]>;
    get(id: string): Promise<EdaLineObject | undefined>;
    modify(id: string, property: { lineWidth?: number }): Promise<EdaLineObject | undefined>;
  };
  pcb_PrimitiveArc?: {
    getAll(): Promise<EdaArcObject[]>;
  };
  pcb_PrimitiveVia?: {
    getAll(): Promise<EdaViaObject[]>;
  };
  pcb_PrimitivePad: {
    getAll(): Promise<EdaPadObject[]>;
  };
  pcb_PrimitiveString: {
    getAll(): Promise<EdaStringObject[]>;
    get(id: string): Promise<EdaStringObject | undefined>;
    modify(id: string, property: SilkscreenModifyPayload): Promise<EdaStringObject | undefined>;
  };
  pcb_PrimitivePolyline?: {
    getAll(net?: string, layer?: number, primitiveLock?: boolean): Promise<EdaPolylineObject[]>;
  };
  pcb_PrimitiveComponent?: {
    getAll(): Promise<EdaComponentObject[]>;
    get?(id: string): Promise<EdaComponentObject | undefined>;
    getAllPinsByPrimitiveId?(id: string): Promise<EdaComponentPinObject[]>;
    modify?(
      id: string,
      property: { x?: number; y?: number; rotation?: number },
    ): Promise<EdaComponentObject | undefined>;
  };
  pcb_Layer?: {
    getStackup(): Promise<BoardStackup | undefined>;
  };
  pcb_Drc: {
    getNetRules(): Promise<NetRuleEntry[]>;
    getAllDifferentialPairs(): Promise<DifferentialPairItem[] | Record<string, DifferentialPairItem>>;
    checkDetailed(options?: { includeGroups?: boolean }): Promise<DrcResult>;
    createDifferentialPair(name: string, positiveNet: string, negativeNet: string): Promise<boolean>;
    createNetClass(name: string, nets: string[], color: RgbaColor): Promise<boolean>;
  };
  sys_IFrame?: {
    openIFrame(
      htmlFileName: string,
      width?: number,
      height?: number,
      id?: string,
      props?: {
        title?: string;
        minimizeButton?: boolean;
        maximizeButton?: boolean;
        grayscaleMask?: boolean;
      },
    ): Promise<boolean>;
    closeIFrame?(id?: string): Promise<boolean>;
  };
  sys_Message?: {
    showToastMessage(
      message: string,
      messageType?: "error" | "warn" | "info" | "success" | "question",
      timer?: number,
    ): void;
  };
  sys_Dialog?: {
    showInformationMessage(content: string, title?: string, buttonTitle?: string): void;
    showConfirmationMessage(
      content: string,
      title?: string,
      mainButtonTitle?: string,
      secondButtonTitle?: string,
      callbackFn?: (mainButtonClicked: boolean) => void,
    ): void;
  };
}

/**
 * Safely resolve the JLCEDA Pro `eda` object from:
 * 1. lexical `eda` binding (injected directly into extension script scope in V4.1.128),
 * 2. `globalThis.eda` / `window.eda`,
 * 3. `parent.eda` / `top.eda` (for `SYS_IFrame` contexts).
 */
export function resolveEdaGlobal(): EdaHostApi | null {
  try {
    if (typeof eda !== "undefined" && eda && typeof eda === "object") {
      return eda;
    }
  } catch {
    // ReferenceError in environments without lexical `eda`.
  }
  const g = globalThis as unknown as {
    eda?: EdaHostApi;
    window?: { eda?: EdaHostApi };
    parent?: { eda?: EdaHostApi };
    top?: { eda?: EdaHostApi };
  };
  if (g.eda && typeof g.eda === "object") {
    return g.eda;
  }
  if (g.window?.eda && typeof g.window.eda === "object") {
    return g.window.eda;
  }
  try {
    if (g.parent && g.parent !== g && g.parent.eda && typeof g.parent.eda === "object") {
      return g.parent.eda;
    }
  } catch {
    // Cross-origin parent access blocked — fall through.
  }
  try {
    if (g.top && g.top !== g && g.top.eda && typeof g.top.eda === "object") {
      return g.top.eda;
    }
  } catch {
    // Cross-origin top access blocked — run offline preview mode cleanly.
  }
  return null;
}

/**
 * Callback-to-Promise wrapper around JLCEDA's `SYS_Dialog.showConfirmationMessage`.
 */
export function confirmInEda(
  eda: EdaHostApi,
  content: string,
  title: string,
  mainButtonTitle = "确认",
  cancelButtonTitle = "取消",
): Promise<boolean> {
  if (!eda.sys_Dialog?.showConfirmationMessage) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    try {
      eda.sys_Dialog!.showConfirmationMessage(
        content,
        title,
        mainButtonTitle,
        cancelButtonTitle,
        (clicked) => resolve(Boolean(clicked)),
      );
    } catch {
      resolve(false);
    }
  });
}

/**
 * Read a complete `BoardSnapshot` directly in-process inside JLCEDA Pro (no CLI cold start).
 */
export async function extractLiveBoardSnapshotInEda(
  eda: EdaHostApi,
  options: { includeDrc?: boolean } = {},
): Promise<BoardSnapshot> {
  const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
  if (!doc || doc.documentType !== 3) {
    throw new Error(
      `当前焦点文档不是 PCB（documentType=${String(doc?.documentType ?? null)}），请先切换到 PCB 标签页后再点击体检。`,
    );
  }

  const editorVersion = String(eda.sys_Environment?.getEditorCurrentVersion() ?? "");
  let projectName: string | undefined;
  let projectUuid: string | undefined = doc.parentProjectUuid;
  if (eda.dmt_Project) {
    try {
      const info = await eda.dmt_Project.getCurrentProjectInfo();
      projectName = info?.friendlyName || info?.name;
      projectUuid = projectUuid || info?.uuid;
    } catch {
      // Optional metadata.
    }
  }

  const rawLines = (await eda.pcb_PrimitiveLine.getAll()) ?? [];
  const lines: PcbLine[] = rawLines.map((l) => ({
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

  let arcs: PcbArc[] = [];
  if (eda.pcb_PrimitiveArc) {
    try {
      const rawArcs = (await eda.pcb_PrimitiveArc.getAll()) ?? [];
      arcs = rawArcs.map((a) => ({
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
  }

  let vias: PcbVia[] = [];
  if (eda.pcb_PrimitiveVia) {
    try {
      const rawVias = (await eda.pcb_PrimitiveVia.getAll()) ?? [];
      vias = rawVias.map((v) => ({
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
  }

  const rawPads = (await eda.pcb_PrimitivePad.getAll()) ?? [];
  const pads: PcbPad[] = rawPads.map((p) => {
    const padShape = p.getState_Pad();
    let shapeType: string | undefined;
    let width: number | undefined;
    let height: number | undefined;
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

  const rawStrings = (await eda.pcb_PrimitiveString.getAll()) ?? [];
  const strings: PcbString[] = rawStrings.map((s) => ({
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

  let components: PcbComponent[] = [];
  if (eda.pcb_PrimitiveComponent?.getAll) {
    try {
      const rawComps = (await eda.pcb_PrimitiveComponent.getAll()) ?? [];
      for (const c of rawComps) {
        let padIds: string[] = [];
        try {
          const pins = c.getAllPins
            ? await c.getAllPins()
            : eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId
              ? await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(c.getState_PrimitiveId())
              : [];
          padIds = (pins ?? []).map((pin) => pin.getState_PrimitiveId()).filter(Boolean);
        } catch {
          padIds = [];
        }
        const other = c.getState_OtherProperty?.() ?? {};
        const rawVal = other.Value ?? other.value;
        components.push({
          primitiveId: c.getState_PrimitiveId(),
          designator: c.getState_Designator?.() ?? "",
          name: c.getState_Name?.() || undefined,
          value: rawVal !== undefined ? String(rawVal) : undefined,
          supplierId: c.getState_SupplierId?.() || undefined,
          layer: c.getState_Layer(),
          x: c.getState_X(),
          y: c.getState_Y(),
          rotation: c.getState_Rotation?.() ?? 0,
          primitiveLock: Boolean(c.getState_PrimitiveLock?.()),
          padIds,
        });
      }
    } catch {
      components = [];
    }
  }

  let boardOutline: PcbBoardOutline[] = [];
  if (eda.pcb_PrimitivePolyline?.getAll) {
    try {
      let rawPolys: EdaPolylineObject[] = [];
      try {
        rawPolys = (await eda.pcb_PrimitivePolyline.getAll("", 11)) ?? [];
      } catch {
        const allPolys = (await eda.pcb_PrimitivePolyline.getAll()) ?? [];
        rawPolys = allPolys.filter((pl) => pl.getState_Layer() === 11);
      }
      for (const pl of rawPolys) {
        if (pl.getState_Layer() !== 11) continue;
        const poly = pl.getState_Polygon();
        if (!poly) continue;
        let points: PcbPoint2D[] = [];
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
          points = parsePolygonSourceToPoints(poly.getSource());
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
  }

  let netRules: NetRuleEntry[] = [];
  try {
    netRules = (await eda.pcb_Drc.getNetRules()) ?? [];
  } catch {
    netRules = [];
  }

  let differentialPairs: DifferentialPairItem[] = [];
  try {
    const rawPairs = await eda.pcb_Drc.getAllDifferentialPairs();
    differentialPairs = Array.isArray(rawPairs)
      ? rawPairs
      : Object.values(rawPairs ?? {});
  } catch {
    differentialPairs = [];
  }

  let stackup: BoardStackup | undefined;
  if (eda.pcb_Layer) {
    try {
      stackup = await eda.pcb_Layer.getStackup();
    } catch {
      stackup = undefined;
    }
  }

  let drc: DrcResult | undefined;
  if (options.includeDrc ?? true) {
    try {
      drc = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
    } catch {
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
    projectUuid,
    projectName,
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
}

/**
 * Create a transactional `BoardMutationAdapter` backed directly by in-process `eda.*` APIs.
 * Never calls `save()`.
 */
export function createEdaMutationAdapter(eda: EdaHostApi): BoardMutationAdapter {
  return {
    async runDrc(): Promise<DrcResult> {
      const res = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
      return res ?? { state: "passed", totalCount: 0, failedItems: 0, violations: [] };
    },
    async createDifferentialPair(
      name: string,
      positiveNet: string,
      negativeNet: string,
    ): Promise<boolean> {
      return Boolean(await eda.pcb_Drc.createDifferentialPair(name, positiveNet, negativeNet));
    },
    async createNetClass(
      name: string,
      nets: string[],
      color: RgbaColor,
    ): Promise<boolean> {
      return Boolean(await eda.pcb_Drc.createNetClass(name, nets, color));
    },
    async modifyLineWidth(primitiveId: string, lineWidth: number): Promise<number | null> {
      await eda.pcb_PrimitiveLine.modify(primitiveId, { lineWidth });
      const refreshed = await eda.pcb_PrimitiveLine.get(primitiveId);
      return refreshed ? refreshed.getState_LineWidth() : null;
    },
    async modifySilkscreen(
      primitiveId: string,
      options: SilkscreenModifyPayload,
    ): Promise<SilkscreenModifyPayload | null> {
      await eda.pcb_PrimitiveString.modify(primitiveId, options);
      const refreshed = await eda.pcb_PrimitiveString.get(primitiveId);
      if (!refreshed) return null;
      return {
        x: refreshed.getState_X(),
        y: refreshed.getState_Y(),
        lineWidth: refreshed.getState_LineWidth(),
        fontSize: refreshed.getState_FontSize(),
        rotation: refreshed.getState_Rotation(),
      };
    },
    async modifyComponent(
      primitiveId: string,
      options: ComponentModifyPayload,
    ): Promise<ComponentModifyPayload | null> {
      if (!eda.pcb_PrimitiveComponent?.modify) return null;
      await eda.pcb_PrimitiveComponent.modify(primitiveId, options);
      const refreshed = eda.pcb_PrimitiveComponent.get
        ? await eda.pcb_PrimitiveComponent.get(primitiveId)
        : undefined;
      if (!refreshed) return null;
      return {
        x: refreshed.getState_X(),
        y: refreshed.getState_Y(),
        rotation: refreshed.getState_Rotation?.() ?? options.rotation,
      };
    },
  };
}

/**
 * Highlight and zoom to one or more PCB primitives on the live canvas.
 * Used both for single-finding focus and dual-object obstacle conflict focus
 * (`[primitiveId, limitingObstacleId]`).
 */
export async function focusPrimitivesInEda(
  eda: EdaHostApi,
  primitiveIds: Array<string | undefined>,
): Promise<{ ok: boolean; count: number; message: string }> {
  const ids = Array.from(
    new Set(
      primitiveIds
        .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        .map((id) => id.trim()),
    ),
  );
  if (ids.length === 0) {
    return { ok: false, count: 0, message: "当前项无可定位的图元 ID" };
  }
  if (!eda.pcb_SelectControl?.doSelectPrimitives) {
    return { ok: false, count: 0, message: "当前宿主不支持画布选中高亮 API" };
  }
  await eda.pcb_SelectControl.clearSelected?.();
  await eda.pcb_SelectControl.doSelectPrimitives(ids);
  if (eda.dmt_EditorControl?.zoomToSelectedPrimitives) {
    await eda.dmt_EditorControl.zoomToSelectedPrimitives();
  }
  return {
    ok: true,
    count: ids.length,
    message: ids.length > 1
      ? `已在画布双高亮冲突双方：${ids.join(" ⇄ ")}`
      : `已在画布高亮定位：${ids[0]}`,
  };
}

export interface BatchUndoResult {
  revertedCount: number;
  failedCount: number;
  details: string[];
}

/**
 * Reverse all applied graphic mutations from the last fix batch in reverse order,
 * verifying each primitive via `get()` read-back.
 */
export async function undoAppliedBatchInEda(
  eda: EdaHostApi,
  results: FixActionResult[],
): Promise<BatchUndoResult> {
  const adapter = createEdaMutationAdapter(eda);
  const reversible = results
    .filter(
      (r) =>
        r.status === "applied" &&
        (r.action.kind === "widen_line" ||
          r.action.kind === "move_silkscreen" ||
          r.action.kind === "move_component"),
    )
    .reverse();

  let revertedCount = 0;
  let failedCount = 0;
  const details: string[] = [];

  for (const item of reversible) {
    const action = item.action;
    try {
      if (action.kind === "widen_line") {
        const back = await adapter.modifyLineWidth(action.primitiveId, action.beforeWidthMil);
        if (back !== null && Math.abs(back - action.beforeWidthMil) <= 1e-2) {
          revertedCount += 1;
          details.push(`已撤销导线 ${action.primitiveId}：${action.targetWidthMil} → ${back} mil`);
        } else {
          failedCount += 1;
          details.push(`撤销导线 ${action.primitiveId} 校验不一致（实读 ${String(back)}）`);
        }
      } else if (action.kind === "move_silkscreen") {
        const payload: SilkscreenModifyPayload = {
          x: action.beforeX,
          y: action.beforeY,
          ...(action.beforeLineWidth !== undefined ? { lineWidth: action.beforeLineWidth } : {}),
          ...(action.beforeFontSize !== undefined ? { fontSize: action.beforeFontSize } : {}),
          ...(action.beforeRotation !== undefined ? { rotation: action.beforeRotation } : {}),
        };
        const back = await adapter.modifySilkscreen(action.primitiveId, payload);
        const ok =
          back !== null &&
          back.x !== undefined &&
          back.y !== undefined &&
          Math.abs(back.x - action.beforeX) <= 1e-1 &&
          Math.abs(back.y - action.beforeY) <= 1e-1;
        if (ok) {
          revertedCount += 1;
          details.push(`已撤销丝印 "${action.text}" 至 (${back.x}, ${back.y}) mil`);
        } else {
          failedCount += 1;
          details.push(`撤销丝印 "${action.text}" 校验不一致`);
        }
      } else if (action.kind === "move_component") {
        const back = adapter.modifyComponent
          ? await adapter.modifyComponent(action.primitiveId, {
              x: action.beforeX,
              y: action.beforeY,
              ...(action.beforeRotation !== undefined ? { rotation: action.beforeRotation } : {}),
            })
          : null;
        const ok =
          back !== null &&
          Math.abs(back.x - action.beforeX) <= 1e-1 &&
          Math.abs(back.y - action.beforeY) <= 1e-1;
        if (ok) {
          revertedCount += 1;
          details.push(`已撤销器件 ${action.designator} 至 (${back.x}, ${back.y}) mil`);
        } else {
          failedCount += 1;
          details.push(`撤销器件 ${action.designator} 校验不一致`);
        }
      }
    } catch (err) {
      failedCount += 1;
      details.push(`撤销 ${action.id} 失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { revertedCount, failedCount, details };
}

/**
 * Detect whether the currently focused JLCEDA Pro document is PCB (3), Schematic (1), or other.
 */
export async function detectActiveDocumentKindInEda(
  eda: EdaHostApi,
): Promise<"pcb" | "sch" | "other"> {
  const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
  if (doc?.documentType === 3) return "pcb";
  if (doc?.documentType === 1) return "sch";
  return "other";
}

/**
 * Extract a complete read-only `SchematicSnapshot` directly in-process inside JLCEDA Pro.
 * Always passes `"JLCEDA"` (never `"JLCEDA_PRO"`) to `eda.sch_Netlist.getNetlist()`.
 */
export async function extractLiveSchematicSnapshotInEda(
  eda: EdaHostApi,
): Promise<SchematicSnapshot> {
  const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
  if (!doc || doc.documentType !== 1) {
    throw new Error(
      `当前焦点文档不是原理图（documentType=${String(doc?.documentType ?? null)}），请先切换到原理图标签页。`,
    );
  }
  if (!eda.sch_PrimitiveComponent?.getAll) {
    throw new Error("当前宿主版本未提供 sch_PrimitiveComponent.getAll 接口。");
  }

  const editorVersion = String(eda.sys_Environment?.getEditorCurrentVersion() ?? "");
  let projectName: string | undefined;
  let projectUuid: string | undefined = doc.parentProjectUuid;
  if (eda.dmt_Project) {
    try {
      const info = await eda.dmt_Project.getCurrentProjectInfo();
      projectName = info?.friendlyName || info?.name;
      projectUuid = projectUuid || info?.uuid;
    } catch {
      // Optional metadata.
    }
  }

  let rawNetlist = "";
  try {
    rawNetlist = (await eda.sch_Netlist?.getNetlist?.("JLCEDA")) ?? "";
  } catch {
    rawNetlist = "";
  }
  const pinNetMap = parseJlcedaNetlistToPinMap(rawNetlist);

  const rawComps = (await eda.sch_PrimitiveComponent.getAll()) ?? [];
  const components: SchematicComponent[] = [];
  for (const c of rawComps) {
    const pid = c.getState_PrimitiveId();
    const designator = String(c.getState_Designator?.() ?? "");
    const other = c.getState_OtherProperty?.() ?? {};
    const rawVal = other.Value ?? other.value;
    const compNets = pinNetMap.get(designator.trim());

    let pins: SchematicComponent["pins"] = [];
    try {
      const rawPins = c.getAllPins
        ? await c.getAllPins()
        : eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId
          ? await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(pid)
          : [];
      pins = (rawPins ?? []).map((p) => {
        const pinNumber = String(p.getState_PinNumber?.() ?? "");
        return {
          primitiveId: p.getState_PrimitiveId?.(),
          pinNumber,
          pinName: String(p.getState_PinName?.() ?? ""),
          noConnected: Boolean(p.getState_NoConnected?.()),
          net: compNets?.get(pinNumber.trim()) ?? "",
        };
      });
    } catch {
      pins = [];
    }

    components.push({
      primitiveId: pid,
      designator,
      name: String(c.getState_Name?.() ?? "") || undefined,
      value: rawVal !== undefined ? String(rawVal) : undefined,
      supplierId: c.getState_SupplierId?.() || undefined,
      x: c.getState_X?.(),
      y: c.getState_Y?.(),
      pins,
    });
  }

  return {
    capturedAt: new Date().toISOString(),
    editorVersion,
    projectUuid,
    projectName,
    documentUuid: doc.uuid,
    components,
  };
}

/**
 * Highlight and zoom to schematic components on the active schematic sheet.
 */
export async function focusSchematicPrimitivesInEda(
  eda: EdaHostApi,
  primitiveIds: Array<string | undefined>,
): Promise<{ ok: boolean; count: number; message: string }> {
  const ids = Array.from(
    new Set(
      primitiveIds
        .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        .map((id) => id.trim()),
    ),
  );
  if (ids.length === 0) {
    return { ok: false, count: 0, message: "当前项无可定位的原理图图元 ID" };
  }
  if (!eda.sch_SelectControl?.doSelectPrimitives) {
    return { ok: false, count: 0, message: "当前宿主不支持原理图选中高亮 API" };
  }
  await eda.sch_SelectControl.clearSelected?.();
  await eda.sch_SelectControl.doSelectPrimitives(ids);
  if (eda.dmt_EditorControl?.zoomToSelectedPrimitives) {
    await eda.dmt_EditorControl.zoomToSelectedPrimitives();
  }
  return {
    ok: true,
    count: ids.length,
    message:
      ids.length > 1
        ? `已在原理图双高亮关联器件：${ids.join(" ⇄ ")}`
        : `已在原理图高亮定位：${ids[0]}`,
  };
}
