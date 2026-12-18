import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export interface StackupSpec {
  name: string;
  dielectricEr: number;
  topToInner1Mil: number;
}

export interface ProcessProfile {
  id: string;
  name: string;
  layers: number;
  copperOz: number;
  innerCopperOz: number;
  minTraceWidthMil: number;
  freeMinTraceWidthMil: number;
  minClearanceMil: number;
  minViaDrillMil: number;
  minViaDiameterMil: number;
  minSilkWidthMil: number;
  minSilkHeightMil: number;
  silkToPadClearanceMil: number;
  defaultTempRiseC: number;
  stackup?: StackupSpec;
  notes: string;
}

export interface InterfaceSpec {
  id: string;
  name: string;
  targetDiffImpedanceOhm: number | null;
  impedanceTolerancePct: number | null;
  maxSkewMil: number | null;
  recommendedMinSpacingMil: number;
  notes: string;
}

export interface JlcKnowledgeBase {
  version: string;
  unit: string;
  profiles: ProcessProfile[];
  interfaces: InterfaceSpec[];
  powerDefaults: Record<string, number>;
}

let cachedDb: JlcKnowledgeBase | null = null;

/**
 * Load and cache the structured JLC process & interface knowledge base.
 * Resolves relative to `import.meta.url` so it works from both `src/` and `dist/`.
 */
export function loadKnowledgeBase(): JlcKnowledgeBase {
  if (cachedDb) {
    return cachedDb;
  }
  const dbPath = fileURLToPath(new URL("../../knowledge/jlc-process.json", import.meta.url));
  const raw = readFileSync(dbPath, "utf-8");
  cachedDb = JSON.parse(raw) as JlcKnowledgeBase;
  return cachedDb;
}

export function listProcessProfiles(): ProcessProfile[] {
  return loadKnowledgeBase().profiles;
}

export function getProcessProfile(id: string): ProcessProfile | undefined {
  return loadKnowledgeBase().profiles.find((p) => p.id === id);
}

export function listInterfaceSpecs(): InterfaceSpec[] {
  return loadKnowledgeBase().interfaces;
}

export function getInterfaceSpec(id: string): InterfaceSpec | undefined {
  return loadKnowledgeBase().interfaces.find((spec) => spec.id === id);
}

export function getPowerDefaults(): Record<string, number> {
  return loadKnowledgeBase().powerDefaults;
}
