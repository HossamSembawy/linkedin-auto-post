import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import type { LlmPort } from "./llm";

export const CARD_TEMPLATES = ["takeaway", "code", "diagram"] as const;
export type CardTemplate = (typeof CARD_TEMPLATES)[number];

/** What a card shows. The LLM supplies it; the renderer only draws it (no AI images, so no garbled text). */
export type CardContent =
  | { template: "takeaway"; headline: string; altText: string }
  | { template: "code"; title: string; code: string; altText: string }
  | { template: "diagram"; title: string; steps: string[]; altText: string };

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 627; // LinkedIn's recommended 1.91:1 link-image size

const LIMITS = { headline: 160, title: 60, codeLines: 10, codeLineChars: 60, stepMin: 2, stepMax: 5, stepChars: 28, altText: 300 };

/** Check LLM output against what a card can show; throws a readable error if it can't be drawn. */
export function validateCard(raw: unknown): CardContent {
  const card = (raw ?? {}) as Record<string, unknown>;
  const str = (value: unknown, name: string, max: number) => {
    if (typeof value !== "string" || !value.trim()) throw new Error(`Card ${name} is missing`);
    if (value.trim().length > max) throw new Error(`Card ${name} is longer than ${max} characters`);
    return value.trim();
  };
  const altText = str(card.altText, "alt text", LIMITS.altText);
  switch (card.template) {
    case "takeaway":
      return { template: "takeaway", headline: str(card.headline, "headline", LIMITS.headline), altText };
    case "code": {
      const code = str(card.code, "code", LIMITS.codeLines * LIMITS.codeLineChars).replace(/\r\n/g, "\n");
      const lines = code.split("\n");
      if (lines.length > LIMITS.codeLines || lines.some((l) => l.length > LIMITS.codeLineChars)) {
        throw new Error(`Card code must be at most ${LIMITS.codeLines} lines of ${LIMITS.codeLineChars} characters`);
      }
      return { template: "code", title: str(card.title, "title", LIMITS.title), code, altText };
    }
    case "diagram": {
      const steps = Array.isArray(card.steps) ? card.steps.map((s) => str(s, "step", LIMITS.stepChars)) : [];
      if (steps.length < LIMITS.stepMin || steps.length > LIMITS.stepMax) {
        throw new Error(`Card diagram needs ${LIMITS.stepMin} to ${LIMITS.stepMax} steps`);
      }
      return { template: "diagram", title: str(card.title, "title", LIMITS.title), steps, altText };
    }
    default:
      throw new Error(`Card template must be one of ${CARD_TEMPLATES.join(", ")}`);
  }
}

const require = createRequire(import.meta.url);
type Font = { name: string; data: Buffer; weight: 400 | 700; style: "normal" };
let fonts: Font[] | undefined;
function loadFonts(): Font[] {
  fonts ??= [
    { name: "Inter", data: readFileSync(require.resolve("@fontsource/inter/files/inter-latin-400-normal.woff")), weight: 400, style: "normal" },
    { name: "Inter", data: readFileSync(require.resolve("@fontsource/inter/files/inter-latin-700-normal.woff")), weight: 700, style: "normal" },
    { name: "Mono", data: readFileSync(require.resolve("@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff")), weight: 400, style: "normal" },
  ];
  return fonts;
}

const PAD_X = 72;
const CONTENT_WIDTH = CARD_WIDTH - 2 * PAD_X;

const COLORS = { background: "#0b1f33", accent: "#378fe9", text: "#ffffff", muted: "#9db4cc", panel: "#10304d" };

/** A satori element without JSX. */
const el = (type: string, style: Record<string, unknown>, children?: unknown) => ({ type, props: { style, children } });

const frame = (label: string, body: unknown) =>
  el(
    "div",
    { display: "flex", flexDirection: "column", width: CARD_WIDTH, height: CARD_HEIGHT, background: COLORS.background, padding: `56px ${PAD_X}px`, fontFamily: "Inter", color: COLORS.text },
    [
      el("div", { display: "flex", alignItems: "center", gap: 16 }, [
        el("div", { width: 12, height: 36, background: COLORS.accent, borderRadius: 4 }),
        el("div", { fontSize: 28, fontWeight: 700, letterSpacing: 3, color: COLORS.muted }, label),
      ]),
      el("div", { display: "flex", flexDirection: "column", flexGrow: 1, justifyContent: "center", width: CONTENT_WIDTH }, body),
    ],
  );

function layout(card: CardContent) {
  switch (card.template) {
    case "takeaway":
      return frame(
        "KEY TAKEAWAY",
        el("div", { display: "flex", width: CONTENT_WIDTH, fontSize: card.headline.length > 90 ? 52 : 68, fontWeight: 700, lineHeight: 1.2 }, card.headline),
      );
    case "code":
      return frame(card.title.toUpperCase(), [
        el(
          "div",
          { display: "flex", width: CONTENT_WIDTH, background: COLORS.panel, borderRadius: 16, padding: "36px 44px", fontFamily: "Mono", fontSize: 34, lineHeight: 1.45, whiteSpace: "pre", color: "#d6e6f7" },
          card.code,
        ),
      ]);
    case "diagram": {
      const parts: unknown[] = [];
      card.steps.forEach((step, i) => {
        if (i > 0) parts.push(el("div", { display: "flex", fontSize: 44, fontWeight: 700, color: COLORS.accent, margin: "0 14px" }, ">"));
        parts.push(
          el(
            "div",
            { display: "flex", alignItems: "center", justifyContent: "center", textAlign: "center", background: COLORS.panel, border: `3px solid ${COLORS.accent}`, borderRadius: 16, padding: "28px 22px", fontSize: 32, fontWeight: 700, flexGrow: 1, flexBasis: 0 },
            step,
          ),
        );
      });
      return frame(card.title.toUpperCase(), el("div", { display: "flex", alignItems: "center", width: CONTENT_WIDTH }, parts));
    }
  }
}

/** Draw a card as a 1200x627 PNG with Satori and resvg: no browser, no network, no AI image model. */
export async function renderCard(card: CardContent): Promise<Buffer> {
  const svg = await satori(layout(card) as Parameters<typeof satori>[0], { width: CARD_WIDTH, height: CARD_HEIGHT, fonts: loadFonts() });
  return Buffer.from(new Resvg(svg, { fitTo: { mode: "width", value: CARD_WIDTH } }).render().asPng());
}

export interface MadeCard {
  content: CardContent;
  png: Buffer;
}

/** Ask the LLM what the card should show, then draw it. */
export async function makeCard(
  llm: LlmPort,
  input: { postText: string; topic: string; template?: CardTemplate },
): Promise<MadeCard> {
  const content = await llm.draftCard(input);
  return { content, png: await renderCard(content) };
}
