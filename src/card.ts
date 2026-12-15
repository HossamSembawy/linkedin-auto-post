import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import type { LlmPort } from "./llm";

export const CARD_TEMPLATES = ["takeaway", "code", "diagram"] as const;
export type CardTemplate = (typeof CARD_TEMPLATES)[number];

/** What a card shows. The LLM supplies it; the renderer only draws it (no AI images, so no garbled text). */
export type GeneratedCard =
  | { template: "takeaway"; headline: string; altText: string }
  | { template: "code"; title: string; code: string; altText: string }
  | { template: "diagram"; title: string; steps: string[]; altText: string };

/** A generated card, or an image the owner uploaded (a screenshot or video frame) with the alt text they wrote. */
export type CardContent = GeneratedCard | { template: "upload"; altText: string };

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 627; // LinkedIn's recommended 1.91:1 link-image size

/** What fits on a 1200x627 card at a readable size; the prompt to the LLM is built from these. */
export const CARD_LIMITS = { headline: 160, title: 32, codeLines: 8, codeLineChars: 40, stepMin: 2, stepMax: 4, stepChars: 22, altText: 300 };
const LIMITS = CARD_LIMITS;

export const isCardTemplate = (value: unknown): value is CardTemplate =>
  typeof value === "string" && (CARD_TEMPLATES as readonly string[]).includes(value);

// The bundled fonts cover Latin text only; anything else would be drawn as an empty box.
const REPLACEMENTS: [RegExp, string][] = [
  [/\u2192|\u21d2/g, "->"],
  [/\u2190/g, "<-"],
  [/\u2265/g, ">="],
  [/\u2264/g, "<="],
  [/\u2260/g, "!="],
  [/\u2026/g, "..."],
  [/[\u2018\u2019]/g, "'"],
  [/[\u201c\u201d]/g, '"'],
  [/[\u2013\u2014]/g, "-"],
];
const DRAWABLE = /^[\n\x20-\x7e\u00a0-\u00ff]*$/;
const drawable = (text: string, what: string) => {
  const clean = REPLACEMENTS.reduce((t, [from, to]) => t.replace(from, to), text);
  if (!DRAWABLE.test(clean)) throw new Error(`Card ${what} has characters the card font cannot draw`);
  return clean;
};

/** Check LLM output against what a card can show; throws a readable error if it can't be drawn. */
export function validateCard(raw: unknown): GeneratedCard {
  const card = (raw ?? {}) as Record<string, unknown>;
  const str = (value: unknown, name: string, max: number) => {
    if (typeof value !== "string" || !value.trim()) throw new Error(`Card ${name} is missing`);
    const text = drawable(value.trim(), name);
    if (text.length > max) throw new Error(`Card ${name} is longer than ${max} characters`);
    return text;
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
        el("div", { display: "flex", maxWidth: CONTENT_WIDTH - 28, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 28, fontWeight: 700, letterSpacing: 3, color: COLORS.muted }, label),
      ]),
      el("div", { display: "flex", flexDirection: "column", flexGrow: 1, justifyContent: "center", width: CONTENT_WIDTH }, body),
    ],
  );

function layout(card: GeneratedCard) {
  switch (card.template) {
    case "takeaway":
      return frame(
        "KEY TAKEAWAY",
        el("div", { display: "flex", width: CONTENT_WIDTH, wordBreak: "break-word", fontSize: card.headline.length > 90 ? 52 : 68, fontWeight: 700, lineHeight: 1.2 }, card.headline),
      );
    case "code":
      return frame(card.title.toUpperCase(), [
        el(
          "div",
          { display: "flex", boxSizing: "border-box", width: CONTENT_WIDTH, background: COLORS.panel, borderRadius: 16, padding: "36px 44px", fontFamily: "Mono", fontSize: 30, lineHeight: 1.45, whiteSpace: "pre", color: "#d6e6f7" },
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
            { display: "flex", alignItems: "center", justifyContent: "center", textAlign: "center", background: COLORS.panel, border: `3px solid ${COLORS.accent}`, borderRadius: 16, padding: "28px 18px", fontSize: 30, fontWeight: 700, flexGrow: 1, flexBasis: 0, wordBreak: "break-word" },
            step,
          ),
        );
      });
      return frame(card.title.toUpperCase(), el("div", { display: "flex", alignItems: "center", width: CONTENT_WIDTH }, parts));
    }
  }
}

/** Draw a card as a 1200x627 PNG with Satori and resvg: no browser, no network, no AI image model. */
export async function renderCard(card: GeneratedCard): Promise<Buffer> {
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
