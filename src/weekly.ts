import type { Job, JobSource } from "./app";
import { addDays, cairoLocalToInstant, toCairoLocal, type CalendarDay } from "./cairo-time";
import type { Db } from "./db";
import { makeCard } from "./card";
import { draftCheckedPost, MAX_REWRITES } from "./drafting";
import type { LlmPort } from "./llm";
import type { Notifier } from "./notifier";
import { loadProfile } from "./settings";
import { claimForDrafting, insertSlots, pickTopic, plannedTopicSlotsBetween, postsBefore, updateSlot } from "./slots";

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

/** The open-to-work closing line goes on one post in this many, counted across history. */
const OPEN_TO_WORK_EVERY = 8;

/**
 * Draft the week's planned topic slots. A claimed job is never retried, so every exit path
 * settles each slot: it ends awaiting approval or skipped with a reason, never left behind.
 */
export async function draftWeek(db: Db, llm: LlmPort, notifier: Notifier, sunday: CalendarDay): Promise<void> {
  const weekStart = at(sunday, 0);
  const weekEnd = at(addDays(sunday, 7), 0);
  const triedTopicIds: number[] = []; // a topic that just failed must not go to the next slot
  let drafted = 0;
  const profile = await loadProfile(db);

  for (const slot of await plannedTopicSlotsBetween(db, weekStart, weekEnd)) {
    try {
      if (!(await claimForDrafting(db, slot.id))) continue; // the owner skipped it meanwhile
      const topic = await pickTopic(db, triedTopicIds);
      if (!topic) {
        const reason = "No unused topics left. Add more topics.";
        await updateSlot(db, slot.id, { state: "skipped", skipReason: reason });
        await notifier.draftingFailed(slot.scheduledAt, reason);
        continue;
      }
      triedTopicIds.push(topic.id);
      const openToWork = (await postsBefore(db, slot.scheduledAt)) % OPEN_TO_WORK_EVERY === OPEN_TO_WORK_EVERY - 1;
      await updateSlot(db, slot.id, { topicId: topic.id, openToWork });
      const draft = await draftCheckedPost(llm, { topic: topic.text, openToWork, profile });
      if (!draft.ok) {
        const reason = `Safety check failed after ${MAX_REWRITES} rewrites: ${draft.reasons.join(" ")}`;
        await updateSlot(db, slot.id, { state: "skipped", skipReason: reason });
        await notifier.draftingFailed(slot.scheduledAt, reason);
        continue;
      }
      // A card that cannot be made must not throw away a draft that passed every check:
      // the owner is told, and can make the card from the queue.
      const card = await makeCard(llm, { postText: draft.text, topic: topic.text }).catch(async (err: unknown) => {
        console.error(`card for slot ${slot.id} failed`, err);
        await notifier.cardFailed(slot.scheduledAt, err instanceof Error ? err.message : String(err));
        return null;
      });
      await updateSlot(db, slot.id, {
        state: "awaiting_approval",
        draftText: draft.text,
        ...(card ? { cardContent: card.content, cardImage: card.png } : {}),
      });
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
