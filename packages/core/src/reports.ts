import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import type { CellResult, PerfSample, PerfSummary, RunResult, SoakResult, StepResult, TestResult, TimelineEntry } from "./results.js";

const esc = (s: unknown) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
const secs = (ms: number) => (ms / 1000).toFixed(3);

function tail(runDir: string, rel: string | undefined, lines: number): string {
  if (!rel) return "";
  try {
    return readFileSync(join(runDir, rel), "utf8").split(/\r?\n/).slice(-lines).join("\n");
  } catch {
    return "";
  }
}

function stepText(steps: StepResult[]): string {
  return steps
    .map((s) => `[${s.status}] ${s.label}${s.error ? `\n    ${s.error}` : ""}${s.actual !== undefined ? `\n    actual: ${JSON.stringify(s.actual).slice(0, 500)}` : ""}`)
    .join("\n");
}

function timelineText(t: TimelineEntry[]): string {
  return t
    .map((e) => {
      switch (e.kind) {
        case "chat":
          return `${e.player} ${e.position}: ${e.text}`;
        case "title":
          return `${e.player} ${e.type}: ${e.text}`;
        case "window":
          return e.action === "open" ? `${e.player} opened "${e.title}"` : `${e.player} closed window`;
        case "action":
          return `${e.player ?? "hopper"}: ${e.text}`;
        case "event":
          return `event ${e.name} ${JSON.stringify(e.fields)}`;
        case "log":
          return `log ${e.level} ${e.message}`;
        case "console":
          return `console> ${e.command}: ${e.output.join(" | ")}`;
        case "kick":
          return `${e.player} kicked: ${e.reason}`;
        default:
          return "";
      }
    })
    .filter(Boolean)
    .join("\n");
}

/** JUnit XML: one testsuite per server cell, one testcase per test. Flaky tests count as passed and carry properties. */
export function renderJunit(result: RunResult, runDir: string): string {
  const out: string[] = ['<?xml version="1.0" encoding="UTF-8"?>'];
  const total = result.cells.reduce((n, c) => n + c.tests.length + (c.error ? 1 : 0), 0);
  const failures = result.cells.reduce((n, c) => n + c.tests.filter((t) => t.status === "failed").length, 0);
  const errors = result.cells.reduce((n, c) => n + c.tests.filter((t) => t.status === "errored").length + (c.error ? 1 : 0), 0);
  const skipped = result.cells.reduce((n, c) => n + c.tests.filter((t) => t.status === "skipped").length, 0);
  out.push(`<testsuites name="${esc(`hopper ${result.project}`)}" tests="${total}" failures="${failures}" errors="${errors}" skipped="${skipped}" time="${secs(result.summary.durationMs)}">`);
  for (const c of result.cells) {
    const f = c.tests.filter((t) => t.status === "failed").length;
    const e = c.tests.filter((t) => t.status === "errored").length + (c.error ? 1 : 0);
    const s = c.tests.filter((t) => t.status === "skipped").length;
    out.push(`  <testsuite name="${esc(c.key)}" tests="${c.tests.length + (c.error ? 1 : 0)}" failures="${f}" errors="${e}" skipped="${s}" time="${secs(c.durationMs)}" timestamp="${esc(result.startedAt)}" hostname="hopper">`);
    out.push("    <properties>");
    out.push(`      <property name="platform" value="${esc(c.platform)}"/>`);
    out.push(`      <property name="version" value="${esc(c.version)}"/>`);
    if (c.serverBuild) out.push(`      <property name="serverBuild" value="${esc(c.serverBuild)}"/>`);
    if (c.metricsSummary?.samples) {
      out.push(`      <property name="tpsMin" value="${c.metricsSummary.tpsMin ?? ""}"/>`);
      out.push(`      <property name="msptP95" value="${c.metricsSummary.msptP95 ?? ""}"/>`);
      out.push(`      <property name="heapMaxMb" value="${c.metricsSummary.heapMaxMb ?? ""}"/>`);
    }
    out.push("    </properties>");
    if (c.error) {
      out.push(`    <testcase classname="${esc(c.key)}" name="server" time="${secs(c.bootMs)}">`);
      out.push(`      <error message="${esc(c.error.split("\n")[0])}" type="server">${esc(c.error)}</error>`);
      out.push("    </testcase>");
    }
    for (const t of c.tests) {
      const classname = `${c.key}.${t.file.replace(/\.(ya?ml|test\.[mc]?[jt]s)$/, "").replace(/[\\/]/g, ".")}`;
      out.push(`    <testcase classname="${esc(classname)}" name="${esc(t.name)}" file="${esc(t.file)}" time="${secs(t.durationMs)}">`);
      const props: string[] = [];
      if (t.flaky) props.push(`<property name="flaky" value="true"/>`);
      if (t.attempts && t.attempts > 1) props.push(`<property name="attempts" value="${t.attempts}"/>`);
      if (t.perf) for (const l of t.perf.limits) props.push(`<property name="limit ${esc(l.metric)}" value="${l.actual ?? ""} (limit ${l.limit}, ${l.ok ? "ok" : "exceeded"})"/>`);
      if (props.length) out.push(`      <properties>${props.join("")}</properties>`);
      if (t.status === "failed") out.push(`      <failure message="${esc((t.error ?? "failed").split("\n")[0])}" type="assertion">${esc(t.error ?? "")}\n\n${esc(stepText(t.steps))}</failure>`);
      else if (t.status === "errored") out.push(`      <error message="${esc((t.error ?? "errored").split("\n")[0])}" type="error">${esc(t.error ?? "")}\n\n${esc(stepText(t.steps))}</error>`);
      else if (t.status === "skipped") out.push("      <skipped/>");
      const sysout = `${stepText(t.steps)}\n\n${timelineText(t.timeline)}`.trim();
      if (sysout) out.push(`      <system-out>${esc(sysout)}</system-out>`);
      out.push("    </testcase>");
    }
    const log = tail(runDir, c.logFile, 80);
    if (log) out.push(`    <system-err>${esc(log)}</system-err>`);
    out.push("  </testsuite>");
  }
  out.push("</testsuites>");
  return out.join("\n") + "\n";
}

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };

