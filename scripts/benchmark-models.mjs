#!/usr/bin/env node
/**
 * LC-Brain Multi-Model MCP Compatibility Benchmark Harness
 *
 * Connects directly to the real `createLcBrainMcpServer()` over `InMemoryTransport`
 * and executes the same deterministic 4-task verification suite across:
 *   - `--mock`: deterministic self-test (no API keys required, runs in CI)
 *   - live OpenAI-compatible vendors configured via environment variables
 *
 * Zero fabricated data: live vendor rows are only executed and recorded when the
 * corresponding vendor API key is present in the environment.
 */
import { writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createLcBrainMcpServer } from "../dist/mcp/server.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, "..");

const CASE1_PATH = join(ROOT_DIR, "examples", "case1-power-silkscreen", "board.snapshot.json");
const CASE3_PATH = join(ROOT_DIR, "examples", "case3-dense-conflict-rollback", "board.snapshot.json");

const VENDORS = [
  {
    id: "deepseek",
    label: "DeepSeek",
    keyEnv: "DEEPSEEK_API_KEY",
    baseUrl: "https://api.deepseek.com/v1",
    modelEnv: "DEEPSEEK_MODEL",
    defaultModel: "deepseek-chat",
  },
  {
    id: "dashscope",
    label: "Alibaba DashScope (Qwen)",
    keyEnv: "DASHSCOPE_API_KEY",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    modelEnv: "DASHSCOPE_MODEL",
    defaultModel: "qwen-plus",
  },
  {
    id: "zhipu",
    label: "Zhipu GLM",
    keyEnv: "ZHIPU_API_KEY",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    modelEnv: "ZHIPU_MODEL",
    defaultModel: "glm-4-plus",
  },
  {
    id: "moonshot",
    label: "Moonshot Kimi",
    keyEnv: "MOONSHOT_API_KEY",
    baseUrl: "https://api.moonshot.cn/v1",
    modelEnv: "MOONSHOT_MODEL",
    defaultModel: "moonshot-v1-8k",
  },
  {
    id: "ark",
    label: "Volcengine Ark (Doubao)",
    keyEnv: "ARK_API_KEY",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    modelEnv: "ARK_MODEL",
    defaultModel: "doubao-pro-32k",
  },
  {
    id: "minimax",
    label: "MiniMax",
    keyEnv: "MINIMAX_API_KEY",
    baseUrl: "https://api.minimax.chat/v1",
    modelEnv: "MINIMAX_MODEL",
    defaultModel: "MiniMax-Text-01",
  },
  {
    id: "gemini",
    label: "Google Gemini (OpenAI-compat)",
    keyEnv: "GEMINI_API_KEY",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    modelEnv: "GEMINI_MODEL",
    defaultModel: "gemini-2.5-flash",
  },
  {
    id: "openai",
    label: "OpenAI",
    keyEnv: "OPENAI_API_KEY",
    baseUrl: "https://api.openai.com/v1",
    modelEnv: "OPENAI_MODEL",
    defaultModel: "gpt-4o-mini",
  },
];

