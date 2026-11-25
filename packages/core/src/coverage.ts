import type { HarnessClient } from "./harness-client.js";
import type { PluginMeta } from "./plugin-meta.js";
import type { Coverage } from "./results.js";

interface Raw {
  commands: { name: string; plugin: string | null; uses: number }[];
  events: { name: string; plugin: string | null; fired: number }[];
}

export class CoverageCollector {
  private commands = new Map<string, { uses: number; tests: Set<string> }>();
  private events = new Map<string, number>();

  constructor(private meta: PluginMeta) {}

  async collect(client: HarnessClient, testName?: string) {
    const r = await client.call<Raw>("coverage", { reset: true });
    for (const c of r.commands) {
      if (c.plugin !== this.meta.name) continue;
      const e = this.commands.get(c.name) ?? { uses: 0, tests: new Set<string>() };
      e.uses += c.uses;
      if (testName) e.tests.add(testName);
      this.commands.set(c.name, e);
    }
    for (const ev of r.events) {
      if (ev.plugin !== this.meta.name) continue;
      this.events.set(ev.name, (this.events.get(ev.name) ?? 0) + ev.fired);
    }
  }

  result(): Coverage {
    const declared = Object.entries(this.meta.commands ?? {}).map(([name, c]) => ({
      name,
      aliases: [c?.aliases ?? []].flat().map(String),
      uses: this.commands.get(name.toLowerCase())?.uses ?? this.commands.get(name)?.uses ?? 0,
      tests: [...(this.commands.get(name.toLowerCase())?.tests ?? this.commands.get(name)?.tests ?? [])],
    }));
    const used = declared.filter((c) => c.uses > 0).length;
    return {
      plugin: this.meta.name,
      commands: declared,
      events: [...this.events].map(([name, fired]) => ({ name, fired })),
      percent: declared.length ? Math.round((used / declared.length) * 100) : 100,
    };
  }
}
