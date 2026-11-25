# ExampleShop

A small Paper plugin used to demo and dogfood Hopper: a coin balance, `/pay`, `/eco`, and a `/shop` chest GUI
that sells bread (slot 11, 5 coins) and a diamond sword (slot 13, 100 coins). Buying fires `ShopPurchaseEvent`.

Build: `gradle shadowJar` (output `build/libs/ExampleShop.jar`). Run the tests: `hopper test` in this folder.

## Bugs left in on purpose

These exist so the Hopper tests have something real to catch. Do not fix them.

1. **`/pay` accepts negative amounts.** `/pay bob -50` passes the balance check (`0 < -50` is false), then takes
   50 coins from bob and gives them to the sender. Caught by `hopper/tests/pay.yml`
   ("paying a negative amount is rejected"), which fails.
2. **`/balance <offline player>` throws.** `Bukkit.getPlayerExact` returns null and the command dereferences it,
   so the server logs "Unhandled exception executing command" with a `NullPointerException` from
   `dev.hopperci.exampleshop.Commands`. Caught by `hopper/tests/balance-offline.yml`, which fails both on the
   missing message and on `failOnPluginErrors`.

Every other test in `hopper/tests` should pass.
