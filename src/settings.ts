import { eq } from "drizzle-orm";
import type { Db } from "./db";
import { settings } from "./db/schema";

export interface TargetRole {
  role: string;
  location: string;
  /** Terms recruiters search for; drafts work one or two in. */
  keywords: string[];
}

/** What the drafting LLM is told about the owner, beyond the topic. */
export interface DraftingProfile extends TargetRole {
  /** Posts the owner wrote, so drafts sound like them. */
  writingSamples: string[];
}

export const DEFAULT_PROFILE: DraftingProfile = {
  role: "junior backend developer",
  location: "Cairo or remote",
  keywords: ["Node.js", "Express", "PostgreSQL"],
  writingSamples: [],
};

const ROW_ID = 1;
export const MIN_SAMPLES = 3;
export const MAX_SAMPLES = 5;
const MAX_SAMPLE_CHARS = 3000;
const MAX_KEYWORDS = 10;
const MAX_FIELD_CHARS = 100;

/** The saved settings, or the defaults until the owner has saved some. */
export async function loadProfile(db: Db): Promise<DraftingProfile> {
  const [row] = await db.select().from(settings).where(eq(settings.id, ROW_ID));
  return row ? { ...row.targetRole, writingSamples: row.writingSamples } : DEFAULT_PROFILE;
}

export async function saveProfile(db: Db, profile: DraftingProfile): Promise<void> {
  const { writingSamples, ...targetRole } = profile;
  const row = { writingSamples, targetRole };
  await db.insert(settings).values({ id: ROW_ID, ...row }).onConflictDoUpdate({ target: settings.id, set: row });
}

export type ParsedProfile =
  | { ok: true; profile: DraftingProfile }
  /** `typed` is what the owner entered, lenient and unvalidated, to show back on the form. */
  | { ok: false; errors: string[]; typed: DraftingProfile };

/** Validate the settings form: blank sample boxes are ignored, keywords are comma-separated. */
export function parseProfileForm(body: Record<string, unknown>): ParsedProfile {
  const text = (value: unknown) => (typeof value === "string" ? value.replace(/\r\n/g, "\n").trim() : "");
  const rawSamples = Array.isArray(body.samples) ? body.samples : body.samples === undefined ? [] : [body.samples];
  const writingSamples = rawSamples.map(text).filter(Boolean);
  const oneLine = (value: unknown) => text(value).replace(/\s+/g, " "); // these go into the prompt: no line breaks
  const role = oneLine(body.role);
  const location = oneLine(body.location);
  const keywords = oneLine(body.keywords)
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);

  const errors: string[] = [];
  if (writingSamples.length < MIN_SAMPLES || writingSamples.length > MAX_SAMPLES) {
    errors.push(`Save ${MIN_SAMPLES} to ${MAX_SAMPLES} writing samples; you gave ${writingSamples.length}.`);
  }
  if (writingSamples.some((s) => s.length > MAX_SAMPLE_CHARS)) {
    errors.push(`Each writing sample must be at most ${MAX_SAMPLE_CHARS} characters.`);
  }
  if (!role || role.length > MAX_FIELD_CHARS) errors.push(`Give a target role of up to ${MAX_FIELD_CHARS} characters.`);
  if (!location || location.length > MAX_FIELD_CHARS) errors.push(`Give a location of up to ${MAX_FIELD_CHARS} characters.`);
  if (keywords.length < 1 || keywords.length > MAX_KEYWORDS) {
    errors.push(`Give 1 to ${MAX_KEYWORDS} keywords, separated by commas.`);
  }
  const profile = { role, location, keywords, writingSamples };
  return errors.length > 0 ? { ok: false, errors, typed: profile } : { ok: true, profile };
}