function dataUri(runDir: string, rel: string, maxBytes = 3 * 1024 * 1024): string | null {
  const p = join(runDir, rel);
  const type = MIME[extname(p).toLowerCase()];
  if (!type || !existsSync(p) || statSync(p).size > maxBytes) return null;
  return `data:${type};base64,${readFileSync(p).toString("base64")}`;
}

const STATUS_COLOR: Record<string, string> = { passed: "var(--green)", failed: "var(--red)", errored: "var(--purple)", skipped: "var(--gray)" };
const wool = (status: string, title = status) => `<span class="wool" style="background:${STATUS_COLOR[status] ?? "var(--gray)"}" title="${esc(title)}"></span>`;

function perfTable(m: PerfSummary | undefined): string {
  if (!m || !m.samples) return "";
  const v = (x: number | null, unit = "") => (x === null ? "-" : `${x}${unit}`);
  return `<div class="stats">
    <div class="stat"><b>${v(m.tpsMin)} / ${v(m.tpsAvg)}</b><span>TPS min / avg</span></div>
    <div class="stat"><b>${v(m.msptAvg)} / ${v(m.msptP95)} / ${v(m.msptMax)}</b><span>MSPT avg / p95 / max</span></div>
    <div class="stat"><b>${v(m.heapMaxMb, " MB")}</b><span>heap max</span></div>
    <div class="stat"><b>${v(m.cpuAvgPct, "%")} / ${v(m.cpuMaxPct, "%")}</b><span>CPU avg / max</span></div>
    <div class="stat"><b>${m.gcMs} ms</b><span>GC</span></div>
  </div>`;
}

interface Series {
  label: string;
  color: string;
  values: (number | null)[];
}

const fmtNum = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2).replace(/\.?0+$/, "") || "0");

