import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyNets,
  detectDifferentialPairCandidates,
  inferBoardPowerCurrents,
} from "../dist/rules/net-classifier.js";

test("detectDifferentialPairCandidates matches real USB hub board nets", () => {
  const nets = ["$1N29", "GND", "+5V", "CC1", "CC2", "DP1", "DM1", "DP2", "DM2", "DP", "DM"];
  const pairs = detectDifferentialPairCandidates(nets);

  assert.equal(pairs.length, 3);
  assert.deepEqual(
    pairs.map((p) => `${p.positiveNet}/${p.negativeNet}`).sort(),
    ["DP/DM", "DP1/DM1", "DP2/DM2"],
  );
});

test("detectDifferentialPairCandidates supports _P/_N, _D+/D-, TXP/TXN, CANH/CANL", () => {
  const pairs = detectDifferentialPairCandidates([
    "ETH_TX_P",
    "ETH_TX_N",
    "USB_D+",
    "USB_D-",
    "CANH",
    "CANL",
  ]);
  assert.equal(pairs.length, 3);
});

test("classifyNets separates ground, power, diff_pair, signal and honors overrides", () => {
  const classified = classifyNets(["GND", "+5V", "CC1", "DP1", "DM1", "CUSTOM_RAIL"], {
    powerOverrides: { CUSTOM_RAIL: 3.5 },
  });

  const byNet = new Map(classified.map((c) => [c.net, c]));
  assert.equal(byNet.get("GND")?.category, "ground");
  assert.equal(byNet.get("+5V")?.category, "power");
  assert.equal(byNet.get("+5V")?.expectedCurrentA, 1.5);
  assert.equal(byNet.get("CC1")?.category, "signal");
  assert.equal(byNet.get("DP1")?.category, "diff_pair");
  assert.equal(byNet.get("DP1")?.diffPairPartner, "DM1");
  assert.equal(byNet.get("CUSTOM_RAIL")?.category, "power");
  assert.equal(byNet.get("CUSTOM_RAIL")?.expectedCurrentA, 3.5);
});

test("expanded power rails and RS485/LVDS differential pairs classify accurately", () => {
  const classified = classifyNets([
    "SYS_3V3",
    "AVDD",
    "P5V0",
    "RS485_A",
    "RS485_B",
    "LVDS0P",
    "LVDS0N",
  ]);
  const byNet = new Map(classified.map((c) => [c.net, c]));
  assert.equal(byNet.get("SYS_3V3")?.category, "power");
  assert.equal(byNet.get("AVDD")?.category, "power");
  assert.equal(byNet.get("P5V0")?.category, "power");
  assert.equal(byNet.get("RS485_A")?.category, "diff_pair");
  assert.equal(byNet.get("RS485_A")?.diffPairPartner, "RS485_B");
  assert.equal(byNet.get("LVDS0P")?.category, "diff_pair");
  assert.equal(byNet.get("LVDS0P")?.diffPairPartner, "LVDS0N");
});

test("inferBoardPowerCurrents infers higher current for Type-C, multi-port USB Hub, and USB-PD", () => {
  const typeCHints = inferBoardPowerCurrents(["GND", "+5V", "CC1", "CC2", "DP", "DM", "DP1", "DM1"]);
  assert.equal(typeCHints["+5V"]?.currentA, 3.0);
  assert.match(typeCHints["+5V"]?.reason ?? "", /Type-C/);

  const multiHubHints = inferBoardPowerCurrents(["GND", "VBUS", "DP1", "DM1", "DP2", "DM2", "DP3", "DM3"]);
  assert.equal(multiHubHints.VBUS?.currentA, 2.0);
  assert.match(multiHubHints.VBUS?.reason ?? "", /3 组 USB 差分对/);

  const pdHints = inferBoardPowerCurrents(["GND", "VBUS_PD", "SCL", "SDA"]);
  assert.equal(pdHints.VBUS_PD?.currentA, 3.0);
  assert.match(pdHints.VBUS_PD?.reason ?? "", /USB-PD/);

  const plainHints = inferBoardPowerCurrents(["GND", "+5V", "CC1", "DP1", "DM1"]);
  assert.deepEqual(plainHints, {});
});
