import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import pc from "picocolors";
import YAML from "yaml";
import { ConfigError, copyServerFolder, detectProxy, detectServer, isProxyFolder, readPluginMeta, readProperties, readSpawn, type DetectedServer } from "@hopperci/core";

const REMOTE = /^[^/\s:]+@[^:\s]+:.+$|^[A-Za-z0-9.-]+:\/.+$/;
const RSYNC_EXCLUDES = [
  "/logs/", "/crash-reports/", "/cache/", "/libraries/", "/versions/", "/modules/", "/*backup*/", "/*.log", "/*.gz", "/*.zip",
  "/usercache.json", "/ops.json", "/whitelist.json", "/banned-players.json", "/banned-ips.json", "/forwarding.secret",
  "/plugins/*/logs/", "/plugins/.paper-remapped/", "/*/playerdata/", "/*/stats/", "/*/advancements/", "session.lock",
];

const BLOCKERS: [RegExp, string][] = [
  [/^authme/i, "AuthMe asks every player to /register and /login"],
  [/^nlogin/i, "nLogin asks every player to log in"],
  [/^librelogin/i, "LibreLogin asks every player to log in"],
  [/^jpremium/i, "JPremium asks every player to log in"],
  [/^locklogin/i, "LockLogin asks every player to log in"],
  [/^grim/i, "Grim may flag bot movement"],
  [/^vulcan/i, "Vulcan may flag bot movement"],
  [/^matrix/i, "Matrix may flag bot movement"],
  [/^spartan/i, "Spartan may flag bot movement"],
  [/^sonar/i, "Sonar runs bot checks on joins"],
  [/^epicguard/i, "EpicGuard runs bot checks on joins"],
  [/^botsentry/i, "BotSentry runs bot checks on joins"],
  [/anti-?bot/i, "anti-bot plugins refuse many joins from one address"],
];

const SERVICE_FOR: Record<string, { image: string; env?: Record<string, string>; port: number; ready?: string }> = {
  mysql: { image: "mysql:8.4", env: { MYSQL_ROOT_PASSWORD: "hopper", MYSQL_DATABASE: "minecraft" }, port: 3306, ready: "ready for connections.*port: 3306" },
  postgres: { image: "postgres:16", env: { POSTGRES_PASSWORD: "hopper", POSTGRES_DB: "minecraft" }, port: 5432, ready: "ready to accept connections" },
  redis: { image: "redis:7", port: 6379, ready: "Ready to accept connections" },
  mongo: { image: "mongo:7", port: 27017, ready: "Waiting for connections" },
};

interface Imported {
  name: string;
  dir: string;
  detected: DetectedServer;
  plugins: string[];
}

