import { readFile } from "node:fs/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { extractBoardSnapshot } from "../bridge/board-extractor.js";
import { executeFixPlanLive } from "../bridge/fix-executor.js";
import { extractSchematicSnapshot } from "../bridge/schematic-extractor.js";
import { runSchematicAudit } from "../core/analyzers/schematic-audit.js";
import { runBoardAudit } from "../core/audit-engine.js";
import { buildFixPlan } from "../core/fixers/fix-planner.js";
import { executeFixPlanTransactional } from "../core/fixers/transaction-executor.js";
import {
  formatAuditReportMarkdown,
  formatFixReportMarkdown,
  formatSchematicReportMarkdown,
} from "../core/report-formatter.js";
import {
  calcMicrostripDiffImpedance,
  recommendDiffWidthForTargetOhm,
} from "../rules/impedance.js";
import { calcMinTraceWidthMil } from "../rules/ipc2221.js";
import {
  getProcessProfile,
  listInterfaceSpecs,
  listProcessProfiles,
} from "../rules/process-db.js";
import type { BoardSnapshot, SchematicSnapshot } from "../types/pcb.js";

const NO_OP_ADAPTER = {
  async runDrc() {
    throw new Error("Dry-run adapter must not call runDrc");
  },
  async createDifferentialPair() {
    throw new Error("Dry-run adapter must not mutate");
  },
  async createNetClass() {
    throw new Error("Dry-run adapter must not mutate");
  },
  async modifyLineWidth() {
    throw new Error("Dry-run adapter must not mutate");
  },
  async modifySilkscreen() {
    throw new Error("Dry-run adapter must not mutate");
  },
};

async function loadSnapshot(options: {
  snapshotPath?: string;
  includeDrc?: boolean;
}): Promise<BoardSnapshot> {
  if (options.snapshotPath) {
    const raw = await readFile(options.snapshotPath, "utf-8");
    return JSON.parse(raw) as BoardSnapshot;
  }
  return extractBoardSnapshot({ includeDrc: options.includeDrc ?? true });
}

/**
 * Create a standard Model Context Protocol (MCP) server exposing LC-Brain's
 * deterministic Rule-as-Code tools so any MCP-capable LLM works with zero hallucination.
 */
