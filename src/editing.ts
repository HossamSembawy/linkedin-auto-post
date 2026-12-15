import type { Db } from "./db";
import { draftCheckedPost } from "./drafting";
import type { LlmPort } from "./llm";
import { checkPostRules } from "./post-rules";
import { EDITABLE_STATES, getSlot, getTopic, pickTopic, replaceDraft } from "./slots";

export type EditResult =
  | { status: "ok" }
  /** The slot can't be changed any more (wrong state, time passed) or is not a drafted topic post. */
  | { status: "conflict" }
  /** The new text broke the rules, or the new draft failed the safety check; nothing was changed. */
  | { status: "rejected"; reasons: string[] }
  | { status: "no-topic" };

async function editableSlot(db: Db, id: number, now: Date) {
  const slot = await getSlot(db, id);
  return slot && EDITABLE_STATES.includes(slot.state) && slot.scheduledAt > now ? slot : null;
}

/** Save the owner's own text. Only the deterministic rules apply: the AI never rewrites an edit. */
export async function editDraft(db: Db, id: number, rawText: string, now: Date): Promise<EditResult> {
  const slot = await editableSlot(db, id, now);
  if (!slot) return { status: "conflict" };
  const text = rawText.replace(/\r\n/g, "\n").trim();
  const reasons = checkPostRules(text, slot.kind);
  if (reasons.length > 0) return { status: "rejected", reasons };
  return (await replaceDraft(db, id, now, { draftText: text })) ? { status: "ok" } : { status: "conflict" };
}

/** A new safety-checked draft on the slot's current topic. */
export async function regenerateDraft(db: Db, llm: LlmPort, id: number, now: Date): Promise<EditResult> {
  const slot = await editableSlot(db, id, now);
  const topic = slot?.topicId != null ? await getTopic(db, slot.topicId) : null;
  if (!slot || !topic) return { status: "conflict" };
  const draft = await draftCheckedPost(llm, { topic: topic.text, openToWork: slot.openToWork });
  if (!draft.ok) return { status: "rejected", reasons: draft.reasons };
  return (await replaceDraft(db, id, now, { draftText: draft.text })) ? { status: "ok" } : { status: "conflict" };
}

/**
 * Move the slot to the next unused topic and draft it. The old topic is released: no slot holds
 * it any more, so it is unused again (and goes to the back of the rotation).
 */
export async function swapTopic(db: Db, llm: LlmPort, id: number, now: Date): Promise<EditResult> {
  const slot = await editableSlot(db, id, now);
  if (!slot || slot.topicId === null || slot.kind !== "topic") return { status: "conflict" };
  const next = await pickTopic(db, [slot.topicId]);
  if (!next) return { status: "no-topic" };
  const draft = await draftCheckedPost(llm, { topic: next.text, openToWork: slot.openToWork });
  if (!draft.ok) return { status: "rejected", reasons: draft.reasons };
  const done = await replaceDraft(db, id, now, { draftText: draft.text, topicId: next.id });
  return done ? { status: "ok" } : { status: "conflict" };
}
