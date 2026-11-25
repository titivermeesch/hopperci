import { test } from "@hopperci/core/test";

let attempts = 0;

test("fails the first time, passes on the retry", { players: ["alice"] }, async ({ step }) => {
  attempts++;
  await step(`attempt ${attempts}`, async () => {
    if (attempts === 1) throw new Error("simulated flake");
  });
});
