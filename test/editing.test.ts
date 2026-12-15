import { eq } from "drizzle-orm";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { slots, topics } from "../src/db/schema";
import { queueAt, startAt, tickAt, validPost } from "./helpers/harness";

// Fri 2026-01-16 18:00 Cairo drafts the week: Sun 18 Jan and Tue 20 Jan topic posts at 09:00 Cairo
// (07:00Z), and the Wed 21 Jan hs.dhikr post.
const FRIDAY = "2026-01-16T16:00:00Z";
const SUNDAY_SLOT = "2026-01-18T07:00:00Z";

async function draftedWeek() {
  const t = await startAt(FRIDAY);
  await tickAt(t, FRIDAY);
  const ids = [...(await queueAt(t.agent)).matchAll(/data-slot="(\d+)"/g)].map((m) => Number(m[1]));
  return { ...t, sunday: ids[0]!, tuesday: ids[1]!, wednesday: ids[2]! };
}
type Week = Awaited<ReturnType<typeof draftedWeek>>;

const card = (html: string, id: number) =>
  html.match(new RegExp(`<article class="slot" data-slot="${id}">[\\s\\S]*?</article>`))?.[0] ?? "";
const stateOf = async (t: Week, id: number) =>
  card(await queueAt(t.agent), id).match(/class="state state-\w+">([^<]+)</)?.[1];
const act = (t: Week, id: number, action: string) => t.agent.post(`/dashboard/slots/${id}/${action}`);
const edit = (t: Week, id: number, text: string) =>
  t.agent.post(`/dashboard/slots/${id}/edit`).type("form").send({ text });

describe("editing a draft inline", () => {
  it("saves the owner's text unchanged when it passes the rules, without asking the AI", async () => {
    const t = await draftedWeek();
    const asked = t.llm.topics.length;
    const reviewed = t.llm.reviewed.length;
    const mine = validPost("My own opening");
    await edit(t, t.sunday, mine).expect(302).expect("location", "/dashboard");

    expect(card(await queueAt(t.agent), t.sunday)).toContain("My own opening");
    expect(t.llm.topics).toHaveLength(asked);
    expect(t.llm.reviewed).toHaveLength(reviewed);
  });

  it("keeps line breaks as typed, whatever the browser sends", async () => {
    const t = await draftedWeek();
    await edit(t, t.sunday, `First line\r\n\r\n${validPost("Second paragraph")}`).expect(302);
    const html = card(await queueAt(t.agent), t.sunday);
    expect(html).toContain("First line\n\nSecond paragraph");
  });

  it("shows the broken rule, keeps the typed text and saves nothing when the text breaks a rule", async () => {
    const t = await draftedWeek();
    const before = card(await queueAt(t.agent), t.sunday);
    const res = await edit(t, t.sunday, "Too short, and no hashtags").expect(422);
    expect(res.text).toContain("80 to 150 words");
    expect(res.text).toContain("exactly 3 hashtags");
    expect(res.text).toContain("Too short, and no hashtags"); // still in the box
    expect(card(await queueAt(t.agent), t.sunday)).toBe(before);
  });

  it("sends an approved draft back to awaiting approval, since the approval was for other text", async () => {
    const t = await draftedWeek();
    await act(t, t.sunday, "approve");
    await edit(t, t.sunday, validPost("Changed my mind")).expect(302);
    expect(await stateOf(t, t.sunday)).toBe("awaiting approval");
    await tickAt(t, SUNDAY_SLOT);
    expect(t.linkedin.published).toHaveLength(0);
  });
});