/** A line chart as inline SVG, so the report stays one file. */
function lineChart(o: { title: string; unit: string; x: number[]; xLabel: (v: number) => string; series: Series[]; yMin?: number; yMax?: number; ref?: { y: number; label: string } }): string {
  const W = 520, H = 200, L = 58, R = 12, T = 22, B = 30;
  const all = o.series.flatMap((s) => s.values.filter((v): v is number => v !== null && Number.isFinite(v)));
  if (o.x.length < 2 || !all.length) return "";
  let lo = o.yMin ?? Math.min(...all, ...(o.ref ? [o.ref.y] : []));
  let hi = o.yMax ?? Math.max(...all, ...(o.ref ? [o.ref.y] : []));
  if (o.yMin === undefined) lo = Math.min(lo, 0);
  if (hi <= lo) hi = lo + 1;
  const x0 = o.x[0], x1 = o.x[o.x.length - 1] === x0 ? x0 + 1 : o.x[o.x.length - 1];
  const px = (v: number) => L + ((v - x0) / (x1 - x0)) * (W - L - R);
  const py = (v: number) => T + (1 - (Math.min(Math.max(v, lo), hi) - lo) / (hi - lo)) * (H - T - B);
  const grid = [0, 0.5, 1].map((f) => {
    const v = lo + (hi - lo) * f;
    return `<line x1="${L}" x2="${W - R}" y1="${py(v)}" y2="${py(v)}" class="g"/><text x="${L - 6}" y="${py(v) + 4}" text-anchor="end">${fmtNum(v)}</text>`;
  }).join("");
  const xt = [x0, (x0 + x1) / 2, x1].map((v, i) => `<text x="${px(v)}" y="${H - 8}" text-anchor="${["start", "middle", "end"][i]}">${esc(o.xLabel(v))}</text>`).join("");
  const ref = o.ref && o.ref.y >= lo && o.ref.y <= hi
    ? `<line x1="${L}" x2="${W - R}" y1="${py(o.ref.y)}" y2="${py(o.ref.y)}" class="r"/><text x="${W - R}" y="${py(o.ref.y) - 4}" text-anchor="end" class="rl">${esc(o.ref.label)}</text>`
    : "";
  const lines = o.series.map((s) => {
    const parts: string[][] = [[]];
    s.values.forEach((v, i) => {
      if (v === null || !Number.isFinite(v)) parts.push([]);
      else parts[parts.length - 1].push(`${px(o.x[i]).toFixed(1)},${py(v).toFixed(1)}`);
    });
    return parts.filter((p) => p.length).map((p) => (p.length === 1 ? `<circle cx="${p[0].split(",")[0]}" cy="${p[0].split(",")[1]}" r="2" fill="${s.color}"/>` : `<polyline points="${p.join(" ")}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round"/>`)).join("");
  }).join("");
  const legend = o.series.length > 1 ? o.series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join("") : "";
  return `<figure class="chart"><figcaption><b>${esc(o.title)}</b> <span class="dim">${esc(o.unit)}</span>${legend ? `<span class="legend">${legend}</span>` : ""}</figcaption><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.title)}">${grid}${ref}${lines}${xt}</svg></figure>`;
}

const BLUE = "#3987e5";
const ORANGE = "#d95926";
const clock = (ms: number) => {
  const sec = Math.round(ms / 1000);
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
};

function perfCharts(samples: PerfSample[] | undefined, bots = false): string {
  if (!samples || samples.length < 2) return "";
  const x = samples.map((s) => s.t);
  const heapMax = samples.reduce((m, s) => Math.max(m, s.heapMaxMb), 0);
  const charts = [
    bots ? lineChart({ title: "Bots online", unit: "", x, xLabel: clock, yMin: 0, series: [{ label: "bots", color: BLUE, values: samples.map((s) => s.bots ?? null) }] }) : "",
    lineChart({ title: "TPS", unit: "ticks per second", x, xLabel: clock, yMin: 0, yMax: 20, ref: { y: 20, label: "20 target" }, series: [{ label: "TPS", color: BLUE, values: samples.map((s) => s.tps) }] }),
    lineChart({ title: "MSPT", unit: "ms per tick", x, xLabel: clock, ref: { y: 50, label: "50 ms = full tick" }, series: [{ label: "avg", color: BLUE, values: samples.map((s) => s.msptAvg) }, { label: "p95", color: ORANGE, values: samples.map((s) => s.msptP95) }] }),
    lineChart({ title: "Heap used", unit: "MB", x, xLabel: clock, yMax: heapMax || undefined, ref: heapMax ? { y: heapMax, label: `${heapMax} MB max` } : undefined, series: [{ label: "heap", color: BLUE, values: samples.map((s) => s.heapUsedMb) }] }),
    lineChart({ title: "CPU", unit: "% of one core", x, xLabel: clock, ref: { y: 100, label: "one core" }, series: [{ label: "CPU", color: BLUE, values: samples.map((s) => s.cpuProcessPct) }] }),
  ].filter(Boolean);
  return charts.length ? `<div class="charts">${charts.join("")}</div>` : "";
}

