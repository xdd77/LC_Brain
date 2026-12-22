import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DEFAULT_JLC_KNOWLEDGE_BASE } from "../dist/core/knowledge/default-db.js";
import {
  calcMicrostripDiffImpedance,
  recommendDiffWidthForTargetOhm,
} from "../dist/rules/impedance.js";
import {
  calcMaxCurrentA,
  calcMinTraceWidthMil,
  calcViaMaxCurrentA,
} from "../dist/rules/ipc2221.js";
import { getInterfaceSpec, getProcessProfile, listProcessProfiles } from "../dist/rules/process-db.js";

test("IPC-2221 external 1A 1oz 10C matches standard reference (~11.8 mil)", () => {
  const res = calcMinTraceWidthMil({
    currentA: 1.0,
    copperOz: 1.0,
    tempRiseC: 10.0,
    layer: "external",
  });
  assert.ok(res.minWidthMil > 11.4 && res.minWidthMil < 12.2, `got ${res.minWidthMil}`);
  assert.ok(res.minWidthMm > 0.29 && res.minWidthMm < 0.31, `got ${res.minWidthMm}`);
});

test("IPC-2221 internal layer requires significantly wider trace than external", () => {
  const ext = calcMinTraceWidthMil({ currentA: 1.0, copperOz: 1.0, tempRiseC: 10.0, layer: "external" });
  const intl = calcMinTraceWidthMil({ currentA: 1.0, copperOz: 1.0, tempRiseC: 10.0, layer: "internal" });
  assert.ok(intl.minWidthMil > ext.minWidthMil * 2.4);
});

test("calcMaxCurrentA is inverse of calcMinTraceWidthMil", () => {
  const res = calcMinTraceWidthMil({ currentA: 2.5, copperOz: 1.0, tempRiseC: 10.0, layer: "external" });
  const maxA = calcMaxCurrentA({ widthMil: res.minWidthMil, copperOz: 1.0, tempRiseC: 10.0, layer: "external" });
  assert.ok(Math.abs(maxA - 2.5) < 1e-6);
});

test("IPC-2221 rejects non-positive inputs", () => {
  assert.throws(() => calcMinTraceWidthMil({ currentA: 0 }), RangeError);
  assert.throws(() => calcMinTraceWidthMil({ currentA: -1, copperOz: 1 }), RangeError);
  assert.throws(() => calcMinTraceWidthMil({ currentA: 1, tempRiseC: 0 }), RangeError);
});

test("JLC process knowledge base loads profiles and interfaces", () => {
  const profiles = listProcessProfiles();
  assert.ok(profiles.length >= 3);
  const twoLayer = getProcessProfile("jlc-2layer-free-1oz");
  assert.equal(twoLayer?.minTraceWidthMil, 5.0);
  const usb2 = getInterfaceSpec("usb2");
  assert.equal(usb2?.targetDiffImpedanceOhm, 90);
});

test("DEFAULT_JLC_KNOWLEDGE_BASE stays in lockstep with knowledge/jlc-process.json", () => {
  const jsonText = readFileSync(new URL("../knowledge/jlc-process.json", import.meta.url), "utf-8");
  assert.deepEqual(DEFAULT_JLC_KNOWLEDGE_BASE, JSON.parse(jsonText));
});

test("calcViaMaxCurrentA computes positive barrel ampacity increasing with drill size", () => {
  const v8 = calcViaMaxCurrentA({ holeDiameterMil: 8, tempRiseC: 10 });
  const v12 = calcViaMaxCurrentA({ holeDiameterMil: 12, tempRiseC: 10 });
  assert.ok(v8.maxCurrentA > 0.5 && v8.maxCurrentA < 3.0, `got ${v8.maxCurrentA}`);
  assert.ok(v12.maxCurrentA > v8.maxCurrentA);
  assert.throws(() => calcViaMaxCurrentA({ holeDiameterMil: 0 }), RangeError);
});

test("calcMicrostripDiffImpedance estimates JLC04161H-7628 USB diff pair and recommends width", () => {
  const res = calcMicrostripDiffImpedance({
    traceWidthMil: 10,
    spacingMil: 6,
    dielectricHeightMil: 8.28,
    dielectricEr: 4.4,
    copperOz: 1.0,
  });
  assert.ok(res.differentialOhm > 80 && res.differentialOhm < 98, `got ${res.differentialOhm}`);
  assert.ok(res.singleEndedOhm > 40 && res.singleEndedOhm < 65, `got ${res.singleEndedOhm}`);
  assert.match(res.disclaimer, /不替代全波电磁场仿真/);

  const rec = recommendDiffWidthForTargetOhm({
    targetDiffOhm: 90,
    spacingMil: 6,
    dielectricHeightMil: 8.28,
    dielectricEr: 4.4,
    copperOz: 1.0,
  });
  assert.equal(rec.withinBounds, true);
  assert.ok(Math.abs(rec.achievedDiffOhm - 90) < 2.0, `got ${rec.achievedDiffOhm}`);
  assert.throws(
    () =>
      calcMicrostripDiffImpedance({
        traceWidthMil: 10,
        spacingMil: 6,
        dielectricHeightMil: 8.28,
        dielectricEr: 0.5,
      }),
    RangeError,
  );
});
