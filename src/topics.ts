import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { JobSource } from "./app";
import type { Db } from "./db";
import { appState, slots, topics } from "./db/schema";
import type { Notifier } from "./notifier";
import { RELEASED_STATES, unusedTopicFilter } from "./slots";

/** The owner is alerted when fewer than this many unused topics remain. */
export const LOW_TOPIC_THRESHOLD = 10;

export type TopicStatus = "unused" | "in-use" | "used" | "off";

export interface TopicRow {
  id: number;
  text: string;
  status: TopicStatus;
}

/** Every topic with where it stands: used (published), off, in use (given to a live post) or unused. */
export async function listTopics(db: Db): Promise<TopicRow[]> {
  const rows = await db
    .select({
      id: topics.id,
      text: topics.text,
      enabled: topics.enabled,
      used: sql<boolean>`${topics.usedAt} is not null`,
      held: sql<boolean>`exists (select 1 from "slots" s where s."topic_id" = "topics"."id" and s."state" not in ('skipped', 'missed', 'failed'))`,
    })
    .from(topics)
    .orderBy(asc(topics.id));
  return rows.map((r) => ({
    id: r.id,
    text: r.text,
    status: r.used ? "used" : !r.enabled ? "off" : r.held ? "in-use" : "unused",
  }));
}

export async function unusedTopicCount(db: Db): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(topics).where(unusedTopicFilter(db));
  return row?.n ?? 0;
}

export type TopicChange = { ok: true } | { ok: false; status: 409 | 422 | 404; message: string };

const clean = (text: string) => text.replace(/\s+/g, " ").trim();
const MAX_TOPIC_CHARS = 200;

async function textProblem(db: Db, text: string, exceptId?: number): Promise<TopicChange | null> {
  if (!text) return { ok: false, status: 422, message: "A topic can't be blank." };
  if (text.length > MAX_TOPIC_CHARS) {
    return { ok: false, status: 422, message: `A topic can be at most ${MAX_TOPIC_CHARS} characters.` };
  }
  const existing = await db.select({ id: topics.id, text: topics.text }).from(topics);
  if (existing.some((t) => t.id !== exceptId && t.text.toLowerCase() === text.toLowerCase())) {
    return { ok: false, status: 409, message: "That topic is already in the list." };
  }
  return null;
}

export async function addTopic(db: Db, rawText: string): Promise<TopicChange> {
  const text = clean(rawText);
  const problem = await textProblem(db, text);
  if (problem) return problem;
  await db.insert(topics).values({ text });
  return { ok: true };
}

async function getTopic(db: Db, id: number) {
  const [topic] = await db.select().from(topics).where(eq(topics.id, id));
  return topic ?? null;
}

export async function editTopic(db: Db, id: number, rawText: string): Promise<TopicChange> {
  const topic = await getTopic(db, id);
  if (!topic) return { ok: false, status: 404, message: "No such topic." };
  if (topic.usedAt) return { ok: false, status: 409, message: "This topic has been published, so it can't be edited." };
  const text = clean(rawText);
  const problem = await textProblem(db, text, id);
  if (problem) return problem;
  await db.update(topics).set({ text }).where(eq(topics.id, id));
  return { ok: true };
}

export async function toggleTopic(db: Db, id: number): Promise<TopicChange> {
  const topic = await getTopic(db, id);
  if (!topic) return { ok: false, status: 404, message: "No such topic." };
  await db.update(topics).set({ enabled: !topic.enabled }).where(eq(topics.id, id));
  return { ok: true };
}

/**
 * Delete a topic that no post is using. Slots that were skipped, missed or failed let go of it
 * first; one that belongs to a live or published post stays, and can be turned off instead.
 */
export async function deleteTopic(db: Db, id: number): Promise<TopicChange> {
  const topic = await getTopic(db, id);
  if (!topic) return { ok: false, status: 404, message: "No such topic." };
  const belongsToPost: TopicChange = {
    ok: false,
    status: 409,
    message: "This topic belongs to a post, so it can't be deleted. Turn it off instead.",
  };
  try {
    await db.update(slots).set({ topicId: null }).where(and(eq(slots.topicId, id), inArray(slots.state, RELEASED_STATES)));
    await db.delete(topics).where(eq(topics.id, id)); // the foreign key refuses it while a live or published post holds it
  } catch {
    return belongsToPost;
  }
  return { ok: true };
}

const ALERT_KEY = "low-topic-alert";
/** "alerted" from the moment the alert fires until the list is topped up to the threshold again. */
type AlertState = "clear" | "alerted";

/**
 * Atomically move the alert state `from` -> `to`; true only for the caller that made the move.
 * The row is created as "clear" on first use. Compare-and-set, not a run-once job key, so a failure
 * halfway never leaves the alert permanently stuck.
 */
async function swapAlertState(db: Db, from: AlertState, to: AlertState): Promise<boolean> {
  await db.insert(appState).values({ key: ALERT_KEY, value: "clear" }).onConflictDoNothing();
  const moved = await db
    .update(appState)
    .set({ value: to })
    .where(and(eq(appState.key, ALERT_KEY), eq(appState.value, from)))
    .returning({ key: appState.key });
  return moved.length > 0;
}

async function loadAlertState(db: Db): Promise<AlertState> {
  const [row] = await db.select().from(appState).where(eq(appState.key, ALERT_KEY));
  return row?.value === "alerted" ? "alerted" : "clear";
}

/**
 * Alert once when the unused topics drop below the threshold; re-arm once the list is topped up.
 * Each check is its own job (keyed by the tick time) that claims the state change before acting.
 */
export function topicAlertJobs(deps: { db: Db; notifier: Notifier }): JobSource {
  const { db, notifier } = deps;
  return async (now) => {
    const [count, state] = await Promise.all([unusedTopicCount(db), loadAlertState(db)]);
    const key = `topic-alert-check:${now.toISOString()}`;
    if (count < LOW_TOPIC_THRESHOLD && state === "clear") {
      return [{ key, run: async () => void ((await swapAlertState(db, "clear", "alerted")) && (await notifier.lowTopics(count))) }];
    }
    if (count >= LOW_TOPIC_THRESHOLD && state === "alerted") {
      return [{ key, run: async () => void (await swapAlertState(db, "alerted", "clear")) }];
    }
    return [];
  };
}
