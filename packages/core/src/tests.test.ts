import { test } from "node:test";
import assert from "node:assert/strict";
import { FileHookTracker, hookDef, substituteNames, validateTestYaml, withHooks, type TestDef } from "./tests.js";
import type { TestResult } from "./results.js";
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

test("validateTestYaml checks beforeEach and afterEach steps against each test's players", () => {
  const yaml = "beforeEach:\n  - alice: /spawn\nafterEach:\n  - console: eco reset\ntests:\n  - name: a\n    players: [alice]\n    steps: [{ alice: hi }]\n  - name: b\n    players: [bob]\n    steps: [{ bob: hi }]\n";
  const errs = validateTestYaml(yaml);
  assert.equal(errs.length, 1);
  assert.match(errs[0], /tests\[1\] beforeEach step 1: .*"alice" is not in players/);
  assert.match(validateTestYaml("name: x\nbeforeEach: []\nsteps: [{ console: hi }]\n")[0], /only works at the top of a file with tests:/);
});

test("withHooks runs afterEach when the test fails and keeps the test's error", async () => {
  const order: string[] = [];
  const run = withHooks(
    async () => { order.push("test"); throw new Error("test broke"); },
    async () => { order.push("before"); },
    async () => { order.push("after"); throw new Error("after broke"); },
  );
  await assert.rejects(run(undefined), /test broke/);
  assert.deepEqual(order, ["before", "test", "after"]);
});

test("withHooks runs afterEach when beforeEach fails and skips the test", async () => {
  const order: string[] = [];
  const run = withHooks(async () => { order.push("test"); }, async () => { throw new Error("setup broke"); }, async () => { order.push("after"); });
  await assert.rejects(run(undefined), /setup broke/);
  assert.deepEqual(order, ["after"]);
});

test("validateTestYaml rejects player steps in beforeAll and afterAll", () => {
  const errs = validateTestYaml("beforeAll:\n  - alice: hi\nafterAll:\n  - console: say done\ntests:\n  - name: a\n    players: [alice]\n    steps: [{ alice: hi }]\n");
  assert.equal(errs.length, 1);
  assert.match(errs[0], /^beforeAll step 1: .*"alice" is not in players/);
});

function fakeFile(file: string, order: string[], fail: string[] = []) {
  const hook = (kind: "beforeAll" | "afterAll") => hookDef(file, kind, async () => {});
  const fileHooks = { beforeAll: hook("beforeAll"), afterAll: hook("afterAll") };
  const def = (name: string): TestDef => ({ file, name, players: [], op: [], permissions: {}, events: [], run: async () => {}, fileHooks });
  const runHook = async (h: TestDef): Promise<TestResult> => {
    order.push(h.name);
    const failed = fail.includes(h.name);
    return { file, name: h.name, status: failed ? "failed" : "passed", durationMs: 0, error: failed ? "boom" : null, steps: [], timeline: [] };
  };
  return { def, runHook };
}

test("FileHookTracker runs beforeAll and afterAll once per file", async () => {
  const order: string[] = [];
  const a = fakeFile("a.yml", order);
  const b = fakeFile("b.yml", order);
  const tracker = new FileHookTracker((h) => (h.file === "a.yml" ? a.runHook(h) : b.runHook(h)));
  for (const def of [a.def("a1"), a.def("a2"), b.def("b1")]) {
    const { skip, results } = await tracker.enter(def);
    assert.equal(skip, null);
    assert.deepEqual(results, []);
    order.push(def.name);
  }
  assert.deepEqual(await tracker.leave(), []);
  assert.deepEqual(order, ["beforeAll (a.yml)", "a1", "a2", "afterAll (a.yml)", "beforeAll (b.yml)", "b1", "afterAll (b.yml)"]);
});

test("FileHookTracker skips a file's tests when beforeAll fails and still runs afterAll", async () => {
  const order: string[] = [];
  const a = fakeFile("a.yml", order, ["beforeAll (a.yml)", "afterAll (a.yml)"]);
  const tracker = new FileHookTracker(a.runHook);
  const first = await tracker.enter(a.def("a1"));
  assert.equal(first.skip, "beforeAll failed: boom");
  assert.equal(first.results.length, 1);
  assert.equal((await tracker.enter(a.def("a2"))).skip, "beforeAll failed: boom");
  const after = await tracker.leave();
  assert.equal(after[0].name, "afterAll (a.yml)");
  assert.deepEqual(order, ["beforeAll (a.yml)", "afterAll (a.yml)"]);
});
