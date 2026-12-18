import assert from "node:assert/strict";
import test from "node:test";
import { diffDrcViolations, violationSignature } from "../dist/analyzers/drc-signature.js";
import type { DrcViolation } from "../dist/types/pcb.js";

function makeViolation(overrides: Partial<DrcViolation> = {}): DrcViolation {
  return {
    ruleName: "Clearance",
    errorType: "Clearance Error",
    layerIds: [1],
    position: { x: 100.123, y: -200.456 },
    obj1: "line_1",
    obj1Type: "Line",
    obj2: "pad_2",
    obj2Type: "Pad",
    explanation: "Clearance too small",
    globalIndex: "err0",
    ...overrides,
  };
}

test("diffDrcViolations ignores globalIndex drift across runs", () => {
  const before = [
    makeViolation({
      ruleName: "Import Changes",
      errorType: "Netlist Error",
      layerIds: [],
      position: { x: 0, y: 0 },
      obj1: "",
      obj2: undefined,
      globalIndex: "err0",
    }),
  ];
  const after = [
    makeViolation({
      ruleName: "Import Changes",
      errorType: "Netlist Error",
      layerIds: [],
      position: { x: 0, y: 0 },
      obj1: "",
      obj2: undefined,
      globalIndex: "err1",
    }),
  ];

  const diff = diffDrcViolations(before, after);
  assert.equal(diff.introduced.length, 0);
  assert.equal(diff.resolved.length, 0);
  assert.equal(diff.unchangedCount, 1);
  assert.equal(diff.safeToCommit, true);
});

test("diffDrcViolations flags newly introduced violations as unsafe to commit", () => {
  const baseline = makeViolation({ globalIndex: "err0" });
  const newlyIntroduced = makeViolation({
    obj1: "line_99",
    position: { x: 500, y: -300 },
    globalIndex: "err1",
  });

  const diff = diffDrcViolations([baseline], [baseline, newlyIntroduced]);
  assert.equal(diff.introduced.length, 1);
  assert.equal(diff.introduced[0].obj1, "line_99");
  assert.equal(diff.safeToCommit, false);
});

test("violationSignature normalizes layer order and coordinates", () => {
  const s1 = violationSignature(makeViolation({ layerIds: [2, 1], position: { x: 10.1234, y: 20.5678 } }));
  const s2 = violationSignature(makeViolation({ layerIds: [1, 2], position: { x: 10.1249, y: 20.5661 } }));
  assert.equal(s1, s2);
});
