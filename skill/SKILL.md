---
name: lc-brain
description: >-
  Rule-as-Code PCB audit and safe transactional fix companion for JLCEDA Pro / EasyEDA Pro.
  Use when inspecting PCB trace widths, vias, topology stubs/acute angles, differential pairs,
  silkscreen collisions, JLC process boundaries, or running safe DRC-verified modifications
  via LC-Brain CLI, .eext plugin, or MCP tools.
---

# LC-Brain Hardware Audit & Safe Fix SOP

When assisting a user with PCB review or rule optimization in JLCEDA Pro, **never guess physical formulas or JLC process limits from memory**. Always use LC-Brain's deterministic rules, calculators, and MCP tools ("open-book" verification).

## MCP Tools (Stdio: `node dist/cli.js mcp`)

1. `lc_brain_list_rules`: Query JLC 2/4/6-layer process limits and high-speed interface specs.
2. `lc_brain_calc_trace_width`: Exact IPC-2221 minimum copper trace width calculator (`mil` & `mm`).
3. `lc_brain_calc_diff_impedance`: Analytical Hammerstad-Jensen + IPC-2141 differential impedance estimator (`Z0` / `Zdiff` + optional target width search; always note it is a reference estimate, not full-wave EM simulation).
4. `lc_brain_audit_pcb`: Run all analyzers (power/via parallel ampacity bottleneck, Stub/acute topology, diff-pair length/Skew/estimated impedance, board-edge clearance, silkscreen/default-rules/DRC) on live PCB or offline `snapshotPath`, returning health score (`0-100`, grade `A-D`) and Markdown report.
5. `lc_brain_plan_safe_fix`: Compute a 2D-clearance-checked dry-run fix plan (never mutates PCB).
6. `lc_brain_apply_safe_fix`: Apply live transactional fixes with DRC delta verification & automatic rollback. **Always requires `confirmApply: true`**.

## Mandatory Workflow

1. **Verify EDA Connection & Rules First**:
   - Use `lc_brain_list_rules`, `lc_brain_calc_trace_width`, and `lc_brain_calc_diff_impedance` (or `lc-brain rules list` / `calc` / `impedance`) before stating numeric requirements.
   - Check live connectivity via `lc-brain doctor` if running CLI commands.
2. **Audit Before Acting**:
   - Run `lc_brain_audit_pcb` to get exact bottlenecks, Stubs, Skew, collisions, and `primitiveId` coordinates in `mil`.
3. **Preview Before Mutating (Hard Redline)**:
   - **ALWAYS** call `lc_brain_plan_safe_fix` first and present the planned actions plus the 2D-blocked `skipped` items (`limitingObstacleId`) to the user.
   - Only call `lc_brain_apply_safe_fix` with `confirmApply: true` **after explicit user confirmation**.
4. **Honest Reporting & Safety**:
   - Analytical impedance estimates are reference guidelines, not full-wave EM simulations.
   - Never call `save` on a user's project without explicit instruction.
   - Never force-route dense fanouts, diff-pair skew serpentines, or split-plane crossings.
