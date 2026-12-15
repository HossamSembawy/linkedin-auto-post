import { makeCard, type CardTemplate } from "./card";
import type { Clock } from "./clock";
import type { Db } from "./db";
import { draftCheckedPost } from "./drafting";
import type { LlmPort } from "./llm";
import { checkPostRules } from "./post-rules";
import { loadProfile } from "./settings";
import { EDITABLE_STATES, getSlot, getTopic, pickTopic, replaceCard, replaceDraft } from "./slots";

export type EditResult =
  | { status: "ok" }
  /** The slot can't be changed any more (wrong state, time passed) or is not a drafted topic post. */
  | { status: "conflict" }
  /** The new text broke the rules, or the new draft failed the safety check; nothing was changed. */
  | { status: "rejected"; reasons: string[] }
  | { status: "no-topic" };

export async function editableSlot(db: Db, id: number, now: Date) {
  const slot = await getSlot(db, id);
  return slot && EDITABLE_STATES.includes(slot.state) && slot.scheduledAt > now ? slot : null;
}

/** Save the owner's own text. Only the deterministic rules apply: the AI never rewrites an edit. */
export async function editDraft(db: Db, id: number, rawText: string, clock: Clock): Promise<EditResult> {
  const slot = await editableSlot(db, id, clock.now());
  if (!slot) return { status: "conflict" };
  const text = rawText.replace(/\r\n/g, "\n").trim();
  const reasons = checkPostRules(text, slot.kind);
  if (reasons.length > 0) return { status: "rejected", reasons };
  return { status: (await replaceDraft(db, id, clock.now(), { draftText: text })) ? "ok" : "conflict" };
}

/** Draft `topicText`, and if it passes the safety check put it on the slot. */
async function draftAndReplace(
  db: Db,
  llm: LlmPort,
  slot: { id: number; openToWork: boolean },
  topicText: string,
  clock: Clock,
  topicId?: number,
): Promise<EditResult> {
  const draft = await draftCheckedPost(llm, { topic: topicText, openToWork: slot.openToWork, profile: await loadProfile(db) });
  if (!draft.ok) return { status: "rejected", reasons: draft.reasons };
  const card = await makeCard(llm, { postText: draft.text, topic: topicText });
  const done = await replaceDraft(db, slot.id, clock.now(), { draftText: draft.text, topicId, card });
  return { status: done ? "ok" : "conflict" };
}

/** A new safety-checked draft on the slot's current topic. The clock is read again after the slow AI call, so a draft that finishes after the slot time is refused. */
export async function regenerateDraft(db: Db, llm: LlmPort, id: number, clock: Clock): Promise<EditResult> {
  const slot = await editableSlot(db, id, clock.now());
  const topic = slot?.kind === "topic" && slot.topicId !== null ? await getTopic(db, slot.topicId) : null;
  if (!slot || !topic) return { status: "conflict" };
  return draftAndReplace(db, llm, slot, topic.text, clock);
}

/**
 * Move the slot to the next unused topic and draft it. The old topic is released: no slot holds
 * it any more, so it is unused again and can be picked for another slot.
 */
export async function swapTopic(db: Db, llm: LlmPort, id: number, clock: Clock): Promise<EditResult> {
  const slot = await editableSlot(db, id, clock.now());
  if (!slot || slot.topicId === null || slot.kind !== "topic") return { status: "conflict" };
  const next = await pickTopic(db, [slot.topicId]);
  if (!next) return { status: "no-topic" };
  return draftAndReplace(db, llm, slot, next.text, clock, next.id);
}

/** A new card for the draft as it stands; `template` switches the type, otherwise the current type is kept. */
export async function regenerateCard(
  db: Db,
  llm: LlmPort,
  id: number,
  clock: Clock,
  template?: CardTemplate,
): Promise<EditResult> {
  const slot = await editableSlot(db, id, clock.now());
  if (!slot?.draftText) return { status: "conflict" };
  const topic = slot.topicId !== null ? await getTopic(db, slot.topicId) : null;
  const card = await makeCard(llm, {
    postText: slot.draftText,
    topic: topic?.text ?? "",
    template: template ?? slot.cardContent?.template,
  });
  return { status: (await replaceCard(db, id, clock.now(), card)) ? "ok" : "conflict" };
}
