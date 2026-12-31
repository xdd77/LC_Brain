import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import JSZip from "jszip";
import {
  createEdaMutationAdapter,
  type EdaHostApi,
  extractLiveBoardSnapshotInEda,
  focusPrimitivesInEda,
  undoAppliedBatchInEda,
} from "../extension/src/eda-runtime.ts";
import {
  applyFixActionsToSnapshot,
  renderPcbMinimapSvg,
  renderSchematicMapSvg,
} from "../extension/src/pcb-minimap.ts";
import { runSchematicAudit } from "../dist/core/analyzers/schematic-audit.js";
import { runBoardAudit } from "../dist/core/audit-engine.js";
import { buildFixPlan } from "../dist/core/fixers/fix-planner.js";
import { executeFixPlanTransactional } from "../dist/core/fixers/transaction-executor.js";

function createMockEdaHost() {
  let lineWidth = 8;
  let silkPos = { x: 305, y: -300, lineWidth: 6, fontSize: 40 };
  const selectedIds: string[] = [];
  let zoomCalls = 0;

  const lineObj = {
    getState_PrimitiveId: () => "c1_pwr_neck",
    getState_PrimitiveType: () => "Line",
    getState_Net: () => "+5V",
    getState_Layer: () => 1,
    getState_StartX: () => 500,
    getState_StartY: () => -100,
    getState_EndX: () => 700,
    getState_EndY: () => -100,
    getState_LineWidth: () => lineWidth,
    getState_PrimitiveLock: () => false,
  };

  const padObj = {
    getState_PrimitiveId: () => "c1_pad_u1_1",
    getState_Net: () => "SIG1",
    getState_Layer: () => 1,
    getState_PadNumber: () => "1",
    getState_X: () => 300,
    getState_Y: () => -300,
    getState_Rotation: () => 0,
    getState_Pad: () => ["RECT", 40, 40],
    getState_Hole: () => null,
    getState_PrimitiveLock: () => false,
  };

  const silkObj = {
    getState_PrimitiveId: () => "c1_silk_u1",
    getState_Text: () => "U1",
    getState_Layer: () => 3,
    getState_X: () => silkPos.x,
    getState_Y: () => silkPos.y,
    getState_FontSize: () => silkPos.fontSize,
    getState_LineWidth: () => silkPos.lineWidth,
    getState_AlignMode: () => 5,
    getState_Rotation: () => 0,
    getState_Mirror: () => false,
    getState_PrimitiveLock: () => false,
  };

  const host: EdaHostApi = {
    sys_Environment: { getEditorCurrentVersion: () => "4.1.128" },
    dmt_SelectControl: {
      getCurrentDocumentInfo: async () => ({
        documentType: 3,
        uuid: "mock-pcb-doc",
        parentProjectUuid: "mock-proj",
      }),
    },
    dmt_Project: {
      getCurrentProjectInfo: async () => ({
        uuid: "mock-proj",
        friendlyName: "MockBoard",
      }),
    },
    dmt_EditorControl: {
      zoomToSelectedPrimitives: async () => {
        zoomCalls += 1;
        return {};
      },
    },
    pcb_SelectControl: {
      clearSelected: async () => {
        selectedIds.length = 0;
      },
      doSelectPrimitives: async (ids) => {
        selectedIds.push(...ids);
      },
    },
    pcb_PrimitiveLine: {
      getAll: async () => [lineObj],
      get: async (id) => (id === "c1_pwr_neck" ? lineObj : undefined),
      modify: async (id, prop) => {
        if (id === "c1_pwr_neck" && prop.lineWidth !== undefined) lineWidth = prop.lineWidth;
        return lineObj;
      },
    },
    pcb_PrimitivePad: { getAll: async () => [padObj] },
    pcb_PrimitiveString: {
      getAll: async () => [silkObj],
      get: async (id) => (id === "c1_silk_u1" ? silkObj : undefined),
      modify: async (id, prop) => {
        if (id === "c1_silk_u1") {
          if (prop.x !== undefined) silkPos.x = prop.x;
          if (prop.y !== undefined) silkPos.y = prop.y;
          if (prop.lineWidth !== undefined) silkPos.lineWidth = prop.lineWidth;
          if (prop.fontSize !== undefined) silkPos.fontSize = prop.fontSize;
        }
        return silkObj;
      },
    },
    pcb_PrimitivePolyline: {
      getAll: async (_net, layer) => {
        if (layer !== undefined && layer !== 11) return [];
        return [
          {
            getState_PrimitiveId: () => "mock_outline",
            getState_Layer: () => 11,
            getState_Polygon: () => ({
              getSource: () => ["R", 0, 1000, 1000, 1000, 0, 0],
            }),
          },
        ];
      },
    },
    pcb_Drc: {
      getNetRules: async () => [
        { type: "net", name: "+5V", Track: "default", "Safe Spacing": "default" },
      ],
      getAllDifferentialPairs: async () => [],
      checkDetailed: async () => ({
        state: "passed",
        totalCount: 0,
        failedItems: 0,
        violations: [],
      }),
      createDifferentialPair: async () => true,
      createNetClass: async () => true,
    },
  };

  return {
    host,
    getState: () => ({
      lineWidth,
      silkPos: { ...silkPos },
      selectedIds: [...selectedIds],
      zoomCalls,
    }),
  };
}

