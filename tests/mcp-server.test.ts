import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createLcBrainMcpServer } from "../dist/mcp/server.js";

test("MCP server registers all 7 tools and serves deterministic audit, schematic audit, impedance, plan, and safety refusal", async () => {
  const server = createLcBrainMcpServer();
  const client = new Client({ name: "lc-brain-test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  try {
    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "lc_brain_apply_safe_fix",
      "lc_brain_audit_pcb",
      "lc_brain_audit_schematic",
      "lc_brain_calc_diff_impedance",
      "lc_brain_calc_trace_width",
      "lc_brain_list_rules",
      "lc_brain_plan_safe_fix",
    ]);

    const impRes = await client.callTool({
      name: "lc_brain_calc_diff_impedance",
      arguments: {
        traceWidthMil: 10,
        spacingMil: 6,
        profileId: "jlc-4layer-std-1oz",
        targetDiffOhm: 90,
      },
    });
    const impObj = JSON.parse((impRes.content as Array<{ text: string }>)[0].text);
    assert.ok(impObj.differentialOhm > 80 && impObj.differentialOhm < 98);
    assert.ok(impObj.recommendation?.recommendedWidthMil > 0);
    assert.match(impObj.disclaimer, /不替代全波电磁场仿真/);

    const rulesRes = await client.callTool({ name: "lc_brain_list_rules", arguments: {} });
    const rulesText = (rulesRes.content as Array<{ text: string }>)[0].text;
    assert.match(rulesText, /jlc-4layer-std-1oz/);

    const calcRes = await client.callTool({
      name: "lc_brain_calc_trace_width",
      arguments: { currentA: 1.0, copperOz: 1.0, tempRiseC: 10.0, layer: "external" },
    });
    const calcObj = JSON.parse((calcRes.content as Array<{ text: string }>)[0].text);
    assert.ok(calcObj.minWidthMil > 11.4 && calcObj.minWidthMil < 12.2);

    const case1Path = fileURLToPath(
      new URL("../examples/case1-power-silkscreen/board.snapshot.json", import.meta.url),
    );
    const auditRes = await client.callTool({
      name: "lc_brain_audit_pcb",
      arguments: { snapshotPath: case1Path, powerOverrides: { "+5V": 2.0 } },
    });
    const auditText = (auditRes.content as Array<{ text: string }>)[0].text;
    assert.match(auditText, /c1_pwr_neck/);
    assert.match(auditText, /LC-Brain PCB 深度体检报告/);

    const case3Path = fileURLToPath(
      new URL("../examples/case3-dense-conflict-rollback/board.snapshot.json", import.meta.url),
    );
    const planRes = await client.callTool({
      name: "lc_brain_plan_safe_fix",
      arguments: { snapshotPath: case3Path, powerOverrides: { "+5V": 2.0 } },
    });
    const planText = (planRes.content as Array<{ text: string }>)[0].text;
    assert.match(planText, /c3_neighbor_pad/);
    assert.match(planText, /c3_locked_line/);

    const case5Path = fileURLToPath(
      new URL("../examples/case5-schematic-circuit-audit/schematic.snapshot.json", import.meta.url),
    );
    const schRes = await client.callTool({
      name: "lc_brain_audit_schematic",
      arguments: { snapshotPath: case5Path },
    });
    const schText = (schRes.content as Array<{ text: string }>)[0].text;
    assert.match(schText, /SCH-TYPEC-CC-SHORT-/);
    assert.match(schText, /SCH-UART-CROSS-/);
    assert.match(schText, /LC-Brain 原理图电路防呆深度审查报告/);

    const refuseRes = await client.callTool({
      name: "lc_brain_apply_safe_fix",
      arguments: { confirmApply: false },
    });
    assert.equal(refuseRes.isError, true);
    assert.match((refuseRes.content as Array<{ text: string }>)[0].text, /已拒绝实机写入/);
  } finally {
    await client.close();
    await server.close();
  }
});
