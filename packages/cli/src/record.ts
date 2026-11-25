import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import pc from "picocolors";
import YAML from "yaml";
import {
  DEFAULT_CACHE,
  TestContext,
  bootCell,
  loadProject,
  loadTestFile,
  prepareRun,
  uniqueNamesFor,
  type BootedCell,
  type PreparedCell,
  type PreparedRun,
} from "@hopperci/core";

type RecEvent = {
  type: string;
  player: string;
  at: number;
  pos: [number, number, number];
  text?: string;
  slot?: number;
  button?: string;
  title?: string;
  item?: string | null;
  top?: boolean;
  x?: number;
  y?: number;
  z?: number;
  block?: string;
  interactable?: boolean;
  target?: string;
  targetIsPlayer?: boolean;
  kind?: string;
  items?: Record<string, number> | { slot: number; type: string; amount: number; name?: string | null }[];
};

/** Placeholder for `/hopper expect chat`; the replay fills in the message. */
export const CHAT_MARK = "\u0000last chat message";
const FILLER = /(stained_)?glass_pane$|^air$/;

type Step = Record<string, unknown>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const JOIN_LEAVE = /(joined|left) the game$/;

export function eventsToSteps(events: RecEvent[], names: Map<string, string>): Step[] {
  const steps: Step[] = [];
  const lastPos = new Map<string, [number, number, number]>();
  const lastHold = new Map<string, string | number>();
  const closedAt = new Map<string, number>();
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    const who = names.get(e.player);
    if (!who) continue;
    const moveIfNeeded = () => {
      const prev = lastPos.get(e.player);
      const [x, y, z] = e.pos;
      if (prev && Math.hypot(prev[0] - x, prev[1] - y, prev[2] - z) > 2.5) steps.push({ [`${who}.goto`]: [Math.floor(x), Math.floor(y), Math.floor(z)] });
      lastPos.set(e.player, [x, y, z]);
    };
    const replaceNames = (s: string) => {
      let out = s;
      for (const [real, logical] of names) out = out.replace(new RegExp(`\\b${real.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g"), logical);
      return out;
    };
    switch (e.type) {
      case "join":
        if (lastPos.has(e.player)) steps.push({ [`${who}.join`]: null });
        lastPos.set(e.player, e.pos);
        break;
      case "quit":
        steps.push({ [`${who}.leave`]: null });
        break;
      case "command":
        moveIfNeeded();
        steps.push({ [who]: replaceNames(e.text ?? "") });
        break;
      case "chat":
        steps.push({ [who]: replaceNames(e.text ?? "") });
        break;
      case "click":
        steps.push({ [`${who}.click`]: e.button && e.button !== "left" ? { slot: e.slot, button: e.button } : { slot: e.slot } });
        break;
      case "close": {
        closedAt.set(e.player, steps.length);
        const prev = steps[steps.length - 1];
        if (prev && Object.keys(prev)[0] === `${who}.click`) {
          const next = events.slice(i + 1).find((x) => x.player === e.player);
          if (!next || next.type !== "open") steps.push({ [`${who}.closeWindow`]: null });
        } else steps.push({ [`${who}.closeWindow`]: null });
        break;
      }
      case "hold": {
        const v = e.item ?? e.slot ?? 0;
        if (lastHold.get(e.player) === v) break;
        lastHold.set(e.player, v);
        const next = events.slice(i + 1).find((x) => x.player === e.player && x.type !== "useOn");
        if (next && next.type === "hold") break;
        if (next && next.type === "place" && next.item) break;
        steps.push({ [`${who}.hold`]: v });
        break;
      }
      case "place":
        moveIfNeeded();
        steps.push({ [`${who}.place`]: { at: [e.x, e.y, e.z], ...(e.item ? { item: e.item } : {}) } });
        break;
      case "break":
        moveIfNeeded();
        steps.push({ [`${who}.dig`]: [e.x, e.y, e.z] });
        break;
      case "useOn": {
        const placed = events.slice(i + 1, i + 4).some((x) => x.player === e.player && x.type === "place" && x.at - e.at < 300);
        if (placed || e.interactable === false) break;
        moveIfNeeded();
        steps.push({ [`${who}.useOn`]: [e.x, e.y, e.z] });
        break;
      }
      case "use":
        steps.push({ [`${who}.use`]: null });
        break;
      case "drop":
        steps.push({ [`${who}.drop`]: e.item ?? undefined });
        break;
      case "expect":
        switch (e.kind) {
          case "block":
            steps.push({ "expect.block": { at: [e.x, e.y, e.z], is: e.block } });
            break;
          case "here":
            steps.push({ "expect.player": { name: who, near: { at: e.pos.map((v) => Math.round(v)), radius: 3 } } });
            break;
          case "chat":
            steps.push({ "expect.chat": { player: who, contains: CHAT_MARK } });
            break;
          case "inventory":
            for (const [type, count] of Object.entries((e.items ?? {}) as Record<string, number>)) steps.push({ "expect.inventory": { player: who, has: type, count } });
            break;
          case "gui": {
            // Checks go where the menu was still open: just before the player closed it.
            const at = closedAt.get(e.player) ?? steps.length;
            const items = ((e.items ?? []) as { slot: number; type: string; name?: string | null }[]).filter((it) => !FILLER.test(it.type));
            const checks: Step[] = [{ "expect.window": { player: who, title: e.title } }];
            for (const it of items.slice(0, 18)) checks.push({ "expect.window": { player: who, slot: it.slot, item: it.name ? replaceNames(it.name) : it.type } });
            steps.splice(at, 0, ...checks);
            break;
          }
        }
        break;
      case "attack":
        moveIfNeeded();
        steps.push({ [`${who}.attack`]: e.targetIsPlayer ? (names.get(e.target ?? "") ?? e.target) : e.target });
        break;
    }
  }
  return steps;
}

const flow = (v: unknown) => {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const entries = Object.entries(v as Record<string, unknown>);
    if (entries.length === 1 && (entries[0][1] === null || entries[0][1] === undefined)) return entries[0][0];
  }
  return YAML.stringify(v, { collectionStyle: "flow", lineWidth: 0 }).trim();
};

/** Same spawn as a normal run: Hopper's flat world puts players at 0, 4, 0. */
export async function pinSpawn(booted: BootedCell, prepared: PreparedRun) {
  if (prepared.world !== "flat") return;
  for (const b of booted.backends) {
    await b.client.call("console", { command: "setworldspawn 0 4 0" }).catch(() => {});
    await b.client.call("console", { command: "gamerule spawnRadius 0" }).catch(() => {});
  }
}

export async function cmdRecord(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      dir: { type: "string" },
      config: { type: "string", short: "c" },
      version: { type: "string" },
      player: { type: "string" },
      op: { type: "boolean" },
      "no-build": { type: "boolean" },
      "no-replay": { type: "boolean" },
      force: { type: "boolean" },
    },
  });
  const dir = join(process.cwd(), values.dir ?? ".");
  const name = (positionals[0] ?? `recorded-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "")}`).replace(/\.ya?ml$/, "");
  if (!/^[\w.-]+$/.test(name)) {
    console.error(pc.red("the test name may only contain letters, digits, ., - and _"));
    return 2;
  }
  let project = loadProject(dir, { configFile: values.config, versions: values.version ? [values.version] : undefined });
  const target = join(project.testsDir, `${name}.yml`);
  if (existsSync(target) && !values.force) {
    console.error(pc.red(`${relative(process.cwd(), target)} exists; pick another name or pass --force`));
    return 2;
  }
  if (project.build && !values["no-build"]) {
    console.log(pc.dim(`$ ${project.build}`));
    if (spawnSync(project.build, { cwd: dir, shell: true, stdio: ["ignore", "ignore", "inherit"] }).status !== 0) {
      console.error(pc.red("build failed"));
      return 2;
    }
    project = loadProject(dir, { configFile: values.config, versions: values.version ? [values.version] : undefined });
  }
  const scoped = { ...project, platforms: [project.platforms[0]], versions: [project.versions[0]], testsDir: join(dir, ".hopper", "record-empty") };
  mkdirSync(scoped.testsDir, { recursive: true });
  const runDir = join(dir, ".hopper", "record", Date.now().toString(36));
  console.log(`${pc.bold("hopper record")}  ${pc.dim(name)}`);
  const { prepared } = await prepareRun(scoped, { runDir, readOnlyLock: true, onProgress: (m) => process.stdout.isTTY && process.stdout.write(`\x1b[2K\r${pc.dim("  " + m.slice(0, 70))}`) });
  if (process.stdout.isTTY) process.stdout.write("\x1b[2K\r");
  const cell = prepared.cells[0];
  const pristine = join(runDir, ".pristine");
  const dirs = cell.network ? [...cell.network.servers.map((s) => s.serverDir), cell.network.proxy.dir] : [cell.serverDir];
  for (const d of dirs) cpSync(join(runDir, d), join(pristine, d), { recursive: true });

  const boot = async () => {
    const b = await bootCell(runDir, prepared, cell, { mode: "local", patchCacheDir: join(DEFAULT_CACHE, "patched") });
    await pinSpawn(b, prepared);
    return b;
  };
  let booted: BootedCell = await boot();
  const logical = values.player ?? "alice";
  if (["player", "name", "at", "is", "item", "slot", "title", "type", "text", "steps", "players"].includes(logical) || !/^[A-Za-z][A-Za-z0-9_]{2,10}$/.test(logical)) {
    console.error(pc.red(`--player "${logical}" can't be used: pick a name like alice (3-11 letters or digits) that isn't a step field`));
    return 2;
  }
  const names = new Map<string, string>();
  const events: RecEvent[] = [];
  let stopped = false;
  const onSigint = () => {
    stopped = true;
  };
  process.on("SIGINT", onSigint);

  for (const b of booted.backends) await b.client.call("record", { action: "start" });
  console.log(`\n  Join ${pc.bold(`${booted.connect.host}:${booted.connect.port}`)} with Minecraft ${pc.bold(cell.version)} (offline mode, any name).`);
  console.log(`  Play the scenario. ${pc.bold("/hopper expect block|inventory|here|chat|gui")} adds a check, ${pc.bold("/hopper stop")} or Ctrl+C here ends it.\n`);

  while (!stopped) {
    await sleep(300);
    for (const b of booted.backends) {
      const r = await b.client.call<{ events: RecEvent[] }>("record", { action: "poll" }).catch(() => ({ events: [] as RecEvent[] }));
      for (const e of r.events) {
        if (e.type === "stop") {
          stopped = true;
          continue;
        }
        if (!names.has(e.player)) {
          const n = names.size === 0 ? logical : `${logical}${names.size + 1}`;
          names.set(e.player, n);
          console.log(pc.dim(`  ${e.player} plays as "${n}"`));
          if (values.op) await b.client.call("setOp", { player: e.player, value: true }).catch(() => {});
        }
        events.push(e);
        const detail = e.type === "expect" ? `${e.kind}${e.kind === "block" ? `: ${e.block} at ${e.x} ${e.y} ${e.z}` : e.kind === "gui" ? `: "${e.title}"` : ""}` : e.text ?? (e.slot !== undefined ? `slot ${e.slot}${e.title ? ` in "${e.title}"` : ""}` : e.block ? `${e.block} at ${e.x} ${e.y} ${e.z}` : e.target ?? e.item ?? e.title ?? "");
        console.log(`  ${pc.green("+")} ${names.get(e.player)} ${e.type} ${pc.dim(String(detail))}`);
      }
    }
  }
  process.off("SIGINT", onSigint);
  for (const b of booted.backends) await b.client.call("record", { action: "stop" }).catch(() => {});
  await booted.stop().catch(() => {});

  events.sort((a, b) => a.at - b.at);
  const steps = eventsToSteps(events, names);
  if (!steps.length) {
    console.log(pc.yellow("\n  nothing recorded, no test written"));
    rmSync(runDir, { recursive: true, force: true });
    return 1;
  }
  const players = [...names.values()];
  let body = steps.map((s) => ({ step: s, suggestions: [] as Step[] }));
  let finalChecks: Step[] = [];

  if (!values["no-replay"]) {
    console.log(pc.dim("\n  replaying on a fresh server to suggest expectations"));
    for (const d of dirs) {
      rmSync(join(runDir, d), { recursive: true, force: true });
      cpSync(join(pristine, d), join(runDir, d), { recursive: true });
    }
    booted = await boot();
    try {
      const r = await replay(booted, prepared, cell, players, values.op ? players : [], body.map((b) => b.step));
      body = body.map((b, i) => ({ ...b, suggestions: r.after[i] ?? [] }));
      const moved = new Map<number, Step[]>();
      for (const [i, res] of r.resolved) if (res) moved.set(res.after, [...(moved.get(res.after) ?? []), res.step]);
      body = body.flatMap((b, i) => {
        if (r.resolved.get(i)) return [];
        const extra = (moved.get(i) ?? []).map((step) => ({ step, suggestions: [] as Step[] }));
        return [{ ...b, suggestions: b.suggestions.filter((s) => !extra.some((x) => JSON.stringify(x.step) === JSON.stringify(s))) }, ...extra];
      });
      finalChecks = r.final;
      if (r.failed) console.log(pc.yellow(`  replay stopped at step ${r.failed.index + 1}: ${r.failed.error}`));
    } finally {
      await booted.stop().catch(() => {});
    }
  }

  const lines: string[] = [
    "# Recorded with hopper record. Lines after a '# seen during the replay' comment are suggested",
    "# expectations: keep the ones that matter, delete the rest.",
    `name: ${flow(name.replace(/[-_]/g, " "))}`,
    `players: ${flow(players)}`,
  ];
  if (values.op) lines.push(`op: ${flow(players)}`);
  lines.push("steps:");
  for (const b of body) {
    const mark = (b.step["expect.chat"] as any)?.contains === CHAT_MARK;
    if (mark) {
      lines.push(`  # /hopper expect chat: no message to check here${values["no-replay"] ? " (the replay was skipped)" : ""}; add an expect.chat step by hand`);
      continue;
    }
    lines.push(`  - ${flow(b.step)}`);
    if (b.suggestions.length) {
      lines.push("  # seen during the replay");
      for (const s of b.suggestions) lines.push(`  - ${flow(s)}`);
    }
  }
  if (finalChecks.length) {
    lines.push("  # inventories at the end of the replay");
    for (const s of finalChecks) lines.push(`  - ${flow(s)}`);
  }
  mkdirSync(project.testsDir, { recursive: true });
  writeFileSync(target, lines.join("\n") + "\n");
  console.log(`\n  wrote ${pc.bold(relative(process.cwd(), target))} (${steps.length} steps)`);
  console.log(pc.dim(`  run it: hopper test --filter "${name}"`));
  rmSync(runDir, { recursive: true, force: true });
  rmSync(scoped.testsDir, { recursive: true, force: true });
  return 0;
}

