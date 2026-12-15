import type { LlmPort } from "./llm";
import { DAY_MS } from "./clock";
import type { Db } from "./db";
import { draftCheckedHsDhikrPost } from "./drafting";
import { GithubError, type GithubPort } from "./github";
import type { DraftingProfile } from "./settings";
import { coveredAspects } from "./slots";

/** The commits of the past this many days are what the Wednesday post is written from. */
export const COMMIT_WINDOW_DAYS = 7;

/** Aspects of directing an AI to build an app. A week with no commits writes about one not yet covered. */
export const ASPECTS = [
  "how the author broke the app into small pieces the AI could build one at a time",
  "something the AI got wrong, and how the author noticed",
  "how the author checked the AI's work before trusting it",
  "how the author wrote instructions that were specific enough to get what they wanted",
  "how the author decided what to build first, and what to leave out",
  "how the author reviewed the code the AI wrote, and what they looked for",
  "how the author used tests to keep the AI honest",
  "how the author recovered when the AI took a wrong turn",
] as const;

/** The first aspect not covered yet; once all are covered, the one covered longest ago. */
export function nextAspect(covered: string[]): string {
  const uncovered = ASPECTS.find((a) => !covered.includes(a));
  if (uncovered) return uncovered;
  const lastUse = (a: string) => covered.lastIndexOf(a);
  return [...ASPECTS].sort((a, b) => lastUse(a) - lastUse(b))[0]!;
}

export type HsDhikrDraft =
  | { ok: true; text: string; aspect: string | null }
  | { ok: false; reasons: string[] };

/**
 * Draft the Wednesday post. Throws if GitHub cannot be read: the caller skips the slot and alerts.
 * `aspect` is set only when there were no commits, and that is what gets recorded as covered.
 */
export async function draftHsDhikr(
  db: Db,
  llm: LlmPort,
  github: GithubPort,
  input: { now: Date; openToWork: boolean; profile: DraftingProfile },
): Promise<HsDhikrDraft> {
  const commits = await github.recentCommits(new Date(input.now.getTime() - COMMIT_WINDOW_DAYS * DAY_MS)).catch((err: unknown) => {
    throw new GithubError(err instanceof Error ? err.message : String(err));
  });
  const aspect = commits.length === 0 ? nextAspect(await coveredAspects(db)) : undefined;
  const draft = await draftCheckedHsDhikrPost(llm, { commits, aspect, openToWork: input.openToWork, profile: input.profile });
  return draft.ok ? { ok: true, text: draft.text, aspect: aspect ?? null } : draft;
}
