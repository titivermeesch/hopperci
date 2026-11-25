#!/usr/bin/env node
// Bump the version of the published packages together and print the new one.
//   node scripts/bump-version.mjs patch|minor|major
// Updates packages/{core,agent,cli}/package.json and the hopperci version the GitHub Action runs
// (action/action.yml pins major.minor, e.g. hopperci@0.2). The CLI reads its version from its package.json.
import { readFileSync, writeFileSync } from "node:fs";

const kind = process.argv[2];
if (!["patch", "minor", "major"].includes(kind)) {
  console.error("usage: node scripts/bump-version.mjs patch|minor|major");
  process.exit(2);
}
const root = new URL("..", import.meta.url);
const packages = ["packages/core", "packages/agent", "packages/cli"].map((d) => new URL(`${d}/package.json`, root));
const versions = [...new Set(packages.map((f) => JSON.parse(readFileSync(f, "utf8")).version))];
if (versions.length !== 1) {
  console.error(`the packages have different versions (${versions.join(", ")}); fix that first`);
  process.exit(1);
}
const [major, minor, patch] = versions[0].split(".").map(Number);
const next = kind === "major" ? `${major + 1}.0.0` : kind === "minor" ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;

for (const f of packages) {
  const text = readFileSync(f, "utf8");
  writeFileSync(f, text.replace(/("version":\s*")[^"]+(")/, `$1${next}$2`));
}
const action = new URL("action/action.yml", root);
const [nm, nn] = next.split(".");
writeFileSync(action, readFileSync(action, "utf8").replace(/hopperci@\d+\.\d+/g, `hopperci@${nm}.${nn}`));
console.log(next);
