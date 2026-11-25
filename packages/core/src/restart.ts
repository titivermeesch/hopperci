import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "./context.js";
import type { HarnessClient } from "./harness-client.js";
import type { ServerProcess } from "./server.js";

export interface Lifecycle {
  restart(server?: string): Promise<void>;
  /** Restart with another build of the plugin under test installed (null = the build being tested). */
  install(jar: string | null, server?: string): Promise<void>;
  /** Local path of a plugin build fetched for `upgrade.from` at prepare time. */
  upgradeJar(spec: string): string;
}

interface Backend {
  name: string;
  server: ServerProcess;
  client: HarnessClient;
}

export function makeLifecycle(o: { backends: Backend[]; defaultName: string; pluginFile: string | null; pluginName: string | null; runDir: string; upgrades: Record<string, string> }): Lifecycle {
  const find = (name?: string) => {
    const b = o.backends.find((x) => x.name === (name ?? o.defaultName));
    if (!b) throw new Error(`unknown server "${name}"`);
    return b;
  };
  const restartIn = async (b: Backend, between?: () => void) => {
    b.client.close();
    if (between) {
      await b.server.stop();
      between();
      await b.server.restart();
    } else await b.server.restart();
    b.client.retarget(b.server.host);
    await b.client.connect(180_000, () => !b.server.exited);
    await b.client.waitReady(180_000);
    if (o.pluginName) {
      const ping = await b.client.call<{ plugins: { name: string; enabled: boolean }[] }>("ping");
      const p = ping.plugins.find((x) => x.name === o.pluginName);
      if (p && !p.enabled) throw new Error(`${o.pluginName} did not enable after the restart:\n${b.server.lastLines(25)}`);
    }
  };
  return {
    restart: (name) => restartIn(find(name)),
    install: async (jar, name) => {
      if (!o.pluginFile) throw new Error("upgrade tests need a plugin under test (plugin: in hopper.yml)");
      const targets = name ? [find(name)] : o.backends.filter((b) => existsSync(join(b.server.dir, "plugins", o.pluginFile!)) || existsSync(join(b.server.dir, ".hopper-current", o.pluginFile!)));
      for (const b of targets) {
        await restartIn(b, () => {
          const live = join(b.server.dir, "plugins", o.pluginFile!);
          const saved = join(b.server.dir, ".hopper-current", o.pluginFile!);
          if (jar) {
            if (!existsSync(saved)) {
              mkdirSync(join(b.server.dir, ".hopper-current"), { recursive: true });
              copyFileSync(live, saved);
            }
            copyFileSync(jar, live);
          } else if (existsSync(saved)) {
            copyFileSync(saved, live);
            rmSync(join(b.server.dir, ".hopper-current"), { recursive: true, force: true });
          }
        });
      }
    },
    upgradeJar: (spec) => {
      const rel = o.upgrades[spec];
      if (!rel) throw new Error(`upgrade.from "${spec}" was not prepared; run hopper test again so it downloads`);
      return join(o.runDir, rel);
    },
  };
}

/** `restart` step: `restart`, `restart: { rejoin: false }`, `restart@arena`. Players that were online join again. */
export async function restartStep(ctx: TestContext, server: string | undefined, v: any) {
  const lc = ctx.lifecycle;
  if (!lc) throw new Error("restart is not available in this context");
  const rejoin = !(v && typeof v === "object" && v.rejoin === false);
  await ctx.step(`restart${server ? `@${server}` : ""}`, "action", async () => {
    const online = [...ctx.players.values()].filter((p) => p.connected);
    for (const p of online) await p.leave().catch(() => {});
    await lc.restart(server);
    if (rejoin) for (const p of online) await p.join();
  });
}

export interface UpgradeSpec {
  from: string;
  steps: Record<string, unknown>[];
}

export function parseUpgrade(raw: any): UpgradeSpec {
  if (!raw || typeof raw !== "object" || !raw.from) throw new Error("upgrade needs from: (a jar path, url:, modrinth:, hangar: or spigot: spec)");
  if (raw.steps !== undefined && !Array.isArray(raw.steps)) throw new Error("upgrade.steps must be a list");
  return { from: String(raw.from), steps: raw.steps ?? [] };
}

/** Old build -> `upgrade.steps` -> current build -> the test's own steps. Always leaves the current build installed. */
export async function runUpgrade(ctx: TestContext, up: UpgradeSpec, runSteps: (steps: Record<string, unknown>[]) => Promise<void>, mainSteps: Record<string, unknown>[]) {
  const lc = ctx.lifecycle;
  if (!lc) throw new Error("upgrade tests are not available in this context");
  const jar = lc.upgradeJar(up.from);
  let swapped = false;
  try {
    const online = () => [...ctx.players.values()].filter((p) => p.connected);
    await ctx.step(`install old build ${up.from}`, "action", async () => {
      const was = online();
      for (const p of was) await p.leave().catch(() => {});
      swapped = true;
      await lc.install(jar);
      for (const p of was) await p.join();
    });
    await runSteps(up.steps);
    await ctx.step("upgrade to the build under test", "action", async () => {
      const was = online();
      for (const p of was) await p.leave().catch(() => {});
      await lc.install(null);
      swapped = false;
      for (const p of was) await p.join();
    });
    await runSteps(mainSteps);
  } finally {
    if (swapped) await lc.install(null).catch(() => {});
  }
}
