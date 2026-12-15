import { describe, expect, it } from "vitest";
import { DAY_MS } from "../src/clock";
import { queueAt, signIn, startAt, tickAt, validPost } from "./helpers/harness";

// Fri 2026-01-16 18:00 Cairo drafts the week: two topic slots (Sun 18 Jan, Tue 20 Jan) and the hs.dhikr slot (Wed 21 Jan).
const FRIDAY = "2026-01-16T16:00:00Z";

describe("the deterministic rules", () => {
  it("rewrite a draft that breaks them, without asking for a verdict on it", async () => {
    const t = await startAt(FRIDAY);
    const tooShort = "Only a few words. #a #b #c";
    t.llm.draftQueue = [tooShort, validPost("The rewrite")];
    await tickAt(t, FRIDAY);

    expect(t.llm.reviewed).not.toContain(tooShort);
    expect(t.llm.feedback[0]).toBeUndefined();
    expect(t.llm.feedback[1]?.previousDraft).toBe(tooShort);
    expect(t.llm.feedback[1]?.reasons.join(" ")).toContain("80 to 150 words");

    const html = await queueAt(t.agent);
    expect(html).toContain("The rewrite");
    expect(html.match(/>awaiting approval</g)).toHaveLength(3);
  });

  it("skip the slot with their reasons when the draft is still wrong after two rewrites", async () => {
    const t = await startAt(FRIDAY);
    t.llm.fixedText = "Always too short. #a #b #c";
    await tickAt(t, FRIDAY);

    expect(t.llm.reviewed).toHaveLength(0);
    expect(t.llm.topics).toHaveLength(6); // two slots, each: one draft and two rewrites
    expect(t.llm.hsdhikr).toHaveLength(3); // the hs.dhikr slot has the same rules
    const html = await queueAt(t.agent);
    expect(html.match(/>skipped</g)).toHaveLength(3);
    expect(html).toContain("Safety check failed after 2 rewrites");
    expect(html).toContain("80 to 150 words");
  });
});

describe("the safety verdict", () => {
  it("sends a failing draft back for a rewrite that carries the reasons", async () => {
    const t = await startAt(FRIDAY);
    t.llm.verdictQueue = [{ pass: false, reasons: ["It claims a job the author never had."] }];
    await tickAt(t, FRIDAY);

    expect(t.llm.feedback[1]?.reasons).toEqual(["It claims a job the author never had."]);
    expect(t.llm.reviewed).toHaveLength(4); // the failed draft, its rewrite, and the other two slots' drafts
    expect((await queueAt(t.agent)).match(/>awaiting approval</g)).toHaveLength(3);
  });

  it("skips the slot, with the reasons shown and sent on Telegram, after three failed verdicts in a row", async () => {
    const t = await startAt(FRIDAY);
    t.llm.defaultVerdict = { pass: false, reasons: ["It is political."] };
    await tickAt(t, FRIDAY);

    const html = await queueAt(t.agent);
    expect(html.match(/>skipped</g)).toHaveLength(3);
    expect(html).toContain("Safety check failed after 2 rewrites: It is political.");
    expect(t.telegram.sent).toHaveLength(3);
    expect(t.telegram.sent[0]).toContain("It is political.");
    expect(t.llm.topics).toHaveLength(6);
  });

  it("skips the slot as a drafting failure when the review itself cannot be completed", async () => {
    const t = await startAt(FRIDAY);
    t.llm.failReviewWith = new Error("verdict was not valid JSON");
    await tickAt(t, FRIDAY);

    const html = await queueAt(t.agent);
    expect(html.match(/>skipped</g)).toHaveLength(3);
    expect(html).toContain("Drafting failed: verdict was not valid JSON");
  });

  it("lets a draft that passes both checks reach awaiting approval after one request", async () => {
    const t = await startAt(FRIDAY);
    await tickAt(t, FRIDAY);
    expect(t.llm.topics).toHaveLength(2);
    expect(t.llm.hsdhikr).toHaveLength(1);
    expect(t.llm.reviewed).toHaveLength(3);
    expect((await queueAt(t.agent)).match(/>awaiting approval</g)).toHaveLength(3);
  });
});

describe("the open-to-work line", () => {
  const FRIDAYS = [
    "2026-01-16", "2026-01-23", "2026-01-30", "2026-02-06", "2026-02-13", "2026-02-20", "2026-02-27", "2026-03-06",
  ];

  it("goes on every eighth published post, counted across history", async () => {
    const t = await startAt(`${FRIDAYS[0]}T16:00:00Z`);
    for (const friday of FRIDAYS) {
      await tickAt(t, `${friday}T16:00:00Z`);
      const { agent } = await signIn(t.app, t.linkedin); // the owner logs in again each week (sessions last 7 days)
      const ids = [...(await queueAt(agent)).matchAll(/data-slot="(\d+)"/g)].map((m) => Number(m[1]));
      // The week's two topic slots are the first two of the queue; approve and publish both.
      for (const id of ids.slice(0, 2)) await agent.post(`/dashboard/slots/${id}/approve`);
      const at0900Cairo = (daysAfterFriday: number) =>
        new Date(Date.parse(`${friday}T07:00:00Z`) + daysAfterFriday * DAY_MS).toISOString();
      await tickAt(t, at0900Cairo(2)); // Sunday's slot
      await tickAt(t, at0900Cairo(4)); // Tuesday's slot
      await tickAt(t, at0900Cairo(5)); // Wednesday's hs.dhikr slot: never approved here, so it is skipped and counts for nothing
    }
    expect(t.llm.topics).toHaveLength(16);
    expect(t.linkedin.published).toHaveLength(16);
    const flagged = t.llm.openToWork.map((flag, i) => (flag ? i : -1)).filter((i) => i >= 0);
    expect(flagged).toEqual([7, 15]);
  }, 90_000); // eight weeks of drafting, each drawing three image cards

  it("does not count drafts that were skipped, so unapproved weeks never shift it", async () => {
    const t = await startAt(FRIDAY);
    for (const friday of FRIDAYS.slice(0, 4)) await tickAt(t, `${friday}T16:00:00Z`);
    expect(t.llm.openToWork.some(Boolean)).toBe(false);
  });
});
