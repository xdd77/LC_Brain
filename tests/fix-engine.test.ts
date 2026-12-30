import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runBoardAudit } from "../dist/core/audit-engine.js";
import { buildFixPlan } from "../dist/core/fixers/fix-planner.js";
import {
  type BoardMutationAdapter,
  executeFixPlanTransactional,
} from "../dist/core/fixers/transaction-executor.js";
import {
  computeMaxSafeLineWidthMil,
  findSafeSilkscreenPosition,
  segmentToBoxDistanceMil,
  segmentToSegmentDistanceMil,
} from "../dist/core/geometry/clearance.js";
import { formatFixReportMarkdown } from "../dist/core/report-formatter.js";
import type { BoardSnapshot, DrcResult, PcbLine } from "../dist/types/pcb.js";

function loadExampleSnapshot(relPath: string): BoardSnapshot {
  const raw = readFileSync(new URL(`../${relPath}`, import.meta.url), "utf-8");
  return JSON.parse(raw) as BoardSnapshot;
}

test("2D segment-to-segment and segment-to-box distances handle intersections and gaps", () => {
  assert.equal(segmentToSegmentDistanceMil(0, 0, 100, 0, 50, -50, 50, 50), 0);
  assert.equal(segmentToSegmentDistanceMil(0, 0, 100, 0, 0, 20, 100, 20), 20);
  assert.equal(segmentToBoxDistanceMil(0, 0, 100, 0, { minX: 40, minY: -5, maxX: 60, maxY: 5 }), 0);
  assert.equal(segmentToBoxDistanceMil(0, 0, 100, 0, { minX: 40, minY: 10, maxX: 60, maxY: 30 }), 10);
});

test("computeMaxSafeLineWidthMil computes exact limit against foreign line, pad, and via", () => {
  const baseLine: PcbLine = {
    primitiveId: "l_target",
    primitiveType: "Line",
    net: "+5V",
    layer: 1,
    startX: 0,
    startY: 0,
    endX: 200,
    endY: 0,
    lineWidth: 8,
    primitiveLock: false,
  };

  const openSnap: BoardSnapshot = {
    capturedAt: "2026-12-19T00:00:00Z",
    editorVersion: "4.1.128",
    documentUuid: "open",
    lines: [baseLine],
    pads: [],
    strings: [],
    netRules: [],
    differentialPairs: [],
  };
  assert.equal(computeMaxSafeLineWidthMil(baseLine, openSnap, 5).maxSafeWidthMil, Number.POSITIVE_INFINITY);

  // Foreign trace 20 mil away with 10 mil width -> halfOther=5, clearance=5 -> allowed = 2*(20-5-5) = 20 mil
  const traceSnap: BoardSnapshot = {
    ...openSnap,
    lines: [
      baseLine,
      {
        primitiveId: "l_adj",
        primitiveType: "Line",
        net: "SIG",
        layer: 1,
        startX: 0,
        startY: 20,
        endX: 200,
        endY: 20,
        lineWidth: 10,
        primitiveLock: false,
      },
    ],
  };
  const resTrace = computeMaxSafeLineWidthMil(baseLine, traceSnap, 5);
  assert.equal(resTrace.maxSafeWidthMil, 20);
  assert.equal(resTrace.limitingObstacleId, "l_adj");
  assert.equal(resTrace.limitingObstacleType, "line");

  // Foreign via 18 mil away with 20 mil diameter (r=10) -> allowed = 2*(18-10-5) = 6 mil
  const viaSnap: BoardSnapshot = {
    ...openSnap,
    vias: [
      {
        primitiveId: "v_adj",
        net: "SIG",
        x: 100,
        y: 18,
        holeDiameter: 12,
        diameter: 20,
        primitiveLock: false,
      },
    ],
  };
  const resVia = computeMaxSafeLineWidthMil(baseLine, viaSnap, 5);
  assert.equal(resVia.maxSafeWidthMil, 6);
  assert.equal(resVia.limitingObstacleId, "v_adj");
  assert.equal(resVia.limitingObstacleType, "via");
});

