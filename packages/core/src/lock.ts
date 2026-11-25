import { existsSync, readFileSync, writeFileSync } from "node:fs";

/**
 * hopper.lock pins every server build and dependency jar (by exact version and sha256), so a run next month
 * uses the same bytes as today. Commit it. `hopper test --update-lock` re-resolves.
 */
export interface LockFile {
  servers: Record<string, { version: string; build: string; sha256: string }>; // key "paper latest" / "paper 1.21.4"
  plugins: Record<string, { pinned: string; sha256: string }>; // key "<spec> on <mcVersion>"
}

export function readLock(path: string): LockFile {
  if (!existsSync(path)) return { servers: {}, plugins: {} };
  try {
    const l = JSON.parse(readFileSync(path, "utf8"));
    return { servers: l.servers ?? {}, plugins: l.plugins ?? {} };
  } catch {
    throw new Error(`${path} is not valid JSON; delete it or run with --update-lock`);
  }
}

export function writeLock(path: string, lock: LockFile) {
  const sorted = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(path, JSON.stringify({ servers: sorted(lock.servers), plugins: sorted(lock.plugins) }, null, 2) + "\n");
}
