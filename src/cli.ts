#!/usr/bin/env node
import { existsSync, realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { extractBoardSnapshot } from "./bridge/board-extractor.js";
import { detectCliExecutable, listSessions, runDoctor } from "./bridge/cli-runner.js";
import { executeFixPlanLive } from "./bridge/fix-executor.js";
import { extractSchematicSnapshot } from "./bridge/schematic-extractor.js";
import {
  DEFAULT_CONFIG_FILENAME,
  DEFAULT_PROJECT_CONFIG_TEMPLATE,
  loadProjectConfig,
  mergeAuditOptions,
} from "./config/project-config.js";
import { runSchematicAudit } from "./core/analyzers/schematic-audit.js";
import { runBoardAudit } from "./core/audit-engine.js";
import { buildFixPlan } from "./core/fixers/fix-planner.js";
import {
  type BoardMutationAdapter,
  executeFixPlanTransactional,
} from "./core/fixers/transaction-executor.js";
import {
  formatAuditReportHtml,
  formatAuditReportMarkdown,
  formatFixReportMarkdown,
  formatSchematicReportMarkdown,
} from "./core/report-formatter.js";
import {
  calcMicrostripDiffImpedance,
  recommendDiffWidthForTargetOhm,
} from "./rules/impedance.js";
import { calcMinTraceWidthMil, type TraceLayerPosition } from "./rules/ipc2221.js";
import {
  getProcessProfile,
  listInterfaceSpecs,
  listProcessProfiles,
} from "./rules/process-db.js";
import { startMcpStdioServer } from "./mcp/server.js";
import type {
  BoardSnapshot,
  FixExecutionReport,
  FixLevel,
  SchematicSnapshot,
} from "./types/pcb.js";

export interface ParsedCliCommand {
  command:
    | "help"
    | "init"
    | "rules-list"
    | "rules-calc"
    | "rules-impedance"
    | "doctor"
    | "check"
    | "check-sch"
    | "fix"
    | "mcp";
  currentA?: number;
  copperOz?: number;
  tempRiseC?: number;
  layer?: TraceLayerPosition;
  widthMil?: number;
  spacingMil?: number;
  heightMil?: number;
  er?: number;
  targetOhm?: number;
  profileId?: string;
  powerOverrides?: Record<string, number>;
  configPath?: string;
  ignoreNets?: string[];
  snapshotPath?: string;
  saveSnapshotPath?: string;
  outPath?: string;
  includeDrc?: boolean;
  json?: boolean;
  level?: FixLevel;
  apply?: boolean;
  force?: boolean;
}

const HELP_TEXT = `LC-Brain v0.9.0 — Rule-as-Code PCB & Schematic checker and safe fixer for JLCEDA Pro

Usage:
  lc-brain <command> [options]

Commands:
  init [--force]              Create a starter .lc-brain.json project configuration
  check [options]             Run full read-only PCB audit on active JLCEDA board or snapshot
    --profile <id>            Process profile id (default: jlc-2layer-free-1oz)
    --power <NET=A,...>       Override expected rail currents (e.g. +5V=2.0,VBAT=3.0)
    --temp-rise <C>           Allowed temperature rise in °C
    --config <path>           Load config JSON instead of auto-discovered .lc-brain.json
    --ignore-net <N1,N2>      Waive findings on specified nets
    --snapshot <path>         Audit an offline BoardSnapshot JSON file instead of live EDA
    --save-snapshot <path>    Save extracted BoardSnapshot JSON to file
    --out <path>              Write report (Markdown, HTML if .html, or JSON) to file
    --no-drc                  Skip running live pcb_Drc.checkDetailed()
    --json                    Print AuditReport as JSON instead of Markdown
  check-sch [options]         Run circuit-semantic audit on active Schematic or snapshot
    --snapshot <path>         Audit an offline SchematicSnapshot JSON file
    --out <path>              Write report (Markdown or JSON) to file
    --json                    Print SchematicAuditReport as JSON instead of Markdown
  fix [options]               Plan (dry-run default) or apply safe transactional PCB fixes
    --level <rules|safe|layout> Fix level: "rules" (tier 1), "safe" (tier 1+2, default), or "layout" (+ decap snap & silkscreen normalizer)
    --apply                   Execute mutations live in JLCEDA Pro with DRC rollback guard
    --profile <id>            Process profile id (default: jlc-2layer-free-1oz)
    --power <NET=A,...>       Override expected rail currents
    --temp-rise <C>           Allowed temperature rise in °C
    --config <path>           Load config JSON instead of auto-discovered .lc-brain.json
    --ignore-net <N1,N2>      Waive findings on specified nets
    --snapshot <path>         Preview fix plan offline from BoardSnapshot JSON (dry-run only)
    --out <path>              Write FixExecutionReport (Markdown or JSON) to file
    --json                    Print FixExecutionReport as JSON instead of Markdown
  rules list                  List JLC process profiles and high-speed interface specs
  rules calc [options]        Calculate IPC-2221 minimum copper trace width
    --current <A>             Required load current in Amps (e.g. 2.0)
    --copper <oz>             Copper weight in oz/ft^2 (default: 1)
    --temp-rise <C>           Allowed temperature rise in °C (default: 10)
    --layer <external|internal> Layer position (default: external)
  rules impedance [options]   Estimate analytical microstrip differential impedance (Zdiff)
    --width <mil>             Single trace width in mil
    --spacing <mil>           Edge-to-edge coupling spacing in mil
    --height <mil>            Dielectric height to reference plane in mil
    --er <val>                Dielectric constant Er (default: 4.4)
    --copper <oz>             Copper weight in oz/ft^2 (default: 1)
    --profile <id>            Use JLC profile stackup defaults (e.g. jlc-4layer-std-1oz)
    --target <ohm>            Optional target Zdiff (ohm) to recommend trace width
  doctor                      Detect local lceda-pro/easyeda-pro CLI and bridge status
  mcp                         Start standard MCP server over stdio for AI agents
  --help, -h                  Show this help message
`;

function readFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) {
    return undefined;
  }
  const next = args[idx + 1];
  if (next === undefined || next.startsWith("--")) {
    throw new Error(`Missing value for flag ${flag}`);
  }
  return next;
}