describe("regenerating a draft", () => {
  it("writes a new safety-checked draft for the same slot and topic", async () => {
    const t = await draftedWeek();
    const topicBefore = t.llm.topics[0];
    t.llm.draftQueue = [validPost("A second take")];
    await act(t, t.sunday, "regenerate").expect(302);

    const html = card(await queueAt(t.agent), t.sunday);
    expect(html).toContain("A second take");
    expect(html).toContain(topicBefore!);
    expect(t.llm.reviewed.at(-1)).toContain("A second take");
    expect(await stateOf(t, t.sunday)).toBe("awaiting approval");
  });

  it("keeps the old draft and says why when the new one fails the safety check", async () => {
    const t = await draftedWeek();
    const before = card(await queueAt(t.agent), t.sunday);
    t.llm.defaultVerdict = { pass: false, reasons: ["It is political."] };
    const res = await act(t, t.sunday, "regenerate").expect(422);
    expect(res.text).toContain("It is political.");
    expect(card(await queueAt(t.agent), t.sunday)).toBe(before);
  });

  it("keeps the old draft when the AI service fails", async () => {
    const t = await draftedWeek();
    const before = card(await queueAt(t.agent), t.sunday);
    t.llm.failWith = new Error("credit balance is too low");
    const res = await act(t, t.sunday, "regenerate").expect(502);
    expect(res.text).toContain("credit balance is too low");
    expect(card(await queueAt(t.agent), t.sunday)).toBe(before);
  });
});

describe("swapping the topic", () => {
  it("drafts from the next unused topic and releases the old one back to unused", async () => {
    const t = await draftedWeek();
    // Leave exactly one spare topic beyond the two the week uses.
    const all = await t.db.select().from(topics);
    const used = [...new Set(t.llm.topics)];
    const spare = all.find((topic) => !used.includes(topic.text))!;
    for (const topic of all) {
      if (!used.includes(topic.text) && topic.id !== spare.id) await t.db.update(topics).set({ enabled: false }).where(eq(topics.id, topic.id));
    }
    const original = t.llm.topics[0]!;

    await act(t, t.sunday, "swap-topic").expect(302);
    expect(card(await queueAt(t.agent), t.sunday)).toContain(spare.text);
    expect(card(await queueAt(t.agent), t.sunday)).not.toContain(original);
    expect(t.llm.topics.at(-1)).toBe(spare.text);

    // The original is unused again: swapping once more can hand it back.
    await act(t, t.sunday, "swap-topic").expect(302);
    expect(card(await queueAt(t.agent), t.sunday)).toContain(original);
  });

  it("changes nothing when there is no unused topic to swap to", async () => {
    const t = await draftedWeek();
    await t.db.update(topics).set({ enabled: false });
    const before = card(await queueAt(t.agent), t.sunday);
    await act(t, t.sunday, "swap-topic").expect(409);
    expect(card(await queueAt(t.agent), t.sunday)).toBe(before);
  });

  it("changes nothing when the new topic's draft fails the safety check", async () => {
    const t = await draftedWeek();
    const before = card(await queueAt(t.agent), t.sunday);
    t.llm.defaultVerdict = { pass: false, reasons: ["Not accurate."] };
    await act(t, t.sunday, "swap-topic").expect(422);
    expect(card(await queueAt(t.agent), t.sunday)).toBe(before);
  });

  it("is not offered for a post that is not a topic post", async () => {
    const t = await draftedWeek();
    await act(t, t.wednesday, "swap-topic").expect(409);
  });
});

describe("un-approving and skipping", () => {
  it("un-approve returns an approved slot to awaiting approval, so it is not published", async () => {
    const t = await draftedWeek();
    await act(t, t.sunday, "approve");
    await act(t, t.sunday, "unapprove").expect(302);
    expect(await stateOf(t, t.sunday)).toBe("awaiting approval");

    await tickAt(t, SUNDAY_SLOT);
    expect(t.linkedin.published).toHaveLength(0);
  });

  it("can only un-approve a slot that is approved", async () => {
    const t = await draftedWeek();
    await act(t, t.sunday, "unapprove").expect(409);
  });

  it("skip moves the slot to skipped with a reason, and it is never published", async () => {
    const t = await draftedWeek();
    await act(t, t.sunday, "approve");
    await act(t, t.sunday, "skip").expect(302);
    expect(await stateOf(t, t.sunday)).toBe("skipped");
    expect(card(await queueAt(t.agent), t.sunday)).toContain("Skipped by the owner.");

    await tickAt(t, SUNDAY_SLOT);
    expect(t.linkedin.published).toHaveLength(0);
    expect(await stateOf(t, t.sunday)).toBe("skipped");
  });

  it("a slot the owner skipped before it was drafted is never drafted", async () => {
    const t = await startAt(FRIDAY);
    await t.agent.get("/dashboard").expect(200);
    // Plan the week without drafting yet (a tick before Friday 18:00), then skip Tuesday and draft.
    await tickAt(t, "2026-01-16T10:00:00Z");
    const ids = [...(await queueAt(t.agent)).matchAll(/data-slot="(\d+)"/g)].map((m) => Number(m[1]));
    await t.agent.post(`/dashboard/slots/${ids[1]}/skip`).expect(302);
    await tickAt(t, FRIDAY);
    expect(t.llm.topics).toHaveLength(1);
    const html = await queueAt(t.agent);
    expect(html.match(/>skipped</g)).toHaveLength(1);
    expect(html.match(/>awaiting approval</g)).toHaveLength(2); // Sunday's topic post and the hs.dhikr post
  });

  it("can skip the hs.dhikr draft", async () => {
    const t = await draftedWeek();
    await act(t, t.wednesday, "skip").expect(302);
    expect(await stateOf(t, t.wednesday)).toBe("skipped");
  });
});

