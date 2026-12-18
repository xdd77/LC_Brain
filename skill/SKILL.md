---
name: lc-brain
description: >-
  Rule-as-Code PCB audit and safe transactional fix companion for JLCEDA Pro / EasyEDA Pro.
  Use when inspecting PCB trace widths, differential pairs, JLC process boundaries, or running
  safe DRC-verified modifications via LC-Brain CLI / MCP tools.
---

# LC-Brain Hardware Audit & Safe Fix SOP

When assisting a user with PCB review or rule optimization in JLCEDA Pro, **never guess physical formulas or JLC process limits from memory**. Always use LC-Brain's deterministic rules and calculators ("open-book" verification).

## Core Workflow

1. **Verify EDA Connection First**:
   Run `lc-brain doctor` (or check the active PCB session) before proposing board changes. If no client or PCB tab is active, stop and tell the user clearly.
2. **Consult Process Rules & IPC-2221 Calculator**:
   - Query available process profiles via `lc-brain rules list` (e.g., `jlc-2layer-free-1oz`, `jlc-4layer-std-1oz`).
   - Calculate minimum copper trace width via `lc-brain rules calc --current <A> --copper <oz> --temp-rise <C> --layer <external|internal>`.
3. **Follow the 3-Tier Safety Boundary**:
   - **Tier 1 (Rule Writeback)**: Creating net classes or differential pair rules is safe and non-destructive.
   - **Tier 2 (Safe Auto-Fix)**: Only widen traces or nudge silkscreen after geometric clearance checks and under a DRC snapshot + delta-signature verification (`diffDrcViolations`). If any new violation appears, revert immediately.
   - **Tier 3 (Manual Review Only)**: Never forcibly reroute dense BGA/fanout regions, differential skew serpentines, or split-plane crossings; output exact `primitiveId` and coordinates in `mil`.
4. **Honest Reporting**:
   - Analytical impedance numbers are engineering reference estimates, not full-wave EM simulation results.
   - Never call `save` on a user's project without explicit confirmation.
