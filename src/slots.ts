import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, notInArray, sql } from "drizzle-orm";
import { DAY_MS } from "./clock";
import type { Db } from "./db";
import type { CardContent, MadeCard } from "./card";
import { slots, topics, type SlotKind, type SlotState } from "./db/schema";

export interface NewSlot {
  kind: SlotKind;
  scheduledAt: Date;
}

/** Create slots that don't exist yet; slots are unique by scheduled time, so re-planning is harmless. */
export async function insertSlots(db: Db, newSlots: NewSlot[]): Promise<void> {
  await db.insert(slots).values(newSlots).onConflictDoNothing();
}

/** Slots still waiting for a draft whose time falls in [from, to). */
export async function plannedSlotsBetween(db: Db, from: Date, to: Date) {
  return db
    .select()
    .from(slots)
    .where(
      and(
        eq(slots.state, "planned"),
        gte(slots.scheduledAt, from),
        lt(slots.scheduledAt, to),
      ),
    )
    .orderBy(asc(slots.scheduledAt));
}

/** Slots in these states never published, so they no longer hold their topic. */
export const RELEASED_STATES: SlotState[] = ["skipped", "missed", "failed"];

/** A topic that can still be picked: enabled, never published, and not already given to a live slot. */
export const unusedTopicFilter = (db: Db) =>
  and(
    eq(topics.enabled, true),
    isNull(topics.usedAt),
    notInArray(
      topics.id,
      db
        .select({ id: slots.topicId })
        .from(slots)
        .where(and(isNotNull(slots.topicId), notInArray(slots.state, RELEASED_STATES))),
    ),
  );

/**
 * Next unused topic. `alsoExclude` lets a caller skip topics it has already tried in this run.
 */
export async function pickTopic(db: Db, alsoExclude: number[] = []) {
  const [topic] = await db
    .select()
    .from(topics)
    .where(and(unusedTopicFilter(db), alsoExclude.length ? notInArray(topics.id, alsoExclude) : undefined))
    // Rotate: topics given to fewer slots first, so skipped drafts don't make the same topic return at once.
    .orderBy(asc(sql`(select count(*) from "slots" s where s."topic_id" = "topics"."id")`), asc(topics.id))
    .limit(1);
  return topic ?? null;
}

export async function updateSlot(
  db: Db,
  id: number,
  change: Partial<{
    state: SlotState;
    topicId: number;
    draftText: string;
    openToWork: boolean;
    aspect: string;
    cardContent: CardContent;
    cardImage: Buffer;
    skipReason: string;
    linkedinPostId: string;
    publishedAt: Date;
  }>,
): Promise<void> {
  await db.update(slots).set(change).where(eq(slots.id, id));
}

/** Slots from a day ago onwards, with their topic text, for the dashboard queue. */
export async function listQueue(db: Db, now: Date) {
  const since = new Date(now.getTime() - DAY_MS);
  return db
    .select({
      id: slots.id,
      kind: slots.kind,
      scheduledAt: slots.scheduledAt,
      state: slots.state,
      draftText: slots.draftText,
      cardContent: slots.cardContent,
      skipReason: slots.skipReason,
      linkedinPostId: slots.linkedinPostId,
      topic: topics.text,
    })
    .from(slots)
    .leftJoin(topics, eq(slots.topicId, topics.id))
    .where(gte(slots.scheduledAt, since))
    .orderBy(asc(slots.scheduledAt));
}

export type QueueItem = Awaited<ReturnType<typeof listQueue>>[number];

export async function getSlot(db: Db, id: number) {
  const [slot] = await db.select().from(slots).where(eq(slots.id, id));
  return slot ?? null;
}

/** Move one slot between states only if it is still in `from`; true if this call made the move. */
async function transition(db: Db, id: number, from: SlotState, to: SlotState, extra?: { before?: Date }) {
  const moved = await db
    .update(slots)
    .set({ state: to })
    .where(
      and(
        eq(slots.id, id),
        eq(slots.state, from),
        extra?.before ? gt(slots.scheduledAt, extra.before) : undefined,
      ),
    )
    .returning({ id: slots.id });
  return moved.length > 0;
}

/** Approve a draft. Only a draft awaiting approval whose slot time is still ahead can be approved. */
export const approveSlot = (db: Db, id: number, now: Date) =>
  transition(db, id, "awaiting_approval", "approved", { before: now });

/** Take an approval back. Only an approved slot whose time is still ahead can be un-approved. */
export const unapproveSlot = (db: Db, id: number, now: Date) =>
  transition(db, id, "approved", "awaiting_approval", { before: now });

/** States in which the owner can still change a draft: it exists and has not started publishing. */
export const EDITABLE_STATES: SlotState[] = ["awaiting_approval", "approved"];
const SKIPPABLE_STATES: SlotState[] = ["planned", "awaiting_approval", "approved"];

/**
 * Replace an editable draft and put the slot back to awaiting approval (an approval was for the
 * old text). Only while the slot time is still ahead; false if the slot has moved on meanwhile.
 */
