import { eq } from "drizzle-orm";
import type { Db } from "./db";
import { jobRuns } from "./db/schema";

/**
 * Claim a job key. Returns true for exactly one caller per key, ever: the
 * primary key makes the insert atomic, so overlapping ticks cannot both win.
 */
export async function claimJob(db: Db, key: string, now: Date): Promise<boolean> {
  const claimed = await db
    .insert(jobRuns)
    .values({ jobKey: key, startedAt: now })
    .onConflictDoNothing()
    .returning({ jobKey: jobRuns.jobKey });
  return claimed.length > 0;
}

export async function finishJob(db: Db, key: string, now: Date): Promise<void> {
  await db.update(jobRuns).set({ finishedAt: now }).where(eq(jobRuns.jobKey, key));
}