export async function cmdImport(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: "string" },
      name: { type: "string" },
      dir: { type: "string" },
      proxy: { type: "string" },
      server: { type: "string", multiple: true },
    },
  });
  const project = resolve(values.dir ?? ".");
  const out = resolve(project, values.out ?? "server");
  const src = positionals[0];
  if (!src && !values.proxy && !values.server?.length) {
    console.log(`usage: hopper import <folder | user@host:/path> [--out ./server] [--name x]
       hopper import --proxy <src> --server lobby=<src> --server arena=<src>`);
    return 2;
  }
  if (existsSync(join(project, "hopper.yml"))) {
    console.error(pc.red(`${join(project, "hopper.yml")} already exists; run hopper import in another folder or with --dir`));
    return 2;
  }
  const outRel = relative(project, out);
  if (!outRel || outRel.startsWith("..") || isAbsolute(outRel)) {
    console.error(pc.red(`--out must be a folder inside the project (${project})`));
    return 2;
  }
  if (existsSync(out) && readdirSync(out).length) {
    console.error(pc.red(`${relative(project, out) || out} is not empty; pick another folder with --out`));
    return 2;
  }
  const name = values.name ?? (src ? basename(src.replace(/\/+$/, "").replace(/^.*:/, "")) : basename(project));
  const rel = (p: string) => `./${relative(project, p)}`;

  let proxySrc = values.proxy ?? null;
  let backendSrc: [string, string][] = (values.server ?? []).map((s) => {
    const i = s.indexOf("=");
    if (i < 1) throw new ConfigError(`--server ${s}: use name=folder`);
    return [s.slice(0, i), s.slice(i + 1)];
  });

  let staged: string | null = null;
  try {
    let local = src;
    if (src && REMOTE.test(src)) {
      staged = mkdtempSync(join(tmpdir(), "hopper-import-"));
      fetchRemote(src, staged);
      local = staged;
    }
    if (local && !proxySrc) {
      if (!existsSync(local)) throw new ConfigError(`${local} not found`);
      const layout = findNetwork(local);
      if (layout) {
        proxySrc = layout.proxy;
        backendSrc = layout.backends;
        for (const m of layout.missing) console.log(pc.yellow(`  ! proxy server "${m}" has no matching folder next to the proxy; left out`));
      }
    }

    if (!proxySrc) {
      if (!local) throw new ConfigError("nothing to import");
      const s = importServer(name, serverFolder(local) ?? local, out);
      writeSingle(project, name, s, rel(out));
      printWarnings(project, [out]);
      done(project);
      return 0;
    }

    console.log(pc.bold(`importing a network into ${rel(out)}`));
    const proxyDir = join(out, "proxy");
    copyFrom(proxySrc, proxyDir, "proxy");
    const proxy = detectProxy(proxyDir);
    console.log(`  proxy      ${proxy.platform} ${proxy.version}  ${pc.dim(`(${proxy.how})`)}`);
    if (!backendSrc.length) throw new ConfigError("no backend servers found; pass them with --server name=folder");
    const backends: Imported[] = [];
    const renamed: string[] = [];
    for (const [n, from] of backendSrc) {
      const safe = n.toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/^[^a-z]+/, "s").slice(0, 31);
      if (safe !== n) renamed.push(`${n} -> ${safe}`);
      backends.push(importServer(safe, from, join(out, safe)));
    }
    if (renamed.length) console.log(pc.yellow(`  ! renamed servers to names Hopper accepts: ${renamed.join(", ")}`));
    const names = backends.map((b) => b.name);
    const order = proxy.order.map((n) => n.toLowerCase()).filter((n) => names.includes(n));
    const def = order[0] ?? names[0];
    const base = backends.find((b) => b.name === def)!;
    const versions = new Set(backends.map((b) => `${b.detected.platform} ${b.detected.version}`));
    if (versions.size > 1) {
      console.log(pc.yellow(`  ! the servers run different versions (${backends.map((b) => `${b.name}: ${b.detected.platform} ${b.detected.version}`).join(", ")}).`));
      console.log(pc.yellow(`    Hopper runs one version per network, so every server uses ${def}'s: ${base.detected.platform} ${base.detected.version}.`));
    }
    const server: Record<string, unknown> = serverBlock(base.detected, null);
    const yml = {
      name,
      server,
      network: {
        proxy: { platform: proxy.platform, version: proxy.version, from: rel(proxyDir) },
        servers: Object.fromEntries(backends.map((b) => [b.name, { from: rel(b.dir) }])),
        default: def,
      },
      failOnPluginErrors: "all",
      tests: "hopper/tests",
    };
    writeFileSync(join(project, "hopper.yml"), header(base.detected) + toYaml(yml));
    writeTests(project, "network.yml", networkTests(backends, def));
    printWarnings(project, [proxyDir, ...backends.map((b) => b.dir)]);
    done(project);
    return 0;
  } finally {
    if (staged) rmSync(staged, { recursive: true, force: true });
  }

  function copyFrom(from: string, to: string, kind: "server" | "proxy") {
    let dir = from;
    let tmp: string | null = null;
    if (REMOTE.test(from)) {
      tmp = mkdtempSync(join(tmpdir(), "hopper-import-"));
      fetchRemote(from, tmp);
      dir = tmp;
    }
    try {
      const t0 = Date.now();
      const st = copyServerFolder(dir, to, { kind, keepRootFiles: true });
      console.log(pc.dim(`  copied ${from} to ${rel(to)}: ${st.files} files, ${(st.bytes / 1048576).toFixed(0)} MB in ${((Date.now() - t0) / 1000).toFixed(1)}s`));
    } finally {
      if (tmp) rmSync(tmp, { recursive: true, force: true });
    }
  }

  function importServer(n: string, from: string, to: string): Imported {
    copyFrom(from, to, "server");
    const detected = detectServer(to);
    console.log(`  ${n.padEnd(10)} ${detected.platform} ${detected.version ?? "(version unknown)"}  ${pc.dim(`(${detected.how})`)}`);
    const plugins: string[] = [];
    const pdir = join(to, "plugins");
    if (existsSync(pdir)) {
      for (const f of readdirSync(pdir).filter((f) => f.endsWith(".jar")).sort()) {
        try {
          plugins.push(readPluginMeta(join(pdir, f)).name);
        } catch {
          // not a Bukkit plugin (a library or a Velocity plugin)
        }
      }
    }
    return { name: n, dir: to, detected, plugins: plugins.filter((p) => p !== "HopperHarness") };
  }
}

