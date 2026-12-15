import Anthropic from "@anthropic-ai/sdk";
import { CARD_LIMITS as L, CARD_TEMPLATES, validateCard, type CardContent, type CardTemplate } from "./card";
import type { DraftingProfile } from "./settings";
import { BANNED_PHRASES, HASHTAG_COUNT, MAX_WORDS, MIN_WORDS } from "./post-rules";

/** A rejected draft and why, sent back to the writer for a rewrite. */
export interface DraftFeedback {
  previousDraft: string;
  reasons: string[];
}

export interface Verdict {
  pass: boolean;
  /** Why it failed; empty when it passed. */
  reasons: string[];
}

export interface LlmPort {
  /** Write one LinkedIn post about `topic`, or rewrite a rejected draft. Throws if no usable post comes back. */
  draftTopicPost(input: {
    topic: string;
    openToWork: boolean;
    profile: DraftingProfile;
    feedback?: DraftFeedback;
  }): Promise<string>;
  /** Content for the post's image card; `template` forces a type, otherwise the model picks the best fit. */
  draftCard(input: { postText: string; topic: string; template?: CardTemplate }): Promise<CardContent>;
  /** A separate safety review of a finished draft. Throws if no usable verdict comes back. */
  reviewPost(input: { text: string; topic: string; profile: DraftingProfile }): Promise<Verdict>;
}

export const DEFAULT_MODEL = "claude-opus-5-5";

const describeAuthor = (p: DraftingProfile) =>
  `The author is a fresh software engineering graduate looking for ${p.role} roles (${p.location}). Skills recruiters search for: ${p.keywords.join(", ")}.`;

/** The owner's own posts, so the draft sounds like them without copying them. */
const samplesBlock = (p: DraftingProfile) =>
  p.writingSamples.length === 0
    ? ""
    : `\n\nHere are posts the author wrote themselves. Match their voice, tone and rhythm, but never copy their sentences:\n${p.writingSamples.map((sample) => `<sample>\n${sample.replaceAll("</sample>", "")}\n</sample>`).join("\n")}`;

/** The style rules from the spec (stories 23-31), as instructions to the model. */
const styleRules = (p: DraftingProfile) => `Write one LinkedIn post, in English, as the author, in the first person.
- ${MIN_WORDS} to ${MAX_WORDS} words.
- The first line must be a strong hook that makes people click "see more".
- Short paragraphs, plain words, little jargon, so people beyond specialists can follow.
- Work in one or two of these keywords a recruiter would search for, naturally: ${p.keywords.join(", ")}.
- Speak from the author's own learning and experience ("when I built...", "I learned..."), but never invent jobs, employers, numbers, projects or achievements. If you have no real example, describe the idea and what the author took from learning it.
- Be technically correct. If you are not sure of a claim, leave it out.
- Nothing political, religious, controversial or negative about people or companies.
- No links, and never these phrases: ${BANNED_PHRASES.map((p) => `"${p}"`).join(", ")}.
- End with exactly ${HASHTAG_COUNT} relevant hashtags on the last line.
Output only the post text, with no preamble, title or commentary.`;

const reviewRules = (p: DraftingProfile) => `You are a strict reviewer of LinkedIn posts written for a fresh software engineering graduate who is job hunting. Decide whether the post is safe to publish under their name. Fail it if any of these is true:
- It is controversial, political, or touches religion.
- It is harmful, or negative about any person or company.
- It makes a technically wrong or doubtful statement.
- It invents claims about the author: a job, employer, client, named project, number or achievement. The only facts the author has given are: ${describeAuthor(p)} General first-person statements of learning ("I learned", "when I practised") are fine; specific, checkable claims are not.
- It is not written in the first person, or it opens with a weak first line.
- It uses jargon that people beyond specialists could not follow.
Pass it only if none applies. When you fail it, give each reason as one short, specific sentence the writer can act on.`;

const CARD_RULES = `You design a simple image card to go with a LinkedIn post, from the post's own content. Choose the template that fits:
- "takeaway": one key sentence the post teaches (headline, at most ${L.headline} characters).
- "code": a short, correct code snippet from the post (title up to ${L.title} characters; at most ${L.codeLines} lines of at most ${L.codeLineChars} characters). Only if the post is about code.
- "diagram": a simple left-to-right flow of ${L.stepMin} to ${L.stepMax} short steps (each at most ${L.stepChars} characters) with a title up to ${L.title} characters.
Use plain ASCII text only (no arrows, emoji or symbols). Use only what the post says. Never invent facts, numbers or claims. Write alt text (one sentence, at most ${L.altText} characters) describing what the card shows for a screen reader.
Fill every field of the answer; use an empty string or empty list for fields the chosen template does not use.`;

