import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  parseJlcedaNetlistToPinMap,
  runSchematicAudit,
} from "../dist/core/analyzers/schematic-audit.js";
import { formatSchematicReportMarkdown } from "../dist/core/report-formatter.js";
import type { SchematicSnapshot } from "../dist/types/pcb.js";

test("parseJlcedaNetlistToPinMap parses JSON array, keyed object, and Protel2 text formats", () => {
  // 1. JLCEDA JSON array format
  const arrayJson = JSON.stringify({
    components: [
      {
        designator: "U1",
        pins: [
          { number: "1", net: "+3V3" },
          { pinNumber: "2", netName: "GND" },
        ],
      },
    ],
  });
  const m1 = parseJlcedaNetlistToPinMap(arrayJson);
  assert.equal(m1.get("U1")?.get("1"), "+3V3");
  assert.equal(m1.get("U1")?.get("2"), "GND");

  // 2. Keyed object format
  const objJson = JSON.stringify({
    components: {
      gge123: {
        props: { Designator: "R1" },
        pins: { "1": "I2C_SCL", "2": { net: "+3V3" } },
      },
    },
  });
  const m2 = parseJlcedaNetlistToPinMap(objJson);
  assert.equal(m2.get("R1")?.get("1"), "I2C_SCL");
  assert.equal(m2.get("R1")?.get("2"), "+3V3");

  // 3. Protel2 text fallback
  const protel = `(\r\nUART1_TX\r\nU1-30\r\nU3-2\r\n)\r\n(\r\nGND\r\nU1-23\r\n)`;
  const m3 = parseJlcedaNetlistToPinMap(protel);
  assert.equal(m3.get("U1")?.get("30"), "UART1_TX");
  assert.equal(m3.get("U3")?.get("2"), "UART1_TX");
  assert.equal(m3.get("U1")?.get("23"), "GND");
});

test("runSchematicAudit detects all 7 universal circuit-semantic families on Case 5 and formats report", () => {
  const raw = readFileSync(
    new URL("../examples/case5-schematic-circuit-audit/schematic.snapshot.json", import.meta.url),
    "utf-8",
  );
  const case5 = JSON.parse(raw) as SchematicSnapshot;
  const report = runSchematicAudit(case5);
  const ids = report.findings.map((f) => f.id);

  assert.ok(ids.some((id) => id.startsWith("SCH-TYPEC-CC-SHORT-")), `missing CC-SHORT in ${ids}`);
  assert.ok(ids.some((id) => id.startsWith("SCH-LDO-CAP-")), `missing LDO-CAP in ${ids}`);
  assert.ok(ids.some((id) => id.startsWith("SCH-UART-CROSS-")), `missing UART-CROSS in ${ids}`);
  assert.ok(ids.some((id) => id.startsWith("SCH-DANGLING-NET-")), `missing DANGLING in ${ids}`);
  assert.ok(ids.some((id) => id.startsWith("SCH-I2C-PULLUP-")), `missing I2C-PULLUP in ${ids}`);
  assert.ok(ids.some((id) => id.startsWith("SCH-XTAL-CAP-")), `missing XTAL-CAP in ${ids}`);
  assert.ok(ids.some((id) => id.startsWith("SCH-LED-RES-")), `missing LED-RES in ${ids}`);

  assert.equal(report.summary.componentCount, 8);
  assert.ok(report.summary.healthScore < 60);

  const md = formatSchematicReportMarkdown(report);
  assert.match(md, /# LC-Brain 原理图电路防呆深度审查报告/);
  assert.match(md, /Case5-STM32-CH340-Schematic-Brain/);
  assert.match(md, /SCH-TYPEC-CC-SHORT-/);
  assert.match(md, /SCH-UART-CROSS-/);
});
