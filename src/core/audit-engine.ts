import type {
  AuditOptions,
  AuditReport,
  AuditSummary,
  BoardSnapshot,
  Finding,
  FindingCategory,
  FixTier,
  HealthGrade,
  Severity,
} from "../types/pcb.js";
import { analyzeComponentLayoutAndCircuit } from "./analyzers/component-layout.js";
import { analyzeDfmAndRules } from "./analyzers/dfm-audit.js";
import { analyzeDifferentialPairs } from "./analyzers/diff-pair.js";
import { analyzePowerAndProcess } from "./analyzers/power-width.js";
import { analyzeTopology } from "./analyzers/topology.js";
import { analyzeFunctionalModules } from "./fixers/layout-assistant.js";
import { getProcessProfile, listProcessProfiles } from "./knowledge/default-db.js";

const DEFAULT_PROFILE_ID = "jlc-2layer-free-1oz";

const SEVERITY_ORDER: Record<Severity, number> = {
  error: 0,
  warning: 1,
  info: 2,
};

const TIER_ORDER: Record<FixTier, number> = {
  rule_writeback: 0,
  safe_autofix: 1,
  manual_review: 2,
};

/**
 * Run all 4 deterministic PCB audit analyzers on a `BoardSnapshot`
 * using zero-Node pure TypeScript logic.
 */
export function runBoardAudit(
  snapshot: BoardSnapshot,
  options: AuditOptions = {},
): AuditReport {
  const profileId = options.profileId ?? DEFAULT_PROFILE_ID;
  const profile = getProcessProfile(profileId);
  if (!profile) {
    const valid = listProcessProfiles()
      .map((p) => p.id)
      .join(", ");
    throw new Error(`Unknown process profile "${profileId}". Available: ${valid}`);
  }

  const powerRes = analyzePowerAndProcess(snapshot, profile, options);
  const topoFindings = analyzeTopology(snapshot);
  const diffRes = analyzeDifferentialPairs(snapshot, profile);
  const dfmFindings = analyzeDfmAndRules(snapshot, profile, options);
  const layoutRes = analyzeComponentLayoutAndCircuit(snapshot, options);
  const moduleClusters = analyzeFunctionalModules(snapshot);

  const ignoreNets = new Set(
    (options.ignoreNets ?? []).map((n) => n.trim().toLowerCase()).filter(Boolean),
  );
  const ignoreIds = new Set(
    (options.ignoreFindingIds ?? []).map((id) => id.trim()).filter(Boolean),
  );

  const rawFindings: Finding[] = [
    ...powerRes.findings,
    ...topoFindings,
    ...diffRes.findings,
    ...dfmFindings,
    ...layoutRes.findings,
  ];

  let waivedCount = 0;
  const findings: Finding[] = rawFindings
    .filter((f) => {
      const waivedById = ignoreIds.has(f.id);
      const waivedByNet = Boolean(f.net && ignoreNets.has(f.net.toLowerCase()));
      if (waivedById || waivedByNet) {
        waivedCount += 1;
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
      if (sevDiff !== 0) return sevDiff;
      const tierDiff = TIER_ORDER[a.tier] - TIER_ORDER[b.tier];
      if (tierDiff !== 0) return tierDiff;
      return a.id.localeCompare(b.id);
    });

  const bySeverity: Record<Severity, number> = { error: 0, warning: 0, info: 0 };
  const byTier: Record<FixTier, number> = {
    rule_writeback: 0,
    safe_autofix: 0,
    manual_review: 0,
  };
  const byCategory: Record<FindingCategory, number> = {
    trace_width: 0,
    via: 0,
    topology: 0,
    diff_pair: 0,
    dfm: 0,
    drc: 0,
    layout_brain: 0,
    circuit_semantic: 0,
  };

  for (const f of findings) {
    bySeverity[f.severity] += 1;
    byTier[f.tier] += 1;
    byCategory[f.category] += 1;
  }

  const healthScore = Math.max(
    0,
    100 - bySeverity.error * 15 - bySeverity.warning * 5 - bySeverity.info * 1,
  );
  const healthGrade: HealthGrade =
    healthScore >= 90 ? "A" : healthScore >= 75 ? "B" : healthScore >= 55 ? "C" : "D";

  const summary: AuditSummary = {
    totalFindings: findings.length,
    healthScore,
    healthGrade,
    waivedCount,
    bySeverity,
    byTier,
    byCategory,
    counts: {
      lines: snapshot.lines.length,
      arcs: snapshot.arcs?.length ?? 0,
      vias: snapshot.vias?.length ?? 0,
      pads: snapshot.pads.length,
      strings: snapshot.strings.length,
      components: snapshot.components?.length ?? 0,
      powerNets: powerRes.powerMetrics.length,
      diffPairs: diffRes.diffPairMetrics.length,
      drcViolations: snapshot.drc?.violations?.length ?? 0,
    },
  };

  return {
    generatedAt: new Date().toISOString(),
    profile,
    projectName: snapshot.projectName,
    documentUuid: snapshot.documentUuid,
    editorVersion: snapshot.editorVersion,
    summary,
    powerMetrics: powerRes.powerMetrics,
    diffPairMetrics: diffRes.diffPairMetrics,
    decouplingInsights: layoutRes.decouplingInsights,
    moduleClusters,
    findings,
  };
}