describe("once a slot has moved on", () => {
  const actions = ["edit", "regenerate", "swap-topic", "unapprove", "skip"] as const;
  const perform = (t: Week, id: number, action: (typeof actions)[number]) =>
    action === "edit" ? edit(t, id, validPost("Too late")) : act(t, id, action);

  async function expectLocked(t: Week, id: number, state: string) {
    expect(await stateOf(t, id)).toBe(state);
    const before = card(await queueAt(t.agent), id);
    for (const action of actions) await perform(t, id, action).expect(409);
    expect(card(await queueAt(t.agent), id)).toBe(before);
  }

  it("refuses every change to a published slot", async () => {
    const t = await draftedWeek();
    await act(t, t.sunday, "approve");
    await tickAt(t, SUNDAY_SLOT);
    t.clock.set("2026-01-18T07:01:00Z");
    await expectLocked(t, t.sunday, "published");
  });

  it("refuses every change to a skipped slot", async () => {
    const t = await draftedWeek();
    await act(t, t.sunday, "skip");
    await expectLocked(t, t.sunday, "skipped");
  });

  it("refuses every change to a missed slot", async () => {
    const t = await draftedWeek();
    await act(t, t.sunday, "approve");
    await tickAt(t, "2026-01-18T07:31:00Z");
    await expectLocked(t, t.sunday, "missed");
  });

  it("refuses every change to a failed slot", async () => {
    const t = await draftedWeek();
    await act(t, t.sunday, "approve");
    t.linkedin.failWith = new Error("boom");
    await tickAt(t, SUNDAY_SLOT);
    t.clock.set("2026-01-18T07:01:00Z");
    await expectLocked(t, t.sunday, "failed");
  });

  it.each(["publishing", "drafting"] as const)("refuses every change to a slot that is %s", async (state) => {
    const t = await draftedWeek();
    await t.db.update(slots).set({ state }).where(eq(slots.id, t.sunday));
    await expectLocked(t, t.sunday, state);
  });

  it("refuses changes once the slot time has passed, even before the tick settles it", async () => {
    const t = await draftedWeek();
    t.clock.set(SUNDAY_SLOT);
    for (const action of actions) await perform(t, t.sunday, action).expect(409);
  });

  it("does not even offer the edit page for a slot that has moved on", async () => {
    const t = await draftedWeek();
    await act(t, t.wednesday, "skip").expect(302);
    await t.agent.get(`/dashboard/slots/${t.wednesday}/edit`).expect(409); // skipped
    await t.agent.get(`/dashboard/slots/${t.sunday}/edit`).expect(200);
    t.clock.set(SUNDAY_SLOT);
    await t.agent.get(`/dashboard/slots/${t.sunday}/edit`).expect(409);
  });

  it("needs the owner to be signed in", async () => {
    const t = await draftedWeek();
    for (const action of ["regenerate", "swap-topic", "unapprove", "skip", "edit"]) {
      await request(t.app).post(`/dashboard/slots/${t.sunday}/${action}`).expect(302).expect("location", "/login");
    }
    await request(t.app).get(`/dashboard/slots/${t.sunday}/edit`).expect(302).expect("location", "/login");
  });
});
