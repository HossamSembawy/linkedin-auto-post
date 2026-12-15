import type { Job, JobSource } from "./app";
import { cairoLocalToInstant, formatCairoSlot, toCairoLocal } from "./cairo-time";
import { DAY_MS } from "./clock";
import type { Db } from "./db";
import { linkedinPostUrl } from "./linkedin";
import { awaitingApprovalBetween, getSlot } from "./slots";
import { loadTokenStatus } from "./token-store";

/** Whatever can deliver a text message to the owner's chat. */
export interface TelegramPort {
  sendMessage(text: string): Promise<void>;
}

const MAX_REASON = 300;
const MAX_MESSAGE = 4000; // Telegram rejects messages over 4096 characters

/** The owner is reminded on the morning of an unapproved slot, at this hour Cairo time. */
export const REMINDER_HOUR = 7;

/** Warn this many days before the LinkedIn token expires, nearest last. */
const EXPIRY_WARNING_DAYS = [7, 2] as const;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const clip = (reason: string) => (reason.length > MAX_REASON ? `${reason.slice(0, MAX_REASON)}…` : reason);

/**
 * One method per thing the owner should hear about. A message that cannot be sent is logged and
 * swallowed: telling the owner must never stop drafting or publishing.
 */
export function createNotifier(telegram: TelegramPort, baseUrl: string) {
  const dashboard = `${baseUrl}/dashboard`;
  const login = `${baseUrl}/login`;

  async function send(text: string): Promise<void> {
    try {
      await telegram.sendMessage(text.slice(0, MAX_MESSAGE));
    } catch (err) {
      console.error("telegram message failed", err);
    }
  }

  return {
    draftsReady: (count: number) =>
      send(`${plural(count, "draft")} ${count === 1 ? "is" : "are"} ready for review. Approve ${count === 1 ? "it" : "them"} here: ${dashboard}`),
    slotReminder: (scheduledAt: Date) =>
      send(`The ${formatCairoSlot(scheduledAt)} post is still not approved. Approve it before it goes out: ${dashboard}`),
    draftingFailed: (scheduledAt: Date, reason: string) =>
      send(`Could not draft the ${formatCairoSlot(scheduledAt)} post: ${clip(reason)}\n${dashboard}`),
    notPublished: (scheduledAt: Date, reason: string) =>
      send(`The ${formatCairoSlot(scheduledAt)} post was not published: ${clip(reason)}\n${dashboard}`),
    cardFailed: (scheduledAt: Date, reason: string) =>
      send(`The draft for ${formatCairoSlot(scheduledAt)} is ready, but its image card could not be made: ${clip(reason)}\nMake one from the queue: ${dashboard}`),
    published: (scheduledAt: Date, postId: string) =>
      send(`The ${formatCairoSlot(scheduledAt)} post is live: ${linkedinPostUrl(postId)}`),
    tokenRejected: (scheduledAt: Date) =>
      send(`LinkedIn rejected the token, so the ${formatCairoSlot(scheduledAt)} post was not published. Log in again: ${login}`),
    lowTopics: (count: number) =>
      send(`Only ${plural(count, "unused topic")} left. Add more before the drafts run dry: ${baseUrl}/dashboard/topics`),
    tokenExpiring: (daysLeft: number) =>
      send(`Your LinkedIn token expires in about ${plural(Math.ceil(daysLeft), "day")}. Log in again to keep posting: ${login}`),
  };
}

export type Notifier = ReturnType<typeof createNotifier>;

/** Jobs that only notify: the morning reminders and the token-expiry warnings. */
export function notificationJobs(deps: { db: Db; notifier: Notifier }): JobSource {
  const { db, notifier } = deps;
  return async (now) => {
    const jobs: Job[] = [];

    // Slots within a day of now are the only ones whose reminder can be due.
    for (const slot of await awaitingApprovalBetween(db, now, new Date(now.getTime() + DAY_MS))) {
      const day = toCairoLocal(slot.scheduledAt);
      if (now < cairoLocalToInstant({ ...day, hour: REMINDER_HOUR, minute: 0 })) continue;
      jobs.push({
        key: `remind-slot:${slot.id}`,
        run: async () => {
          const fresh = await getSlot(db, slot.id); // it may have been approved since the tick began
          if (fresh?.state === "awaiting_approval") await notifier.slotReminder(fresh.scheduledAt);
        },
      });
    }

    // Only the nearest warning that has been reached: finding 1 day left must not also say "7 days".
    const token = await loadTokenStatus(db);
    if (token && !token.invalidatedAt && token.expiresAt > now) {
      const daysLeft = (token.expiresAt.getTime() - now.getTime()) / DAY_MS;
      const threshold = EXPIRY_WARNING_DAYS.filter((days) => daysLeft <= days).at(-1);
      if (threshold !== undefined) {
        jobs.push({
          // Keyed by this token's expiry, so the next login gets its own warnings.
          key: `token-expiry-warning:${threshold}:${token.expiresAt.toISOString()}`,
          run: () => notifier.tokenExpiring(daysLeft),
        });
      }
    }
    return jobs;
  };
}
