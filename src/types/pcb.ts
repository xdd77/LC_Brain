/**
 * Core domain types matching JLCEDA Pro (lceda-pro v4.1.128) PCB & DRC APIs.
 * All coordinates, trace widths, sizes, and distances are in `mil` unless explicitly noted.
 */

export type LayerId = number;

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
  minBoardEdgeClearanceMil: number;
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

export interface PcbArc {
  primitiveId: string;
  primitiveType?: string;
  net: string;
  layer: LayerId;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  arcAngle: number;
  lineWidth: number;
  primitiveLock: boolean;
}

export interface PcbVia {
  primitiveId: string;
  primitiveType?: string;
  net: string;
  x: number;
  y: number;
  holeDiameter: number;
  diameter: number;
  viaType?: string | number;
  primitiveLock: boolean;
}

export interface PcbPad {
  primitiveId: string;
  net: string;
  layer: LayerId;
  padNumber?: string;
  x: number;
  y: number;
  rotation?: number;
  width?: number;
  height?: number;
  shapeType?: string;
  holeDiameter?: number;
  primitiveLock?: boolean;
}

export interface PcbString {
  primitiveId: string;
  text: string;
  layer: LayerId;
  x: number;
  y: number;
  fontSize?: number;
  lineWidth?: number;
  alignMode?: string | number;
  rotation?: number;
  mirror?: boolean;
  primitiveLock?: boolean;
}

export interface StackupLayer {
  name?: string;
  layerId?: number;
  type?: string;
  thickness?: number;
  material?: string;
  dielectricEr?: number;
  copperWeight?: number;
  [key: string]: unknown;
}

