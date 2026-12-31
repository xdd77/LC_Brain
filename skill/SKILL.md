---
name: lc-brain
description: >-
  Rule-as-Code PCB and Schematic audit plus safe transactional fix companion for JLCEDA Pro / EasyEDA Pro.
  Use when inspecting schematic circuit semantics, PCB trace widths, vias, DFM solder-bridge/via-in-pad risks,
  component layout (decap, crystal, ESD), topology stubs/acute angles, differential pairs, silkscreen collisions,
  or running safe DRC-verified modifications via LC-Brain CLI, .eext plugin, or MCP tools.
---

# LC-Brain Hardware Audit & Safe Fix SOP

When assisting a user with Schematic or PCB review in JLCEDA Pro, **never guess physical formulas or JLC process limits from memory**. Always use LC-Brain's deterministic rules, calculators, and MCP tools ("open-book" verification).

## MCP Tools (Stdio: `node dist/cli.js mcp`)

1. `lc_brain_list_rules`: Query JLC 2/4/6-layer process limits and high-speed interface specs.
2. `lc_brain_calc_trace_width`: Exact IPC-2221 minimum copper trace width calculator (`mil` & `mm`).
3. `lc_brain_calc_diff_impedance`: Analytical Hammerstad-Jensen + IPC-2141 differential impedance estimator (`Z0` / `Zdiff` + optional target width search; always note it is a reference estimate, not full-wave EM simulation).
4. `lc_brain_audit_pcb`: Run all PCB analyzers (power/via ampacity, solder-bridge/via-in-SMD-pad/micro-drill DFM, Stub/acute topology, diff-pair length/Skew/estimated impedance, board-edge clearance, silkscreen/default-rules/DRC, IC decoupling, crystal crosstalk, ESD order, I2C/LED/Type-C semantics, and module clustering).
5. `lc_brain_audit_schematic`: Run 7 universal schematic circuit-semantic checks (I2C pull-up, Type-C CC short/floating, LED resistor, crystal load caps, LDO input/output caps, UART TX↔RX crossing, single-pin dangling net-label typos).
6. `lc_brain_plan_safe_fix`: Compute a 2D-clearance-checked dry-run fix plan (`level`: `rules` | `safe` | `layout`; `layout` snaps unrouted decoupling caps and normalizes 180°/270° silkscreen while skipping routed/locked components).
7. `lc_brain_apply_safe_fix`: Apply live transactional fixes with DRC delta verification & automatic rollback. **Always requires `confirmApply: true`**.

## Mandatory Workflow

1. **Verify EDA Connection & Rules First**:
   - Use `lc_brain_list_rules`, `lc_brain_calc_trace_width`, and `lc_brain_calc_diff_impedance` (or `lc-brain rules list` / `calc` / `impedance`) before stating numeric requirements.
   - Check live connectivity via `lc-brain doctor` if running CLI commands.
2. **Audit Before Acting**:
   - Call `lc_brain_audit_schematic` before PCB layout, and `lc_brain_audit_pcb` during/after routing.
3. **Preview Before Mutating (Hard Redline)**:
   - **ALWAYS** call `lc_brain_plan_safe_fix` first and present the planned actions plus the 2D-blocked `skipped` items (`limitingObstacleId`) to the user.
   - Only call `lc_brain_apply_safe_fix` with `confirmApply: true` **after explicit user confirmation**.
4. **Honest Reporting & Safety**:
   - Analytical impedance estimates are reference guidelines, not full-wave EM simulations.
   - Never call `save` on a user's project without explicit instruction.
   - Never force-move routed components, force-route dense fanouts, or modify diff-pair skew serpentines automatically.