test("findSafeSilkscreenPosition returns null when completely boxed in", () => {
  const pads = [];
  for (let gx = -200; gx <= 200; gx += 40) {
    for (let gy = -200; gy <= 200; gy += 40) {
      pads.push({
        primitiveId: `p_${gx}_${gy}`,
        net: "GND",
        layer: 1,
        x: gx,
        y: gy,
        width: 36,
        height: 36,
      });
    }
  }
  const snap: BoardSnapshot = {
    capturedAt: "2026-12-19T00:00:00Z",
    editorVersion: "4.1.128",
    documentUuid: "boxed",
    lines: [],
    pads,
    strings: [{ primitiveId: "s1", text: "U1", layer: 3, x: 0, y: 0, fontSize: 40, lineWidth: 6, alignMode: 5 }],
    netRules: [],
    differentialPairs: [],
  };
  assert.equal(findSafeSilkscreenPosition(snap.strings[0], snap, 6), null);
});

test("Case 1 example plans safe power widening, netClass creation, and silkscreen move, and is idempotent", () => {
  const snap = loadExampleSnapshot("examples/case1-power-silkscreen/board.snapshot.json");
  const audit = runBoardAudit(snap, { profileId: "jlc-2layer-free-1oz", powerOverrides: { "+5V": 2.0 } });
  const plan = buildFixPlan(snap, audit, { level: "safe" });

  assert.ok(plan.actions.some((a) => a.kind === "create_net_class" && a.nets.includes("+5V")));
  const widen = plan.actions.find((a) => a.kind === "widen_line");
  assert.ok(widen && widen.kind === "widen_line");
  assert.equal(widen.primitiveId, "c1_pwr_neck");
  assert.equal(widen.targetWidthMil, 31);

  const silk = plan.actions.find((a) => a.kind === "move_silkscreen");
  assert.ok(silk && silk.kind === "move_silkscreen");
  assert.equal(silk.primitiveId, "c1_silk_u1");
  assert.ok(silk.clearanceAfterMil >= 6);

  // Idempotency check: apply actions to a cloned snapshot and verify 0 repeat actions
  const updated: BoardSnapshot = structuredClone(snap);
  updated.netRules = [
    {
      type: "netClass",
      name: "LC_BRAIN_POWER",
      sub: [{ type: "net", name: "+5V", Track: "power31", "Safe Spacing": "default" }],
    },
  ];
  updated.lines = updated.lines.map((l) =>
    l.primitiveId === widen.primitiveId ? { ...l, lineWidth: widen.targetWidthMil } : l,
  );
  updated.strings = updated.strings.map((s) =>
    s.primitiveId === silk.primitiveId ? { ...s, x: silk.afterX, y: silk.afterY } : s,
  );

  const audit2 = runBoardAudit(updated, { profileId: "jlc-2layer-free-1oz", powerOverrides: { "+5V": 2.0 } });
  const plan2 = buildFixPlan(updated, audit2, { level: "safe" });
  assert.equal(plan2.actions.length, 0);
});

test("Case 2 example plans rules-only diff pair registration without touching traces", () => {
  const snap = loadExampleSnapshot("examples/case2-usb-hub-diffpair/board.snapshot.json");
  const audit = runBoardAudit(snap, { profileId: "jlc-2layer-free-1oz" });
  const plan = buildFixPlan(snap, audit, { level: "rules" });

  assert.ok(plan.actions.some((a) => a.kind === "create_diff_pair" && a.name === "DP1"));
  assert.ok(plan.actions.some((a) => a.kind === "create_net_class"));
  assert.equal(plan.actions.every((a) => a.tier === "rule_writeback"), true);
});

test("Case 3 example geometrically blocks congested trace and skips locked trace", () => {
  const snap = loadExampleSnapshot("examples/case3-dense-conflict-rollback/board.snapshot.json");
  const audit = runBoardAudit(snap, { profileId: "jlc-2layer-free-1oz", powerOverrides: { "+5V": 2.0 } });
  const plan = buildFixPlan(snap, audit, { level: "safe" });

  const blocked = plan.skipped.find((s) => s.primitiveId === "c3_congested_line");
  assert.ok(blocked);
  assert.equal(blocked.limitingObstacleId, "c3_neighbor_pad");
  assert.equal(blocked.limitingObstacleType, "pad");

  const locked = plan.skipped.find((s) => s.primitiveId === "c3_locked_line");
  assert.ok(locked);
  assert.match(locked.reason, /锁定/);

  const openAction = plan.actions.find(
    (a) => a.kind === "widen_line" && a.primitiveId === "c3_open_line",
  );
  assert.ok(openAction && openAction.kind === "widen_line");
  assert.equal(openAction.targetWidthMil, 31);
});