function fetchRemote(src: string, dest: string) {
  console.log(pc.dim(`  fetching ${src}`));
  const path = src.endsWith("/") ? src : `${src}/`;
  const rsync = spawnSync("rsync", ["-a", "--info=stats1", ...RSYNC_EXCLUDES.flatMap((e) => ["--exclude", e]), "-e", "ssh -o BatchMode=yes", path, `${dest}/`], { stdio: ["ignore", "inherit", "inherit"] });
  if (!rsync.error && rsync.status === 0) return;
  if (rsync.status === 24) {
    console.log(pc.yellow("  ! some files changed or vanished during the copy (the server is running); the copy may be a little behind"));
    return;
  }
  // 12 and 127: rsync is missing on the remote host.
  if (!rsync.error && rsync.status !== 12 && rsync.status !== 127) throw new ConfigError(`rsync from ${src} failed (exit ${rsync.status})`);
  console.log(pc.dim("  rsync not available, copying everything with scp"));
  const scp = spawnSync("scp", ["-r", "-o", "BatchMode=yes", `${src.replace(/\/+$/, "")}/.`, dest], { stdio: ["ignore", "inherit", "inherit"] });
  if (scp.error || scp.status !== 0) throw new ConfigError(`scp from ${src} failed${scp.error ? `: ${scp.error.message}` : ` (exit ${scp.status})`}`);
}

function serverFolder(dir: string): string | null {
  for (const d of [dir, join(dir, "data"), join(dir, "server")]) if (existsSync(join(d, "server.properties"))) return d;
  return null;
}

function findNetwork(parent: string): { proxy: string; backends: [string, string][]; missing: string[] } | null {
  if (isProxyFolder(parent) || serverFolder(parent) === parent) return null;
  const subs = readdirSync(parent).map((f) => join(parent, f)).filter((p) => statSync(p).isDirectory());
  const proxy = subs.find(isProxyFolder);
  if (!proxy) return null;
  const servers = detectProxy(proxy).servers;
  const candidates = subs.filter((s) => s !== proxy).map((s) => ({ dir: s, server: serverFolder(s) })).filter((c) => c.server) as { dir: string; server: string }[];
  const backends: [string, string][] = [];
  const missing: string[] = [];
  const used = new Set<string>();
  for (const s of servers) {
    const n = s.name.toLowerCase();
    const port = s.address.split(":").pop();
    const hit =
      candidates.find((c) => !used.has(c.dir) && basename(c.dir).toLowerCase() === n) ??
      candidates.find((c) => !used.has(c.dir) && basename(c.dir).toLowerCase().split(/[^a-z0-9]+/).includes(n)) ??
      candidates.find((c) => !used.has(c.dir) && readProperties(join(c.server, "server.properties"))["server-port"] === port && candidates.filter((x) => readProperties(join(x.server, "server.properties"))["server-port"] === port).length === 1);
    if (!hit) {
      missing.push(s.name);
      continue;
    }
    used.add(hit.dir);
    backends.push([s.name, hit.server]);
  }
  return { proxy, backends, missing };
}

