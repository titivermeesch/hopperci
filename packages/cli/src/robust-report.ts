import pc from "picocolors";
import type { RunResult } from "@hopperci/core";

export function printRobust(r: RunResult) {
  const withCompat = r.cells.filter((c) => c.compat);
  if (withCompat.length) {
    const groups = new Map<string, typeof r.cells>();
    for (const c of r.cells) {
      const base = c.compat ? c.key.slice(0, c.key.lastIndexOf("+")) : c.key;
      groups.set(base, [...(groups.get(base) ?? []), c]);
    }
    for (const [base, cells] of groups) {
      if (cells.length < 2) continue;
      const cols = cells.map((c) => c.compat?.set ?? "alone");
      const names = [...new Set(cells.flatMap((c) => c.tests.map((t) => t.name)))];
      const width = Math.min(44, Math.max(10, ...names.map((n) => n.length)));
      console.log(`\n  ${pc.bold(`compatibility on ${base}`)}`);
      console.log(`  ${"".padEnd(width)}  ${cols.map((c) => c.slice(0, 12).padEnd(12)).join(" ")}`);
      for (const n of names) {
        const row = cells.map((c) => {
          if (c.error) return pc.magenta("no server".padEnd(12));
          const t = c.tests.find((x) => x.name === n);
          const st = t?.status ?? "skipped";
          const txt = st.padEnd(12);
          return st === "passed" ? pc.green(txt) : st === "failed" ? pc.red(txt) : pc.magenta(txt);
        });
        console.log(`  ${n.slice(0, width).padEnd(width)}  ${row.join(" ")}`);
      }
      const broke = cells.filter((c) => c.compat && !c.error && c.tests.some((t) => t.status !== "passed" && cells[0].tests.find((x) => x.name === t.name)?.status === "passed"));
      for (const c of broke) console.log(pc.yellow(`  with ${c.compat!.set} (${c.compat!.plugins.join(", ")}): tests that pass alone fail`));
    }
  }
  for (const c of r.cells) {
    for (const t of c.tests) {
      if (t.findings?.length) {
        console.log(`\n  ${pc.bold(t.name)} ${pc.dim(`(${c.key})`)}: ${t.findings.length} finding${t.findings.length === 1 ? "" : "s"}`);
        for (const f of t.findings) console.log(`    ${pc.red("■")} ${f.kind.padEnd(16)} ${f.command} ${pc.dim(`as ${f.as}`)}\n      ${pc.dim(f.message.split("\n").slice(0, 2).join(" / ").slice(0, 200))}`);
      }
      if (t.soak) {
        const s = t.soak;
        console.log(`\n  ${pc.bold(t.name)} ${pc.dim(`(${c.key})`)}: ${s.cycles} cycles of ${s.each}, heap ${s.heapGrowthMb === null ? "-" : `${s.heapGrowthMb > 0 ? "+" : ""}${s.heapGrowthMb} MB`} after GC`);
        for (const l of s.limits) console.log(`    ${l.ok ? pc.green("■") : pc.red("■")} ${l.metric} <= ${l.limit}  ${pc.dim(`actual ${l.actual ?? "no data"}`)}`);
      }
    }
  }
}
