import { test } from "node:test";
import assert from "node:assert/strict";
import { CHAT_MARK, eventsToSteps } from "./record.js";

const names = new Map([["Steve", "alice"]]);
const ev = (type: string, extra: Record<string, unknown> = {}) => ({ type, player: "Steve", at: 0, pos: [10.4, 64, -3.6] as [number, number, number], ...extra });

test("expect block, here and chat become checks", () => {
  const steps = eventsToSteps(
    [
      ev("join"),
      ev("expect", { kind: "block", x: 1, y: 64, z: 2, block: "chest" }),
      ev("expect", { kind: "here" }),
      ev("expect", { kind: "chat" }),
    ],
    names,
  );
  assert.deepEqual(steps, [
    { "expect.block": { at: [1, 64, 2], is: "chest" } },
    { "expect.player": { name: "alice", near: { at: [10, 64, -4], radius: 3 } } },
    { "expect.chat": { player: "alice", contains: CHAT_MARK } },
  ]);
});

test("expect inventory adds one check per item type", () => {
  const steps = eventsToSteps([ev("join"), ev("expect", { kind: "inventory", items: { diamond_sword: 1, bread: 12 } })], names);
  assert.deepEqual(steps, [
    { "expect.inventory": { player: "alice", has: "diamond_sword", count: 1 } },
    { "expect.inventory": { player: "alice", has: "bread", count: 12 } },
  ]);
});

test("expect gui puts its checks before the close and skips filler", () => {
  const steps = eventsToSteps(
    [
      ev("join"),
      ev("command", { text: "/shop" }),
      ev("click", { slot: 13 }),
      ev("close", { title: "Shop" }),
      ev("command", { text: "/balance" }),
      ev("expect", {
        kind: "gui",
        title: "Shop",
        items: [
          { slot: 0, type: "gray_stained_glass_pane", amount: 1 },
          { slot: 13, type: "diamond_sword", amount: 1, name: "Sword for Steve" },
          { slot: 22, type: "barrier", amount: 1 },
        ],
      }),
    ],
    names,
  );
  assert.deepEqual(steps, [
    { alice: "/shop" },
    { "alice.click": { slot: 13 } },
    { "expect.window": { player: "alice", title: "Shop" } },
    { "expect.window": { player: "alice", slot: 13, item: "Sword for alice" } },
    { "expect.window": { player: "alice", slot: 22, item: "barrier" } },
    { "alice.closeWindow": null },
    { alice: "/balance" },
  ]);
});
