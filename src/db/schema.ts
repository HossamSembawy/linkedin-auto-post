import type { CardContent } from "../card";
import type { TargetRole } from "../settings";
import { boolean, customType, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

/** Binary data (the card PNG). node-postgres returns a Buffer and PGlite a Uint8Array; normalise to Buffer. */
const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (value) => Buffer.from(value),
  toDriver: (value) => value,
});

/** One row per job key that has been claimed; the primary key is the run-once guarantee. */
export const jobRuns = pgTable("job_runs", {
  jobKey: text("job_key").primaryKey(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
});

/** The owner's current LinkedIn access token. Always at most one row (id = 1); each login replaces it. */
export const linkedinCredentials = pgTable("linkedin_credentials", {
  id: integer("id").primaryKey(),
  encryptedToken: text("encrypted_token").notNull(),
  issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  /** Set when LinkedIn rejects the token; cleared by the next login. Publishing stops while set. */
  invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
});

export const SLOT_KINDS = ["topic", "hsdhikr"] as const;
export type SlotKind = (typeof SLOT_KINDS)[number];

/** The slot lifecycle from the spec. Later tickets add the transitions out of awaiting_approval. */
export const SLOT_STATES = [
  "planned",
  "drafting",
  "awaiting_approval",
  "approved",
  "publishing",
  "published",
  "skipped",
  "missed",
  "failed",
] as const;
export type SlotState = (typeof SLOT_STATES)[number];

export const topics = pgTable("topics", {
  id: serial("id").primaryKey(),
  text: text("text").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  /** Set when a post on this topic is published; a used topic is never picked again. */
  usedAt: timestamp("used_at", { withTimezone: true }),
});

export const slots = pgTable(
  "slots",
  {
    id: serial("id").primaryKey(),
    kind: text("kind").$type<SlotKind>().notNull(),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
    state: text("state").$type<SlotState>().notNull().default("planned"),
    topicId: integer("topic_id").references(() => topics.id),
    draftText: text("draft_text"),
    /** Whether the draft closes with the open-to-work line; decided once, when it is drafted. */
    openToWork: boolean("open_to_work").notNull().default(false),
    /** For an hs.dhikr post written from no commits: the aspect of directing the AI it covers. Null otherwise. */
    aspect: text("aspect"),
    /** What the image card shows, including its alt text; the rendered PNG is in `cardImage`. */
    cardContent: jsonb("card_content").$type<CardContent>(),
    cardImage: bytea("card_image"),
    /** Why a slot did not go out (skipped, missed or failed), shown in the queue. */
    skipReason: text("skip_reason"),
    /** LinkedIn's URN for the published post, e.g. urn:li:share:123. */
    linkedinPostId: text("linkedin_post_id"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("slots_scheduled_at_unique").on(table.scheduledAt)],
);

/** The owner's settings. At most one row (id = 1); no row means the defaults apply. */
export const settings = pgTable("settings", {
  id: integer("id").primaryKey(),
  writingSamples: jsonb("writing_samples").$type<string[]>().notNull(),
  targetRole: jsonb("target_role").$type<TargetRole>().notNull(),
});

/** Small key/value state the app keeps for itself, e.g. whether the low-topic alert has already fired. */
export const appState = pgTable("app_state", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