export interface BoardStackup {
  layers: StackupLayer[];
  totalThickness?: number;
  unit?: string;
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

export interface PcbPoint2D {
  x: number;
  y: number;
}

export interface PcbBoardOutline {
  primitiveId: string;
  points: PcbPoint2D[];
  closed?: boolean;
}

export interface PcbComponent {
  primitiveId: string;
  designator: string;
  name?: string;
  value?: string;
  footprint?: string;
  supplierId?: string;
  layer: LayerId;
  x: number;
  y: number;
  rotation?: number;
  primitiveLock?: boolean;
  padIds: string[];
}

export interface BoardSnapshot {
  capturedAt: string;
  editorVersion: string;
  projectUuid?: string;
  projectName?: string;
  documentUuid: string;
  lines: PcbLine[];
  arcs?: PcbArc[];
  vias?: PcbVia[];
  pads: PcbPad[];
  strings: PcbString[];
  components?: PcbComponent[];
  boardOutline?: PcbBoardOutline[];
  stackup?: BoardStackup;
  netRules: NetRuleEntry[];
  differentialPairs: DifferentialPairItem[];
  drc?: DrcResult;
}

export type Severity = "error" | "warning" | "info";

export type FixTier = "rule_writeback" | "safe_autofix" | "manual_review";

export type FindingCategory =
  | "trace_width"
  | "via"
  | "topology"
  | "diff_pair"
  | "dfm"
  | "drc"
  | "layout_brain"
  | "circuit_semantic";

export interface Finding {
  id: string;
  category: FindingCategory;
  severity: Severity;
  tier: FixTier;
  net?: string;
  primitiveId?: string;
  secondaryPrimitiveId?: string;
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

export type PowerCurrentSource = "override" | "default";

export interface PowerNetMetric {
  net: string;
  category: "power" | "ground";
  expectedCurrentA: number;
  currentSource?: PowerCurrentSource;
  currentReason?: string;
  requiredWidthOuterMil: number;
  requiredWidthInnerMil: number;
  segmentCount: number;
  totalLengthMil: number;
  minObservedWidthMil: number | null;
  maxSafeCurrentA: number | null;
  bottleneckPrimitiveId?: string;
  bottleneckLayer?: LayerId;
  bottleneckPosition?: DrcPosition;
  undersizedCount: number;
  viaCount?: number;
  totalViaCurrentA?: number | null;
}

export interface DiffPairMetric {
  name: string;
  positiveNet: string;
  negativeNet: string;
  declaredInEda: boolean;
  hasRuleConfigured: boolean;
  inferredInterfaceId: string;
  maxSkewMil: number | null;
  lengthPMil: number;
  lengthNMil: number;
  skewMil: number;
  observedWidthsMil: number[];
  observedSpacingMil?: number;
  estimatedDiffImpedanceOhm?: number;
  targetDiffImpedanceOhm?: number | null;
}

export interface AuditOptions {
  profileId?: string;
  powerOverrides?: Record<string, number>;
  tempRiseC?: number;
  ignoreNets?: string[];
  ignoreFindingIds?: string[];
}

export type HealthGrade = "A" | "B" | "C" | "D";

export interface AuditSummary {
  totalFindings: number;
  healthScore: number;
  healthGrade: HealthGrade;
  waivedCount?: number;
  bySeverity: Record<Severity, number>;
  byTier: Record<FixTier, number>;
  byCategory: Record<FindingCategory, number>;
  counts: {
    lines: number;
    arcs: number;
    vias: number;
    pads: number;
    strings: number;
    components?: number;
    powerNets: number;
    diffPairs: number;
    drcViolations: number;
  };
}

export interface DecouplingInsight {
  icPrimitiveId: string;
  icDesignator: string;
  icName?: string;
  powerNet: string;
  icPadId: string;
  capPrimitiveId?: string;
  capDesignator: string | null;
  capPadId?: string;
  distanceMil: number | null;
  status: "optimal" | "far" | "missing";
}

export interface FunctionalModuleCluster {
  id: string;
  name: string;
  kind: "interface_protection" | "power_regulation" | "mcu_core" | "peripheral";
  componentIds: string[];
  designators: string[];
  keyNets: string[];
  centroid: DrcPosition;
  spanMil: number;
}

export interface AuditReport {
  generatedAt: string;
  profile: ProcessProfile;
  projectName?: string;
  documentUuid: string;
  editorVersion: string;
  summary: AuditSummary;
  powerMetrics: PowerNetMetric[];
  diffPairMetrics: DiffPairMetric[];
  decouplingInsights?: DecouplingInsight[];
  moduleClusters?: FunctionalModuleCluster[];
  findings: Finding[];
}

export type FixLevel = "rules" | "safe" | "layout";

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  alpha: number;
}

export type FixAction =
  | {
      id: string;
      tier: "rule_writeback";
      kind: "create_diff_pair";
      name: string;
      positiveNet: string;
      negativeNet: string;
      reason: string;
    }
  | {
      id: string;
      tier: "rule_writeback";
      kind: "create_net_class";
      name: string;
      nets: string[];
      color: RgbaColor;
      reason: string;
    }
  | {
      id: string;
      tier: "safe_autofix";
      kind: "widen_line";
      primitiveId: string;
      net: string;
      layer: LayerId;
      beforeWidthMil: number;
      targetWidthMil: number;
      requiredWidthMil: number;
      maxSafeWidthMil: number;
      partial: boolean;
      reason: string;
    }
  | {
      id: string;
      tier: "safe_autofix";
      kind: "move_silkscreen";
      primitiveId: string;
      text: string;
      beforeX: number;
      beforeY: number;
      afterX: number;
      afterY: number;
      beforeLineWidth?: number;
      afterLineWidth?: number;
      beforeFontSize?: number;
      afterFontSize?: number;
      beforeRotation?: number;
      afterRotation?: number;
      directionLabel: string;
      clearanceAfterMil: number;
      reason: string;
    }
  | {
      id: string;
      tier: "safe_autofix";
      kind: "move_component";
      primitiveId: string;
      designator: string;
      beforeX: number;
      beforeY: number;
      afterX: number;
      afterY: number;
      beforeRotation?: number;
      afterRotation?: number;
      targetAnchorLabel: string;
      distanceAfterMil: number;
      reason: string;
    };

export interface SkippedFixItem {
  primitiveId: string;
  kind: "widen_line" | "move_silkscreen" | "move_component";
  net?: string;
  reason: string;
  limitingObstacleId?: string;
  limitingObstacleType?: string;
  maxSafeWidthMil?: number;
}

export interface FixPlan {
  generatedAt: string;
  profileId: string;
  level: FixLevel;
  actions: FixAction[];
  skipped: SkippedFixItem[];
}

export interface FixActionResult {
  action: FixAction;
  status: "dry_run" | "applied" | "rolled_back" | "failed";
  detail: string;
  readBack?: Record<string, unknown>;
  introducedViolations?: DrcViolation[];
  revertedExact?: boolean;
}

export interface FixExecutionReport {
  executedAt: string;
  dryRun: boolean;
  profileId: string;
  level: FixLevel;
  drcBeforeCount: number;
  drcAfterCount: number;
  summary: {
    totalPlanned: number;
    applied: number;
    rolledBack: number;
    failed: number;
    dryRun: number;
    skipped: number;
  };
  results: FixActionResult[];
  skipped: SkippedFixItem[];
}

export interface SchematicPin {
  pinNumber: string;
  pinName?: string;
  net: string;
  noConnected?: boolean;
  primitiveId?: string;
}

export interface SchematicComponent {
  primitiveId: string;
  designator: string;
  name?: string;
  value?: string;
  supplierId?: string;
  x?: number;
  y?: number;
  pins: SchematicPin[];
}

export interface SchematicSnapshot {
  capturedAt: string;
  editorVersion: string;
  projectUuid?: string;
  projectName?: string;
  documentUuid: string;
  components: SchematicComponent[];
}

export interface SchematicAuditReport {
  generatedAt: string;
  projectName?: string;
  documentUuid: string;
  editorVersion: string;
  summary: {
    totalFindings: number;
    healthScore: number;
    healthGrade: HealthGrade;
    bySeverity: Record<Severity, number>;
    componentCount: number;
    netCount: number;
  };
  findings: Finding[];
}
