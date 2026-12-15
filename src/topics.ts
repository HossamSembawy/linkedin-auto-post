import { asc, eq, sql } from "drizzle-orm";
import type { Job, JobSource } from "./app";
import type { Db } from "./db";
import { appState, slots, topics } from "./db/schema";
import type { Notifier } from "./notifier";
import { unusedTopicFilter } from "./slots";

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
      held: sql<boolean>`exists (select 1 from ${slots} where ${slots.topicId} = ${topics.id} and ${slots.state} <> 'skipped')`,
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
 * Delete a topic that no post has used. A topic that skipped slots still point at is released
 * from them first; one that belongs to a live or published post stays, and can be turned off.
 */
export async function deleteTopic(db: Db, id: number): Promise<TopicChange> {
  const topic = await getTopic(db, id);
  if (!topic) return { ok: false, status: 404, message: "No such topic." };
  await db.update(slots).set({ topicId: null }).where(sql`${slots.topicId} = ${id} and ${slots.state} = 'skipped'`);
  const [ref] = await db.select({ id: slots.id }).from(slots).where(eq(slots.topicId, id)).limit(1);
  if (ref) {
    return { ok: false, status: 409, message: "This topic belongs to a post, so it can't be deleted. Turn it off instead." };
  }
  await db.delete(topics).where(eq(topics.id, id));
  return { ok: true };
}

const ALERT_KEY = "low-topic-alert";
interface AlertState {
  /** True from the moment the alert fires until the list is topped up to the threshold again. */
  alerted: boolean;
  /** Counts alerts sent; part of each job key so every alert and re-arm is its own run-once job. */
  epoch: number;
}

async function loadAlertState(db: Db): Promise<AlertState> {
  const [row] = await db.select().from(appState).where(eq(appState.key, ALERT_KEY));
  return row ? (JSON.parse(row.value) as AlertState) : { alerted: false, epoch: 0 };
}

async function saveAlertState(db: Db, state: AlertState): Promise<void> {
  const value = JSON.stringify(state);
  await db.insert(appState).values({ key: ALERT_KEY, value }).onConflictDoUpdate({ target: appState.key, set: { value } });
}

/** Alert once when the unused topics drop below the threshold; re-arm once the list is topped up. */
export function topicAlertJobs(deps: { db: Db; notifier: Notifier }): JobSource {
  const { db, notifier } = deps;
  return async () => {
    const [count, state] = await Promise.all([unusedTopicCount(db), loadAlertState(db)]);
    const jobs: Job[] = [];
    if (count < LOW_TOPIC_THRESHOLD && !state.alerted) {
      jobs.push({
        key: `low-topics-alert:${state.epoch}`,
        run: async () => {
          await notifier.lowTopics(count);
          await saveAlertState(db, { alerted: true, epoch: state.epoch + 1 });
        },
      });
    } else if (count >= LOW_TOPIC_THRESHOLD && state.alerted) {
      jobs.push({ key: `low-topics-rearm:${state.epoch}`, run: () => saveAlertState(db, { alerted: false, epoch: state.epoch }) });
    }
    return jobs;
  };
}
