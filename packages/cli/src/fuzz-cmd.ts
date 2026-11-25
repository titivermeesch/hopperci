import { ConfigError } from "@hopperci/core";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import YAML from "yaml";

/** Flags it does not know are passed through to `hopper test`. */
export async function cmdFuzz(argv: string[], runTest: (argv: string[]) => Promise<number>): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: false,
    options: {
      commands: { type: "string" },
      exclude: { type: "string" },
      rounds: { type: "string" },
      as: { type: "string" },
      invariant: { type: "string", multiple: true },
    },
  });
  const fuzz: Record<string, unknown> = {};
  if (values.commands) fuzz.commands = String(values.commands).split(",").map((s) => s.trim()).filter(Boolean);
  if (values.exclude) fuzz.exclude = String(values.exclude).split(",").map((s) => s.trim()).filter(Boolean);
  if (values.rounds) fuzz.rounds = Number(values.rounds);
  if (values.as) fuzz.as = String(values.as).split(",");
  const invariants = ((values.invariant as string[] | undefined) ?? []).map((s) => {
    const [console, matches] = s.split("=>").map((x) => x.trim());
    if (!console || !matches) throw new ConfigError('--invariant needs "console command => /regex/", e.g. "balance {player} => /^-/"');
    return { console, matches, never: true };
  });
  const dir = mkdtempSync(join(tmpdir(), "hopper-fuzz-"));
  try {
    writeFileSync(join(dir, "fuzz.yml"), YAML.stringify({ name: "fuzz plugin commands", fuzz: Object.keys(fuzz).length ? fuzz : true, ...(invariants.length ? { invariants } : {}) }));
    const pass = argv.filter((a, i) => {
      const flag = a.split("=")[0];
      if (["--commands", "--exclude", "--rounds", "--as", "--invariant"].includes(flag)) return false;
      const prev = argv[i - 1];
      return !(prev && ["--commands", "--exclude", "--rounds", "--as", "--invariant"].includes(prev) && !prev.includes("="));
    });
    return await runTest([...pass.filter((a) => !positionals.includes(a)), ...positionals, "--tests", dir]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
