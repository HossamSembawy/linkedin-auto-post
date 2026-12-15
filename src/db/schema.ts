import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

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
});