test("executeFixPlanTransactional supports dry-run, happy path, and forced DRC rollback", async () => {
  const snap = loadExampleSnapshot("examples/case1-power-silkscreen/board.snapshot.json");
  const audit = runBoardAudit(snap, { profileId: "jlc-2layer-free-1oz", powerOverrides: { "+5V": 2.0 } });
  const plan = buildFixPlan(snap, audit, { level: "safe" });

  // 1. Dry-run invokes zero adapter calls
  let calls = 0;
  const dryReport = await executeFixPlanTransactional(
    plan,
    {
      async runDrc() { calls += 1; throw new Error("should not call"); },
      async createDifferentialPair() { calls += 1; return true; },
      async createNetClass() { calls += 1; return true; },
      async modifyLineWidth() { calls += 1; return 0; },
      async modifySilkscreen() { calls += 1; return null; },
    },
    { dryRun: true },
  );
  assert.equal(calls, 0);
  assert.equal(dryReport.dryRun, true);
  assert.equal(dryReport.summary.dryRun, plan.actions.length);
  assert.match(formatFixReportMarkdown(dryReport), /预演模式/);

  // 2. Forced DRC conflict triggers exact rollback of c1_pwr_neck while committing silkscreen move
  let lineWidthState = 8;
  let silkState = { x: 305, y: -300 };
  let drcRunIndex = 0;

  const conflictAdapter: BoardMutationAdapter = {
    async runDrc(): Promise<DrcResult> {
      drcRunIndex += 1;
      const baseViolation = {
        ruleName: "Import Changes",
        errorType: "Netlist Error",
        layerIds: [],
        position: { x: 0, y: 0 },
        obj1: "",
        obj1Type: "Schematic Netlist",
        explanation: "Baseline netlist diff",
        globalIndex: `err_base_${drcRunIndex}`,
      };
      // If lineWidth was widened past 10 mil, simulate a hidden clearance error!
      if (lineWidthState > 10) {
        return {
          state: "failed",
          totalCount: 2,
          failedItems: 0,
          violations: [
            baseViolation,
            {
              ruleName: "Clearance",
              errorType: "Clearance Error",
              layerIds: [1],
              position: { x: 600, y: -100 },
              obj1: "c1_pwr_neck",
              obj1Type: "Line",
              obj2: "hidden_pad",
              obj2Type: "Pad",
              explanation: "Simulated clearance violation after widen",
              globalIndex: `err_new_${drcRunIndex}`,
            },
          ],
        };
      }
      return {
        state: "failed",
        totalCount: 1,
        failedItems: 0,
        violations: [baseViolation],
      };
    },
    async createDifferentialPair() {
      return true;
    },
    async createNetClass() {
      return true;
    },
    async modifyLineWidth(_id, width) {
      lineWidthState = width;
      return lineWidthState;
    },
    async modifySilkscreen(_id, opts) {
      if (opts.x !== undefined) silkState.x = opts.x;
      if (opts.y !== undefined) silkState.y = opts.y;
      return { ...silkState };
    },
  };

  const execReport = await executeFixPlanTransactional(plan, conflictAdapter, { dryRun: false });
  assert.equal(execReport.summary.rolledBack, 1);
  assert.equal(execReport.summary.applied, 2); // create_net_class + move_silkscreen
  assert.equal(lineWidthState, 8); // Reverted cleanly!
  assert.equal(execReport.drcBeforeCount, 1);
  assert.equal(execReport.drcAfterCount, 1);

  const rolled = execReport.results.find((r) => r.status === "rolled_back");
  assert.ok(rolled);
  assert.equal(rolled.revertedExact, true);
  assert.equal(rolled.introducedViolations?.length, 1);
  assert.match(formatFixReportMarkdown(execReport), /已自动回滚/);
});