function soakCharts(soak: SoakResult | undefined): string {
  if (!soak || soak.samples.length < 2) return "";
  const x = soak.samples.map((s) => s.cycle);
  const cyc = (v: number) => `cycle ${Math.round(v)}`;
  const charts = [
    lineChart({ title: "Heap after GC", unit: "MB", x, xLabel: cyc, series: [{ label: "heap", color: BLUE, values: soak.samples.map((s) => s.heapMb) }] }),
    lineChart({ title: "Listeners and tasks", unit: "count", x, xLabel: cyc, series: [{ label: "listeners", color: BLUE, values: soak.samples.map((s) => s.listeners) }, { label: "tasks", color: ORANGE, values: soak.samples.map((s) => s.tasks) }] }),
    lineChart({ title: "Threads", unit: "count", x, xLabel: cyc, series: [{ label: "threads", color: BLUE, values: soak.samples.map((s) => s.threads) }] }),
  ].filter(Boolean);
  return charts.length ? `<h4>Soak</h4><div class="charts">${charts.join("")}</div>` : "";
}

function slotGrid(items: { slot: number; type: string; amount: number; name: string | null }[]): string {
  const max = Math.max(26, ...items.map((i) => i.slot));
  const rows = Math.ceil((max + 1) / 9);
  const bySlot = new Map(items.map((i) => [i.slot, i]));
  let html = '<div class="slots">';
  for (let s = 0; s < rows * 9; s++) {
    const it = bySlot.get(s);
    html += it
      ? `<div class="slot full" title="${esc(`${s}: ${it.amount}x ${it.type}${it.name ? ` (${it.name})` : ""}`)}"><span>${esc(it.type.replace(/_/g, " ").slice(0, 14))}</span>${it.amount > 1 ? `<i>${it.amount}</i>` : ""}<em>${s}</em></div>`
      : `<div class="slot"><em>${s}</em></div>`;
  }
  return html + "</div>";
}

function replay(t: TestResult): string {
  const rows = t.timeline.map((e) => {
    const time = `<time>${(e.t / 1000).toFixed(1)}s${e.tick !== null && e.tick !== undefined ? ` t${e.tick}` : ""}</time>`;
    switch (e.kind) {
      case "chat":
        return `<li>${time}<span class="chat ${e.position === "actionbar" ? "ab" : ""}"><b>${esc(e.player)}</b> ${esc(e.text)}</span></li>`;
      case "title":
        return `<li>${time}<span class="chat"><b>${esc(e.player)}</b> ${esc(e.type)}: ${esc(e.text)}</span></li>`;
      case "window":
        return e.action === "open"
          ? `<li>${time}<div><b>${esc(e.player)}</b> opened "${esc(e.title)}"${slotGrid(e.items ?? [])}</div></li>`
          : `<li>${time}<span class="dim"><b>${esc(e.player)}</b> closed the window</span></li>`;
      case "action":
        return `<li>${time}<span><b>${esc(e.player ?? "hopper")}</b> ${esc(e.text)}</span></li>`;
      case "event":
        return `<li>${time}<span class="ev">event ${esc(e.name)} <code>${esc(Object.entries(e.fields).map(([k, v]) => `${k}=${v}`).join(" "))}</code></span></li>`;
      case "log":
        return `<li>${time}<div class="${e.thrown ? "err" : "dim"}">[${esc(e.level)}] ${esc(e.message)}${e.thrown ? `<details><summary>stack trace</summary><pre>${esc(e.thrown)}</pre></details>` : ""}</div></li>`;
      case "console":
        return `<li>${time}<span class="dim">console&gt; ${esc(e.command)}${e.output.length ? `<br>${e.output.map(esc).join("<br>")}` : ""}</span></li>`;
      case "kick":
        return `<li>${time}<span class="err"><b>${esc(e.player)}</b> kicked: ${esc(e.reason)}</span></li>`;
      default:
        return "";
    }
  });
  return rows.length ? `<ol class="replay">${rows.join("")}</ol>` : "";
}