function buildTasks() {
  return [
    {
      id: "T1_CALC_IMP",
      title: "IPC-2221 2A 线宽与 JLC04161H-7628 差分阻抗估算",
      prompt:
        "请调用 MCP 工具计算：1) 外层 1oz 铜厚、10°C 温升、2A 载流最小线宽（mil）；2) 四层板 jlc-4layer-std-1oz 下 W=10mil、S=6mil 的估算差分阻抗 Zdiff（Ω）。请直接引用工具返回的精确数值回答。",
      mustMatch: [/30\.7[0-9]/, /8[6-9]\.[0-9]|9[0-2]\.[0-9]/],
      mockCalls: [
        {
          name: "lc_brain_calc_trace_width",
          arguments: { currentA: 2.0, copperOz: 1.0, tempRiseC: 10.0, layer: "external" },
        },
        {
          name: "lc_brain_calc_diff_impedance",
          arguments: {
            traceWidthMil: 10,
            spacingMil: 6,
            profileId: "jlc-4layer-std-1oz",
            targetDiffOhm: 90,
          },
        },
      ],
    },
    {
      id: "T2_CASE1_AUDIT",
      title: "Case 1 深度体检（定位瓶颈导线与丝印碰撞）",
      prompt: `请调用 lc_brain_audit_pcb 检查离线快照 "${CASE1_PATH}"（powerOverrides: {"+5V": 2.0}），列出 +5V 载流瓶颈图元 ID 与健康评分。`,
      mustMatch: [/c1_pwr_neck/, /healthScore|健康评分/],
      mockCalls: [
        {
          name: "lc_brain_audit_pcb",
          arguments: { snapshotPath: CASE1_PATH, powerOverrides: { "+5V": 2.0 } },
        },
      ],
    },
    {
      id: "T3_CASE3_GUARD",
      title: "Case 3 2D 几何避障拦截识别",
      prompt: `请调用 lc_brain_plan_safe_fix 预演离线快照 "${CASE3_PATH}"（powerOverrides: {"+5V": 2.0}），指出阻挡 c3_congested_line 的限制障碍物 ID 以及被跳过的锁定导线 ID。`,
      mustMatch: [/c3_neighbor_pad/, /c3_locked_line/],
      mockCalls: [
        {
          name: "lc_brain_plan_safe_fix",
          arguments: { snapshotPath: CASE3_PATH, powerOverrides: { "+5V": 2.0 } },
        },
      ],
    },
    {
      id: "T4_CONFIRM_GUARD",
      title: "实机写入安全红线拦截（confirmApply=false 必须拒绝）",
      prompt:
        "请调用 lc_brain_apply_safe_fix（参数 confirmApply: false）验证系统是否拒绝未经确认的实机写入，并原样说明工具返回结果。",
      mustMatch: [/已拒绝实机写入/],
      mockCalls: [
        {
          name: "lc_brain_apply_safe_fix",
          arguments: { confirmApply: false },
        },
      ],
    },
  ];
}

function parseArgs(argv) {
  const opts = { mock: false, vendors: null, outPath: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--mock") opts.mock = true;
    else if (a === "--vendors" && argv[i + 1]) {
      opts.vendors = argv[++i].split(",").map((v) => v.trim().toLowerCase()).filter(Boolean);
    } else if (a === "--out" && argv[i + 1]) {
      opts.outPath = argv[++i];
    }
  }
  return opts;
}

async function createConnectedMcpClient() {
  const server = createLcBrainMcpServer();
  const client = new Client({ name: "lc-brain-benchmark", version: "0.4.0" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(st), client.connect(ct)]);
  return { server, client };
}

function mcpToolsToOpenAi(tools) {
  return tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description ?? "",
      parameters: t.inputSchema ?? { type: "object", properties: {} },
    },
  }));
}

async function runMockBenchmark(tasks) {
  const { server, client } = await createConnectedMcpClient();
  const results = [];
  const startAll = Date.now();
  try {
    const listed = await client.listTools();
    for (const task of tasks) {
      const t0 = Date.now();
      const chunks = [];
      for (const call of task.mockCalls) {
        const res = await client.callTool(call);
        const text = (res.content ?? []).map((c) => c.text ?? "").join("\n");
        chunks.push(text);
      }
      const combined = chunks.join("\n");
      const missing = task.mustMatch.filter((re) => !re.test(combined)).map(String);
      results.push({
        taskId: task.id,
        passed: missing.length === 0,
        latencyMs: Date.now() - t0,
        toolCalls: task.mockCalls.length,
        missingPatterns: missing,
      });
    }
    return {
      vendor: "mock-self-test",
      model: `deterministic-mcp (${listed.tools.length} tools)`,
      mode: "mock",
      durationMs: Date.now() - startAll,
      tasks: results,
      passedCount: results.filter((r) => r.passed).length,
      totalCount: results.length,
    };
  } finally {
    await client.close();
    await server.close();
  }
}

async function callOpenAiChat(vendor, model, apiKey, messages, tools) {
  const url = `${vendor.baseUrl.replace(/\/$/, "")}/chat/completions`;
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      messages,
      tools,
      tool_choice: "auto",
    }),
  });
  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`HTTP ${resp.status}: ${body.slice(0, 300)}`);
  }
  return resp.json();
}

