import type { Job, JobSource } from "./app";
import { addDays, cairoLocalToInstant, toCairoLocal, type CalendarDay } from "./cairo-time";
import { DAY_MS } from "./clock";
import type { Db } from "./db";
import type { LlmPort } from "./llm";
import type { Notifier } from "./notifier";
import { insertSlots, pickTopic, plannedTopicSlotsBetween, updateSlot } from "./slots";

/** Offsets from the week's Sunday: Sunday and Tuesday topic posts, Wednesday hs.dhikr. */
const WEEK_PLAN = [
  { offset: 0, kind: "topic" },
  { offset: 2, kind: "topic" },
  { offset: 3, kind: "hsdhikr" },
] as const;

const PUBLISH_HOUR = 9;
const DRAFT_HOUR = 18; // Friday, two days before the Sunday

/** The first Sunday strictly after today in Cairo: the start of the week being prepared. */
export function nextSunday(now: Date): CalendarDay {
  const today = toCairoLocal(now);
  return addDays(today, 7 - today.weekday);
}

const dayKey = (d: CalendarDay) =>
  `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;

const at = (day: CalendarDay, hour: number) => cairoLocalToInstant({ ...day, hour, minute: 0 });

export function draftDueAt(sunday: CalendarDay): Date {
  return at(addDays(sunday, -2), DRAFT_HOUR);
}

export async function planWeek(db: Db, sunday: CalendarDay): Promise<void> {
  await insertSlots(
    db,
    WEEK_PLAN.map(({ offset, kind }) => ({ kind, scheduledAt: at(addDays(sunday, offset), PUBLISH_HOUR) })),
  );
}

/**
 * About one post in eight closes with the open-to-work line: the Tuesday post of every fourth
 * week. Decided from the slot's date alone, so it is stable across retries and restarts.
 */
export function wantsOpenToWorkLine(scheduledAt: Date): boolean {
  const day = toCairoLocal(scheduledAt);
  if (day.weekday !== 2) return false;
  const daysSinceEpoch = Date.UTC(day.year, day.month - 1, day.day) / DAY_MS;
  return Math.floor(daysSinceEpoch / 7) % 4 === 0;
}

/**
 * Draft the week's planned topic slots. A claimed job is never retried, so every exit path
 * settles each slot: it ends awaiting approval or skipped with a reason, never left behind.
 */
export async function draftWeek(db: Db, llm: LlmPort, notifier: Notifier, sunday: CalendarDay): Promise<void> {
  const weekStart = at(sunday, 0);
  const weekEnd = at(addDays(sunday, 7), 0);
  const triedTopicIds: number[] = []; // a topic that just failed must not go to the next slot
  let drafted = 0;

  for (const slot of await plannedTopicSlotsBetween(db, weekStart, weekEnd)) {
    try {
      const topic = await pickTopic(db, triedTopicIds);
      if (!topic) {
        const reason = "No unused topics left. Add more topics.";
        await updateSlot(db, slot.id, { state: "skipped", skipReason: reason });
        await notifier.draftingFailed(slot.scheduledAt, reason);
        continue;
      }
      triedTopicIds.push(topic.id);
      await updateSlot(db, slot.id, { state: "drafting", topicId: topic.id });
      const draftText = await llm.draftTopicPost({
        topic: topic.text,
        openToWork: wantsOpenToWorkLine(slot.scheduledAt),
      });
      await updateSlot(db, slot.id, { state: "awaiting_approval", draftText });
      drafted++;
    } catch (err) {
      console.error(`drafting slot ${slot.id} failed`, err);
      const reason = err instanceof Error ? err.message : String(err);
      await updateSlot(db, slot.id, { state: "skipped", skipReason: `Drafting failed: ${reason}` });
      await notifier.draftingFailed(slot.scheduledAt, reason);
    }
  }
  if (drafted > 0) await notifier.draftsReady(drafted);
}

/** Jobs for the coming week: plan its slots on any tick, draft them from Friday 18:00 Cairo. */
export function weeklyJobs(deps: { db: Db; llm: LlmPort; notifier: Notifier }): JobSource {
  return (now) => {
    const sunday = nextSunday(now);
    const week = dayKey(sunday);
    const jobs: Job[] = [{ key: `plan-week:${week}`, run: () => planWeek(deps.db, sunday) }];
    if (now >= draftDueAt(sunday)) {
      jobs.push({
        key: `draft-week:${week}`,
        run: async () => {
          await planWeek(deps.db, sunday); // idempotent: guards against the plan job having failed
          await draftWeek(deps.db, deps.llm, deps.notifier, sunday);
        },
      });
    }
    return jobs;
  };
}