test("eda-runtime extracts snapshot, supports dual-object focus, applies fixes, and undoes cleanly", async () => {
  const { host, getState } = createMockEdaHost();

  const snapshot = await extractLiveBoardSnapshotInEda(host, { includeDrc: true });
  assert.equal(snapshot.projectName, "MockBoard");
  assert.equal(snapshot.lines.length, 1);
  assert.equal(snapshot.pads[0].width, 40);
  assert.equal(snapshot.boardOutline?.length, 1);
  assert.equal(snapshot.boardOutline?.[0].points.length, 4);

  // Dual-object conflict focus
  const focusRes = await focusPrimitivesInEda(host, ["c3_congested_line", "c3_neighbor_pad"]);
  assert.equal(focusRes.ok, true);
  assert.deepEqual(getState().selectedIds, ["c3_congested_line", "c3_neighbor_pad"]);
  assert.equal(getState().zoomCalls, 1);

  // Apply fix transactionally
  const audit = runBoardAudit(snapshot, {
    profileId: "jlc-2layer-free-1oz",
    powerOverrides: { "+5V": 2.0 },
  });
  const plan = buildFixPlan(snapshot, audit, { level: "safe" });
  const execReport = await executeFixPlanTransactional(plan, createEdaMutationAdapter(host));
  assert.equal(execReport.summary.applied, 3);
  assert.equal(getState().lineWidth, 31);
  assert.notEqual(getState().silkPos.y, -300);

  // One-click batch undo restores exact original trace width & silkscreen position
  const undoRes = await undoAppliedBatchInEda(host, execReport.results);
  assert.equal(undoRes.revertedCount, 2);
  assert.equal(undoRes.failedCount, 0);
  assert.equal(getState().lineWidth, 8);
  assert.equal(getState().silkPos.x, 305);
  assert.equal(getState().silkPos.y, -300);
});