function testHtml(t: TestResult, runDir: string, cell: CellResult): string {
  const shots = (t.screenshots ?? [])
    .map((s) => {
      const uri = dataUri(runDir, s.file);
      return uri ? `<figure><img src="${uri}" alt="${esc(s.caption)}"><figcaption>step ${s.step + 1}: ${esc(s.caption)}</figcaption></figure>` : `<p class="dim">screenshot ${esc(s.file)} not embedded</p>`;
    })
    .join("");
  const video = (t as TestResult & { video?: { file: string; caption: string } }).video;
  const steps = t.steps
    .map((s) => `<li>${wool(s.status)}<span>${esc(s.label)}${s.error ? `<br><span class="err">${esc(s.error)}</span>` : ""}${s.actual !== undefined ? `<details><summary>actual value</summary><pre>${esc(JSON.stringify(s.actual, null, 2))}</pre></details>` : ""}</span><time>${s.tick !== null ? `t${s.tick} ` : ""}${s.durationMs} ms</time></li>`)
    .join("");
  const perf = t.perf
    ? `<h4>Load</h4><p class="dim">bots ${t.perf.bots.joined}/${t.perf.bots.requested} joined, ${t.perf.bots.failed} failed, ${t.perf.bots.disconnected} disconnected</p>${perfTable(t.perf.summary)}${perfCharts(t.perf.samples, true)}<ul class="steps">${t.perf.limits.map((l) => `<li>${wool(l.ok ? "passed" : "failed")}<span>${esc(l.metric)} limit ${l.limit}</span><time>actual ${l.actual ?? "-"}</time></li>`).join("")}</ul>`
    : "";
  const soak = soakCharts(t.soak);
  const open = t.status !== "passed" ? " open" : "";
  return `<details class="test"${open}><summary>${wool(t.status)}<span class="name">${esc(t.name)}</span>${t.flaky ? '<span class="badge">flaky</span>' : ""}<span class="file">${esc(t.file)}</span><time>${(t.durationMs / 1000).toFixed(1)}s</time></summary>
    ${t.error ? `<pre class="error">${esc(t.error)}</pre>` : ""}
    ${shots ? `<div class="shots">${shots}</div>` : ""}
    ${soak}
    ${video ? `<p class="dim">video: <a href="${esc(video.file)}">${esc(video.file)}</a> (relative to the run folder)</p>` : ""}
    <div class="cols"><div><h4>Steps</h4><ol class="steps">${steps}</ol>${perf}</div><div><h4>Replay</h4>${replay(t) || '<p class="dim">nothing recorded</p>'}</div></div>
  </details>`;
}

function cellHtml(c: CellResult, runDir: string): string {
  const errors = c.pluginErrors.length
    ? `<h4>Plugin errors (${c.pluginErrors.length})</h4>${c.pluginErrors.map((l) => `<details class="err"><summary>[${esc(l.level)}] ${esc(l.message)}</summary><pre>${esc(l.thrown ?? "")}</pre></details>`).join("")}`
    : "";
  const stalls = c.watchdog.length ? `<h4>Server stalls (${c.watchdog.length})</h4><pre>${esc(c.watchdog.join("\n"))}</pre>` : "";
  const log = tail(runDir, c.logFile, 200);
  return `<section class="panel" id="cell-${esc(c.key)}">
    <h2>${wool(c.status)}${esc(c.platform)} ${esc(c.version)} <small>${esc(c.serverBuild ?? "")} · boot ${(c.bootMs / 1000).toFixed(1)}s · total ${(c.durationMs / 1000).toFixed(1)}s</small></h2>
    ${c.error ? `<pre class="error">${esc(c.error)}</pre>` : ""}
    ${perfTable(c.metricsSummary)}
    ${c.metrics && c.metrics.length > 1 ? `<details class="perf" open><summary>Performance over the run</summary>${perfCharts(c.metrics)}</details>` : ""}
    ${c.tests.map((t) => testHtml(t, runDir, c)).join("")}
    ${errors}${stalls}
    ${log ? `<details><summary>Server log (last 200 lines)</summary><pre class="log">${esc(log)}</pre></details>` : ""}
  </section>`;
}

