import type { Job, JobSource } from "./app";
import { addDays, cairoLocalToInstant, toCairoLocal, type CalendarDay } from "./cairo-time";
import type { Db } from "./db";
import { makeCard } from "./card";
import { draftCheckedPost, HSDHIKR_TOPIC, MAX_REWRITES } from "./drafting";
import { GithubError, type GithubPort } from "./github";
import { draftHsDhikr, type HsDhikrDraft } from "./hsdhikr";
import type { LlmPort } from "./llm";
import type { Notifier } from "./notifier";
import { loadProfile } from "./settings";
import { claimForDrafting, insertSlots, pickTopic, plannedSlotsBetween, postsBefore, updateSlot } from "./slots";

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
 * A card that cannot be made must not throw away a draft that passed every check:
 * the owner is told, and can make the card from the queue.
 */
async function cardFor(llm: LlmPort, notifier: Notifier, slot: { id: number; scheduledAt: Date }, postText: string, topic: string) {
  return makeCard(llm, { postText, topic }).catch(async (err: unknown) => {
    console.error(`card for slot ${slot.id} failed`, err);
    await notifier.cardFailed(slot.scheduledAt, err instanceof Error ? err.message : String(err));
    return null;
  });
}

/**
 * Draft the week's planned slots: the topic posts, and the Wednesday hs.dhikr post from the week's
 * commits. A claimed job is never retried, so every exit path settles each slot: it ends awaiting
 * approval or skipped with a reason, never left behind.
 */
export async function draftWeek(
  db: Db,
  deps: { llm: LlmPort; github: GithubPort; notifier: Notifier },
  sunday: CalendarDay,
  now: Date,
): Promise<void> {
  const { llm, github, notifier } = deps;
  const weekStart = at(sunday, 0);
  const weekEnd = at(addDays(sunday, 7), 0);
  const triedTopicIds: number[] = []; // a topic that just failed must not go to the next slot
  let drafted = 0;
  const profile = await loadProfile(db);

  const skip = async (slot: { id: number; scheduledAt: Date }, reason: string, stored = reason) => {
    await updateSlot(db, slot.id, { state: "skipped", skipReason: stored });
    await notifier.draftingFailed(slot.scheduledAt, reason);
  };

  for (const slot of await plannedSlotsBetween(db, weekStart, weekEnd)) {
    try {
      if (!(await claimForDrafting(db, slot.id))) continue; // the owner skipped it meanwhile
      const openToWork = (await postsBefore(db, slot.scheduledAt)) % OPEN_TO_WORK_EVERY === OPEN_TO_WORK_EVERY - 1;
      let text: string;
      let subject: string;
      let aspect: string | null = null;

      if (slot.kind === "topic") {
        const topic = await pickTopic(db, triedTopicIds);
        if (!topic) {
          await skip(slot, "No unused topics left. Add more topics.");
          continue;
        }
        triedTopicIds.push(topic.id);
        await updateSlot(db, slot.id, { topicId: topic.id, openToWork });
        const draft = await draftCheckedPost(llm, { topic: topic.text, openToWork, profile });
        if (!draft.ok) {
          await skip(slot, `Safety check failed after ${MAX_REWRITES} rewrites: ${draft.reasons.join(" ")}`);
          continue;
        }
        text = draft.text;
        subject = topic.text;
      } else {
        await updateSlot(db, slot.id, { openToWork });
        let draft: HsDhikrDraft;
        try {
          draft = await draftHsDhikr(db, llm, github, { now, openToWork, profile });
        } catch (err) {
          if (!(err instanceof GithubError)) throw err;
          await skip(slot, `Could not read the hs-dhikr commits: ${err.message}`);
          continue;
        }
        if (!draft.ok) {
          await skip(slot, `Safety check failed after ${MAX_REWRITES} rewrites: ${draft.reasons.join(" ")}`);
          continue;
        }
        text = draft.text;
        aspect = draft.aspect;
        subject = HSDHIKR_TOPIC;
      }

      const card = await cardFor(llm, notifier, slot, text, subject);
      await updateSlot(db, slot.id, {
        state: "awaiting_approval",
        draftText: text,
        ...(aspect ? { aspect } : {}),
        ...(card ? { cardContent: card.content, cardImage: card.png } : {}),
      });
      drafted++;
    } catch (err) {
      console.error(`drafting slot ${slot.id} failed`, err);
      const reason = err instanceof Error ? err.message : String(err);
      await skip(slot, reason, `Drafting failed: ${reason}`);
    }
  }
  if (drafted > 0) await notifier.draftsReady(drafted);
}

/** Jobs for the coming week: plan its slots on any tick, draft them from Friday 18:00 Cairo. */
export function weeklyJobs(deps: { db: Db; llm: LlmPort; github: GithubPort; notifier: Notifier }): JobSource {
  return (now) => {
    const sunday = nextSunday(now);
    const week = dayKey(sunday);
    const jobs: Job[] = [{ key: `plan-week:${week}`, run: () => planWeek(deps.db, sunday) }];
    if (now >= draftDueAt(sunday)) {
      jobs.push({
        key: `draft-week:${week}`,
        run: async () => {
          await planWeek(deps.db, sunday); // idempotent: guards against the plan job having failed
          await draftWeek(deps.db, deps, sunday, now);
        },
      });
    }
    return jobs;
  };
}
