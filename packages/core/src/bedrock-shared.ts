// Bedrock helpers that don't need bedrock-protocol, so core loads without it.
import type { TestContext } from "./context.js";

export const BEDROCK_PREFIX = "bedrock:";

export interface BedrockForm {
  id: number;
  type: "form" | "modal" | "custom_form";
  title: string;
  content: string;
  buttons: string[];
  at: number;
  answered: boolean;
}

export function isBedrockSpec(name: string) {
  return name.startsWith(BEDROCK_PREFIX);
}

export function bedrockName(name: string) {
  return isBedrockSpec(name) ? name.slice(BEDROCK_PREFIX.length) : name;
}

/** expect.form: { player, title?, contains?, button? } - a form the player received since the last action. */
export function expectForm(ctx: TestContext, o: { player: string; title?: string; contains?: string; button?: string; timeoutMs?: number; not?: boolean; withinMs?: number }) {
  const parts = [o.title ? `title "${o.title}"` : null, o.contains ? `containing "${o.contains}"` : null, o.button ? `button "${o.button}"` : null].filter(Boolean);
  return ctx.assert(
    `expect.form ${o.player}${parts.length ? " " + parts.join(" ") : ""}`,
    () => {
      const p = ctx.player(o.player) as unknown as { bedrock?: boolean; forms: BedrockForm[] };
      if (!p.bedrock) return { ok: false, message: `${o.player} is not a Bedrock player; forms only reach Bedrock players` };
      const forms = p.forms.filter((f) => f.at >= ctx.mark);
      const hit = forms.find(
        (f) =>
          (!o.title || f.title.toLowerCase().includes(o.title.toLowerCase())) &&
          (!o.contains || `${f.content}\n${f.buttons.join("\n")}`.toLowerCase().includes(o.contains.toLowerCase())) &&
          (!o.button || f.buttons.some((b) => b.toLowerCase().includes(o.button!.toLowerCase()))),
      );
      return hit
        ? { ok: true, message: `${o.player} got form "${hit.title}"` }
        : { ok: false, actual: forms.map((f) => ({ title: f.title, content: f.content, buttons: f.buttons })), message: `${o.player} got no form${parts.length ? " " + parts.join(" ") : ""}` };
    },
    { timeoutMs: o.timeoutMs, not: o.not, withinMs: o.withinMs },
  );
}
