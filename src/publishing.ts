import type { Job, JobSource } from "./app";
import type { Db } from "./db";
import type { Notifier } from "./notifier";
import { LinkedInTokenInvalidError, type LinkedInPort } from "./linkedin";
import { claimForPublishing, getCard, getSlot, markTopicUsed, slotIdsDueForSettling, updateSlot } from "./slots";
import { loadAccessToken, loadTokenStatus, markTokenInvalid } from "./token-store";

/** A tick that reaches an approved slot later than this after its time marks it missed instead. */
export const PUBLISH_GRACE_MS = 30 * 60 * 1000;

interface PublishDeps {
  db: Db;
  linkedin: LinkedInPort;
  notifier: Notifier;
  tokenEncryptionKey: string;
  /** The owner's LinkedIn member ID; the author of every post. */
  ownerLinkedinSub: string;
}

/**
 * One job per slot whose time has come, keyed `publish-slot:<id>`, so a slot is settled once:
 * approved in the grace window it is published; approved too late it is missed; anything else
 * is skipped. Nothing is ever published late, and a half-finished publish is never retried
 * (it might already be on LinkedIn).
 */
export function publishJobs(deps: PublishDeps): JobSource {
  return async (now) => {
    const ids = await slotIdsDueForSettling(deps.db, now);
    return ids.map((id): Job => ({ key: `publish-slot:${id}`, run: () => settleSlot(deps, id, now) }));
  };
}

async function settleSlot(deps: PublishDeps, slotId: number, now: Date): Promise<void> {
  const { db } = deps;
  const slot = await getSlot(db, slotId);
  if (!slot) return;

  if (slot.state !== "approved") {
    const reason = slot.state === "awaiting_approval" ? "Not approved in time" : "No draft was ready in time";
    await updateSlot(db, slotId, { state: "skipped", skipReason: reason });
    await deps.notifier.notPublished(slot.scheduledAt, reason);
    return;
  }
  if (now.getTime() > slot.scheduledAt.getTime() + PUBLISH_GRACE_MS) {
    const reason = `The scheduler only reached this slot more than ${PUBLISH_GRACE_MS / 60_000} minutes after its time.`;
    await updateSlot(db, slotId, { state: "missed", skipReason: reason });
    await deps.notifier.notPublished(slot.scheduledAt, reason);
    return;
  }
  if (!(await claimForPublishing(db, slotId))) return;

  const fail = async (reason: string) => {
    await updateSlot(db, slotId, { state: "failed", skipReason: reason });
    await deps.notifier.notPublished(slot.scheduledAt, reason);
  };

  const token = await loadTokenStatus(db);
  if (!token || token.invalidatedAt || token.expiresAt <= now) {
    await fail("LinkedIn token is expired or invalid. Log in again.");
    return;
  }
  const accessToken = await loadAccessToken(db, deps.tokenEncryptionKey);
  if (!accessToken || !slot.draftText) {
    await fail("Nothing to publish: the draft or the token is missing.");
    return;
  }

  const card = await getCard(db, slotId);
  let postId: string;
  try {
    ({ postId } = await deps.linkedin.publishPost({
      accessToken,
      authorUrn: `urn:li:person:${deps.ownerLinkedinSub}`,
      text: slot.draftText,
      image: card ? { png: card.png, altText: card.content.altText } : undefined,
    }));
  } catch (err) {
    if (err instanceof LinkedInTokenInvalidError) {
      await markTokenInvalid(db, now);
      await updateSlot(db, slotId, { state: "failed", skipReason: "LinkedIn rejected the token. Log in again." });
      await deps.notifier.tokenRejected(slot.scheduledAt);
    } else {
      console.error(`publishing slot ${slotId} failed`, err);
      await fail(`LinkedIn error: ${err instanceof Error ? err.message : String(err)}`);
    }
    return;
  }

  // From here the post is live. Never mark the slot failed: that invites posting it again by hand.
  try {
    await updateSlot(db, slotId, { state: "published", linkedinPostId: postId, publishedAt: now });
    if (slot.topicId !== null) await markTopicUsed(db, slot.topicId, now);
  } catch (err) {
    console.error(`slot ${slotId} IS LIVE on LinkedIn as ${postId}, but recording it failed`, err);
    await deps.notifier.published(slot.scheduledAt, postId); // the owner must still hear it is live
    throw err;
  }
  await deps.notifier.published(slot.scheduledAt, postId);
}
