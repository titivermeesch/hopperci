import { spawnSync } from "node:child_process";
import { accessSync, constants, mkdirSync, statfsSync } from "node:fs";
import pc from "picocolors";
import { DEFAULT_CACHE, findJava } from "@hopperci/core";
import { hasCameraLogin } from "@hopperci/core/camera";
import { telemetryStatus } from "./telemetry.js";

type Level = "ok" | "warn" | "fail";
interface Check {
  group: string;
  name: string;
  level: Level;
  detail: string;
  fix?: string;
}

const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: "utf8", timeout: 10_000 });
const has = (cmd: string) => run("sh", ["-c", `command -v ${cmd}`]).status === 0;
const firstLine = (s: string | null | undefined) => (s ?? "").trim().split("\n")[0];

function linuxLib(pattern: RegExp): boolean {
  const r = run("ldconfig", ["-p"]);
  if (r.status === 0) return pattern.test(r.stdout);
  return ["/usr/lib", "/usr/lib64", "/usr/lib/x86_64-linux-gnu", "/usr/lib/aarch64-linux-gnu"].some((d) => {
    const l = run("sh", ["-c", `ls ${d} 2>/dev/null`]);
    return pattern.test(l.stdout ?? "");
  });
}

export async function cmdDoctor(): Promise<number> {
  const checks: Check[] = [];
  const add = (c: Check) => checks.push(c);

  const major = Number(process.versions.node.split(".")[0]);
  add(major >= 22
    ? { group: "Core", name: "Node.js", level: "ok", detail: process.versions.node }
    : { group: "Core", name: "Node.js", level: "fail", detail: `${process.versions.node}, Hopper needs 22 or newer`, fix: "install Node.js 22 or newer" });

  const anyJdk = [8, 17, 21, 25].some((v) => findJava(v, true));
  const noDocker: Level = anyJdk ? "warn" : "fail";
  const noDockerNote = anyJdk ? "; servers that need a JDK you don't have, --docker and --sandbox won't run" : "";
  if (!has("docker")) {
    add({ group: "Core", name: "Docker", level: noDocker, detail: `not installed${noDockerNote}`, fix: "install Docker: https://docs.docker.com/engine/install/" });
  } else {
    const info = run("docker", ["info", "--format", "{{.ServerVersion}}"]);
    add(info.status === 0
      ? { group: "Core", name: "Docker", level: "ok", detail: `server ${firstLine(info.stdout)}` }
      : { group: "Core", name: "Docker", level: noDocker, detail: `installed, but the daemon is not reachable: ${firstLine(info.stderr)}${noDockerNote}`, fix: "start Docker, and on Linux add your user to the docker group" });
    const runtimes = run("docker", ["info", "--format", "{{json .Runtimes}}"]);
    if (runtimes.status === 0 && /runsc/.test(runtimes.stdout)) add({ group: "Core", name: "gVisor", level: "ok", detail: "runsc runtime available for the sandbox" });
  }

  try {
    mkdirSync(DEFAULT_CACHE, { recursive: true });
    accessSync(DEFAULT_CACHE, constants.W_OK);
    const fs = statfsSync(DEFAULT_CACHE);
    const freeGb = (fs.bavail * fs.bsize) / 1024 ** 3;
    add(freeGb >= 5
      ? { group: "Core", name: "Cache", level: "ok", detail: `${DEFAULT_CACHE} (${freeGb.toFixed(0)} GB free)` }
      : { group: "Core", name: "Cache", level: "warn", detail: `${DEFAULT_CACHE} has ${freeGb.toFixed(1)} GB free; a matrix run needs a few GB`, fix: "free disk space or set HOPPER_CACHE" });
  } catch (e) {
    add({ group: "Core", name: "Cache", level: "fail", detail: `${DEFAULT_CACHE} is not writable`, fix: "set HOPPER_CACHE to a writable folder" });
  }

  const ranges: [number, string][] = [[8, "1.8 - 1.16"], [17, "1.17 - 1.20.4"], [21, "1.20.5 - 1.21"], [25, "26.x"]];
  for (const [v, mc] of ranges) {
    const bin = findJava(v, true);
    add(bin
      ? { group: "Java", name: `JDK ${v}`, level: "ok", detail: `${bin} (Minecraft ${mc})` }
      : { group: "Java", name: `JDK ${v}`, level: "warn", detail: `not found; Minecraft ${mc} servers run in the eclipse-temurin:${v}-jre container instead`, fix: `optional: install JDK ${v} or set HOPPER_JAVA_${v} for faster local boots` });
  }
  add(has("git")
    ? { group: "Java", name: "git", level: "ok", detail: "for building Spigot with BuildTools" }
    : { group: "Java", name: "git", level: "warn", detail: "not found; Spigot builds run in a JDK container instead" });

  const linux = process.platform === "linux";
  const camFallback = "screenshots use the built-in renderer and video is off";
  if (!linux) {
    add({ group: "Camera", name: "Platform", level: "warn", detail: `${process.platform}: the in-game camera needs Linux (Xvfb); ${camFallback}` });
  } else {
    add(has("Xvfb")
      ? { group: "Camera", name: "Xvfb", level: "ok", detail: "virtual display" }
      : { group: "Camera", name: "Xvfb", level: "warn", detail: `not found; ${camFallback}`, fix: "apt install xvfb  /  pacman -S xorg-server-xvfb  /  dnf install xorg-x11-server-Xvfb" });
    const mesa = linuxLib(/libGLX_mesa\.so|swrast_dri\.so|libgallium|libGL\.so\.1/);
    add(mesa
      ? { group: "Camera", name: "Mesa (software OpenGL)", level: "ok", detail: "found" }
      : { group: "Camera", name: "Mesa (software OpenGL)", level: "warn", detail: `not found; ${camFallback}`, fix: "apt install libgl1 libgl1-mesa-dri  /  pacman -S mesa  /  dnf install mesa-dri-drivers" });
    add(has("ffmpeg")
      ? { group: "Camera", name: "ffmpeg", level: "ok", detail: firstLine(run("ffmpeg", ["-version"]).stdout).replace(/ Copyright.*/, "") }
      : { group: "Camera", name: "ffmpeg", level: "warn", detail: `not found; ${camFallback}`, fix: "apt install ffmpeg  /  pacman -S ffmpeg  /  dnf install ffmpeg" });
  }
  add(hasCameraLogin()
    ? { group: "Camera", name: "Minecraft account", level: "ok", detail: "logged in (hopper camera status for details)" }
    : { group: "Camera", name: "Minecraft account", level: "warn", detail: `not logged in; ${camFallback}`, fix: "hopper camera login (a Microsoft account that owns Minecraft)" });

  add(process.env.ANTHROPIC_API_KEY
    ? { group: "Agent", name: "ANTHROPIC_API_KEY", level: "ok", detail: "set" }
    : { group: "Agent", name: "ANTHROPIC_API_KEY", level: "warn", detail: "not set; hopper generate and hopper triage will not run, everything else works", fix: "export ANTHROPIC_API_KEY=..." });

  try {
    const res = await fetch("https://fill.papermc.io/v3/projects/paper", { signal: AbortSignal.timeout(5000) });
    add(res.ok
      ? { group: "Network", name: "Download sites", level: "ok", detail: "fill.papermc.io reachable" }
      : { group: "Network", name: "Download sites", level: "warn", detail: `fill.papermc.io answered HTTP ${res.status}` });
  } catch {
    add({ group: "Network", name: "Download sites", level: "warn", detail: "fill.papermc.io unreachable; only runs fully in the cache will work" });
  }
  try {
    const res = await fetch("https://client.discovery.minecraft-services.net/api/v1.0/discovery/MinecraftPE/builds/1.0.0.0", { signal: AbortSignal.timeout(5000) });
    add(res.ok
      ? { group: "Network", name: "Bedrock players", level: "ok", detail: "Mojang's login service reachable (Geyser needs it for bedrock: true)" }
      : { group: "Network", name: "Bedrock players", level: "warn", detail: `Mojang's login service answered HTTP ${res.status}; Bedrock bots may not join` });
  } catch {
    add({ group: "Network", name: "Bedrock players", level: "warn", detail: "client.discovery.minecraft-services.net unreachable; Bedrock bots can't join (only matters for bedrock: true)" });
  }

  add({ group: "Privacy", name: "Crash reports, usage", level: "ok", detail: telemetryStatus() });

  const mark = (l: Level) => (l === "ok" ? pc.green("■") : l === "warn" ? pc.yellow("■") : pc.red("■"));
  console.log(`${pc.bold("hopper doctor")}\n`);
  let group = "";
  for (const c of checks) {
    if (c.group !== group) {
      group = c.group;
      console.log(`  ${pc.bold(group)}`);
    }
    console.log(`    ${mark(c.level)} ${c.name.padEnd(24)} ${c.level === "ok" ? pc.dim(c.detail) : c.detail}`);
    if (c.fix && c.level !== "ok") console.log(pc.dim(`      ${" ".repeat(24)} fix: ${c.fix}`));
  }
  const fails = checks.filter((c) => c.level === "fail").length;
  const warns = checks.filter((c) => c.level === "warn").length;
  console.log(`\n  ${fails ? pc.red(`${fails} problem${fails > 1 ? "s" : ""} block runs`) : pc.green("ready to run tests")}${warns ? pc.dim(` · ${warns} optional item${warns > 1 ? "s" : ""} missing`) : ""}\n`);
  return fails ? 1 : 0;
}
