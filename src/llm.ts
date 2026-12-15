import Anthropic from "@anthropic-ai/sdk";

export interface LlmPort {
  /** Write one LinkedIn post about `topic`. Throws if no usable post comes back. */
  draftTopicPost(input: { topic: string; openToWork: boolean }): Promise<string>;
}

export const DEFAULT_MODEL = "claude-opus-5-5";

const OWNER_PROFILE =
  "The author is a fresh software engineering graduate in Cairo looking for junior backend roles " +
  "(Node.js, Express, PostgreSQL, ORMs, AI automation and workflows).";

/** The style rules from the spec (stories 23-31), as instructions to the model. */
const STYLE_RULES = `Write one LinkedIn post, in English, as the author, in the first person.
- 80 to 150 words.
- The first line must be a strong hook that makes people click "see more".
- Short paragraphs, plain words, little jargon, so people beyond specialists can follow.
- Work in one or two keywords a recruiter would search for (for example Node.js, Express, PostgreSQL, REST API, backend), naturally.
- Speak from the author's own learning and experience ("when I built...", "I learned..."), but never invent jobs, employers, numbers, projects or achievements. If you have no real example, describe the idea and what the author took from learning it.
- Be technically correct. If you are not sure of a claim, leave it out.
- Nothing political, religious, controversial or negative about people or companies.
- No links.
- End with exactly three relevant hashtags on the last line.
Output only the post text, with no preamble, title or commentary.`;

/** Story 29: added to roughly one post in eight, so the posts don't look desperate. */
const OPEN_TO_WORK_RULE =
  "Before the hashtags, add one light closing line saying the author is open to junior backend roles in Cairo or remote. Keep it relaxed, not pleading.";

export function createLlm(options: { apiKey: string; model?: string }): LlmPort {
  const client = new Anthropic({ apiKey: options.apiKey, timeout: 90_000 });
  const model = options.model ?? DEFAULT_MODEL;

  return {
    async draftTopicPost({ topic, openToWork }) {
      const response = await client.beta.messages.create({
        model,
        max_tokens: 4000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "medium" },
        system: `${OWNER_PROFILE}\n\n${STYLE_RULES}${openToWork ? `\n${OPEN_TO_WORK_RULE}` : ""}`,
        messages: [{ role: "user", content: `Topic for this post: ${topic}` }],
      });

      if (response.stop_reason === "refusal") throw new Error("Claude declined to write this post");
      if (response.stop_reason === "max_tokens") throw new Error("Claude's reply was cut off");

      const text = response.content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("")
        .trim();
      if (!text) throw new Error("Claude returned no text");
      return text;
    },
  };
}
