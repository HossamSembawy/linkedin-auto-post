import { eq } from "drizzle-orm";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { slots } from "../src/db/schema";
import { OWNER_SUB, queueAt, signIn, startAt, tick, tickAt, validPost } from "./helpers/harness";

// Fri 2026-01-16 18:00 Cairo: drafts the week. Slots: Sun 18 Jan and Tue 20 Jan at 09:00 Cairo
// (07:00Z, winter), plus the Wed 21 Jan hs.dhikr post.
const FRIDAY = "2026-01-16T16:00:00Z";
const SUNDAY_SLOT = "2026-01-18T07:00:00Z";
const TUESDAY_SLOT = "2026-01-20T07:00:00Z";

async function draftedWeek() {
  const t = await startAt(FRIDAY);
  await tickAt(t, FRIDAY);
  const ids = [...(await queueAt(t.agent)).matchAll(/data-slot="(\d+)"/g)].map((m) => Number(m[1]));
  return { ...t, sunday: ids[0]!, tuesday: ids[1]!, wednesday: ids[2]! };
}

type Week = Awaited<ReturnType<typeof draftedWeek>>;

/** Puts a slot back as it was before any drafting: planned, with nothing written. */
const withoutDraft = (t: Week, id: number) =>
  t.db.update(slots).set({ state: "planned", draftText: null, cardContent: null, cardImage: null }).where(eq(slots.id, id));
const approve = (t: Week, id: number) => t.agent.post(`/dashboard/slots/${id}/approve`);
const stateCount = (html: string, state: string) => (html.match(new RegExp(`>${state}<`, "g")) ?? []).length;

describe("approving a draft", () => {
  it("offers an Approve button on a draft awaiting approval", async () => {
    const t = await draftedWeek();
    expect(await queueAt(t.agent)).toContain(`action="/dashboard/slots/${t.sunday}/approve"`);
  });

  it("moves the slot to approved with one click", async () => {
    const t = await draftedWeek();
    await approve(t, t.sunday).expect(302).expect("location", "/dashboard");

    const html = await queueAt(t.agent);
    expect(stateCount(html, "approved")).toBe(1);
    expect(html).not.toContain(`action="/dashboard/slots/${t.sunday}/approve"`);
  });

  it("needs the owner to be signed in", async () => {
    const t = await draftedWeek();
    await request(t.app).post(`/dashboard/slots/${t.sunday}/approve`).expect(302).expect("location", "/login");
    expect(stateCount(await queueAt(t.agent), "approved")).toBe(0);
  });

  it("is refused once the slot time has passed", async () => {
    const t = await draftedWeek();
    t.clock.set(SUNDAY_SLOT);
    await approve(t, t.sunday).expect(409);
  });

  it("is refused for a slot that has no draft to approve", async () => {
    const t = await draftedWeek();
    await withoutDraft(t, t.wednesday);
    await approve(t, t.wednesday).expect(409);
  });
});

describe("publishing at the slot time", () => {
  it("publishes an approved draft on the tick at its time, once, and records it as published", async () => {
    const t = await draftedWeek();
    await approve(t, t.sunday);
    await tickAt(t, SUNDAY_SLOT);

    expect(t.linkedin.published).toEqual([
      {
        accessToken: "access-token-1",
        authorUrn: `urn:li:person:${OWNER_SUB}`,
        text: validPost(`Draft about ${t.llm.topics[0]}`),
        image: { png: expect.any(Buffer), altText: expect.stringContaining("card about") },
      },
    ]);
    expect(stateCount(await queueAt(t.agent), "published")).toBe(1);
  });

  it("does not publish before the slot time", async () => {
    const t = await draftedWeek();
    await approve(t, t.sunday);
    await tickAt(t, "2026-01-18T06:45:00Z");
    expect(t.linkedin.published).toHaveLength(0);
  });

  it("never publishes the same slot twice, however the ticks arrive", async () => {
    const t = await draftedWeek();
    await approve(t, t.sunday);
    t.clock.set(SUNDAY_SLOT);
    await Promise.all([tick(t.app), tick(t.app), tick(t.app), tick(t.app)]);
    await t.settled();
    await tickAt(t, "2026-01-18T07:15:00Z");
    await tickAt(t, "2026-01-18T07:30:00Z");

    expect(t.linkedin.published).toHaveLength(1);
  });

  it("still publishes on a tick within the grace window", async () => {
    const t = await draftedWeek();
    await approve(t, t.sunday);
    await tickAt(t, "2026-01-18T07:29:00Z");
    expect(t.linkedin.published).toHaveLength(1);
  });

  it("publishes exactly at the end of the grace window and misses one second later", async () => {
    const t = await draftedWeek();
    await approve(t, t.sunday);
    await tickAt(t, "2026-01-18T07:30:00Z");
    expect(t.linkedin.published).toHaveLength(1);

    const u = await draftedWeek();
    await approve(u, u.sunday);
    await tickAt(u, "2026-01-18T07:30:01Z");
    expect(u.linkedin.published).toHaveLength(0);
  });

  it("marks an approved slot missed, unpublished, when the tick arrives after the grace window", async () => {
    const t = await draftedWeek();
    await approve(t, t.sunday);
    await tickAt(t, "2026-01-18T07:31:00Z");

    expect(t.linkedin.published).toHaveLength(0);
    const html = await queueAt(t.agent);
    expect(stateCount(html, "missed")).toBe(1);
    expect(html).toContain("more than 30 minutes after its time");
  });

  it("skips a draft that was never approved, with the reason, and publishes nothing", async () => {
    const t = await draftedWeek();
    await tickAt(t, SUNDAY_SLOT);

    expect(t.linkedin.published).toHaveLength(0);
    const html = await queueAt(t.agent);
    expect(stateCount(html, "skipped")).toBe(1);
    expect(html).toContain("Not approved in time");
  });

  it("skips a slot that has no draft by its time", async () => {
    const t = await draftedWeek();
    await withoutDraft(t, t.wednesday); // as if drafting had never run for the hs.dhikr slot
    await tickAt(t, "2026-01-21T07:00:00Z");
    expect(await queueAt(t.agent)).toContain("No draft was ready in time");
  });

  it("leaves topics rotating even when drafts are never approved", async () => {
    const t = await draftedWeek();
    await tickAt(t, "2026-01-22T10:00:00Z"); // Thursday: last week's unapproved drafts get skipped
    await tickAt(t, "2026-01-23T16:00:00Z"); // next Friday drafts again
    expect(new Set(t.llm.topics).size).toBe(4);
  });
});