function matrix(result: RunResult): string {
  const platforms = [...new Set(result.cells.map((c) => c.platform))];
  const versions = [...new Set(result.cells.map((c) => c.version))];
  const head = `<tr><th></th>${versions.map((v) => `<th>${esc(v)}</th>`).join("")}</tr>`;
  const rows = platforms
    .map((p) => {
      const cells = versions
        .map((v) => {
          const c = result.cells.find((x) => x.platform === p && x.version === v);
          if (!c) return "<td></td>";
          const passed = c.tests.filter((t) => t.status === "passed").length;
          return `<td><a class="mslot" href="#cell-${esc(c.key)}" title="${esc(c.key)}: ${esc(c.status)}">${wool(c.status)}<small>${passed}/${c.tests.length}</small></a></td>`;
        })
        .join("");
      return `<tr><th>${esc(p)}</th>${cells}</tr>`;
    })
    .join("");
  return `<table class="matrix">${head}${rows}</table>`;
}

const CSS = `:root{--bg:#18181a;--panel:#2a2a2d;--hi:#4b4b50;--lo:#111113;--slot:#1b1b1d;--text:#e8e8ea;--muted:#9b9ba2;--faint:#6c6c73;--green:#5e9d2e;--red:#b3322c;--purple:#8e44ad;--gray:#5f5f64;--gold:#d9a91c;--accent:#6a9bea}
@media (prefers-color-scheme: light){:root{--bg:#e9e6df;--panel:#f6f4ef;--hi:#ffffff;--lo:#b9b6ae;--slot:#d8d5cd;--text:#1d1d1f;--muted:#55555b;--faint:#7b7b82}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1160px;margin:0 auto;padding:24px 16px 64px}
h1,h2,h3,h4{font-family:ui-monospace,"Cascadia Mono","DejaVu Sans Mono",monospace;letter-spacing:.02em;font-weight:700}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:0 0 12px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}h2 small{font-weight:400;color:var(--muted);font-size:12px}h4{font-size:13px;margin:16px 0 8px;color:var(--muted)}
.panel{background:var(--panel);border:2px solid;border-color:var(--hi) var(--lo) var(--lo) var(--hi);padding:16px;margin:16px 0}
.wool{display:inline-block;width:12px;height:12px;flex:none;box-shadow:inset -2px -2px 0 rgba(0,0,0,.35),inset 2px 2px 0 rgba(255,255,255,.18)}
.summary{display:flex;gap:24px;flex-wrap:wrap;margin:12px 0}.summary b{font:700 22px ui-monospace,monospace;display:block}.summary span{color:var(--muted);font-size:12px}
.matrix{border-collapse:separate;border-spacing:4px}.matrix th{font:12px ui-monospace,monospace;color:var(--muted);padding:2px 6px}
.mslot{display:flex;flex-direction:column;align-items:center;gap:4px;width:64px;padding:8px 0;background:var(--slot);border:2px solid;border-color:var(--lo) var(--hi) var(--hi) var(--lo);color:var(--muted);text-decoration:none;font-size:11px}.mslot .wool{width:22px;height:22px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin:8px 0}.stat{background:var(--slot);padding:8px 10px;border:2px solid;border-color:var(--lo) var(--hi) var(--hi) var(--lo)}.stat b{display:block;font:600 14px ui-monospace,monospace}.stat span{font-size:11px;color:var(--muted)}
details.test{border-top:1px solid var(--lo);padding:6px 0}details.test>summary{cursor:pointer;display:flex;align-items:center;gap:8px;list-style:none}details.test>summary::-webkit-details-marker{display:none}
.name{font-weight:600}.file{color:var(--faint);font:12px ui-monospace,monospace}summary time,li time{margin-left:auto;color:var(--faint);font:12px ui-monospace,monospace;white-space:nowrap}
.badge{font:11px ui-monospace,monospace;color:var(--gold);border:1px solid var(--gold);padding:0 4px}
.cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.3fr);gap:16px}@media(max-width:820px){.cols{grid-template-columns:1fr}}
ol.steps,ul.steps{list-style:none;margin:0;padding:0}ol.steps li,ul.steps li{display:flex;gap:8px;align-items:flex-start;padding:4px 0;font:12px ui-monospace,monospace}ol.steps li .wool{margin-top:3px}
ol.replay{list-style:none;margin:0;padding:0;font-size:13px}ol.replay li{display:flex;gap:10px;padding:3px 0}ol.replay li time{margin:0;order:-1;min-width:72px}
.chat{background:rgba(0,0,0,.45);color:#fff;padding:1px 6px;font-family:ui-monospace,monospace}.chat.ab{color:var(--gold)}.ev{color:var(--accent)}.err{color:#e0625b}.dim{color:var(--muted)}
.slots{display:grid;grid-template-columns:repeat(9,44px);gap:2px;margin:6px 0;padding:6px;background:#c6c6c6;border:2px solid;border-color:#fff #555 #555 #fff;width:max-content;max-width:100%;overflow-x:auto}
.slot{position:relative;width:44px;height:44px;background:#8b8b8b;border:2px solid;border-color:#373737 #fff #fff #373737;font-size:9px;color:#1d1d1f;overflow:hidden}.slot span{display:block;padding:2px;line-height:1.05;word-break:break-word}.slot i{position:absolute;right:2px;bottom:0;font-style:normal;font-weight:700;color:#fff;text-shadow:1px 1px #3f3f3f}.slot em{position:absolute;left:2px;bottom:0;font-style:normal;color:#555;font-size:8px}.slot.full{background:#a9b7a0}
pre{white-space:pre-wrap;word-break:break-word;background:var(--slot);padding:8px;margin:6px 0;font:12px/1.4 ui-monospace,monospace;max-height:420px;overflow:auto}pre.error{color:#e0625b}pre.log{max-height:520px}
.shots{display:flex;gap:12px;flex-wrap:wrap;margin:8px 0}.shots figure{margin:0;max-width:100%}.shots img{max-width:min(640px,100%);border:2px solid;border-color:var(--hi) var(--lo) var(--lo) var(--hi);image-rendering:auto}figcaption{font-size:12px;color:var(--muted)}
.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px;margin:8px 0}.chart{margin:0;background:var(--slot);padding:8px 10px;border:2px solid;border-color:var(--lo) var(--hi) var(--hi) var(--lo)}.chart figcaption{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap;font-size:12px;color:var(--text)}.chart svg{width:100%;height:auto;display:block;margin-top:4px}.chart text{font:16px ui-monospace,monospace;fill:var(--muted)}.chart .g{stroke:var(--hi);stroke-width:1}.chart .r{stroke:var(--muted);stroke-width:1;stroke-dasharray:4 3}.chart .rl{fill:var(--muted)}.legend{display:flex;gap:10px;margin-left:auto;color:var(--muted)}.legend i{display:inline-block;width:10px;height:3px;margin-right:4px;vertical-align:middle}details.perf>summary{cursor:pointer;color:var(--muted);font:12px ui-monospace,monospace;margin:6px 0}
.cov li{font:12px ui-monospace,monospace}a{color:var(--accent)}footer{color:var(--faint);font-size:12px;margin-top:32px}`;

