import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildExtractBoardScript } from "../dist/bridge/board-extractor.js";
import { extractJsonEnvelope } from "../dist/bridge/cli-runner.js";
import { buildExecuteFixScript } from "../dist/bridge/fix-executor.js";
import { parseCliArgs, parsePowerOverrides } from "../dist/cli.js";
import { loadProjectConfig, mergeAuditOptions } from "../dist/config/project-config.js";

test("extractJsonEnvelope strips JLCEDA [WARNING] preamble and extracts JSON", () => {
  const raw = [
    "loading sqlite3 on platform win32 arch x64",
    "[WARNING] Ignore caches that are heterogeneous",
    '{"ok":true,"value":{"endpoint":"JLCEDAProe369aad2","connected":true,"bridgeVersion":"4.1.128","versionMatch":true},"logs":[],"durationMs":9}',
    "",
  ].join("\r\n");

  const env = extractJsonEnvelope<{ connected: boolean; bridgeVersion: string }>(raw);
  assert.equal(env.ok, true);
  assert.equal(env.value?.connected, true);
  assert.equal(env.value?.bridgeVersion, "4.1.128");
});

test("extractJsonEnvelope throws on output with no JSON envelope", () => {
  assert.throws(() => extractJsonEnvelope("[WARNING] something went wrong"), /Failed to extract/);
});

test("parseCliArgs handles help, rules list, rules calc, and doctor", () => {
  assert.equal(parseCliArgs([]).command, "help");
  assert.equal(parseCliArgs(["--help"]).command, "help");
  assert.equal(parseCliArgs(["rules", "list"]).command, "rules-list");
  assert.equal(parseCliArgs(["doctor"]).command, "doctor");
  assert.equal(parseCliArgs(["mcp"]).command, "mcp");

  const calc = parseCliArgs([
    "rules",
    "calc",
    "--current",
    "2.5",
    "--copper",
    "2",
    "--temp-rise",
    "15",
    "--layer",
    "internal",
  ]);
  assert.deepEqual(calc, {
    command: "rules-calc",
    currentA: 2.5,
    copperOz: 2,
    tempRiseC: 15,
    layer: "internal",
  });

  assert.throws(() => parseCliArgs(["rules", "calc"]), /--current/);
  assert.throws(() => parseCliArgs(["rules", "calc", "--current", "1", "--layer", "bad"]), /Invalid --layer/);
});

test("parseCliArgs handles check flags and power overrides", () => {
  const parsed = parseCliArgs([
    "check",
    "--profile",
    "jlc-4layer-std-1oz",
    "--power",
    "+5V=2.5,VBAT=3",
    "--temp-rise",
    "15",
    "--snapshot",
    "board.json",
    "--out",
    "report.md",
    "--no-drc",
    "--json",
  ]);

  assert.deepEqual(parsed, {
    command: "check",
    profileId: "jlc-4layer-std-1oz",
    powerOverrides: { "+5V": 2.5, VBAT: 3 },
    tempRiseC: 15,
    snapshotPath: "board.json",
    saveSnapshotPath: undefined,
    outPath: "report.md",
    includeDrc: false,
    json: true,
  });

  assert.throws(() => parsePowerOverrides("BAD_ENTRY"), /Expected format/);
  assert.throws(() => parsePowerOverrides("+5V=-1"), /positive number/);
});

test("buildExtractBoardScript embeds includeDrc setting, boardOutline, and PCB document check", () => {
  const scriptWithDrc = buildExtractBoardScript({ includeDrc: true });
  assert.match(scriptWithDrc, /documentType !== 3/);
  assert.match(scriptWithDrc, /checkDetailed/);
  assert.match(scriptWithDrc, /pcb_PrimitivePolyline/);
  assert.match(scriptWithDrc, /if \(true\)/);

  const scriptNoDrc = buildExtractBoardScript({ includeDrc: false });
  assert.match(scriptNoDrc, /if \(false\)/);
});