export function parsePowerOverrides(raw: string): Record<string, number> {
  const result: Record<string, number> = {};
  for (const item of raw.split(",")) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.lastIndexOf("=");
    if (eqIdx <= 0 || eqIdx === trimmed.length - 1) {
      throw new Error(`Invalid --power entry "${trimmed}". Expected format NET=AMPS (e.g. +5V=2.0).`);
    }
    const net = trimmed.slice(0, eqIdx).trim();
    const amps = Number(trimmed.slice(eqIdx + 1).trim());
    if (!Number.isFinite(amps) || amps <= 0) {
      throw new Error(`Invalid current for net "${net}": must be a positive number.`);
    }
    result[net] = amps;
  }
  return result;
}

function parseBoardCommonFlags(args: string[]): Omit<ParsedCliCommand, "command"> {
  const profileId = readFlagValue(args, "--profile");
  const rawPower = readFlagValue(args, "--power");
  const rawTemp = readFlagValue(args, "--temp-rise");
  const configPath = readFlagValue(args, "--config");
  const rawIgnoreNet = readFlagValue(args, "--ignore-net");
  const snapshotPath = readFlagValue(args, "--snapshot");
  const saveSnapshotPath = readFlagValue(args, "--save-snapshot");
  const outPath = readFlagValue(args, "--out");
  const includeDrc = !args.includes("--no-drc");
  const json = args.includes("--json");

  let tempRiseC: number | undefined;
  if (rawTemp !== undefined) {
    tempRiseC = Number(rawTemp);
    if (!Number.isFinite(tempRiseC) || tempRiseC <= 0) {
      throw new Error(`Invalid --temp-rise value "${rawTemp}".`);
    }
  }

  const ignoreNets = rawIgnoreNet
    ? rawIgnoreNet
        .split(",")
        .map((n) => n.trim())
        .filter(Boolean)
    : undefined;

  return {
    profileId,
    powerOverrides: rawPower ? parsePowerOverrides(rawPower) : undefined,
    tempRiseC,
    snapshotPath,
    saveSnapshotPath,
    outPath,
    includeDrc,
    json,
    ...(configPath !== undefined ? { configPath } : {}),
    ...(ignoreNets && ignoreNets.length > 0 ? { ignoreNets } : {}),
  };
}

