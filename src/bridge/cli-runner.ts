import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type CliDistribution = "lceda-pro" | "easyeda-pro";

export interface CliEnvelope<T = unknown> {
  ok: boolean;
  value?: T;
  error?: {
    code: string;
    message: string;
    cause?: unknown;
  };
  logs?: unknown[];
  durationMs?: number;
}

export interface DoctorValue {
  endpoint: string;
  connected: boolean;
  bridgeVersion: string | null;
  versionMatch: boolean;
  resultChannel?: boolean | null;
}

export interface SessionInfo {
  sessionId: string;
  renderId: number;
  status: string;
  headless: boolean;
  origin: "user" | "cli" | string;
  path: string | null;
  title: string;
}

export interface DetectedCli {
  command: CliDistribution;
  executable: string;
  versionHeader: string;
}

const CANDIDATE_COMMANDS: CliDistribution[] = ["lceda-pro", "easyeda-pro"];

const WINDOWS_FALLBACK_PATHS: Array<{ command: CliDistribution; path: string }> = [
  { command: "lceda-pro", path: "D:/立创EDA/lceda-pro/lceda-pro.exe" },
  { command: "lceda-pro", path: "C:/Program Files/lceda-pro/lceda-pro.exe" },
  { command: "easyeda-pro", path: "C:/Program Files/easyeda-pro/easyeda-pro.exe" },
];

/**
 * Parse a JLCEDA/EasyEDA Pro CLI JSON envelope from stdout.
 *
 * The client frequently prints `[WARNING] Ignore caches that are heterogeneous`
 * or sqlite notices before the JSON line, so we scan lines from bottom to top
 * and parse the last valid JSON object containing a boolean `ok` field.
 */
export function extractJsonEnvelope<T = unknown>(rawOutput: string): CliEnvelope<T> {
  const lines = rawOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(line) as Partial<CliEnvelope<T>>;
      if (typeof parsed.ok === "boolean") {
        return parsed as CliEnvelope<T>;
      }
    } catch {
      // Ignore non-JSON lines and keep scanning upward.
    }
  }

  throw new Error(
    `Failed to extract CLI JSON envelope from output: ${rawOutput.slice(0, 300)}`,
  );
}

async function execCliRaw(
  executable: string,
  args: string[],
  timeoutMs = 30_000,
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(executable, args, {
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
}

function parseHelpVersion(output: string): string {
  const match = output.match(/(JLCEDA Pro|EasyEDA Pro)\s+([^\s\r\n]+)/i);
  return match ? `${match[1]} ${match[2]}` : "";
}

/**
 * Detect an installed JLCEDA Pro (`lceda-pro`) or EasyEDA Pro (`easyeda-pro`) CLI executable.
 */
export async function detectCliExecutable(timeoutMs = 20_000): Promise<DetectedCli | null> {
  const candidates: Array<{ command: CliDistribution; executable: string }> =
    CANDIDATE_COMMANDS.map((cmd) => ({ command: cmd, executable: cmd }));

  if (process.platform === "win32") {
    for (const fallback of WINDOWS_FALLBACK_PATHS) {
      if (existsSync(fallback.path)) {
        candidates.push({ command: fallback.command, executable: fallback.path });
      }
    }
  }

  for (const candidate of candidates) {
    try {
      const { stdout, stderr } = await execCliRaw(candidate.executable, ["--help"], timeoutMs);
      const combined = `${stdout}\n${stderr}`;
      const versionHeader = parseHelpVersion(combined);
      if (versionHeader || combined.includes("--session") || combined.includes("doctor")) {
        return {
          command: candidate.command,
          executable: candidate.executable,
          versionHeader: versionHeader || candidate.command,
        };
      }
    } catch {
      // Try next candidate.
    }
  }

  return null;
}

export async function runDoctor(
  executable: string,
  timeoutMs = 30_000,
): Promise<CliEnvelope<DoctorValue>> {
  const { stdout, stderr } = await execCliRaw(executable, ["doctor"], timeoutMs);
  return extractJsonEnvelope<DoctorValue>(`${stdout}\n${stderr}`);
}

export async function listSessions(
  executable: string,
  timeoutMs = 30_000,
): Promise<CliEnvelope<SessionInfo[]>> {
  const { stdout, stderr } = await execCliRaw(executable, ["session", "list"], timeoutMs);
  return extractJsonEnvelope<SessionInfo[]>(`${stdout}\n${stderr}`);
}

export async function invokeCodeFile<T = unknown>(
  executable: string,
  sessionId: string,
  codeFilePath: string,
  timeoutMs = 120_000,
): Promise<CliEnvelope<T>> {
  const normalizedPath = codeFilePath.replace(/\\/g, "/");
  const { stdout, stderr } = await execCliRaw(
    executable,
    [
      "invoke",
      "--session",
      sessionId,
      "--code-file",
      normalizedPath,
      "--timeout",
      String(timeoutMs),
    ],
    timeoutMs + 15_000,
  );
  return extractJsonEnvelope<T>(`${stdout}\n${stderr}`);
}