test("parseCliArgs handles fix command flags and guards --apply with --snapshot", () => {
  const dryRunFix = parseCliArgs([
    "fix",
    "--level",
    "rules",
    "--profile",
    "jlc-4layer-std-1oz",
    "--power",
    "+5V=2.5",
    "--snapshot",
    "board.json",
    "--out",
    "fix.md",
    "--json",
  ]);
  assert.deepEqual(dryRunFix, {
    command: "fix",
    level: "rules",
    apply: false,
    profileId: "jlc-4layer-std-1oz",
    powerOverrides: { "+5V": 2.5 },
    tempRiseC: undefined,
    snapshotPath: "board.json",
    saveSnapshotPath: undefined,
    outPath: "fix.md",
    includeDrc: true,
    json: true,
  });

  const liveApply = parseCliArgs(["fix", "--apply"]);
  assert.equal(liveApply.command, "fix");
  assert.equal(liveApply.level, "safe");
  assert.equal(liveApply.apply, true);

  const layoutFix = parseCliArgs(["fix", "--level", "layout", "--snapshot", "board.json"]);
  assert.equal(layoutFix.level, "layout");

  assert.throws(
    () => parseCliArgs(["fix", "--apply", "--snapshot", "board.json"]),
    /--apply.*--snapshot/,
  );
  assert.throws(() => parseCliArgs(["fix", "--level", "unsafe"]), /Invalid --level/);
});

test("buildExecuteFixScript includes DRC check, rollback, and never calls save()", () => {
  const script = buildExecuteFixScript({
    generatedAt: "2026-12-19T00:00:00Z",
    profileId: "jlc-2layer-free-1oz",
    level: "safe",
    actions: [],
    skipped: [],
  });
  assert.match(script, /documentType !== 3/);
  assert.match(script, /checkDetailed/);
  assert.match(script, /rolled_back/);
  assert.equal(/\.save\s*\(/.test(script), false);
});

test("parseCliArgs supports init, rules impedance, --config, --ignore-net and merges .lc-brain.json", async () => {
  assert.deepEqual(parseCliArgs(["init", "--force"]), { command: "init", force: true });

  const imp = parseCliArgs([
    "rules",
    "impedance",
    "--width",
    "10",
    "--spacing",
    "6",
    "--profile",
    "jlc-4layer-std-1oz",
    "--target",
    "90",
  ]);
  assert.equal(imp.command, "rules-impedance");
  assert.equal(imp.widthMil, 10);
  assert.equal(imp.spacingMil, 6);
  assert.equal(imp.profileId, "jlc-4layer-std-1oz");
  assert.equal(imp.targetOhm, 90);

  const sch = parseCliArgs([
    "check-sch",
    "--snapshot",
    "sch.json",
    "--out",
    "sch.md",
    "--json",
  ]);
  assert.deepEqual(sch, {
    command: "check-sch",
    snapshotPath: "sch.json",
    outPath: "sch.md",
    json: true,
  });

  const chk = parseCliArgs([
    "check",
    "--config",
    "custom.json",
    "--ignore-net",
    "GND,NC_NET",
  ]);
  assert.equal(chk.configPath, "custom.json");
  assert.deepEqual(chk.ignoreNets, ["GND", "NC_NET"]);

  const dir = mkdtempSync(join(tmpdir(), "lc-brain-cfg-"));
  try {
    const cfgPath = join(dir, ".lc-brain.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        profileId: "jlc-4layer-std-1oz",
        tempRiseC: 15,
        powerOverrides: { "+5V": 2.5, "+3V3": 1.2 },
        ignoreNets: ["TEST_NET"],
      }),
    );
    const loaded = await loadProjectConfig(dir);
    assert.ok(loaded);
    const merged = mergeAuditOptions(loaded.config, {
      powerOverrides: { "+5V": 3.0 },
      ignoreNets: ["GND"],
    });
    assert.equal(merged.profileId, "jlc-4layer-std-1oz");
    assert.equal(merged.tempRiseC, 15);
    assert.deepEqual(merged.powerOverrides, { "+5V": 3.0, "+3V3": 1.2 });
    assert.deepEqual(merged.ignoreNets, ["TEST_NET", "GND"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
