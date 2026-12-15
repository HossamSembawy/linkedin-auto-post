import { and, asc, eq, gte, isNotNull, isNull, ne, notInArray } from "drizzle-orm";
import type { Db } from "./db";
import { slots, topics, type SlotKind, type SlotState } from "./db/schema";

export interface NewSlot {
  kind: SlotKind;
  scheduledAt: Date;
}

/** Create slots that don't exist yet; slots are unique by scheduled time, so re-planning is harmless. */
export async function insertSlots(db: Db, newSlots: NewSlot[]): Promise<void> {
  await db.insert(slots).values(newSlots).onConflictDoNothing();
}

export async function plannedTopicSlots(db: Db, from: Date, to: Date) {
  return db
    .select()
    .from(slots)
    .where(
      and(eq(slots.kind, "topic"), eq(slots.state, "planned"), gte(slots.scheduledAt, from)),
    )
    .orderBy(asc(slots.scheduledAt))
    .then((rows) => rows.filter((row) => row.scheduledAt < to));
}

/** Next enabled, never-published topic that isn't already assigned to a live slot. */
export async function pickTopic(db: Db) {
  const [topic] = await db
    .select()
    .from(topics)
    .where(
      and(
        eq(topics.enabled, true),
        isNull(topics.usedAt),
        notInArray(
          topics.id,
          db
            .select({ id: slots.topicId })
            .from(slots)
            .where(and(isNotNull(slots.topicId), ne(slots.state, "skipped"))),
        ),
      ),
    )
    .orderBy(asc(topics.id))
    .limit(1);
  return topic ?? null;
}

export async function updateSlot(
  db: Db,
  id: number,
  change: Partial<{ state: SlotState; topicId: number; draftText: string; skipReason: string }>,
): Promise<void> {
  await db.update(slots).set(change).where(eq(slots.id, id));
}

/** Slots from a day ago onwards, with their topic text, for the dashboard queue. */
export async function listQueue(db: Db, now: Date) {
  const since = new Date(now.getTime() - 24 * 3600 * 1000);
  return db
    .select({
      id: slots.id,
      kind: slots.kind,
      scheduledAt: slots.scheduledAt,
      state: slots.state,
      draftText: slots.draftText,
      skipReason: slots.skipReason,
      topic: topics.text,
    })
    .from(slots)
    .leftJoin(topics, eq(slots.topicId, topics.id))
    .where(gte(slots.scheduledAt, since))
    .orderBy(asc(slots.scheduledAt));
}

export type QueueItem = Awaited<ReturnType<typeof listQueue>>[number];
