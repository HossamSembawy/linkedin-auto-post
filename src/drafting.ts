import type { LlmPort } from "./llm";
import { checkPostRules } from "./post-rules";
import type { DraftingProfile } from "./settings";

/** A failed draft is rewritten at most this many times before the slot is skipped. */
export const MAX_REWRITES = 2;

export type CheckedDraft = { ok: true; text: string } | { ok: false; reasons: string[] };

/**
 * Write a topic post that passes the safety check. The deterministic rules run first, and a draft
 * that breaks them is rewritten without spending an LLM verdict on it. Whatever fails, its reasons
 * go back to the writer for the next attempt.
 */
export async function draftCheckedPost(
  llm: LlmPort,
  input: { topic: string; openToWork: boolean; profile: DraftingProfile },
): Promise<CheckedDraft> {
  let feedback: { previousDraft: string; reasons: string[] } | undefined;
  let reasons: string[] = [];
  for (let attempt = 0; attempt <= MAX_REWRITES; attempt++) {
    const text = await llm.draftTopicPost({ ...input, feedback });
    reasons = checkPostRules(text, "topic");
    if (reasons.length === 0) {
      const verdict = await llm.reviewPost({ text, topic: input.topic, profile: input.profile });
      if (verdict.pass) return { ok: true, text };
      reasons = verdict.reasons;
    }
    feedback = { previousDraft: text, reasons };
  }
  return { ok: false, reasons };
}