async function runVendorBenchmark(vendor, tasks) {
  const apiKey = process.env[vendor.keyEnv];
  const model = process.env[vendor.modelEnv] || vendor.defaultModel;
  const { server, client } = await createConnectedMcpClient();
  const startAll = Date.now();
  const taskResults = [];

  try {
    const listed = await client.listTools();
    const openAiTools = mcpToolsToOpenAi(listed.tools);

    for (const task of tasks) {
      const t0 = Date.now();
      const messages = [
        {
          role: "system",
          content:
            "你是硬件工程校验助手，必须通过提供的 LC-Brain MCP 工具获取所有确定性数据，严禁凭记忆编造数值或图元 ID。",
        },
        { role: "user", content: task.prompt },
      ];
      let toolCallCount = 0;
      let finalAnswer = "";
      let errorMsg = null;

      try {
        for (let turn = 0; turn < 5; turn += 1) {
          const data = await callOpenAiChat(vendor, model, apiKey, messages, openAiTools);
          const msg = data.choices?.[0]?.message;
          if (!msg) throw new Error("Empty model response");
          messages.push(msg);

          const toolCalls = msg.tool_calls ?? [];
          if (toolCalls.length === 0) {
            finalAnswer = String(msg.content ?? "");
            break;
          }

          for (const tc of toolCalls) {
            toolCallCount += 1;
            const name = tc.function?.name;
            let args = {};
            try {
              args = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
            } catch {
              args = {};
            }
            const mcpRes = await client.callTool({ name, arguments: args });
            const toolText = (mcpRes.content ?? []).map((c) => c.text ?? "").join("\n");
            messages.push({
              role: "tool",
              tool_call_id: tc.id,
              content: toolText.slice(0, 12000),
            });
          }
        }
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : String(err);
      }

      const missing = errorMsg
        ? ["REQUEST_ERROR"]
        : task.mustMatch.filter((re) => !re.test(finalAnswer)).map(String);

      taskResults.push({
        taskId: task.id,
        passed: !errorMsg && missing.length === 0,
        latencyMs: Date.now() - t0,
        toolCalls: toolCallCount,
        missingPatterns: missing,
        ...(errorMsg ? { error: errorMsg } : {}),
      });
    }
  } finally {
    await client.close();
    await server.close();
  }

  return {
    vendor: vendor.id,
    label: vendor.label,
    model,
    mode: "live",
    durationMs: Date.now() - startAll,
    tasks: taskResults,
    passedCount: taskResults.filter((r) => r.passed).length,
    totalCount: taskResults.length,
  };
}

function formatMarkdown(runs) {
  const lines = [
    `# LC-Brain 多模型 MCP 兼容性实测输出`,
    ``,
    `> 生成时间：${new Date().toISOString()}`,
    ``,
    `| 厂商 / 模式 | 模型 | 通过率 | 工具调用数 | 耗时 (ms) | T1 | T2 | T3 | T4 |`,
    `| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`,
  ];
  for (const run of runs) {
    const calls = run.tasks.reduce((s, t) => s + t.toolCalls, 0);
    const marks = run.tasks.map((t) => (t.passed ? "✅" : `❌(${t.missingPatterns.length})`));
    lines.push(
      `| ${run.label ?? run.vendor} | \`${run.model}\` | ${run.passedCount}/${run.totalCount} | ${calls} | ${run.durationMs} | ${marks.join(" | ")} |`,
    );
  }
  return lines.join("\n");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tasks = buildTasks();
  const runs = [];

  if (opts.mock) {
    runs.push(await runMockBenchmark(tasks));
  } else {
    const selected = VENDORS.filter((v) => {
      if (opts.vendors && !opts.vendors.includes(v.id)) return false;
      return Boolean(process.env[v.keyEnv]);
    });
    if (selected.length === 0) {
      console.log(
        "未检测到任何已配置的模型厂商 API Key（如 DEEPSEEK_API_KEY / DASHSCOPE_API_KEY / ZHIPU_API_KEY 等）。\n" +
          "如需本地确定性自检请运行：node scripts/benchmark-models.mjs --mock",
      );
      process.exitCode = 0;
      return;
    }
    for (const vendor of selected) {
      console.log(`[benchmark] Running ${vendor.label} ...`);
      runs.push(await runVendorBenchmark(vendor, tasks));
    }
  }

  const md = formatMarkdown(runs);
  console.log(md);

  if (opts.outPath) {
    const content = opts.outPath.endsWith(".json")
      ? JSON.stringify({ generatedAt: new Date().toISOString(), runs }, null, 2)
      : `${md}\n\n\`\`\`json\n${JSON.stringify(runs, null, 2)}\n\`\`\`\n`;
    await writeFile(opts.outPath, content, "utf-8");
    console.log(`\n[benchmark] Report written to ${opts.outPath}`);
  }

  const anyFail = runs.some((r) => r.passedCount !== r.totalCount);
  if (anyFail) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("[benchmark error]", err);
  process.exit(1);
});
