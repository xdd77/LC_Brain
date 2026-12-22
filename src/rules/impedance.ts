/**
 * Analytical edge-coupled microstrip differential impedance estimator
 * (Hammerstad-Jensen effective permittivity / single-ended Z0 + IPC-2141 coupling).
 *
 * Pure TypeScript (zero Node dependencies) for shared `.eext` & CLI/MCP usage.
 * NOTE: Analytical formulas provide engineering reference estimates only — they do NOT
 * replace full-wave EM field solvers or board-house impedance coupon verification.
 */

const MIL_PER_OZ_COPPER = 1.378;

export interface DiffImpedanceInput {
  traceWidthMil: number;
  spacingMil: number;
  dielectricHeightMil: number;
  dielectricEr?: number;
  copperOz?: number;
}

export interface DiffImpedanceResult {
  singleEndedOhm: number;
  differentialOhm: number;
  effectiveEr: number;
  effectiveWidthMil: number;
  copperThicknessMil: number;
  traceWidthMil: number;
  spacingMil: number;
  dielectricHeightMil: number;
  dielectricEr: number;
  copperOz: number;
  modelName: string;
  disclaimer: string;
}

export interface RecommendDiffWidthInput {
  targetDiffOhm: number;
  spacingMil: number;
  dielectricHeightMil: number;
  dielectricEr?: number;
  copperOz?: number;
  minWidthMil?: number;
  maxWidthMil?: number;
}

export interface RecommendDiffWidthResult {
  recommendedWidthMil: number;
  achievedDiffOhm: number;
  targetDiffOhm: number;
  spacingMil: number;
  dielectricHeightMil: number;
  dielectricEr: number;
  copperOz: number;
  withinBounds: boolean;
  disclaimer: string;
}

const MODEL_NAME = "Hammerstad-Jensen + IPC-2141 Analytical Edge-Coupled Microstrip";
const DISCLAIMER =
  "解析公式估算仅供参考，不替代全波电磁场仿真（2D/3D Field Solver）或板厂阻抗管控条确认。";

function assertPositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a finite positive number (got ${value}).`);
  }
}

/**
 * Estimate single-ended Z0 and edge-coupled differential impedance Zdiff (ohms).
 */
export function calcMicrostripDiffImpedance(input: DiffImpedanceInput): DiffImpedanceResult {
  const traceWidthMil = input.traceWidthMil;
  const spacingMil = input.spacingMil;
  const dielectricHeightMil = input.dielectricHeightMil;
  const dielectricEr = input.dielectricEr ?? 4.4;
  const copperOz = input.copperOz ?? 1.0;

  assertPositive(traceWidthMil, "traceWidthMil");
  assertPositive(spacingMil, "spacingMil");
  assertPositive(dielectricHeightMil, "dielectricHeightMil");
  assertPositive(copperOz, "copperOz");
  if (!Number.isFinite(dielectricEr) || dielectricEr < 1) {
    throw new RangeError(`dielectricEr must be a finite number >= 1 (got ${dielectricEr}).`);
  }

  const copperThicknessMil = copperOz * MIL_PER_OZ_COPPER;
  const hOverT = Math.max(1.01, dielectricHeightMil / copperThicknessMil);
  const wEff =
    traceWidthMil + (copperThicknessMil / Math.PI) * (1 + Math.log(2 * hOverT));
  const u = wEff / dielectricHeightMil;

  const effectiveEr =
    (dielectricEr + 1) / 2 +
    ((dielectricEr - 1) / 2) * Math.pow(1 + 12 / u, -0.5) +
    (u < 1 ? 0.04 * ((dielectricEr - 1) / 2) * Math.pow(1 - u, 2) : 0);

  const singleEndedOhm =
    u <= 1
      ? (60 / Math.sqrt(effectiveEr)) * Math.log(8 / u + u / 4)
      : (120 * Math.PI) /
        (Math.sqrt(effectiveEr) * (u + 1.393 + 0.667 * Math.log(u + 1.444)));

  const differentialOhm =
    2 * singleEndedOhm * (1 - 0.48 * Math.exp(-0.96 * (spacingMil / dielectricHeightMil)));

  return {
    singleEndedOhm,
    differentialOhm,
    effectiveEr,
    effectiveWidthMil: wEff,
    copperThicknessMil,
    traceWidthMil,
    spacingMil,
    dielectricHeightMil,
    dielectricEr,
    copperOz,
    modelName: MODEL_NAME,
    disclaimer: DISCLAIMER,
  };
}

/**
 * Binary-search the trace width (mil, rounded to 0.1 mil) whose analytical edge-coupled
 * microstrip differential impedance best matches `targetDiffOhm`.
 */
export function recommendDiffWidthForTargetOhm(
  input: RecommendDiffWidthInput,
): RecommendDiffWidthResult {
  const targetDiffOhm = input.targetDiffOhm;
  const spacingMil = input.spacingMil;
  const dielectricHeightMil = input.dielectricHeightMil;
  const dielectricEr = input.dielectricEr ?? 4.4;
  const copperOz = input.copperOz ?? 1.0;
  let lo = input.minWidthMil ?? 2.0;
  let hi = input.maxWidthMil ?? 60.0;

  assertPositive(targetDiffOhm, "targetDiffOhm");
  assertPositive(spacingMil, "spacingMil");
  assertPositive(dielectricHeightMil, "dielectricHeightMil");
  assertPositive(lo, "minWidthMil");
  assertPositive(hi, "maxWidthMil");
  if (hi <= lo) {
    throw new RangeError("maxWidthMil must be greater than minWidthMil.");
  }

  const evalAt = (w: number): number =>
    calcMicrostripDiffImpedance({
      traceWidthMil: w,
      spacingMil,
      dielectricHeightMil,
      dielectricEr,
      copperOz,
    }).differentialOhm;

  const zAtMin = evalAt(lo);
  const zAtMax = evalAt(hi);
  let withinBounds = true;
  let bestWidth = lo;

  if (targetDiffOhm >= zAtMin) {
    bestWidth = lo;
    withinBounds = false;
  } else if (targetDiffOhm <= zAtMax) {
    bestWidth = hi;
    withinBounds = false;
  } else {
    for (let i = 0; i < 40; i += 1) {
      const mid = (lo + hi) / 2;
      const zMid = evalAt(mid);
      // Zdiff decreases monotonically as trace width increases
      if (zMid > targetDiffOhm) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    bestWidth = (lo + hi) / 2;
  }

  const recommendedWidthMil = Number(bestWidth.toFixed(1));
  const achievedDiffOhm = evalAt(recommendedWidthMil);

  return {
    recommendedWidthMil,
    achievedDiffOhm,
    targetDiffOhm,
    spacingMil,
    dielectricHeightMil,
    dielectricEr,
    copperOz,
    withinBounds,
    disclaimer: DISCLAIMER,
  };
}