export async function replaceDraft(
  db: Db,
  id: number,
  now: Date,
  change: { draftText: string; topicId?: number; card?: MadeCard },
): Promise<boolean> {
  const { card, ...rest } = change;
  const done = await db
    .update(slots)
    .set({ ...rest, ...(card ? { cardContent: card.content, cardImage: card.png } : {}), state: "awaiting_approval" })
    .where(and(eq(slots.id, id), inArray(slots.state, EDITABLE_STATES), gt(slots.scheduledAt, now)))
    .returning({ id: slots.id });
  return done.length > 0;
}

/** Replace only the card, with the same rules and the same return to awaiting approval as a new draft. */
export async function replaceCard(db: Db, id: number, now: Date, card: MadeCard): Promise<boolean> {
  const done = await db
    .update(slots)
    .set({ cardContent: card.content, cardImage: card.png, state: "awaiting_approval" })
    .where(and(eq(slots.id, id), inArray(slots.state, EDITABLE_STATES), gt(slots.scheduledAt, now)))
    .returning({ id: slots.id });
  return done.length > 0;
}

/** A slot's card: the PNG and what it shows. Kept apart from the slot rows so listing the queue never loads images. */
export async function getCard(db: Db, id: number): Promise<{ png: Buffer; content: CardContent } | null> {
  const [row] = await db.select({ png: slots.cardImage, content: slots.cardContent }).from(slots).where(eq(slots.id, id));
  return row?.png && row.content ? { png: row.png, content: row.content } : null;
}

/** The owner skips a slot. Only before its time and before a draft is in flight or published. */
export async function skipSlot(db: Db, id: number, now: Date, reason: string): Promise<boolean> {
  const done = await db
    .update(slots)
    .set({ state: "skipped", skipReason: reason })
    .where(and(eq(slots.id, id), inArray(slots.state, SKIPPABLE_STATES), gt(slots.scheduledAt, now)))
    .returning({ id: slots.id });
  return done.length > 0;
}

export async function getTopic(db: Db, id: number) {
  const [topic] = await db.select().from(topics).where(eq(topics.id, id));
  return topic ?? null;
}

/** Claim a planned slot for drafting: exactly one caller wins, so a slot the owner skipped is never drafted. */
export const claimForDrafting = (db: Db, id: number) => transition(db, id, "planned", "drafting");

/** Claim an approved slot for publishing: exactly one caller wins. */
export const claimForPublishing = (db: Db, id: number) => transition(db, id, "approved", "publishing");

/** Slots whose time has come and that haven't been settled yet. */
export async function slotIdsDueForSettling(db: Db, now: Date): Promise<number[]> {
  const rows = await db
    .select({ id: slots.id })
    .from(slots)
    .where(
      and(
        lte(slots.scheduledAt, now),
        inArray(slots.state, ["planned", "drafting", "awaiting_approval", "approved"]),
      ),
    )
    .orderBy(asc(slots.scheduledAt));
  return rows.map((row) => row.id);
}

/** Drafts awaiting approval whose slot time falls in (from, to]. */
export async function awaitingApprovalBetween(db: Db, from: Date, to: Date) {
  return db
    .select()
    .from(slots)
    .where(and(eq(slots.state, "awaiting_approval"), gt(slots.scheduledAt, from), lte(slots.scheduledAt, to)))
    .orderBy(asc(slots.scheduledAt));
}

/**
 * How many posts come before `scheduledAt` in the pipeline: published ones and live drafts that
 * will be, in time order. The open-to-work line goes on every eighth, counted from this history.
 */
export async function postsBefore(db: Db, scheduledAt: Date): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(slots)
    .where(
      and(
        lt(slots.scheduledAt, scheduledAt),
        inArray(slots.state, ["awaiting_approval", "approved", "publishing", "published"]),
      ),
    );
  return row?.n ?? 0;
}

export async function markTopicUsed(db: Db, topicId: number, now: Date): Promise<void> {
  await db.update(topics).set({ usedAt: now }).where(eq(topics.id, topicId));
}

export async function listPublished(db: Db) {
  return db
    .select({
      id: slots.id,
      publishedAt: slots.publishedAt,
      linkedinPostId: slots.linkedinPostId,
      draftText: slots.draftText,
      topic: topics.text,
    })
    .from(slots)
    .leftJoin(topics, eq(slots.topicId, topics.id))
    .where(eq(slots.state, "published"))
    .orderBy(desc(slots.publishedAt));
}

export type PublishedPost = Awaited<ReturnType<typeof listPublished>>[number];

/** Aspects of directing the AI that a live hs.dhikr post (or one still going out) has covered. A slot that never published covers nothing. */
export async function coveredAspects(db: Db): Promise<string[]> {
  const rows = await db
    .select({ aspect: slots.aspect })
    .from(slots)
    .where(and(isNotNull(slots.aspect), notInArray(slots.state, RELEASED_STATES)))
    .orderBy(asc(slots.scheduledAt));
  return rows.flatMap((r) => (r.aspect ? [r.aspect] : []));
}
