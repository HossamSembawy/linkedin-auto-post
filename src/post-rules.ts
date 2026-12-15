import type { SlotKind } from "./db/schema";

export const MIN_WORDS = 80;
export const MAX_WORDS = 150;
export const HASHTAG_COUNT = 3;
/** Every hs.dhikr post links here, exactly once. Topic posts may carry no link at all. */
export const INSTAGRAM_URL = "https://www.instagram.com/hs.dhikr";
/** Phrases that must never appear in a post (compared ignoring case). */
export const BANNED_PHRASES = ["vibe coded", "vibe coding"] as const;

const HASHTAG = /(?<![\p{L}\p{N}_&])#[\p{L}\p{N}_]+/gu;
// Deliberately not every "name.tld": that would reject ASP.NET or Socket.io. A link has a scheme, www. or a path.
const LINK = /https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|org|net|io|dev|app|ai|co|me|ly)\//i;

export const countWords = (text: string) => text.split(/\s+/).filter(Boolean).length;
/** Distinct hashtags: the same tag repeated three times is one hashtag. */
export const countHashtags = (text: string) =>
  new Set((text.match(HASHTAG) ?? []).map((tag) => tag.toLowerCase())).size;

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
  // "vibe-coded", "vibe  coded" and "vibecoded" are the same phrase.
  const spaced = text.toLowerCase().replace(/[\s_-]+/g, " ");
  const squashed = spaced.replace(/ /g, "");
  for (const phrase of BANNED_PHRASES) {
    if (spaced.includes(phrase) || squashed.includes(phrase.replace(/ /g, ""))) reasons.push(`It must not contain the phrase "${phrase}".`);
  }
  if (kind === "topic" && LINK.test(text)) {
    reasons.push("It must not contain links or web addresses.");
  }
  // "hs.dhikrXYZ" is a different address, so the link must end at a non-word character.
  if (kind === "hsdhikr" && text.split(INSTAGRAM_URL).slice(1).filter((rest) => !/^[\w.-]/.test(rest)).length !== 1) {
    reasons.push(`It must link to the hs.dhikr Instagram exactly once: ${INSTAGRAM_URL}`);
  }
  return reasons;
}
