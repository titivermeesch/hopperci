import { test } from "@hopperci/core/test";

test("buying bread twice costs 10 coins", { players: ["carol"], events: ["ShopPurchaseEvent"] }, async ({ server, carol, expect }) => {
  await server.console(`eco set ${carol.name} 12`);
  for (let i = 0; i < 2; i++) {
    await carol.command("shop");
    await expect.window(carol, { title: "Shop" });
    await carol.click({ slot: 11 });
    await expect.event({ type: "ShopPurchaseEvent", where: { item: "bread" } });
    await carol.closeWindow();
  }
  await expect.inventory(carol, { has: "bread", count: 2 });
  await expect.consoleOutput({ command: `balance ${carol.name}`, contains: "2 coins" });
});