describe("when LinkedIn rejects the token", () => {
  it("fails the slot, marks the token invalid and says so in the status bar", async () => {
    const t = await draftedWeek();
    await approve(t, t.sunday);
    t.linkedin.rejectToken = true;
    await tickAt(t, SUNDAY_SLOT);

    const html = await queueAt(t.agent);
    expect(stateCount(html, "failed")).toBe(1);
    expect(html).toContain("LinkedIn rejected the token. Log in again.");
  });

  it("stops further publishing until the owner logs in again", async () => {
    const t = await draftedWeek();
    await approve(t, t.sunday);
    await approve(t, t.tuesday);
    t.linkedin.rejectToken = true;
    await tickAt(t, SUNDAY_SLOT);

    t.linkedin.rejectToken = false; // LinkedIn would accept again, but we must not even try
    await tickAt(t, TUESDAY_SLOT);

    expect(t.linkedin.published).toHaveLength(0);
    // Sunday's slot has left the queue's one-day window by Tuesday; Tuesday's must show why it failed.
    const html = await queueAt(t.agent);
    expect(stateCount(html, "failed")).toBe(1);
    expect(html).toContain("LinkedIn token is expired or invalid. Log in again.");
  });

  it("publishes again after a fresh login replaces the token", async () => {
    const t = await draftedWeek();
    await approve(t, t.sunday);
    await approve(t, t.tuesday);
    t.linkedin.rejectToken = true;
    await tickAt(t, SUNDAY_SLOT);

    t.linkedin.rejectToken = false;
    await signIn(t.app, t.linkedin, { accessToken: "fresh-token" });
    await tickAt(t, TUESDAY_SLOT);

    expect(t.linkedin.published.map((p) => p.accessToken)).toEqual(["fresh-token"]);
  });

  it("does not even call LinkedIn when the stored token has already expired", async () => {
    const t = await startAt(FRIDAY);
    await signIn(t.app, t.linkedin, { expiresInSeconds: 3600 });
    await tickAt(t, FRIDAY);
    const ids = [...(await queueAt(t.agent)).matchAll(/data-slot="(\d+)"/g)].map((m) => Number(m[1]));
    await t.agent.post(`/dashboard/slots/${ids[0]}/approve`);
    await tickAt(t, SUNDAY_SLOT);

    expect(t.linkedin.published).toHaveLength(0);
    expect(await queueAt(t.agent)).toContain("LinkedIn token is expired or invalid. Log in again.");
  });

  it("fails the slot, without blaming the token, on any other LinkedIn error", async () => {
    const t = await draftedWeek();
    await approve(t, t.sunday);
    t.linkedin.failWith = new Error("LinkedIn post failed with status 500");
    await tickAt(t, SUNDAY_SLOT);

    const html = await queueAt(t.agent);
    expect(html).toContain("LinkedIn error: LinkedIn post failed with status 500");
    expect(html).not.toContain("LinkedIn rejected the token");
  });
});

describe("history", () => {
  it("lists published posts newest first, each linking to LinkedIn", async () => {
    const t = await draftedWeek();
    await approve(t, t.sunday);
    await approve(t, t.tuesday);
    await tickAt(t, SUNDAY_SLOT);
    await tickAt(t, TUESDAY_SLOT);

    const html = (await t.agent.get("/dashboard/history").expect(200)).text;
    const first = html.indexOf('href="https://www.linkedin.com/feed/update/urn:li:share:2/"');
    const second = html.indexOf('href="https://www.linkedin.com/feed/update/urn:li:share:1/"');
    expect(first).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(first);
  });

  it("is for the owner only", async () => {
    const t = await draftedWeek();
    await request(t.app).get("/dashboard/history").expect(302).expect("location", "/login");
  });

  it("says so when nothing has been published yet", async () => {
    const t = await draftedWeek();
    expect((await t.agent.get("/dashboard/history").expect(200)).text).toContain("Nothing published yet");
  });
});
