import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** One row per job key that has been claimed; the primary key is the run-once guarantee. */
export const jobRuns = pgTable("job_runs", {
  jobKey: text("job_key").primaryKey(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
});