function serverBlock(d: DetectedServer, from: string | null): Record<string, unknown> {
  return {
    platform: d.platform,
    version: d.version ?? "latest",
    memory: "2G",
    ...(from ? { from } : {}),
    ...(d.platform === "custom" ? { jar: "from" } : {}),
  };
}

function header(d: DetectedServer): string {
  const lines = [`# Written by hopper import. Detected ${d.platform} ${d.version ?? "(no version)"} from ${d.how}.`];
  if (d.platform === "custom") lines.push("# server.jar: from runs the jar in the imported folder. Set platform: paper and remove jar: to test on stock Paper.");
  else lines.push("# Change server.version (or list several) to test another version.");
  return lines.join("\n") + "\n";
}

function writeSingle(project: string, name: string, s: Imported, from: string) {
  const yml = { name, server: serverBlock(s.detected, from), failOnPluginErrors: "all", tests: "hopper/tests" };
  writeFileSync(join(project, "hopper.yml"), header(s.detected) + toYaml(yml));
  const level = readProperties(join(s.dir, "server.properties"))["level-name"] ?? "world";
  const spawn = readSpawn(join(s.dir, level));
  const tests: unknown[] = [
    {
      name: spawn ? "a player joins and lands near spawn" : "a player joins",
      players: ["alice"],
      steps: [{ "expect.player": { name: "alice", online: true, ...(spawn ? { near: { at: spawn, radius: 32 } } : {}) } }],
    },
    { name: "/version answers", steps: [{ "expect.console": { command: "version", contains: s.detected.version ?? "version" } }] },
  ];
  if (s.plugins.length) tests.push({ name: "the imported plugins are enabled", steps: s.plugins.map((p) => ({ "expect.console": { command: "plugins", contains: p } })) });
  writeTests(project, "imported.yml", tests);
  if (s.detected.platform === "custom" && !s.detected.version) console.log(pc.yellow("  ! set server.version in hopper.yml to the Minecraft version your jar runs"));
}

function networkTests(backends: Imported[], def: string): unknown[] {
  const others = backends.filter((b) => b.name !== def);
  const tests: unknown[] = [
    {
      name: `a player joins and lands on ${def}`,
      players: ["alice"],
      steps: [
        { "expect.server": { player: "alice", is: def } },
        ...others.flatMap((b) => [{ alice: `/server ${b.name}` }, { "expect.server": { player: "alice", is: b.name } }]),
      ],
    },
  ];
  const checks = backends.flatMap((b) => b.plugins.map((p) => ({ [`expect.console@${b.name}`]: { command: "plugins", contains: p } })));
  if (checks.length) tests.push({ name: "the imported plugins are enabled on every server", steps: checks });
  return tests;
}

function toYaml(v: unknown): string {
  const doc = new YAML.Document(v);
  YAML.visit(doc, {
    Scalar(_, n) {
      if (typeof n.value === "string" && /^\d+(\.\d+)+$/.test(n.value)) n.type = "QUOTE_DOUBLE";
    },
    Seq(_, n) {
      if (n.items.every((x) => YAML.isScalar(x))) n.flow = true;
    },
    Map(_, n, path) {
      if (path.filter((x) => YAML.isMap(x)).length < 2 || (n.items.length === 1 && YAML.isScalar(n.items[0].value) && YAML.isSeq(path[path.length - 1]))) return;
      if (n.items.length <= 3 && n.items.every((p) => YAML.isScalar(p.value) || (YAML.isSeq(p.value) && p.value.flow))) n.flow = true;
    },
  });
  return doc.toString({ lineWidth: 0, flowCollectionPadding: false });
}