test("v0.7.0 active layout assistant snaps unrouted decoupling cap, normalizes 180-deg silkscreen, skips routed caps, and rolls back on DRC conflict", async () => {
  const case4 = loadExampleSnapshot("examples/case4-mcu-layout-brain/board.snapshot.json");
  const audit = runBoardAudit(case4, { profileId: "jlc-2layer-free-1oz" });

  // Functional module clustering produces distinct module groups
  assert.ok((audit.moduleClusters?.length ?? 0) >= 2);
  assert.ok(audit.moduleClusters?.some((m) => m.kind === "mcu_core" && m.designators.includes("U1")));

  // Layout-level fix plan schedules unrouted C1 snap + R1 180->0 silkscreen normalization
  const plan = buildFixPlan(case4, audit, { level: "layout" });
  const decapSnap = plan.actions.find((a) => a.kind === "move_component" && a.designator === "C1");
  assert.ok(decapSnap && decapSnap.kind === "move_component");
  assert.ok(decapSnap.distanceAfterMil <= 180, `expected <= 180 mil, got ${decapSnap.distanceAfterMil}`);

  const silkNorm = plan.actions.find(
    (a) => a.kind === "move_silkscreen" && a.primitiveId === "c4_s_r1",
  );
  assert.ok(silkNorm && silkNorm.kind === "move_silkscreen");
  assert.equal(silkNorm.beforeRotation, 180);
  assert.equal(silkNorm.afterRotation, 0);

  // Verify that when C1 is already routed (has copper trace connected to p_c1_vdd), it is safely SKIPPED
  const routedCase4: BoardSnapshot = {
    ...structuredClone(case4),
    lines: [
      ...case4.lines,
      {
        primitiveId: "c4_l_3v3_routed",
        primitiveType: "Line",
        net: "+3V3",
        layer: 1,
        startX: 520,
        startY: -260,
        endX: 995,
        endY: -110,
        lineWidth: 14,
        primitiveLock: false,
      },
    ],
  };
  const routedAudit = runBoardAudit(routedCase4, { profileId: "jlc-2layer-free-1oz" });
  const routedPlan = buildFixPlan(routedCase4, routedAudit, { level: "layout" });
  assert.equal(routedPlan.actions.some((a) => a.kind === "move_component"), false);
  const skippedCap = routedPlan.skipped.find((s) => s.kind === "move_component" && s.primitiveId === "comp_c1_far");
  assert.ok(skippedCap);
  assert.equal(skippedCap.limitingObstacleId, "c4_l_3v3_routed");

  // Transactional execution rolls back move_component when DRC introduces a violation
  let compPos = { x: decapSnap.beforeX, y: decapSnap.beforeY };
  const rollbackAdapter: BoardMutationAdapter = {
    async runDrc(): Promise<DrcResult> {
      if (compPos.x !== decapSnap.beforeX) {
        return {
          state: "failed",
          totalCount: 1,
          failedItems: 0,
          violations: [
            {
              ruleName: "Courtyard",
              errorType: "Component Overlap",
              layerIds: [1],
              position: { x: compPos.x, y: compPos.y },
              obj1: "comp_c1_far",
              obj1Type: "Component",
              explanation: "Simulated hidden component courtyard conflict",
              globalIndex: "err_comp_1",
            },
          ],
        };
      }
      return { state: "passed", totalCount: 0, failedItems: 0, violations: [] };
    },
    async createDifferentialPair() { return true; },
    async createNetClass() { return true; },
    async modifyLineWidth(_id, w) { return w; },
    async modifySilkscreen(_id, opts) { return opts; },
    async modifyComponent(_id, opts) {
      compPos = { x: opts.x, y: opts.y };
      return { ...compPos, rotation: opts.rotation };
    },
  };
  const subPlan = { ...plan, actions: [decapSnap] };
  const exec = await executeFixPlanTransactional(subPlan, rollbackAdapter, { dryRun: false });
  assert.equal(exec.summary.rolledBack, 1);
  assert.equal(compPos.x, decapSnap.beforeX);
  assert.equal(compPos.y, decapSnap.beforeY);
});