test("packaged .eext archive satisfies JLCEDA Pro extension contract", async () => {
  const manifest = JSON.parse(
    readFileSync(new URL("../extension/extension.json", import.meta.url), "utf-8"),
  );
  assert.match(manifest.uuid, /^[a-z0-9]{32}$/);
  assert.equal(manifest.entry, "./dist/index");
  assert.ok(Array.isArray(manifest.headerMenus?.sch), "Missing headerMenus.sch entry");
  assert.equal(manifest.headerMenus.sch[0]?.menuItems?.some((m: { registerFn: string }) => m.registerFn === "quickAudit"), true);

  const eextBytes = readFileSync(
    new URL(`../build/dist/${manifest.name}_v${manifest.version}.eext`, import.meta.url),
  );
  const zip = await JSZip.loadAsync(eextBytes);

  const requiredFiles = [
    "extension.json",
    "dist/index.js",
    "iframe/index.html",
    "images/logo.png",
    "LICENSE",
    "README.md",
  ];
  for (const file of requiredFiles) {
    assert.ok(zip.file(file), `Missing required entry in .eext: ${file}`);
  }

  const entryJs = await zip.file("dist/index.js")!.async("string");
  assert.match(entryJs, /var edaEsbuildExportName/);
  assert.match(entryJs, /openWorkbench/);
  assert.match(entryJs, /quickAudit/);
  assert.match(entryJs, /about/);

  const iframeHtml = await zip.file("iframe/index.html")!.async("string");
  assert.match(iframeHtml, /<script>/);
  assert.equal(/<script[^>]+src=/.test(iframeHtml), false);
  const inlineScriptMatch = iframeHtml.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(inlineScriptMatch, "Missing inline <script> block in iframe/index.html");
  assert.equal(
    /<\/(head|body|style|html)/i.test(inlineScriptMatch[1]),
    false,
    "Inline <script> in iframe/index.html must not contain unescaped closing HTML structural tags",
  );

  const logoBytes = await zip.file("images/logo.png")!.async("nodebuffer");
  assert.deepEqual(
    Array.from(logoBytes.subarray(0, 8)),
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  );
});

test("packaged dist/index.js resolves lexical eda binding when globalThis.eda is undefined (JLCEDA V4.1.128 sandbox)", async () => {
  const manifest = JSON.parse(
    readFileSync(new URL("../extension/extension.json", import.meta.url), "utf-8"),
  );
  const eextBytes = readFileSync(
    new URL(`../build/dist/${manifest.name}_v${manifest.version}.eext`, import.meta.url),
  );
  const zip = await JSZip.loadAsync(eextBytes);
  const entryJs = await zip.file("dist/index.js")!.async("string");

  assert.equal((globalThis as Record<string, unknown>).eda, undefined);
  assert.match(entryJs, /typeof eda\s*!==\s*"undefined"/);

  const { host } = createMockEdaHost();
  const dialogCalls: Array<{ content: string; title?: string; buttonTitle?: string }> = [];
  const iframeCalls: Array<{ htmlFileName: string; id?: string }> = [];
  const toastCalls: Array<{ message: string; type?: string }> = [];

  const mockEda: EdaHostApi = {
    ...host,
    sys_Dialog: {
      showInformationMessage(content, title, buttonTitle) {
        dialogCalls.push({ content, title, buttonTitle });
      },
      showConfirmationMessage(_c, _t, _m, _s, cb) {
        cb?.(true);
      },
    },
    sys_Message: {
      showToastMessage(message, type) {
        toastCalls.push({ message, type });
      },
    },
    sys_IFrame: {
      async openIFrame(htmlFileName, _w, _h, id) {
        iframeCalls.push({ htmlFileName, id });
        return true;
      },
      async closeIFrame() {
        return true;
      },
    },
  };

  const factory = new Function(
    "eda",
    `${entryJs}\nreturn edaEsbuildExportName;`,
  ) as (edaArg: EdaHostApi) => {
    about(): void;
    openWorkbench(): Promise<void>;
    quickAudit(): Promise<void>;
  };

  const exportsObj = factory(mockEda);

  exportsObj.about();
  assert.equal(dialogCalls.length, 1);
  assert.match(
    dialogCalls[0].content,
    new RegExp(`LC-Brain v${String(manifest.version).replaceAll(".", "\\.")}`),
  );
  assert.equal(dialogCalls[0].buttonTitle, "确定");

  await exportsObj.openWorkbench();
  assert.equal(iframeCalls.length, 1);
  assert.equal(iframeCalls[0].htmlFileName, "/iframe/index.html");

  await exportsObj.quickAudit();
  assert.equal(toastCalls.length, 1);
  assert.match(toastCalls[0].message, /快速体检完成/);
  assert.equal(iframeCalls.length, 2);
});