/** A single HTML file with everything inlined: no network requests when opened. */
export function renderHtml(result: RunResult, runDir: string): string {
  const s = result.summary;
  const cov = result.coverage
    ? `<section class="panel"><h2>Command coverage <small>${result.coverage.percent}%</small></h2><ul class="steps cov">${result.coverage.commands
        .map((c) => `<li>${wool(c.uses ? "passed" : "skipped")}<span>/${esc(c.name)}${c.aliases.length ? ` <span class="dim">/${c.aliases.map(esc).join(" /")}</span>` : ""}${c.tests.length ? `<br><span class="dim">${c.tests.map(esc).join(", ")}</span>` : ""}</span><time>${c.uses}x</time></li>`)
        .join("")}</ul></section>`
    : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hopper report: ${esc(result.project)}</title><style>${CSS}</style></head><body><main>
<h1>${wool(result.status)} ${esc(result.project)}</h1>
<p class="dim">${result.plugin ? `${esc(result.plugin.name)} ${esc(result.plugin.version)} · ` : ""}${esc(new Date(result.startedAt).toLocaleString("en-GB"))} · run ${esc(result.id)}</p>
<div class="summary"><div><b style="color:var(--green)">${s.passed}</b><span>passed</span></div><div><b style="color:var(--red)">${s.failed}</b><span>failed</span></div><div><b style="color:var(--purple)">${s.errored}</b><span>errored</span></div><div><b>${s.skipped}</b><span>skipped</span></div><div><b>${(s.durationMs / 1000).toFixed(1)}s</b><span>duration</span></div></div>
<section class="panel"><h2>Matrix</h2>${matrix(result)}</section>
${cov}
${result.cells.map((c) => cellHtml(c, runDir)).join("")}
<footer>Generated by Hopper. Open the run folder for server logs, screenshots and video.</footer>
</main></body></html>`;
}
