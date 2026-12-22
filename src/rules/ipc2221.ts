/**
 * IPC-2221 ampacity and minimum copper trace width calculator.
 *
 * Cross-sectional area: A(mil^2) = (I / (k * dT^b))^(1 / c)
 * Constants per IPC-2221 internal/external curves:
 *   b = 0.44, c = 0.725
 *   k = 0.048 (external layers), 0.024 (internal layers)
 * Copper thickness: 1 oz/ft^2 ≈ 1.378 mil (35 µm).
 */

export type TraceLayerPosition = "external" | "internal";

export interface TraceWidthInput {
  currentA: number;
  copperOz?: number;
  tempRiseC?: number;
  layer?: TraceLayerPosition;
}

export interface TraceWidthResult {
  minWidthMil: number;
  minWidthMm: number;
  areaMil2: number;
  copperThicknessMil: number;
  currentA: number;
  copperOz: number;
  tempRiseC: number;
  layer: TraceLayerPosition;
}

export interface MaxCurrentInput {
  widthMil: number;
  copperOz?: number;
  tempRiseC?: number;
  layer?: TraceLayerPosition;
}

const IPC_B = 0.44;
const IPC_C = 0.725;
const MIL_PER_OZ_COPPER = 1.378;
const MM_PER_MIL = 0.0254;

const LAYER_K: Record<TraceLayerPosition, number> = {
  external: 0.048,
  internal: 0.024,
};

function assertPositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a finite positive number (got ${value}).`);
  }
}

/**
 * Calculate the minimum PCB trace width in mil and mm for a given current load.
 */
export function calcMinTraceWidthMil(input: TraceWidthInput): TraceWidthResult {
  const currentA = input.currentA;
  const copperOz = input.copperOz ?? 1.0;
  const tempRiseC = input.tempRiseC ?? 10.0;
  const layer = input.layer ?? "external";

  assertPositive(currentA, "currentA");
  assertPositive(copperOz, "copperOz");
  assertPositive(tempRiseC, "tempRiseC");

  const k = LAYER_K[layer];
  const areaMil2 = Math.pow(currentA / (k * Math.pow(tempRiseC, IPC_B)), 1 / IPC_C);
  const copperThicknessMil = copperOz * MIL_PER_OZ_COPPER;
  const minWidthMil = areaMil2 / copperThicknessMil;

  return {
    minWidthMil,
    minWidthMm: minWidthMil * MM_PER_MIL,
    areaMil2,
    copperThicknessMil,
    currentA,
    copperOz,
    tempRiseC,
    layer,
  };
}

/**
 * Estimate maximum allowable DC current (A) for an existing trace width.
 */
export function calcMaxCurrentA(input: MaxCurrentInput): number {
  const widthMil = input.widthMil;
  const copperOz = input.copperOz ?? 1.0;
  const tempRiseC = input.tempRiseC ?? 10.0;
  const layer = input.layer ?? "external";

  assertPositive(widthMil, "widthMil");
  assertPositive(copperOz, "copperOz");
  assertPositive(tempRiseC, "tempRiseC");

  const k = LAYER_K[layer];
  const areaMil2 = widthMil * (copperOz * MIL_PER_OZ_COPPER);
  return k * Math.pow(tempRiseC, IPC_B) * Math.pow(areaMil2, IPC_C);
}

export interface ViaAmpacityInput {
  holeDiameterMil: number;
  platingThicknessMil?: number;
  tempRiseC?: number;
}

export interface ViaAmpacityResult {
  maxCurrentA: number;
  barrelAreaMil2: number;
  holeDiameterMil: number;
  platingThicknessMil: number;
  tempRiseC: number;
}

/**
 * Estimate maximum allowable DC current (A) for a plated through-hole via barrel
 * using cross-sectional area A = pi * (d + t) * t and the IPC-2221 external curve.
 * Default plating thickness is 0.8 mil (~20 µm).
 */
export function calcViaMaxCurrentA(input: ViaAmpacityInput): ViaAmpacityResult {
  const holeDiameterMil = input.holeDiameterMil;
  const platingThicknessMil = input.platingThicknessMil ?? 0.8;
  const tempRiseC = input.tempRiseC ?? 10.0;

  assertPositive(holeDiameterMil, "holeDiameterMil");
  assertPositive(platingThicknessMil, "platingThicknessMil");
  assertPositive(tempRiseC, "tempRiseC");

  const barrelAreaMil2 = Math.PI * (holeDiameterMil + platingThicknessMil) * platingThicknessMil;
  const maxCurrentA =
    LAYER_K.external * Math.pow(tempRiseC, IPC_B) * Math.pow(barrelAreaMil2, IPC_C);

  return {
    maxCurrentA,
    barrelAreaMil2,
    holeDiameterMil,
    platingThicknessMil,
    tempRiseC,
  };
}