test("pcb-minimap renders interactive 2D SVG radar and applies visual sandbox fixes cleanly", () => {
  const case1 = JSON.parse(
    readFileSync(
      new URL("../examples/case1-power-silkscreen/board.snapshot.json", import.meta.url),
      "utf-8",
    ),
  );
  const auditBefore = runBoardAudit(case1, { powerOverrides: { "+5V": 2.0 } });
  const plan = buildFixPlan(case1, auditBefore, { level: "safe" });
  const svgBefore = renderPcbMinimapSvg({
    snapshot: case1,
    audit: auditBefore,
    highlightedIds: new Set(["c1_pwr_neck"]),
  });
  assert.match(svgBefore, /<svg class="pcb-svg"/);
  assert.match(svgBefore, /c1_pwr_neck/);
  assert.match(svgBefore, /radar-ring/);

  const { nextSnapshot, touchedIds } = applyFixActionsToSnapshot(case1, plan.actions);
  assert.ok(touchedIds.includes("c1_pwr_neck"));
  assert.ok(touchedIds.includes("c1_silk_u1"));
  const auditAfter = runBoardAudit(nextSnapshot, { powerOverrides: { "+5V": 2.0 } });
  assert.ok(auditAfter.summary.healthScore > auditBefore.summary.healthScore);

  // Case 4: applyFixActionsToSnapshot moves unrouted C1 + its pads and resolves LAYOUT-DECAP-1
  const case4 = JSON.parse(
    readFileSync(
      new URL("../examples/case4-mcu-layout-brain/board.snapshot.json", import.meta.url),
      "utf-8",
    ),
  );
  const c4Before = runBoardAudit(case4);
  const c4Plan = buildFixPlan(case4, c4Before, { level: "layout" });
  const { nextSnapshot: c4Next, touchedIds: c4Touched } = applyFixActionsToSnapshot(
    case4,
    c4Plan.actions,
  );
  assert.ok(c4Touched.includes("comp_c1_far"));
  const c4After = runBoardAudit(c4Next);
  assert.equal(c4After.findings.some((f) => f.id.startsWith("LAYOUT-DECAP-")), false);
  assert.ok(c4After.summary.healthScore >= c4Before.summary.healthScore + 15);
});

test("renderSchematicMapSvg renders Case 5 component blocks and fault links", () => {
  const case5 = JSON.parse(
    readFileSync(
      new URL("../examples/case5-schematic-circuit-audit/schematic.snapshot.json", import.meta.url),
      "utf-8",
    ),
  );
  const schAudit = runSchematicAudit(case5);
  const svg = renderSchematicMapSvg({
    snapshot: case5,
    audit: schAudit,
    highlightedIds: new Set(["sch_usb1"]),
  });
  assert.match(svg, /<svg class="pcb-svg"/);
  assert.match(svg, /USB1/);
  assert.match(svg, /CH340C/);
  assert.match(svg, /UART1_TX/);
  assert.match(svg, /radar-ring/);
});

test("renderPcbMinimapSvg honors interactive layer visibility toggles", () => {
  const case4 = JSON.parse(
    readFileSync(
      new URL("../examples/case4-mcu-layout-brain/board.snapshot.json", import.meta.url),
      "utf-8",
    ),
  );
  const audit = runBoardAudit(case4);
  const svgAll = renderPcbMinimapSvg({
    snapshot: case4,
    audit,
    layers: { top: true, bottom: true, pads: true, silk: true, clusters: true },
  });
  assert.match(svgAll, /cluster-halo/);
  assert.match(svgAll, /c4_s_r1/);
  assert.match(svgAll, /c4_l_dp_1/);

  const svgHidden = renderPcbMinimapSvg({
    snapshot: case4,
    audit,
    layers: { top: false, bottom: false, pads: false, silk: false, clusters: false },
  });
  assert.equal(svgHidden.includes("cluster-halo"), false);
  assert.equal(svgHidden.includes("c4_s_r1"), false);
  assert.equal(svgHidden.includes("c4_l_dp_1"), false);
});
