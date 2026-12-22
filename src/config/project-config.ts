import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { AuditOptions } from "../types/pcb.js";

export interface LcBrainProjectConfig {
  profileId?: string;
  powerOverrides?: Record<string, number>;
  tempRiseC?: number;
  ignoreNets?: string[];
  ignoreFindingIds?: string[];
}

export const DEFAULT_CONFIG_FILENAME = ".lc-brain.json";

export const DEFAULT_PROJECT_CONFIG_TEMPLATE: LcBrainProjectConfig = {
  profileId: "jlc-2layer-free-1oz",
  tempRiseC: 10,
  powerOverrides: {
    "+5V": 2.0,
    "+3V3": 1.0,
  },
  ignoreNets: [],
  ignoreFindingIds: [],
};

/**
 * Load `.lc-brain.json` automatically from `cwd`, or load an explicit config path.
 * Returns `null` when auto-discovering and no file exists.
 * Throws a clear error when `explicitPath` is missing or JSON is invalid.
 */
export async function loadProjectConfig(
  cwd: string = process.cwd(),
  explicitPath?: string,
): Promise<{ path: string; config: LcBrainProjectConfig } | null> {
  const targetPath = explicitPath
    ? resolve(cwd, explicitPath)
    : resolve(cwd, DEFAULT_CONFIG_FILENAME);

  if (!existsSync(targetPath)) {
    if (explicitPath) {
      throw new Error(`未找到指定的配置文件：${targetPath}`);
    }
    return null;
  }

  let parsed: unknown;
  try {
    const raw = await readFile(targetPath, "utf-8");
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `配置文件 ${targetPath} 解析失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`配置文件 ${targetPath} 根节点必须为 JSON 对象。`);
  }

  const obj = parsed as Record<string, unknown>;
  const config: LcBrainProjectConfig = {};

  if (obj.profileId !== undefined) {
    if (typeof obj.profileId !== "string" || !obj.profileId.trim()) {
      throw new Error(`配置文件 profileId 必须为非空字符串。`);
    }
    config.profileId = obj.profileId.trim();
  }
  if (obj.tempRiseC !== undefined) {
    if (typeof obj.tempRiseC !== "number" || !Number.isFinite(obj.tempRiseC) || obj.tempRiseC <= 0) {
      throw new Error(`配置文件 tempRiseC 必须为正数。`);
    }
    config.tempRiseC = obj.tempRiseC;
  }
  if (obj.powerOverrides !== undefined) {
    if (!obj.powerOverrides || typeof obj.powerOverrides !== "object" || Array.isArray(obj.powerOverrides)) {
      throw new Error(`配置文件 powerOverrides 必须为 { "NET": amps } 对象。`);
    }
    const map: Record<string, number> = {};
    for (const [net, val] of Object.entries(obj.powerOverrides as Record<string, unknown>)) {
      if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) {
        throw new Error(`配置文件 powerOverrides["${net}"] 必须为正数。`);
      }
      map[net] = val;
    }
    config.powerOverrides = map;
  }
  if (obj.ignoreNets !== undefined) {
    if (!Array.isArray(obj.ignoreNets) || obj.ignoreNets.some((n) => typeof n !== "string")) {
      throw new Error(`配置文件 ignoreNets 必须为字符串数组。`);
    }
    config.ignoreNets = obj.ignoreNets.map((n) => n.trim()).filter(Boolean);
  }
  if (obj.ignoreFindingIds !== undefined) {
    if (
      !Array.isArray(obj.ignoreFindingIds) ||
      obj.ignoreFindingIds.some((id) => typeof id !== "string")
    ) {
      throw new Error(`配置文件 ignoreFindingIds 必须为字符串数组。`);
    }
    config.ignoreFindingIds = obj.ignoreFindingIds.map((id) => id.trim()).filter(Boolean);
  }

  return { path: targetPath, config };
}

/**
 * Merge project config defaults with CLI overrides (CLI always wins).
 */
export function mergeAuditOptions(
  fileConfig: LcBrainProjectConfig | null | undefined,
  cliOverrides: AuditOptions,
): AuditOptions {
  const mergedPower: Record<string, number> = {
    ...(fileConfig?.powerOverrides ?? {}),
    ...(cliOverrides.powerOverrides ?? {}),
  };
  const mergedIgnoreNets = Array.from(
    new Set([
      ...(fileConfig?.ignoreNets ?? []),
      ...(cliOverrides.ignoreNets ?? []),
    ]),
  );
  const mergedIgnoreIds = Array.from(
    new Set([
      ...(fileConfig?.ignoreFindingIds ?? []),
      ...(cliOverrides.ignoreFindingIds ?? []),
    ]),
  );

  return {
    profileId: cliOverrides.profileId ?? fileConfig?.profileId,
    tempRiseC: cliOverrides.tempRiseC ?? fileConfig?.tempRiseC,
    ...(Object.keys(mergedPower).length > 0 ? { powerOverrides: mergedPower } : {}),
    ...(mergedIgnoreNets.length > 0 ? { ignoreNets: mergedIgnoreNets } : {}),
    ...(mergedIgnoreIds.length > 0 ? { ignoreFindingIds: mergedIgnoreIds } : {}),
  };
}
