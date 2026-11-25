import { test } from "node:test";
import assert from "node:assert/strict";
import { parseUsage, parseFuzz } from "./fuzz.js";
import { parseCompat, withCompat, POPULAR } from "./compat-suites.js";
import { parseSoak } from "./soak.js";
import { parseUpgrade } from "./restart.js";
import { validateTestYaml } from "./tests.js";

test("parseUsage reads literals, players and amounts", () => {
  const s = parseUsage("/eco <give|take|set> <player> <amount> [reason]", "eco");
  assert.deepEqual(s.map((x) => x.kind), ["literal", "player", "number", "text"]);
  assert.deepEqual(s[0].options, ["give", "take", "set"]);
  assert.equal(s[3].optional, true);
  assert.deepEqual(parseUsage(null, "x"), []);
});

test("parseFuzz defaults and validation", () => {
  const f = parseFuzz(true, [{ console: "balance {player}", matches: "/^-/" }]);
  assert.equal(f.rounds, 25);
  assert.deepEqual(f.as, ["op", "player"]);
  assert.equal(f.invariants[0].never, true);
  assert.throws(() => parseFuzz({ as: ["admin"] }, null), /op or player/);
});

test("parseCompat: preset, lists and version fan-out", () => {
  assert.equal(parseCompat("popular", "/p").length, Object.keys(POPULAR).length);
  const s = parseCompat({ lp: { plugins: ["modrinth:luckperms"], versions: ["v5.4.141", "v5.3.0"] } }, "/p");
  assert.deepEqual(s.map((x) => x.name), ["lp-v5.4.141", "lp-v5.3.0"]);
  assert.equal(s[0].plugins[0], "modrinth:luckperms@v5.4.141");
  assert.throws(() => parseCompat({ x: ["../outside.jar"] }, "/p/proj"), /outside/);
  assert.equal(withCompat(["1.21.4"], s).length, 3);
});

test("soak and upgrade parsing", () => {
  assert.equal(parseSoak({ cycles: 10 }, null).each, "join-leave");
  assert.throws(() => parseSoak({ cycles: 1 }, null), /cycles/);
  assert.throws(() => parseUpgrade({}), /from/);
});

test("validateTestYaml accepts fuzz/soak without steps and checks upgrade steps", () => {
  assert.deepEqual(validateTestYaml("name: f\nfuzz: true\n"), []);
  assert.deepEqual(validateTestYaml("name: s\nsoak: { cycles: 5 }\n"), []);
  const errs = validateTestYaml("name: u\nplayers: [alice]\nupgrade: { from: old.jar, steps: [{ bob: hi }] }\nsteps: [restart]\n");
  assert.equal(errs.length, 1);
  assert.match(errs[0], /upgrade step 1/);
  assert.match(validateTestYaml("name: x\nfuzz: true\nsoak: { cycles: 5 }\n")[0], /only one/);
});
