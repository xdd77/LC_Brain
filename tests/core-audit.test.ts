import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { analyzeDfmAndRules } from "../dist/core/analyzers/dfm-audit.js";
import { analyzeDifferentialPairs } from "../dist/core/analyzers/diff-pair.js";
import { analyzePowerAndProcess } from "../dist/core/analyzers/power-width.js";
import { analyzeTopology } from "../dist/core/analyzers/topology.js";
import { runBoardAudit } from "../dist/core/audit-engine.js";
import { computeMaxSafeLineWidthMil } from "../dist/core/geometry/clearance.js";
import {
  angleBetweenVectorsDeg,
  arcLengthMil,
  boxDistanceMil,
  padBoundingBox,
  parsePolygonSourceToPoints,
  sampleArcPolyline,
} from "../dist/core/geometry/primitives.js";
import { getProcessProfile } from "../dist/core/knowledge/default-db.js";
import {
  formatAuditReportHtml,
  formatAuditReportMarkdown,
} from "../dist/core/report-formatter.js";
import type { BoardSnapshot } from "../dist/types/pcb.js";

function collectTsFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      files.push(...collectTsFiles(full));
    } else if (full.endsWith(".ts")) {
      files.push(full);
    }
  }
  return files;
}

test("src/core, rules, analyzers, types, and extension/src have zero node:* imports so they compile cleanly for .eext extensions", () => {
  const dirs = [
    "../src/core",
    "../src/rules",
    "../src/analyzers",
    "../src/types",
    "../extension/src",
  ];
  let totalChecked = 0;
  for (const relDir of dirs) {
    const absDir = fileURLToPath(new URL(relDir, import.meta.url));
    const files = collectTsFiles(absDir);
    totalChecked += files.length;
    for (const f of files) {
      const content = readFileSync(f, "utf-8");
      assert.equal(
        /from\s+["']node:/.test(content),
        false,
        `Found forbidden node: import in ${f}`,
      );
    }
  }
  assert.ok(totalChecked >= 11);
});

test("geometry primitives compute exact arc length, angle, and box distance", () => {
  const semiCircle = arcLengthMil({
    startX: 0,
    startY: 0,
    endX: 200,
    endY: 0,
    arcAngle: 180,
  });
  assert.ok(Math.abs(semiCircle - Math.PI * 100) < 0.01, `got ${semiCircle}`);

  assert.ok(Math.abs(angleBetweenVectorsDeg(1, 0, 1, 1) - 45) < 1e-6);
  assert.ok(Math.abs(angleBetweenVectorsDeg(1, 0, -1, 1) - 135) < 1e-6);

  const b1 = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
  const b2 = { minX: 16, minY: 0, maxX: 26, maxY: 10 };
  const overlap = { minX: 5, minY: 5, maxX: 15, maxY: 15 };
  assert.equal(boxDistanceMil(b1, b2), 6);
  assert.equal(boxDistanceMil(b1, overlap), 0);

  const padBox = padBoundingBox({
    primitiveId: "p1",
    net: "VCC",
    layer: 1,
    x: 100,
    y: 100,
    width: 40,
    height: 20,
    rotation: 90,
  });
  assert.ok(Math.abs(padBox.maxX - padBox.minX - 20) < 1e-6);
  assert.ok(Math.abs(padBox.maxY - padBox.minY - 40) < 1e-6);
});

test("power analyzer catches outer/inner bottlenecks, fab limits, and undersized vias", () => {
  const profile4L = getProcessProfile("jlc-4layer-std-1oz")!;
  const snapshot: BoardSnapshot = {
    capturedAt: "2026-12-18T00:00:00Z",
    editorVersion: "4.1.128",
    documentUuid: "doc1",
    lines: [
      {
        primitiveId: "l_pwr_outer_ok",
        primitiveType: "Line",
        net: "+5V",
        layer: 1,
        startX: 0,
        startY: 0,
        endX: 100,
        endY: 0,
        lineWidth: 30,
        primitiveLock: false,
      },
      {
        primitiveId: "l_pwr_inner_narrow",
        primitiveType: "Line",
        net: "+5V",
        layer: 15, // INNER_1: 0.5oz requires much wider trace for 1.5A!
        startX: 100,
        startY: 0,
        endX: 200,
        endY: 0,
        lineWidth: 12,
        primitiveLock: false,
      },
      {
        primitiveId: "l_fab_too_thin",
        primitiveType: "Line",
        net: "SIG1",
        layer: 1,
        startX: 0,
        startY: 100,
        endX: 100,
        endY: 100,
        lineWidth: 3.0, // Below 3.5 mil min
        primitiveLock: true,
      },
      {
        primitiveId: "l_cost_adder",
        primitiveType: "Line",
        net: "SIG2",
        layer: 1,
        startX: 0,
        startY: 200,
        endX: 100,
        endY: 200,
        lineWidth: 4.0, // Between 3.5 and 5.0 mil
        primitiveLock: false,
      },
    ],
    vias: [
      {
        primitiveId: "v_bad",
        net: "+5V",
        x: 100,
        y: 0,
        holeDiameter: 8, // Below 12 mil
        diameter: 12, // Annular ring = 2 mil (< 3.5 mil)
        primitiveLock: false,
      },
    ],
    pads: [],
    strings: [],
    netRules: [],
    differentialPairs: [],
  };

  const { powerMetrics, findings } = analyzePowerAndProcess(snapshot, profile4L);
  const plus5v = powerMetrics.find((m) => m.net === "+5V");
  assert.ok(plus5v);
  assert.equal(plus5v.bottleneckPrimitiveId, "l_pwr_inner_narrow");
  assert.equal(plus5v.bottleneckLayer, 15);
  assert.ok(plus5v.requiredWidthInnerMil > plus5v.requiredWidthOuterMil * 2);

  const ids = findings.map((f) => f.id);
  assert.ok(ids.some((id) => id.startsWith("PWR-")));
  assert.ok(ids.some((id) => id.startsWith("FAB-W-")));
  assert.ok(ids.some((id) => id.startsWith("COST-W-")));
  assert.ok(ids.some((id) => id.startsWith("VIA-DRILL-")));
  assert.ok(ids.some((id) => id.startsWith("VIA-RING-")));
});

test("topology analyzer detects true dangling stubs and acute angles without false positives", () => {
  const snapshot: BoardSnapshot = {
    capturedAt: "2026-12-18T00:00:00Z",
    editorVersion: "4.1.128",
    documentUuid: "doc2",
    lines: [
      // Clean pad-to-pad 135-deg bend (no stub, no acute angle)
      {
        primitiveId: "clean_1",
        primitiveType: "Line",
        net: "CLK",
        layer: 1,
        startX: 0,
        startY: 0,
        endX: 100,
        endY: 0,
        lineWidth: 6,
        primitiveLock: false,
      },
      {
        primitiveId: "clean_2",
        primitiveType: "Line",
        net: "CLK",
        layer: 1,
        startX: 100,
        startY: 0,
        endX: 150,
        endY: 50,
        lineWidth: 6,
        primitiveLock: false,
      },
      // Acute 45-deg bend + dangling stub at (1000, 1000)
      {
        primitiveId: "acute_a",
        primitiveType: "Line",
        net: "DATA",
        layer: 1,
        startX: 500,
        startY: 500,
        endX: 600,
        endY: 500,
        lineWidth: 6,
        primitiveLock: false,
      },
      {
        primitiveId: "acute_b",
        primitiveType: "Line",
        net: "DATA",
        layer: 1,
        startX: 600,
        startY: 500,
        endX: 540,
        endY: 560, // bends back -> 45 deg angle at (600, 500)
        lineWidth: 6,
        primitiveLock: false,
      },
      // Dangling stub on DATA
      {
        primitiveId: "stub_1",
        primitiveType: "Line",
        net: "DATA",
        layer: 1,
        startX: 500,
        startY: 500,
        endX: 500,
        endY: 700,
        lineWidth: 6,
        primitiveLock: false,
      },
    ],
    pads: [
      { primitiveId: "pad_c1", net: "CLK", layer: 1, x: 0, y: 0, width: 20, height: 20 },
      { primitiveId: "pad_c2", net: "CLK", layer: 1, x: 150, y: 50, width: 20, height: 20 },
      { primitiveId: "pad_d1", net: "DATA", layer: 1, x: 540, y: 560, width: 20, height: 20 },
    ],
    strings: [],
    netRules: [],
    differentialPairs: [],
  };

  const findings = analyzeTopology(snapshot);
  const stubs = findings.filter((f) => f.id.startsWith("TOPO-STUB-"));
  const acutes = findings.filter((f) => f.id.startsWith("TOPO-ACUTE-"));

  assert.equal(stubs.length, 1);
  assert.equal(stubs[0].primitiveId, "stub_1");
  assert.deepEqual(stubs[0].position, { x: 500, y: 700 });

  assert.equal(acutes.length, 1);
  assert.deepEqual(acutes[0].position, { x: 600, y: 500 });
});

test("diff-pair analyzer computes length, skew, undeclared pairs, and width jumps", () => {
  const snapshot: BoardSnapshot = {
    capturedAt: "2026-12-18T00:00:00Z",
    editorVersion: "4.1.128",
    documentUuid: "doc3",
    lines: [
      {
        primitiveId: "dp_1",
        primitiveType: "Line",
        net: "USB_DP",
        layer: 1,
        startX: 0,
        startY: 0,
        endX: 200,
        endY: 0,
        lineWidth: 8,
        primitiveLock: false,
      },
      {
        primitiveId: "dp_2",
        primitiveType: "Line",
        net: "USB_DP",
        layer: 1,
        startX: 200,
        startY: 0,
        endX: 200,
        endY: 50,
        lineWidth: 10, // width jump 8 -> 10
        primitiveLock: false,
      },
      {
        primitiveId: "dm_1",
        primitiveType: "Line",
        net: "USB_DM",
        layer: 1,
        startX: 0,
        startY: 20,
        endX: 120,
        endY: 20,
        lineWidth: 8,
        primitiveLock: false,
      },
    ],
    pads: [],
    strings: [],
    netRules: [
      { type: "net", name: "USB_DP", Track: "default", "Differential Pair": "default" },
      { type: "net", name: "USB_DM", Track: "default", "Differential Pair": "default" },
    ],
    differentialPairs: [],
  };

  const { diffPairMetrics, findings } = analyzeDifferentialPairs(snapshot);
  assert.equal(diffPairMetrics.length, 1);
  assert.equal(diffPairMetrics[0].lengthPMil, 250);
  assert.equal(diffPairMetrics[0].lengthNMil, 120);
  assert.equal(diffPairMetrics[0].skewMil, 130);
  assert.equal(diffPairMetrics[0].declaredInEda, false);

  const ids = findings.map((f) => f.id);
  assert.ok(ids.some((id) => id.startsWith("DIFF-DECL-")));
  assert.ok(ids.some((id) => id.startsWith("DIFF-RULE-")));
  assert.ok(ids.some((id) => id.startsWith("DIFF-SKEW-")));
  assert.ok(ids.some((id) => id.startsWith("DIFF-WIDTH-")));
});

test("dfm analyzer catches silkscreen-to-pad collisions on same/multi layer and formats full report", () => {
  const profile2L = getProcessProfile("jlc-2layer-free-1oz")!;
  const snapshot: BoardSnapshot = {
    capturedAt: "2026-12-18T00:00:00Z",
    editorVersion: "4.1.128",
    projectName: "FixtureBoard",
    documentUuid: "doc4",
    lines: [
      {
        primitiveId: "l_vbat",
        primitiveType: "Line",
        net: "VBAT",
        layer: 1,
        startX: 0,
        startY: 0,
        endX: 300,
        endY: 0,
        lineWidth: 8,
        primitiveLock: false,
      },
    ],
    pads: [
      {
        primitiveId: "pad_top",
        net: "VBAT",
        layer: 1,
        padNumber: "1",
        x: 100,
        y: 100,
        width: 40,
        height: 40,
      },
      {
        primitiveId: "pad_bot",
        net: "GND",
        layer: 2,
        padNumber: "2",
        x: 500,
        y: 500,
        width: 40,
        height: 40,
      },
    ],
    strings: [
      {
        primitiveId: "str_hit",
        text: "U1",
        layer: 3, // TOP_SILKSCREEN
        x: 90,
        y: 90,
        fontSize: 40,
        lineWidth: 6,
        alignMode: 5,
      },
      {
        primitiveId: "str_other_side",
        text: "J1",
        layer: 3, // TOP_SILKSCREEN does NOT collide with BOTTOM pad at (500, 500)
        x: 500,
        y: 500,
        fontSize: 40,
        lineWidth: 6,
        alignMode: 5,
      },
    ],
    netRules: [{ type: "net", name: "VBAT", Track: "default", "Safe Spacing": "default" }],
    differentialPairs: [],
  };

  const dfmFindings = analyzeDfmAndRules(snapshot, profile2L);
  const silkPadHits = dfmFindings.filter((f) => f.id.startsWith("SILK-PAD-"));
  assert.equal(silkPadHits.length, 1);
  assert.equal(silkPadHits[0].primitiveId, "str_hit");

  const report = runBoardAudit(snapshot, { profileId: "jlc-2layer-free-1oz" });
  const md = formatAuditReportMarkdown(report);
  assert.match(md, /# LC-Brain PCB 深度体检报告/);
  assert.match(md, /FixtureBoard/);
  assert.match(md, /VBAT/);
  assert.match(md, /str_hit/);
});

test("curved arc polyline sampling catches mid-arc intrusion and board outline enforces edge clearance", () => {
  const arc = {
    primitiveId: "arc_bow",
    net: "SIG",
    layer: 1,
    startX: 0,
    startY: 50,
    endX: 100,
    endY: 50,
    arcAngle: 180, // semicircle bowing down to y=0 (CW/CCW center at (50,50))
    lineWidth: 6,
    primitiveLock: false,
  };
  const sampled = sampleArcPolyline(arc, 6);
  assert.equal(sampled.length, 7);
  // One side of semicircle bows toward y=0 or y=100; confirm sagitta ~50 mil
  const maxOffset = Math.max(...sampled.map((p) => Math.abs(p.y - 50)));
  assert.ok(maxOffset > 45, `expected bow ~50, got ${maxOffset}`);

  // Place target line on the bowed side
  const bowDir = sampled[3].y > 50 ? 1 : -1;
  const lineY = bowDir > 0 ? 110 : -10;
  const targetLine = {
    primitiveId: "l_near_bow",
    primitiveType: "Line",
    net: "+5V",
    layer: 1,
    startX: 0,
    startY: lineY,
    endX: 100,
    endY: lineY,
    lineWidth: 6,
    primitiveLock: false,
  };
  const arcSnap: BoardSnapshot = {
    capturedAt: "2026-12-22T00:00:00Z",
    editorVersion: "4.1.128",
    documentUuid: "arc_doc",
    lines: [targetLine],
    arcs: [arc],
    pads: [],
    strings: [],
    netRules: [],
    differentialPairs: [],
  };
  const res = computeMaxSafeLineWidthMil(targetLine, arcSnap, 5);
  assert.equal(res.limitingObstacleId, "arc_bow");
  assert.equal(res.limitingObstacleType, "arc");
  // Bow apex is 10 mil from lineY; halfArc=3, clearance=5 -> allowed ~4 mil (far smaller than chord distance!)
  assert.ok(res.maxSafeWidthMil <= 5, `expected <=5, got ${res.maxSafeWidthMil}`);

  // Board outline rectangle parsing (R x y w h rot round -> bottom edge y-h)
  const rectPts = parsePolygonSourceToPoints(["R", 0, 100, 200, 100, 0, 0]);
  assert.equal(rectPts.length, 4);
  assert.deepEqual(rectPts[2], { x: 200, y: 0 });

  const edgeSnap: BoardSnapshot = {
    capturedAt: "2026-12-22T00:00:00Z",
    editorVersion: "4.1.128",
    documentUuid: "edge_doc",
    lines: [
      {
        primitiveId: "l_edge",
        primitiveType: "Line",
        net: "SIG",
        layer: 1,
        startX: 50,
        startY: 5, // 5 mil centerline from bottom edge y=0, 6 mil wide -> 2 mil gap!
        endX: 150,
        endY: 5,
        lineWidth: 6,
        primitiveLock: false,
      },
    ],
    pads: [],
    strings: [],
    boardOutline: [{ primitiveId: "outline_1", points: rectPts, closed: true }],
    netRules: [],
    differentialPairs: [],
  };
  const edgeAudit = runBoardAudit(edgeSnap, { profileId: "jlc-2layer-free-1oz" });
  assert.ok(edgeAudit.findings.some((f) => f.id.startsWith("EDGE-CLR-")));
  const edgeLimit = computeMaxSafeLineWidthMil(edgeSnap.lines[0], edgeSnap, 5, {
    boardEdgeClearanceMil: 12,
  });
  assert.equal(edgeLimit.limitingObstacleType, "board_edge");
  assert.equal(edgeLimit.limitingObstacleId, "outline_1");
});

test("via ampacity bottleneck, Case 2 impedance estimation, waivers, score, and HTML escaping work", () => {
  const profile2L = getProcessProfile("jlc-2layer-free-1oz")!;
  const viaSnap: BoardSnapshot = {
    capturedAt: "2026-12-22T00:00:00Z",
    editorVersion: "4.1.128",
    documentUuid: "via_doc",
    lines: [
      {
        primitiveId: "l_p",
        primitiveType: "Line",
        net: "+5V",
        layer: 1,
        startX: 0,
        startY: 0,
        endX: 100,
        endY: 0,
        lineWidth: 60,
        primitiveLock: false,
      },
    ],
    vias: [
      {
        primitiveId: "v_single",
        net: "+5V",
        x: 50,
        y: 0,
        holeDiameter: 12,
        diameter: 24,
        primitiveLock: false,
      },
    ],
    pads: [],
    strings: [],
    netRules: [],
    differentialPairs: [],
  };
  const viaRes = analyzePowerAndProcess(viaSnap, profile2L, {
    powerOverrides: { "+5V": 4.0 },
  });
  assert.ok(viaRes.findings.some((f) => f.id.startsWith("VIA-AMP-")));
  assert.equal(viaRes.powerMetrics[0].viaCount, 1);
  assert.ok((viaRes.powerMetrics[0].totalViaCurrentA ?? 0) > 0);

  // Case 2 under 4-layer stackup should measure spacing & estimated impedance
  const case2 = JSON.parse(
    readFileSync(
      new URL("../examples/case2-usb-hub-diffpair/board.snapshot.json", import.meta.url),
      "utf-8",
    ),
  ) as BoardSnapshot;
  const c2Audit = runBoardAudit(case2, { profileId: "jlc-4layer-std-1oz" });
  const dp1 = c2Audit.diffPairMetrics.find((d) => d.name === "DP1");
  const dp2 = c2Audit.diffPairMetrics.find((d) => d.name === "DP2");
  assert.ok(dp1 && dp2);
  assert.equal(dp1.observedSpacingMil, 6);
  assert.ok(dp1.estimatedDiffImpedanceOhm !== undefined);
  assert.ok(dp2.observedSpacingMil !== undefined && dp2.estimatedDiffImpedanceOhm !== undefined);
  assert.ok(c2Audit.summary.healthScore >= 0 && c2Audit.summary.healthScore <= 100);
  assert.match(c2Audit.summary.healthGrade, /^[ABCD]$/);

  // Waiver reduces finding count and boosts health score
  const waivedAudit = runBoardAudit(case2, {
    profileId: "jlc-4layer-std-1oz",
    ignoreNets: ["DP1"],
  });
  assert.ok((waivedAudit.summary.waivedCount ?? 0) > 0);
  assert.ok(waivedAudit.summary.totalFindings < c2Audit.summary.totalFindings);
  assert.ok(waivedAudit.summary.healthScore >= c2Audit.summary.healthScore);

  // HTML report escapes malicious project names safely
  const xssAudit = { ...c2Audit, projectName: '<script>alert("xss")</script>' };
  const html = formatAuditReportHtml(xssAudit);
  assert.match(html, /<!doctype html>/);
  assert.match(html, /&lt;script&gt;alert/);
  assert.equal(html.includes('<script>alert("xss")</script>'), false);
});

test("power analyzer keeps universal default 1.5A on Type-C MCU boards and honors manual overrides", () => {
  const profile2L = getProcessProfile("jlc-2layer-free-1oz")!;
  const typeCSnap: BoardSnapshot = {
    capturedAt: "2026-12-26T00:00:00Z",
    editorVersion: "4.1.128",
    documentUuid: "typec_doc",
    lines: [
      {
        primitiveId: "l_5v",
        primitiveType: "Line",
        net: "+5V",
        layer: 1,
        startX: 0,
        startY: 0,
        endX: 200,
        endY: 0,
        lineWidth: 25, // Sufficient for universal default 1.5A (~20.7 mil), triggers only when explicitly overridden to 3.0A
        primitiveLock: false,
      },
      {
        primitiveId: "l_cc1",
        primitiveType: "Line",
        net: "CC1",
        layer: 1,
        startX: 0,
        startY: 50,
        endX: 100,
        endY: 50,
        lineWidth: 6,
        primitiveLock: false,
      },
      {
        primitiveId: "l_cc2",
        primitiveType: "Line",
        net: "CC2",
        layer: 1,
        startX: 0,
        startY: 70,
        endX: 100,
        endY: 70,
        lineWidth: 6,
        primitiveLock: false,
      },
    ],
    pads: [],
    strings: [],
    netRules: [],
    differentialPairs: [],
  };

  const defaultRes = analyzePowerAndProcess(typeCSnap, profile2L);
  const p5vDefault = defaultRes.powerMetrics.find((m) => m.net === "+5V");
  assert.ok(p5vDefault);
  assert.equal(p5vDefault.expectedCurrentA, 1.5);
  assert.equal(p5vDefault.currentSource, "default");
  assert.equal(defaultRes.findings.filter((f) => f.id.startsWith("PWR-")).length, 0);

  const overrideRes = analyzePowerAndProcess(typeCSnap, profile2L, {
    powerOverrides: { "+5V": 3.0 },
  });
  const p5vOverride = overrideRes.powerMetrics.find((m) => m.net === "+5V");
  assert.ok(p5vOverride);
  assert.equal(p5vOverride.expectedCurrentA, 3.0);
  assert.equal(p5vOverride.currentSource, "override");
  assert.equal(overrideRes.findings.filter((f) => f.id.startsWith("PWR-")).length, 1);
});

test("component-layout brain detects distant decoupling cap, under-crystal trace, reversed ESD order, I2C pull-up, LED resistor, and Type-C CC floating on Case 4", () => {
  const case4 = JSON.parse(
    readFileSync(
      new URL("../examples/case4-mcu-layout-brain/board.snapshot.json", import.meta.url),
      "utf-8",
    ),
  ) as BoardSnapshot;
  const report = runBoardAudit(case4, { profileId: "jlc-2layer-free-1oz" });
  const ids = report.findings.map((f) => f.id);

  assert.ok(ids.some((id) => id.startsWith("LAYOUT-DECAP-")), `missing LAYOUT-DECAP in ${ids}`);
  assert.ok(ids.some((id) => id.startsWith("LAYOUT-XTAL-CROSS-")), `missing LAYOUT-XTAL-CROSS in ${ids}`);
  assert.ok(ids.some((id) => id.startsWith("LAYOUT-ESD-")), `missing LAYOUT-ESD in ${ids}`);
  assert.ok(ids.some((id) => id.startsWith("CKT-I2C-PULLUP-")), `missing CKT-I2C-PULLUP in ${ids}`);
  assert.ok(ids.some((id) => id.startsWith("CKT-LED-RES-")), `missing CKT-LED-RES in ${ids}`);
  assert.ok(ids.some((id) => id.startsWith("CKT-TYPEC-CC-")), `missing CKT-TYPEC-CC in ${ids}`);

  // CC1 HAS a 5.1k pull-down R1, so ONLY CC2 should trigger CKT-TYPEC-CC!
  const ccFindings = report.findings.filter((f) => f.id.startsWith("CKT-TYPEC-CC-"));
  assert.equal(ccFindings.length, 1);
  assert.equal(ccFindings[0].net, "CC2");

  // Decoupling insight records exact U1 -> C1 relationship
  assert.equal(report.decouplingInsights?.length, 1);
  assert.equal(report.decouplingInsights?.[0].icDesignator, "U1");
  assert.equal(report.decouplingInsights?.[0].capDesignator, "C1");
  assert.equal(report.decouplingInsights?.[0].status, "far");
});

test("DFM analyzer detects solder-bridge pad spacing, via-in-SMD-pad (exempting large QFN thermal pads), and micro-drill aspect ratio", () => {
  const profile2L = getProcessProfile("jlc-2layer-free-1oz")!;
  const snap: BoardSnapshot = {
    capturedAt: "2026-12-31T00:00:00Z",
    editorVersion: "4.1.128",
    documentUuid: "dfm_v09",
    lines: [],
    pads: [
      { primitiveId: "p_a", net: "NET_A", layer: 1, padNumber: "1", x: 100, y: 100, width: 20, height: 20 },
      { primitiveId: "p_b", net: "NET_B", layer: 1, padNumber: "2", x: 122, y: 100, width: 20, height: 20 }, // 2 mil gap < 5 mil
      { primitiveId: "p_smd", net: "SIG_S", layer: 1, padNumber: "3", x: 300, y: 100, width: 30, height: 30 },
      { primitiveId: "p_qfn_ep", net: "GND", layer: 1, padNumber: "EP", x: 600, y: 100, width: 120, height: 120 },
    ],
    vias: [
      { primitiveId: "v_in_smd", net: "SIG_S", x: 300, y: 100, holeDiameter: 12, diameter: 20, primitiveLock: false },
      { primitiveId: "v_in_ep", net: "GND", x: 600, y: 100, holeDiameter: 12, diameter: 20, primitiveLock: false },
      { primitiveId: "v_micro", net: "SIG_M", x: 800, y: 100, holeDiameter: 6, diameter: 14, primitiveLock: false },
    ],
    strings: [],
    netRules: [],
    differentialPairs: [],
  };

  const findings = analyzeDfmAndRules(snap, profile2L);
  assert.ok(findings.some((f) => f.id.startsWith("DFM-BRIDGE-") && f.primitiveId === "p_a" && f.secondaryPrimitiveId === "p_b"));
  const vip = findings.filter((f) => f.id.startsWith("DFM-VIP-"));
  assert.equal(vip.length, 1);
  assert.equal(vip[0].primitiveId, "v_in_smd");
  assert.ok(findings.some((f) => f.id.startsWith("DFM-ASPECT-") && f.primitiveId === "v_micro"));
});
