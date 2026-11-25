import { test } from "node:test";
import assert from "node:assert/strict";
import { substituteNames, validateTestYaml } from "./tests.js";
import { parseDuration } from "./util.js";
import { textMatches } from "./context.js";

test("substituteNames rewrites whole words in keys and values", () => {
  const out = substituteNames({ "alice.click": { slot: 1 }, console: "pay alice 5 to alicex", list: ["bob"] }, { alice: "alice_1", bob: "bob_2" });
  assert.deepEqual(out, { "alice_1.click": { slot: 1 }, console: "pay alice_1 5 to alicex", list: ["bob_2"] });
});

test("validateTestYaml reports unknown steps and players", () => {
  const errs = validateTestYaml("name: x\nplayers: [alice]\nsteps:\n  - bob: hi\n  - expect.nope: {}\n  - alice.closeWindow\n");
  assert.equal(errs.length, 2);
  assert.match(errs[0], /"bob" is not in players/);
  assert.match(errs[1], /unknown expectation/);
});

test("parseDuration", () => {
  assert.equal(parseDuration("20t", 0), 1000);
  assert.equal(parseDuration("1.5s", 0), 1500);
  assert.equal(parseDuration("200ms", 0), 200);
  assert.equal(parseDuration(undefined, 7), 7);
});

test("textMatches", () => {
  assert.ok(textMatches("You paid Bob", { contains: "paid bob" }));
  assert.ok(textMatches("Balance: 50", { matches: "/balance: \\d+/i" }));
  assert.ok(!textMatches("a", { equals: "b" }));
});
