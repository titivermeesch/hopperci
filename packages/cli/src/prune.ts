import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

const SERVER_DIRS = ["server", "servers", "proxy", ".pristine"];

export function dropServerFolders(runDir: string) {
  const cells = join(runDir, "cells");
  if (!existsSync(cells)) return;
  for (const cell of readdirSync(cells)) {
    for (const d of SERVER_DIRS) {
      const p = join(cells, cell, d);
      if (!existsSync(p) || !statSync(p).isDirectory()) continue;
      if (d === "servers") {
        for (const b of readdirSync(p)) if (statSync(join(p, b)).isDirectory()) rmSync(join(p, b), { recursive: true, force: true });
      } else rmSync(p, { recursive: true, force: true });
    }
  }
}

export function pruneRuns(runDir: string, keep = 20) {
  const parent = dirname(runDir);
  if (!existsSync(parent)) return;
  const runs = readdirSync(parent)
    .map((name) => join(parent, name))
    .filter((p) => statSync(p).isDirectory())
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  for (const old of runs.slice(keep)) if (old !== runDir) rmSync(old, { recursive: true, force: true });
}
