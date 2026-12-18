/**
 * Core domain types matching JLCEDA Pro (lceda-pro v4.1.128) PCB & DRC APIs.
 * All coordinates and trace widths are in `mil` unless explicitly noted.
 */

export type LayerId = number;

export interface PcbLine {
  primitiveId: string;
  primitiveType: string;
  net: string;
  layer: LayerId;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  lineWidth: number;
  primitiveLock: boolean;
}

export interface PcbPad {
  primitiveId: string;
  net: string;
  layer: LayerId;
  x: number;
  y: number;
  width?: number;
  height?: number;
  holeDiameter?: number;
}

export interface PcbString {
  primitiveId: string;
  text: string;
  layer: LayerId;
  x: number;
  y: number;
  fontSize?: number;
  lineWidth?: number;
  rotation?: number;
}

export interface NetRuleEntry {
  type: "net" | "netClass";
  name: string;
  Track?: string | null;
  "Safe Spacing"?: string | null;
  "Via Size"?: string | null;
  "Differential Pair"?: string | null;
  sub?: NetRuleEntry[];
  [key: string]: unknown;
}

export interface DifferentialPairItem {
  name: string;
  positiveNet: string;
  negativeNet: string;
}

export interface DrcPosition {
  x: number;
  y: number;
}

export interface DrcViolation {
  ruleName: string;
  errorType: string;
  layerIds: number[];
  position: DrcPosition;
  obj1: string;
  obj1Type: string;
  obj2?: string;
  obj2Type?: string;
  explanation: string;
  /** Note: raw JLCEDA API reports minDistance in units of 10 mil. */
  minDistance?: number;
  /** Note: raw JLCEDA API reports clearance in units of 10 mil. */
  clearance?: number;
  globalIndex: string;
}

export interface DrcGroupCount {
  name: string;
  count: number;
}

export interface DrcResult {
  state: "notChecked" | "checking" | "passed" | "failed" | "incomplete";
  totalCount: number;
  failedItems: number;
  violations: DrcViolation[];
  checkedAt?: number;
  groups?: DrcGroupCount[];
}

export interface BoardSnapshot {
  capturedAt: string;
  editorVersion: string;
  projectUuid?: string;
  projectName?: string;
  documentUuid: string;
  lines: PcbLine[];
  pads: PcbPad[];
  strings: PcbString[];
  netRules: NetRuleEntry[];
  differentialPairs: DifferentialPairItem[];
  drc?: DrcResult;
}

export type Severity = "error" | "warning" | "info";

export type FixTier = "rule_writeback" | "safe_autofix" | "manual_review";

export interface Finding {
  id: string;
  category: "trace_width" | "diff_pair" | "dfm" | "drc";
  severity: Severity;
  tier: FixTier;
  net?: string;
  primitiveId?: string;
  position?: DrcPosition;
  message: string;
  recommendation: string;
}

export interface DeltaDrcReport {
  introduced: DrcViolation[];
  resolved: DrcViolation[];
  unchangedCount: number;
  safeToCommit: boolean;
}
