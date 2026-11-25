import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import pc from "picocolors";
import { ConfigError, renderHtml, renderJunit, type RunResult } from "@hopperci/core";

export type ReportFormat = "junit" | "html";

export function parseReporters(specs: string[] | undefined): { format: ReportFormat; path: string | null }[] {
  return (specs ?? []).flatMap((s) => s.split(",")).filter(Boolean).map((spec) => {
    const i = spec.indexOf(":");
    const format = (i === -1 ? spec : spec.slice(0, i)).toLowerCase();
    if (format !== "junit" && format !== "html") throw new ConfigError(`unknown reporter "${format}" (use junit or html)`);
    return { format, path: i === -1 ? null : spec.slice(i + 1) };
  });
}

export function writeReports(result: RunResult, runDir: string, reporters: { format: ReportFormat; path: string | null }[], log: (s: string) => void = console.log) {
  const written: string[] = [];
  for (const r of reporters) {
    const path = resolve(r.path ?? join(runDir, r.format === "junit" ? "junit.xml" : "report.html"));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, r.format === "junit" ? renderJunit(result, runDir) : renderHtml(result, runDir));
    written.push(path);
    const rel = relative(process.cwd(), path);
    log(pc.dim(`  ${r.format} report: ${rel && !rel.startsWith("..") ? rel : path}`));
  }
  return written;
}

function newestRun(dir: string): string | null {
  const runs = join(dir, ".hopper", "runs");
  if (!existsSync(runs)) return null;
  const all = readdirSync(runs)
    .map((d) => join(runs, d))
    .filter((d) => existsSync(join(d, "result.json")))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return all[0] ?? null;
}

export async function cmdReport(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { format: { type: "string", short: "f", multiple: true }, out: { type: "string", short: "o" } } });
  const runDir = positionals[0] ? resolve(positionals[0]) : newestRun(process.cwd());
  if (!runDir || !existsSync(join(runDir, "result.json"))) {
    console.error(pc.red("no result.json found; pass a run folder, e.g. hopper report .hopper/runs/<id>"));
    return 2;
  }
  const result = JSON.parse(readFileSync(join(runDir, "result.json"), "utf8")) as RunResult;
  const formats = (values.format ?? ["html"]).flatMap((f) => f.split(","));
  if (values.out && formats.length > 1) {
    console.error(pc.red("--out works with one --format at a time"));
    return 2;
  }
  writeReports(result, runDir, formats.map((f) => ({ ...parseReporters([f])[0], path: values.out ?? null })));
  return 0;
}