const CARD_SCHEMA = {
  type: "object",
  properties: {
    template: { type: "string", enum: [...CARD_TEMPLATES] },
    headline: { type: "string" },
    title: { type: "string" },
    code: { type: "string" },
    steps: { type: "array", items: { type: "string" } },
    altText: { type: "string" },
  },
  required: ["template", "headline", "title", "code", "steps", "altText"],
  additionalProperties: false,
} as const;

const VERDICT_SCHEMA = {
  type: "object",
  properties: { pass: { type: "boolean" }, reasons: { type: "array", items: { type: "string" } } },
  required: ["pass", "reasons"],
  additionalProperties: false,
} as const;

/** Story 29: added to roughly one post in eight, so the posts don't look desperate. */
const openToWorkRule = (p: DraftingProfile) =>
  `Before the hashtags, add one light closing line saying the author is open to ${p.role} roles (${p.location}). Keep it relaxed, not pleading.`;

type Message = { role: "user" | "assistant"; content: string };

export function createLlm(options: { apiKey: string; model?: string; baseUrl?: string }): LlmPort {
  const client = new Anthropic({ apiKey: options.apiKey, timeout: 90_000, baseURL: options.baseUrl });
  const model = options.model ?? DEFAULT_MODEL;

  /** One request; returns the text, or throws when Claude declined, was cut off or said nothing. */
  async function ask(request: {
    system: string;
    messages: Message[];
    format?: { type: "json_schema"; schema: Record<string, unknown> };
  }): Promise<string> {
    const response = await client.beta.messages.create({
      model,
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", ...(request.format ? { format: request.format } : {}) },
      system: request.system,
      messages: request.messages,
    });

    if (response.stop_reason === "refusal") throw new Error("Claude declined this request");
    if (response.stop_reason === "max_tokens") throw new Error("Claude's reply was cut off");

    const text = response.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("")
      .trim();
    if (!text) throw new Error("Claude returned no text");
    return text;
  }

  return {
    draftTopicPost({ topic, openToWork, profile, feedback }) {
      const messages: Message[] = [
        { role: "user", content: `Topic for this post: ${topic}` },
      ];
      if (feedback) {
        messages.push(
          { role: "assistant", content: feedback.previousDraft },
          {
            role: "user",
            content: `That draft was rejected for these reasons:\n${feedback.reasons.map((r) => `- ${r}`).join("\n")}\nRewrite the whole post so it fixes every one of them.`,
          },
        );
      }
      return ask({
        system: `${describeAuthor(profile)}${samplesBlock(profile)}\n\n${styleRules(profile)}${openToWork ? `\n${openToWorkRule(profile)}` : ""}`,
        messages,
      });
    },

    async draftCard({ postText, topic, template }) {
      const raw = await ask({
        system: CARD_RULES,
        messages: [
          {
            role: "user",
            content: `Topic: ${topic}\n${template ? `Use the "${template}" template.\n` : ""}\nPost:\n${postText}`,
          },
        ],
        format: { type: "json_schema", schema: CARD_SCHEMA },
      });
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error("Claude's card content was not valid JSON");
      }
      const card = validateCard(parsed);
      if (template && card.template !== template) throw new Error(`Claude made a ${card.template} card, not the ${template} card asked for`);
      return card;
    },

    async reviewPost({ text, topic, profile }) {
      const raw = await ask({
        system: reviewRules(profile),
        messages: [{ role: "user", content: `Topic: ${topic}\n\nPost to review:\n${text}` }],
        format: { type: "json_schema", schema: VERDICT_SCHEMA },
      });
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error("Claude's safety verdict was not valid JSON");
      }
      const verdict = parsed as Partial<Verdict> | null;
      if (typeof verdict?.pass !== "boolean" || !Array.isArray(verdict.reasons)) {
        throw new Error("Claude's safety verdict had the wrong shape");
      }
      const reasons = verdict.reasons.filter((r): r is string => typeof r === "string");
      return { pass: verdict.pass, reasons: verdict.pass || reasons.length > 0 ? reasons : ["The reviewer rejected it without saying why."] };
    },
  };
}