export function parseCliArgs(argv: string[]): ParsedCliCommand {
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h") || argv[0] === "help") {
    return { command: "help" };
  }

  const [first, second, ...rest] = argv;
  if (first === "doctor") {
    return { command: "doctor" };
  }

  if (first === "mcp") {
    return { command: "mcp" };
  }

  if (first === "init") {
    return {
      command: "init",
      force: argv.includes("--force"),
    };
  }

  if (first === "check") {
    return {
      command: "check",
      ...parseBoardCommonFlags(argv.slice(1)),
    };
  }

  if (first === "check-sch") {
    const schArgs = argv.slice(1);
    return {
      command: "check-sch",
      snapshotPath: readFlagValue(schArgs, "--snapshot"),
      outPath: readFlagValue(schArgs, "--out"),
      json: schArgs.includes("--json"),
    };
  }

  if (first === "fix") {
    const fixArgs = argv.slice(1);
    const rawLevel = readFlagValue(fixArgs, "--level") ?? "safe";
    if (rawLevel !== "rules" && rawLevel !== "safe" && rawLevel !== "layout") {
      throw new Error(`Invalid --level value "${rawLevel}". Use "rules", "safe", or "layout".`);
    }
    const apply = fixArgs.includes("--apply");
    const common = parseBoardCommonFlags(fixArgs);
    if (apply && common.snapshotPath) {
      throw new Error(
        "--apply 实机写入模式必须连接正在运行的嘉立创 EDA PCB，不能与 --snapshot 同时使用（如需离线预演请去掉 --apply）。",
      );
    }

    return {
      command: "fix",
      ...common,
      level: rawLevel,
      apply,
    };
  }

  if (first === "rules" && second === "list") {
    return { command: "rules-list" };
  }

  if (first === "rules" && second === "calc") {
    const rawCurrent = readFlagValue(rest, "--current");
    if (!rawCurrent) {
      throw new Error("Missing required flag: --current <A>");
    }
    const currentA = Number(rawCurrent);
    const rawCopper = readFlagValue(rest, "--copper");
    const rawTemp = readFlagValue(rest, "--temp-rise");
    const rawLayer = readFlagValue(rest, "--layer") ?? "external";

    if (rawLayer !== "external" && rawLayer !== "internal") {
      throw new Error(`Invalid --layer value "${rawLayer}". Use "external" or "internal".`);
    }

    return {
      command: "rules-calc",
      currentA,
      copperOz: rawCopper !== undefined ? Number(rawCopper) : 1.0,
      tempRiseC: rawTemp !== undefined ? Number(rawTemp) : 10.0,
      layer: rawLayer,
    };
  }

  if (first === "rules" && second === "impedance") {
    const rawWidth = readFlagValue(rest, "--width");
    const rawSpacing = readFlagValue(rest, "--spacing");
    if (!rawWidth) {
      throw new Error("Missing required flag: --width <mil>");
    }
    if (!rawSpacing) {
      throw new Error("Missing required flag: --spacing <mil>");
    }
    const rawHeight = readFlagValue(rest, "--height");
    const rawEr = readFlagValue(rest, "--er");
    const rawCopper = readFlagValue(rest, "--copper");
    const profileId = readFlagValue(rest, "--profile");
    const rawTarget = readFlagValue(rest, "--target");

    return {
      command: "rules-impedance",
      widthMil: Number(rawWidth),
      spacingMil: Number(rawSpacing),
      ...(rawHeight !== undefined ? { heightMil: Number(rawHeight) } : {}),
      ...(rawEr !== undefined ? { er: Number(rawEr) } : {}),
      ...(rawCopper !== undefined ? { copperOz: Number(rawCopper) } : {}),
      ...(profileId !== undefined ? { profileId } : {}),
      ...(rawTarget !== undefined ? { targetOhm: Number(rawTarget) } : {}),
    };
  }

  throw new Error(`Unknown command: ${argv.join(" ")}. Run with --help to see usage.`);
}