async function replay(booted: BootedCell, prepared: PreparedRun, cell: PreparedCell, players: string[], ops: string[], steps: Step[]) {
  const ctx = new TestContext(booted.client, booted.connect.host, booted.connect.port, cell.botVersion, 4000);
  for (const b of booted.backends) {
    ctx.servers.set(b.name, b.client);
    b.client.on("log", (l) => ctx.onLog(l));
  }
  ctx.defaultServer = booted.defaultName;
  const real = uniqueNamesFor(players);
  const back = new Map(Object.entries(real).map(([k, v]) => [v, k]));
  const unname = (s: string) => {
    let out = s;
    for (const [r, l] of back) out = out.split(r).join(l);
    return out;
  };
  for (const p of players) await ctx.addPlayer(real[p]);
  for (const p of ops) await booted.client.call("setOp", { player: real[p], value: true });
  const tmp = join(process.cwd(), ".hopper", "record-steps");
  mkdirSync(tmp, { recursive: true });
  const after: Step[][] = [];
  // A chat check from /hopper expect chat moves to just after the action that caused the message,
  // because expect.chat only looks at messages since the last action.
  const resolved = new Map<number, { step: Step; after: number } | null>();
  const actionStarts: { index: number; t0: number }[] = [];
  let failed: { index: number; error: string } | null = null;
  for (let i = 0; i < steps.length; i++) {
    const chatMark = (steps[i]["expect.chat"] as any)?.contains === CHAT_MARK ? String((steps[i]["expect.chat"] as any).player) : null;
    if (chatMark) {
      const bot = ctx.players.get(real[chatMark]);
      const lines = (bot?.chatSince(0) ?? []).filter((c) => c.position !== "actionbar" && !JOIN_LEAVE.test(c.text) && c.text.trim());
      const last = lines[lines.length - 1];
      const source = last ? [...actionStarts].reverse().find((a) => a.t0 <= last.at) : undefined;
      resolved.set(i, last && source ? { step: { "expect.chat": { player: chatMark, contains: unname(last.text.trim()) } }, after: source.index } : null);
      after.push([]);
      continue;
    }
    const isCheck = Object.keys(steps[i])[0].startsWith("expect.");
    writeFileSync(join(tmp, "step.yml"), YAML.stringify({ name: "replay", players, steps: [steps[i]] }));
    const def = loadTestFile(tmp, "step.yml")[0].rename!(real);
    const t0 = Date.now();
    try {
      await def.run(ctx);
    } catch (e) {
      failed = { index: i, error: (e as Error).message };
      break;
    }
    if (isCheck) {
      after.push([]);
      continue;
    }
    actionStarts.push({ index: i, t0 });
    await sleep(900);
    const seen: Step[] = [];
    for (const p of players) {
      const bot = ctx.players.get(real[p]);
      if (!bot) continue;
      const lines = bot.chatSince(t0).filter((c) => c.position !== "actionbar" && !JOIN_LEAVE.test(c.text) && c.text.trim());
      for (const c of [...new Set(lines.map((l) => unname(l.text.trim())))].slice(0, 2)) seen.push({ "expect.chat": { player: p, contains: c } });
      for (const t of bot.titles.filter((x) => x.at >= t0 && x.text.trim()).slice(0, 1)) seen.push({ "expect.title": { player: p, contains: unname(t.text.trim()) } });
      const opened = bot.windowHistory.filter((w) => w.at >= t0 && w.snapshot).pop();
      if (opened?.snapshot?.title) seen.push({ "expect.window": { player: p, title: unname(opened.snapshot.title) } });
    }
    const [key, val] = Object.entries(steps[i])[0];
    const at = (key.endsWith(".place") ? (val as any)?.at : key.endsWith(".dig") ? val : null) as number[] | null;
    if (Array.isArray(at)) {
      const b = await booted.client.call<{ type: string }>("block", { location: { x: at[0], y: at[1], z: at[2] } }).catch(() => null);
      if (b) seen.push({ "expect.block": { at, is: b.type } });
    }
    after.push(seen);
  }
  const final: Step[] = [];
  if (!failed) {
    for (const p of players) {
      const state = await booted.client.call<any>("player", { name: real[p] }).catch(() => null);
      const counts = new Map<string, number>();
      for (const it of [...(state?.inventory ?? []), ...(state?.armor ?? [])]) counts.set(it.type, (counts.get(it.type) ?? 0) + it.amount);
      for (const [type, count] of [...counts].slice(0, 5)) final.push({ "expect.inventory": { player: p, has: type, count } });
    }
  }
  await booted.client.call("reset", { players: Object.values(real) }).catch(() => {});
  for (const p of ctx.players.values()) await p.leave().catch(() => {});
  rmSync(tmp, { recursive: true, force: true });
  return { after, final, failed, resolved };
}