function writeTests(project: string, file: string, tests: unknown[]) {
  const dir = join(project, "hopper", "tests");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), toYaml({ tests }));
}

function done(project: string) {
  console.log(`\n  wrote ${pc.bold("hopper.yml")} and ${pc.bold("hopper/tests/")}`);
  console.log(`  run ${pc.bold(`hopper test${project === resolve(".") ? "" : ` ${relative(process.cwd(), project)}`}`)}\n`);
}

interface Finding {
  file: string;
  what: string;
}

function textFiles(root: string, out: string[] = [], depth = 0): string[] {
  if (depth > 6 || !existsSync(root)) return out;
  for (const f of readdirSync(root)) {
    const p = join(root, f);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (existsSync(join(p, "level.dat")) || /^(region|entities|poi|data|DIM-?1|libraries|cache|lang)$/.test(f)) continue;
      textFiles(p, out, depth + 1);
    } else if (st.size < 1_000_000 && /\.(ya?ml|json|properties|toml|conf|hocon|cfg|ini|env)$|^\.env|secret|\.(key|pem)$/i.test(f)) out.push(p);
  }
  return out;
}

const SECRET_KEY = /^\s*["']?([\w.-]*(?:password|passwd|secret|token|api[-_]?key|apikey|license|webhook|private[-_]?key)[\w.-]*)["']?\s*[:=]\s*(.*)$/i;
const EMPTY = /^\s*(["']{2}|null|~|none|changeme|password|your[-_ ].*|<.*>|\{\{.*\}\}|\[\]|\{\})?\s*$/i;

function scan(project: string, roots: string[]) {
  const secrets: Finding[] = [];
  const dbs: (Finding & { kind: string; host: string })[] = [];
  const blockers: Finding[] = [];
  for (const root of roots) {
    const pdir = join(root, "plugins");
    if (existsSync(pdir)) {
      const seen = new Set<string>();
      for (const f of readdirSync(pdir)) {
        const hit = BLOCKERS.find(([re]) => re.test(f));
        const key = f.replace(/\.jar$/i, "").replace(/[-_ ]?\d.*$/, "").toLowerCase();
        if (hit && !seen.has(key)) {
          seen.add(key);
          blockers.push({ file: relative(project, join(pdir, f)), what: hit[1] });
        }
      }
    }
    for (const file of textFiles(root)) {
      const relf = relative(project, file);
      const name = basename(file);
      if (/^\.env|secret|\.(key|pem)$/i.test(name) && !/\.(ya?ml|json|toml|properties)$/i.test(name)) secrets.push({ file: relf, what: "whole file" });
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      const keys = new Set<string>();
      for (const line of text.split(/\r?\n/)) {
        const m = SECRET_KEY.exec(line);
        if (m && !/(file|path)$/i.test(m[1]) && !EMPTY.test(m[2].replace(/\s+#.*$/, "")) && !/^\s*[{[]?\s*$/.test(m[2])) keys.add(m[1]);
        for (const u of line.matchAll(/jdbc:(mysql|mariadb|postgresql)(?::\/\/|:\/\/)([^/:?\s"']+)/gi)) dbs.push({ file: relf, what: "jdbc url", kind: u[1].toLowerCase().startsWith("postgres") ? "postgres" : "mysql", host: u[2] });
        for (const u of line.matchAll(/\b(mongodb(?:\+srv)?|rediss?):\/\/(?:[^@\s/"']*@)?([^/:?\s"']+)/gi)) dbs.push({ file: relf, what: `${u[1]} url`, kind: u[1].startsWith("mongo") ? "mongo" : "redis", host: u[2] });
      }
      if (keys.size) secrets.push({ file: relf, what: [...keys].join(", ") });
      const hint = /(storage-method|type|driver|dialect)\s*[:=]\s*["']?(mysql|mariadb|postgres\w*|mongodb|redis)/i.exec(text)?.[2].toLowerCase();
      if (/\.ya?ml$/i.test(name)) {
        let doc: unknown;
        try {
          doc = YAML.parse(text);
        } catch {
          continue;
        }
        walkYaml(doc, [], (path, key, value, parent) => {
          const ctx = path.join(".");
          if (!/^(host|hostname|address|ip|server)$/i.test(key) || typeof value !== "string" || !value || value.includes("{{") || parent.enabled === false) return;
          const type = String(parent.type ?? parent["storage-method"] ?? parent.driver ?? "");
          if (type && (!/(mysql|maria|postgres|mongo|redis|sql)/i.test(type) || /sqlite|h2/i.test(type))) return;
          const kind = /postgres/i.test(ctx) ? "postgres" : /redis/i.test(ctx) ? "redis" : /mongo/i.test(ctx) ? "mongo" : /(mysql|mariadb|sql|database|storage|data-?source|^db|\.db)/i.test(ctx) ? "mysql" : hint && /^(data|connection|credentials|pool)$/i.test(path[path.length - 1] ?? "") ? (hint.startsWith("postgres") ? "postgres" : hint.startsWith("mongo") ? "mongo" : hint === "redis" ? "redis" : "mysql") : null;
          if (!kind) return;
          dbs.push({ file: relf, what: [...path, key].join("."), kind, host: value });
        });
      }
    }
  }
  return { secrets, dbs, blockers };
}

function walkYaml(v: unknown, path: string[], visit: (path: string[], key: string, value: unknown, parent: Record<string, unknown>) => void) {
  if (!v || typeof v !== "object" || Array.isArray(v) || path.length > 8) return;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    visit(path, k, x, v as Record<string, unknown>);
    walkYaml(x, [...path, k], visit);
  }
}

function printWarnings(project: string, roots: string[]) {
  const { secrets, dbs, blockers } = scan(project, roots);
  if (secrets.length) {
    console.log(pc.yellow(`\n  ! ${secrets.length} file${secrets.length > 1 ? "s look like they hold" : " looks like it holds"} passwords, tokens or keys. Values are not shown.`));
    for (const s of secrets.slice(0, 25)) console.log(`    ${s.file}  ${pc.dim(s.what)}`);
    if (secrets.length > 25) console.log(pc.dim(`    and ${secrets.length - 25} more`));
    console.log(pc.dim("    Replace them with test values before you commit the folder, or add the folder to .gitignore."));
  }
  if (dbs.length) {
    const kinds = [...new Set(dbs.map((d) => d.kind))];
    console.log(pc.yellow(`\n  ! ${dbs.length} database setting${dbs.length > 1 ? "s point" : " points"} at a server that will not exist during tests:`));
    for (const d of dbs.slice(0, 20)) console.log(`    ${d.file}  ${d.what} = ${d.host}`);
    console.log(pc.dim("    Start a database next to the test server and point these settings at it, e.g.:"));
    const snippet = YAML.stringify({ services: Object.fromEntries(kinds.map((k) => [k, SERVICE_FOR[k]])) }).trimEnd();
    for (const line of snippet.split("\n")) console.log(pc.dim(`      ${line}`));
    console.log(pc.dim(`    and write "{{services.${kinds.length > 1 ? "<name>" : kinds[0]}.host}}" and "{{services.${kinds.length > 1 ? "<name>" : kinds[0]}.port}}" into those settings.`));
  }
  if (blockers.length) {
    console.log(pc.yellow(`\n  ! ${blockers.length} plugin${blockers.length > 1 ? "s" : ""} may stop test bots:`));
    for (const b of blockers) console.log(`    ${b.file}  ${pc.dim(b.what)}`);
    console.log(pc.dim('    Leave them out with server.exclude: ["plugins/<Name>*"], or turn their checks off in the copied config.'));
  }
}