function handleRulesList(): void {
  const profiles = listProcessProfiles();
  const interfaces = listInterfaceSpecs();

  console.log("=== 嘉立创制造工艺档位 (JLC Process Profiles) ===");
  for (const p of profiles) {
    console.log(
      `- ${p.id}: ${p.name} | 极限线宽/间距 ${p.minTraceWidthMil}/${p.minClearanceMil} mil | 推荐经济线宽 >= ${p.freeMinTraceWidthMil} mil | 过孔 >= ${p.minViaDrillMil}/${p.minViaDiameterMil} mil`,
    );
  }

  console.log("\n=== 常用接口约束参考 (High-Speed / Bus Interfaces) ===");
  for (const spec of interfaces) {
    const zDiff =
      spec.targetDiffImpedanceOhm !== null
        ? `${spec.targetDiffImpedanceOhm}Ω ±${spec.impedanceTolerancePct ?? 10}%`
        : "单端/无固定差分阻抗";
    const skew = spec.maxSkewMil !== null ? `最大等长差 ${spec.maxSkewMil} mil` : "无严格等长";
    console.log(`- ${spec.id}: ${spec.name} | ${zDiff} | ${skew}`);
  }
}

function handleRulesCalc(parsed: ParsedCliCommand): void {
  const res = calcMinTraceWidthMil({
    currentA: parsed.currentA!,
    copperOz: parsed.copperOz,
    tempRiseC: parsed.tempRiseC,
    layer: parsed.layer,
  });

  console.log(
    JSON.stringify(
      {
        input: {
          currentA: res.currentA,
          copperOz: res.copperOz,
          tempRiseC: res.tempRiseC,
          layer: res.layer,
        },
        result: {
          minWidthMil: Number(res.minWidthMil.toFixed(2)),
          minWidthMm: Number(res.minWidthMm.toFixed(4)),
          areaMil2: Number(res.areaMil2.toFixed(2)),
          copperThicknessMil: Number(res.copperThicknessMil.toFixed(3)),
        },
      },
      null,
      2,
    ),
  );
}

async function handleDoctor(): Promise<void> {
  const detected = await detectCliExecutable();
  if (!detected) {
    console.error(
      "未检测到嘉立创 EDA 专业版（lceda-pro / easyeda-pro v4.1.70+）。请先安装并确认其在 PATH 中。",
    );
    process.exitCode = 1;
    return;
  }

  const doc = await runDoctor(detected.executable);
  let sessions: unknown = null;
  if (doc.ok && doc.value?.connected) {
    const sessEnv = await listSessions(detected.executable);
    sessions = sessEnv.ok ? sessEnv.value : sessEnv.error;
  }

  console.log(
    JSON.stringify(
      {
        cli: detected,
        doctor: doc,
        sessions,
      },
      null,
      2,
    ),
  );
}

async function loadSnapshotOrLive(parsed: ParsedCliCommand): Promise<BoardSnapshot> {
  let snapshot: BoardSnapshot;
  if (parsed.snapshotPath) {
    const raw = await readFile(parsed.snapshotPath, "utf-8");
    snapshot = JSON.parse(raw) as BoardSnapshot;
  } else {
    snapshot = await extractBoardSnapshot({
      includeDrc: parsed.includeDrc ?? true,
    });
  }

  if (parsed.saveSnapshotPath) {
    await writeFile(parsed.saveSnapshotPath, JSON.stringify(snapshot, null, 2), "utf-8");
  }

  return snapshot;
}