export function createLcBrainMcpServer(): McpServer {
  const server = new McpServer({
    name: "lc-brain",
    version: "0.9.0",
  });

  server.tool(
    "lc_brain_list_rules",
    "查询嘉立创 2/4/6 层制造工艺红线与常用高速/总线接口参考规范（开卷查规则，勿凭记忆猜测）。",
    {},
    async () => {
      const payload = {
        profiles: listProcessProfiles(),
        interfaces: listInterfaceSpecs(),
      };
      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      };
    },
  );

  server.tool(
    "lc_brain_calc_trace_width",
    "按 IPC-2221 确定性公式计算最小安全铜箔线宽（mil 与 mm）。",
    {
      currentA: z.number().positive().describe("目标载流电流（安培 A）"),
      copperOz: z.number().positive().optional().describe("铜厚（oz/ft^2，默认 1.0）"),
      tempRiseC: z.number().positive().optional().describe("允许温升（°C，默认 10.0）"),
      layer: z.enum(["external", "internal"]).optional().describe("外层或内层走线"),
    },
    async ({ currentA, copperOz, tempRiseC, layer }) => {
      const res = calcMinTraceWidthMil({ currentA, copperOz, tempRiseC, layer });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                ...res,
                minWidthMil: Number(res.minWidthMil.toFixed(2)),
                minWidthMm: Number(res.minWidthMm.toFixed(4)),
                areaMil2: Number(res.areaMil2.toFixed(2)),
                copperThicknessMil: Number(res.copperThicknessMil.toFixed(3)),
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.tool(
    "lc_brain_calc_diff_impedance",
    "按 Hammerstad-Jensen + IPC-2141 解析公式估算外层微带线单端阻抗 Z0 与边沿耦合差分阻抗 Zdiff（仅作工程参考估算，不替代全波 EM 仿真）。",
    {
      traceWidthMil: z.number().positive().describe("单根走线宽度（mil）"),
      spacingMil: z.number().positive().describe("差分对边沿到边沿间距（mil）"),
      dielectricHeightMil: z.number().positive().optional().describe("走线至参考地平面介质厚度（mil）；若提供 profileId 可自动读取"),
      dielectricEr: z.number().min(1).optional().describe("介质相对介电常数 Er（默认 4.4）"),
      copperOz: z.number().positive().optional().describe("铜厚（oz/ft^2，默认 1.0）"),
      profileId: z.string().optional().describe("可选工艺档位 ID，如 jlc-4layer-std-1oz"),
      targetDiffOhm: z.number().positive().optional().describe("可选目标差分阻抗（Ω），传入时反推建议参考线宽"),
    },
    async ({
      traceWidthMil,
      spacingMil,
      dielectricHeightMil,
      dielectricEr,
      copperOz,
      profileId,
      targetDiffOhm,
    }) => {
      try {
        const profile = profileId ? getProcessProfile(profileId) : undefined;
        if (profileId && !profile) {
          return {
            isError: true,
            content: [{ type: "text", text: `未知工艺档位 "${profileId}"` }],
          };
        }
        const heightMil = dielectricHeightMil ?? profile?.stackup?.topToInner1Mil;
        if (heightMil === undefined) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: "缺少介质厚度参数：请传入 dielectricHeightMil 或指定含层叠参数的 profileId（如 jlc-4layer-std-1oz）。",
              },
            ],
          };
        }
        const er = dielectricEr ?? profile?.stackup?.dielectricEr ?? 4.4;
        const oz = copperOz ?? profile?.copperOz ?? 1.0;

        const res = calcMicrostripDiffImpedance({
          traceWidthMil,
          spacingMil,
          dielectricHeightMil: heightMil,
          dielectricEr: er,
          copperOz: oz,
        });
        const rec =
          targetDiffOhm !== undefined
            ? recommendDiffWidthForTargetOhm({
                targetDiffOhm,
                spacingMil,
                dielectricHeightMil: heightMil,
                dielectricEr: er,
                copperOz: oz,
              })
            : undefined;

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  singleEndedOhm: Number(res.singleEndedOhm.toFixed(2)),
                  differentialOhm: Number(res.differentialOhm.toFixed(2)),
                  effectiveEr: Number(res.effectiveEr.toFixed(3)),
                  effectiveWidthMil: Number(res.effectiveWidthMil.toFixed(2)),
                  modelName: res.modelName,
                  disclaimer: res.disclaimer,
                  ...(rec
                    ? {
                        recommendation: {
                          targetDiffOhm: rec.targetDiffOhm,
                          recommendedWidthMil: rec.recommendedWidthMil,
                          achievedDiffOhm: Number(rec.achievedDiffOhm.toFixed(2)),
                          withinBounds: rec.withinBounds,
                        },
                      }
                    : {}),
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        };
      }
    },
  );

  server.tool(
    "lc_brain_audit_pcb",
    "运行深度硬件分析（电源/过孔载流瓶颈、Stub/锐角拓扑、差分长度/Skew/解析阻抗、板边间距/丝印碰撞与默认规则/DRC 聚合），返回健康评分与 Markdown 报告。",
    {
      profileId: z.string().optional().describe("工艺档位 ID，如 jlc-2layer-free-1oz / jlc-4layer-std-1oz"),
      powerOverrides: z.record(z.string(), z.number().positive()).optional().describe("关键网络电流覆盖，如 { '+5V': 2.0 }"),
      tempRiseC: z.number().positive().optional().describe("允许温升 °C"),
      ignoreNets: z.array(z.string()).optional().describe("需要忽略告警的网络名列表"),
      snapshotPath: z.string().optional().describe("离线 BoardSnapshot JSON 路径；留空则读取当前打开的嘉立创 EDA PCB"),
      includeDrc: z.boolean().optional().describe("实机模式下是否调用 official checkDetailed()，默认 true"),
    },
    async ({ profileId, powerOverrides, tempRiseC, ignoreNets, snapshotPath, includeDrc }) => {
      try {
        const snapshot = await loadSnapshot({ snapshotPath, includeDrc });
        const report = runBoardAudit(snapshot, {
          profileId,
          powerOverrides,
          tempRiseC,
          ignoreNets,
        });
        return {
          content: [
            {
              type: "text",
              text: `${JSON.stringify({ summary: report.summary, healthScore: report.summary.healthScore, healthGrade: report.summary.healthGrade, profileId: report.profile.id }, null, 2)}\n\n${formatAuditReportMarkdown(report)}`,
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        };
      }
    },
  );

  server.tool(
    "lc_brain_plan_safe_fix",
    "生成经过 2D 几何避障预检的分级修复预演计划（Dry-Run，绝不修改 PCB 画布）。执行实机修复前务必先调用本工具预览。",
    {
      level: z.enum(["rules", "safe", "layout"]).optional().describe("rules=仅一档规则写回，safe=一档+二档2D安全微调（默认），layout=额外包含未布线去耦电容贴靠吸附与全板丝印朝向规范化"),
      profileId: z.string().optional().describe("工艺档位 ID"),
      powerOverrides: z.record(z.string(), z.number().positive()).optional().describe("关键网络电流覆盖"),
      tempRiseC: z.number().positive().optional().describe("允许温升 °C"),
      ignoreNets: z.array(z.string()).optional().describe("需要忽略告警的网络名列表"),
      snapshotPath: z.string().optional().describe("离线 BoardSnapshot JSON 路径；留空则读取当前打开的嘉立创 EDA PCB"),
      includeDrc: z.boolean().optional().describe("实机模式下是否执行 DRC"),
    },
    async ({ level, profileId, powerOverrides, tempRiseC, ignoreNets, snapshotPath, includeDrc }) => {
      try {
        const snapshot = await loadSnapshot({ snapshotPath, includeDrc });
        const audit = runBoardAudit(snapshot, {
          profileId,
          powerOverrides,
          tempRiseC,
          ignoreNets,
        });
        const plan = buildFixPlan(snapshot, audit, { level: level ?? "safe" });
        const report = await executeFixPlanTransactional(plan, NO_OP_ADAPTER, { dryRun: true });
        return {
          content: [
            {
              type: "text",
              text: `${JSON.stringify({ summary: report.summary, skipped: report.skipped }, null, 2)}\n\n${formatFixReportMarkdown(report)}`,
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        };
      }
    },
  );

  server.tool(
    "lc_brain_apply_safe_fix",
    "在正在运行的嘉立创 EDA PCB 上事务执行安全修复（带 DRC 签名差量比对与自动回滚，绝不自动保存工程）。必须显式传入 confirmApply: true。",
    {
      confirmApply: z.boolean().describe("必须设为 true 确认在当前打开的 PCB 上执行事务修改；否则拒绝执行"),
      level: z.enum(["rules", "safe", "layout"]).optional().describe("修复级别，默认 safe（可选 layout 启用预布局去耦电容贴靠与丝印规范化）"),
      profileId: z.string().optional().describe("工艺档位 ID"),
      powerOverrides: z.record(z.string(), z.number().positive()).optional().describe("关键网络电流覆盖"),
      tempRiseC: z.number().positive().optional().describe("允许温升 °C"),
    },
    async ({ confirmApply, level, profileId, powerOverrides, tempRiseC }) => {
      if (!confirmApply) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "已拒绝实机写入：请先调用 lc_brain_plan_safe_fix 预览修复计划与几何拦截清单，取得用户确认后再以 confirmApply: true 调用本工具。",
            },
          ],
        };
      }
      try {
        const snapshot = await extractBoardSnapshot({ includeDrc: true });
        const audit = runBoardAudit(snapshot, { profileId, powerOverrides, tempRiseC });
        const plan = buildFixPlan(snapshot, audit, { level: level ?? "safe" });
        const report = await executeFixPlanLive(plan);
        return {
          content: [
            {
              type: "text",
              text: `${JSON.stringify({ summary: report.summary, drcBeforeCount: report.drcBeforeCount, drcAfterCount: report.drcAfterCount }, null, 2)}\n\n${formatFixReportMarkdown(report)}`,
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        };
      }
    },
  );

  server.tool(
    "lc_brain_audit_schematic",
    "对当前打开的嘉立创 EDA 原理图（或离线 SchematicSnapshot JSON）执行 7 项通用电路语义防呆审查：I2C 上拉、Type-C CC 短接/悬空、LED 限流电阻、晶振负载电容、LDO 输入/输出滤波电容、UART TX↔RX 交叉、单端悬空网络拼写笔误。",
    {
      snapshotPath: z
        .string()
        .optional()
        .describe("离线 SchematicSnapshot JSON 路径；留空则读取当前打开的嘉立创 EDA 原理图"),
    },
    async ({ snapshotPath }) => {
      try {
        const snapshot: SchematicSnapshot = snapshotPath
          ? (JSON.parse(await readFile(snapshotPath, "utf-8")) as SchematicSnapshot)
          : await extractSchematicSnapshot();
        const report = runSchematicAudit(snapshot);
        return {
          content: [
            {
              type: "text",
              text: `${JSON.stringify(
                {
                  summary: report.summary,
                  healthScore: report.summary.healthScore,
                  healthGrade: report.summary.healthGrade,
                },
                null,
                2,
              )}\n\n${formatSchematicReportMarkdown(report)}`,
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        };
      }
    },
  );

  return server;
}

export async function startMcpStdioServer(): Promise<void> {
  const server = createLcBrainMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
