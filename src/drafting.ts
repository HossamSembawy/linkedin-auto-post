import type { SlotKind } from "./db/schema";
import type { Commit } from "./github";
import type { DraftFeedback, LlmPort } from "./llm";
import { checkPostRules } from "./post-rules";
import type { DraftingProfile } from "./settings";

/** A failed draft is rewritten at most this many times before the slot is skipped. */
export const MAX_REWRITES = 2;

export type CheckedDraft = { ok: true; text: string } | { ok: false; reasons: string[] };

/**
 * Write a post that passes the safety check. The deterministic rules run first, and a draft that
 * breaks them is rewritten without spending an LLM verdict on it. Whatever fails, its reasons go
 * back to the writer for the next attempt.
 */
async function draftUntilChecked(
  llm: LlmPort,
  input: { kind: SlotKind; topic: string; profile: DraftingProfile; write(feedback: DraftFeedback | undefined): Promise<string> },
): Promise<CheckedDraft> {
  let feedback: DraftFeedback | undefined;
  let reasons: string[] = [];
  for (let attempt = 0; attempt <= MAX_REWRITES; attempt++) {
    const text = await input.write(feedback);
    reasons = checkPostRules(text, input.kind);
    if (reasons.length === 0) {
      const verdict = await llm.reviewPost({ text, topic: input.topic, profile: input.profile, kind: input.kind });
      if (verdict.pass) return { ok: true, text };
      reasons = verdict.reasons;
    }
    feedback = { previousDraft: text, reasons };
  }
  return { ok: false, reasons };
}

export function draftCheckedPost(
  llm: LlmPort,
  input: { topic: string; openToWork: boolean; profile: DraftingProfile },
): Promise<CheckedDraft> {
  return draftUntilChecked(llm, {
    kind: "topic",
    topic: input.topic,
    profile: input.profile,
    write: (feedback) => llm.draftTopicPost({ ...input, feedback }),
  });
}

/** What the reviewer is told the hs.dhikr post is about. */
export const HSDHIKR_TOPIC = "How the author directed an AI to build their own app, hs.dhikr";

export function draftCheckedHsDhikrPost(
  llm: LlmPort,
  input: { commits: Commit[]; aspect?: string; openToWork: boolean; profile: DraftingProfile },
): Promise<CheckedDraft> {
  return draftUntilChecked(llm, {
    kind: "hsdhikr",
    topic: HSDHIKR_TOPIC,
    profile: input.profile,
    write: (feedback) => llm.draftHsDhikrPost({ ...input, feedback }),
  });
}
