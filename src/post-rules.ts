import type { SlotKind } from "./db/schema";

export const MIN_WORDS = 80;
export const MAX_WORDS = 150;
export const HASHTAG_COUNT = 3;
/** Phrases that must never appear in a post (compared ignoring case). */
export const BANNED_PHRASES = ["vibe coded", "vibe coding"] as const;

const HASHTAG = /(?<![\p{L}\p{N}_&])#[\p{L}\p{N}_]+/gu;
const LINK = /https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|org|net|io|dev|app|ai|co|me|ly)\b/i;

export const countWords = (text: string) => text.split(/\s+/).filter(Boolean).length;
export const countHashtags = (text: string) => text.match(HASHTAG)?.length ?? 0;

/**
 * The deterministic format rules, as the reasons a text breaks them (empty when it passes).
 * One check for everything that needs it: generated drafts, and the owner's own edits.
 */
export function checkPostRules(text: string, kind: SlotKind = "topic"): string[] {
  const reasons: string[] = [];
  const words = countWords(text);
  if (words < MIN_WORDS || words > MAX_WORDS) {
    reasons.push(`It must be ${MIN_WORDS} to ${MAX_WORDS} words; it has ${words}.`);
  }
  const hashtags = countHashtags(text);
  if (hashtags !== HASHTAG_COUNT) {
    reasons.push(`It must have exactly ${HASHTAG_COUNT} hashtags; it has ${hashtags}.`);
  }
  const lower = text.toLowerCase();
  for (const phrase of BANNED_PHRASES) {
    if (lower.includes(phrase)) reasons.push(`It must not contain the phrase "${phrase}".`);
  }
  if (kind === "topic" && LINK.test(text)) {
    reasons.push("It must not contain links or web addresses.");
  }
  return reasons;
}