async function handleInit(parsed: ParsedCliCommand): Promise<void> {
  const target = resolve(process.cwd(), DEFAULT_CONFIG_FILENAME);
  if (existsSync(target) && !parsed.force) {
    throw new Error(`${DEFAULT_CONFIG_FILENAME} 已存在（如需覆盖请追加 --force）。`);
  }
  await writeFile(
    target,
    `${JSON.stringify(DEFAULT_PROJECT_CONFIG_TEMPLATE, null, 2)}\n`,
    "utf-8",
  );
  console.log(`已生成示例配置文件：${target}`);
}

function handleRulesImpedance(parsed: ParsedCliCommand): void {
  const profile = parsed.profileId ? getProcessProfile(parsed.profileId) : undefined;
  if (parsed.profileId && !profile) {
    throw new Error(`Unknown process profile "${parsed.profileId}".`);
  }
  const dielectricHeightMil = parsed.heightMil ?? profile?.stackup?.topToInner1Mil;
  if (dielectricHeightMil === undefined) {
    throw new Error(
      "Missing dielectric height: specify --height <mil> or --profile jlc-4layer-std-1oz.",
    );
  }
  const dielectricEr = parsed.er ?? profile?.stackup?.dielectricEr ?? 4.4;
  const copperOz = parsed.copperOz ?? profile?.copperOz ?? 1.0;

  const res = calcMicrostripDiffImpedance({
    traceWidthMil: parsed.widthMil!,
    spacingMil: parsed.spacingMil!,
    dielectricHeightMil,
    dielectricEr,
    copperOz,
  });

  const recommendation =
    parsed.targetOhm !== undefined
      ? recommendDiffWidthForTargetOhm({
          targetDiffOhm: parsed.targetOhm,
          spacingMil: parsed.spacingMil!,
          dielectricHeightMil,
          dielectricEr,
          copperOz,
        })
      : undefined;

  console.log(
    JSON.stringify(
      {
        input: {
          traceWidthMil: res.traceWidthMil,
          spacingMil: res.spacingMil,
          dielectricHeightMil: res.dielectricHeightMil,
          dielectricEr: res.dielectricEr,
          copperOz: res.copperOz,
          profileId: parsed.profileId ?? null,
        },
        result: {
          singleEndedOhm: Number(res.singleEndedOhm.toFixed(2)),
          differentialOhm: Number(res.differentialOhm.toFixed(2)),
          effectiveEr: Number(res.effectiveEr.toFixed(3)),
          effectiveWidthMil: Number(res.effectiveWidthMil.toFixed(2)),
          modelName: res.modelName,
          disclaimer: res.disclaimer,
        },
        ...(recommendation
          ? {
              recommendation: {
                targetDiffOhm: recommendation.targetDiffOhm,
                recommendedWidthMil: recommendation.recommendedWidthMil,
                achievedDiffOhm: Number(recommendation.achievedDiffOhm.toFixed(2)),
                withinBounds: recommendation.withinBounds,
              },
            }
          : {}),
      },
      null,
      2,
    ),
  );
}

async function handleCheck(parsed: ParsedCliCommand): Promise<void> {
  const loadedCfg = await loadProjectConfig(process.cwd(), parsed.configPath);
  const auditOpts = mergeAuditOptions(loadedCfg?.config, {
    profileId: parsed.profileId,
    powerOverrides: parsed.powerOverrides,
    tempRiseC: parsed.tempRiseC,
    ignoreNets: parsed.ignoreNets,
  });
  const snapshot = await loadSnapshotOrLive(parsed);
  const report = runBoardAudit(snapshot, auditOpts);

  const isHtmlOut =
    !parsed.json && Boolean(parsed.outPath && parsed.outPath.toLowerCase().endsWith(".html"));
  const output = parsed.json
    ? JSON.stringify(report, null, 2)
    : isHtmlOut
      ? formatAuditReportHtml(report)
      : formatAuditReportMarkdown(report);

  if (parsed.outPath) {
    await writeFile(parsed.outPath, output, "utf-8");
    console.log(
      `体检完成：健康评分 ${report.summary.healthScore}/100 (${report.summary.healthGrade}) · 共检出 ${report.summary.totalFindings} 项（严重 ${report.summary.bySeverity.error}，警告 ${report.summary.bySeverity.warning}），报告已写入 ${parsed.outPath}`,
    );
  } else {
    console.log(output);
  }
}

