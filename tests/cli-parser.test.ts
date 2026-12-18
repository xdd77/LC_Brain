import assert from "node:assert/strict";
import test from "node:test";
import { extractJsonEnvelope } from "../dist/bridge/cli-runner.js";
import { parseCliArgs } from "../dist/cli.js";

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
