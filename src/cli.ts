#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { detectCliExecutable, listSessions, runDoctor } from "./bridge/cli-runner.js";
import { calcMinTraceWidthMil, type TraceLayerPosition } from "./rules/ipc2221.js";
import { listInterfaceSpecs, listProcessProfiles } from "./rules/process-db.js";

export interface ParsedCliCommand {
  command: "help" | "rules-list" | "rules-calc" | "doctor";
  currentA?: number;
  copperOz?: number;
  tempRiseC?: number;
  layer?: TraceLayerPosition;
}

const HELP_TEXT = `LC-Brain v0.1.0 — Rule-as-Code PCB checker & safe fixer for JLCEDA Pro

Usage:
  lc-brain <command> [options]

Commands:
  rules list                  List JLC process profiles and high-speed interface specs
  rules calc [options]        Calculate IPC-2221 minimum copper trace width
    --current <A>             Required load current in Amps (e.g. 2.0)
    --copper <oz>             Copper weight in oz/ft^2 (default: 1)
    --temp-rise <C>           Allowed temperature rise in °C (default: 10)
    --layer <external|internal> Layer position (default: external)
  doctor                      Detect local lceda-pro/easyeda-pro CLI and bridge status
  --help, -h                  Show this help message
`;

function readFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) {
    return undefined;
  }
  return args[idx + 1];
}

export function parseCliArgs(argv: string[]): ParsedCliCommand {
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h") || argv[0] === "help") {
    return { command: "help" };
  }

  const [first, second, ...rest] = argv;
  if (first === "doctor") {
    return { command: "doctor" };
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

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const parsed = parseCliArgs(argv);
  switch (parsed.command) {
    case "help":
      console.log(HELP_TEXT);
      return;
    case "rules-list":
      handleRulesList();
      return;
    case "rules-calc":
      handleRulesCalc(parsed);
      return;
    case "doctor":
      await handleDoctor();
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
