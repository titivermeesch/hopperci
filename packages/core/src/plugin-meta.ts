import AdmZip from "adm-zip";
import YAML from "yaml";

export interface PluginMeta {
  name: string;
  version: string;
  main: string;
  description: string | null;
  depend: string[];
  softdepend: string[];
  commands: Record<string, { description?: string; usage?: string; aliases?: string[] | string; permission?: string }>;
  permissions: Record<string, { description?: string; default?: unknown; children?: unknown }>;
  paperPlugin: boolean;
  apiVersion: string | null;
}

/** Read plugin.yml (or paper-plugin.yml) from a plugin jar. */
export function readPluginMeta(jarPath: string): PluginMeta {
  const zip = new AdmZip(jarPath);
  const entry = zip.getEntry("plugin.yml") ?? zip.getEntry("paper-plugin.yml");
  if (!entry) throw new Error(`${jarPath} has no plugin.yml or paper-plugin.yml`);
  const y = YAML.parse(entry.getData().toString("utf8")) ?? {};
  const arr = (v: unknown) => (Array.isArray(v) ? v.map(String) : v ? [String(v)] : []);
  return {
    name: String(y.name),
    version: String(y.version ?? "unknown"),
    main: String(y.main ?? ""),
    description: y.description ?? null,
    depend: arr(y.depend),
    softdepend: arr(y.softdepend),
    commands: y.commands ?? {},
    permissions: y.permissions ?? {},
    paperPlugin: entry.entryName === "paper-plugin.yml",
    apiVersion: y["api-version"] ? String(y["api-version"]) : null,
  };
}

/** Text resources inside the jar (configs, lang files), capped in size. Used by the agent. */
export function readJarResources(jarPath: string, maxBytes = 200_000): { path: string; content: string }[] {
  const zip = new AdmZip(jarPath);
  const out: { path: string; content: string }[] = [];
  let total = 0;
  for (const e of zip.getEntries()) {
    if (e.isDirectory || !/\.(ya?ml|json|properties|txt|md)$/i.test(e.entryName)) continue;
    if (e.entryName.startsWith("META-INF/")) continue;
    const content = e.getData().toString("utf8");
    if (total + content.length > maxBytes) break;
    total += content.length;
    out.push({ path: e.entryName, content });
  }
  return out;
}

/** Class names in the jar (for the agent to see the plugin's structure). */
export function listJarClasses(jarPath: string): string[] {
  const zip = new AdmZip(jarPath);
  return zip
    .getEntries()
    .filter((e) => e.entryName.endsWith(".class") && !e.entryName.includes("$"))
    .map((e) => e.entryName.replace(/\.class$/, "").replace(/\//g, "."));
}