const DRY_RUN_ADAPTER: BoardMutationAdapter = {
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

async function handleFix(parsed: ParsedCliCommand): Promise<void> {
  const loadedCfg = await loadProjectConfig(process.cwd(), parsed.configPath);
  const auditOpts = mergeAuditOptions(loadedCfg?.config, {
    profileId: parsed.profileId,
    powerOverrides: parsed.powerOverrides,
    tempRiseC: parsed.tempRiseC,
    ignoreNets: parsed.ignoreNets,
  });
  const snapshot = await loadSnapshotOrLive(parsed);
  const auditReport = runBoardAudit(snapshot, auditOpts);
  const plan = buildFixPlan(snapshot, auditReport, {
    level: parsed.level ?? "safe",
  });

  let execReport: FixExecutionReport;
  if (parsed.apply) {
    execReport = await executeFixPlanLive(plan);
  } else {
    execReport = await executeFixPlanTransactional(plan, DRY_RUN_ADAPTER, { dryRun: true });
  }

  const output = parsed.json
    ? JSON.stringify(execReport, null, 2)
    : formatFixReportMarkdown(execReport);

  if (parsed.outPath) {
    await writeFile(parsed.outPath, output, "utf-8");
    console.log(
      `修复${execReport.dryRun ? "预演" : "执行"}完成：计划 ${execReport.summary.totalPlanned} 项（应用 ${execReport.summary.applied} · 回滚 ${execReport.summary.rolledBack} · 跳过 ${execReport.summary.skipped}），报告已写入 ${parsed.outPath}`,
    );
  } else {
    console.log(output);
  }
}

async function handleCheckSch(parsed: ParsedCliCommand): Promise<void> {
  const snapshot: SchematicSnapshot = parsed.snapshotPath
    ? (JSON.parse(await readFile(parsed.snapshotPath, "utf-8")) as SchematicSnapshot)
    : await extractSchematicSnapshot();
  const report = runSchematicAudit(snapshot);
  const output = parsed.json
    ? JSON.stringify(report, null, 2)
    : formatSchematicReportMarkdown(report);
  if (parsed.outPath) {
    await writeFile(parsed.outPath, output, "utf-8");
    console.log(
      `原理图审查完成：健康评分 ${report.summary.healthScore}/100 (${report.summary.healthGrade}) · 共检出 ${report.summary.totalFindings} 项，报告已写入 ${parsed.outPath}`,
    );
  } else {
    console.log(output);
  }
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const parsed = parseCliArgs(argv);
  switch (parsed.command) {
    case "help":
      console.log(HELP_TEXT);
      return;
    case "init":
      await handleInit(parsed);
      return;
    case "rules-list":
      handleRulesList();
      return;
    case "rules-calc":
      handleRulesCalc(parsed);
      return;
    case "rules-impedance":
      handleRulesImpedance(parsed);
      return;
    case "doctor":
      await handleDoctor();
      return;
    case "check":
      await handleCheck(parsed);
      return;
    case "check-sch":
      await handleCheckSch(parsed);
      return;
    case "fix":
      await handleFix(parsed);
      return;
    case "mcp":
      await startMcpStdioServer();
      return;
  }
}

function isRunningAsMain(): boolean {
  if (!process.argv[1]) return false;
  try {
    const selfPath = realpathSync(fileURLToPath(import.meta.url));
    const entryPath = realpathSync(process.argv[1]);
    return process.platform === "win32"
      ? selfPath.toLowerCase() === entryPath.toLowerCase()
      : selfPath === entryPath;
  } catch {
    return false;
  }
}

if (isRunningAsMain()) {
  main().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[lc-brain error] ${msg}`);
    process.exitCode = 1;
  });
}
