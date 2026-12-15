import { describe, expect, it } from "vitest";
import { topics } from "../src/db/schema";
import { BASE_URL, queueAt, signIn, startAt, tickAt } from "./helpers/harness";

// Fri 2026-01-16 18:00 Cairo drafts the week. Slots: Sun 18 Jan and Tue 20 Jan at 09:00 Cairo (07:00Z).
const FRIDAY = "2026-01-16T16:00:00Z";
const SUNDAY_SLOT = "2026-01-18T07:00:00Z";
const SUNDAY_MORNING = "2026-01-18T05:00:00Z"; // 07:00 Cairo

async function draftedWeek() {
  const t = await startAt(FRIDAY);
  await tickAt(t, FRIDAY);
  const ids = [...(await queueAt(t.agent)).matchAll(/data-slot="(\d+)"/g)].map((m) => Number(m[1]));
  return { ...t, sunday: ids[0]!, tuesday: ids[1]! };
}

describe("drafts ready", () => {
  it("sends one message with the dashboard link once the week's drafts are ready", async () => {
    const t = await draftedWeek();
    expect(t.telegram.sent).toHaveLength(1);
    expect(t.telegram.sent[0]).toContain("3 drafts");
    expect(t.telegram.sent[0]).toContain(`${BASE_URL}/dashboard`);
  });

  it("does not send it again on later ticks", async () => {
    const t = await draftedWeek();
    await tickAt(t, "2026-01-16T16:10:00Z");
    expect(t.telegram.sent).toHaveLength(1);
  });
});

describe("drafting failures", () => {
  it("sends one message per slot that could not be drafted, with the reason, and no drafts-ready message", async () => {
    const t = await startAt(FRIDAY);
    t.llm.failWith = new Error("credit balance is too low");
    await tickAt(t, FRIDAY);
    expect(t.telegram.sent).toHaveLength(3); // two topic posts and the hs.dhikr post
    for (const message of t.telegram.sent) expect(message).toContain("credit balance is too low");
    expect(t.telegram.sent.join("\n")).not.toContain("drafts are ready");
  });

  it("tells the owner when the topic list has run dry", async () => {
    const t = await startAt(FRIDAY);
    await t.db.update(topics).set({ enabled: false });
    await tickAt(t, FRIDAY);
    const drafting = t.telegram.sent.filter((m) => m.includes("Could not draft"));
    expect(drafting).toHaveLength(2);
    expect(drafting[0]).toContain("No unused topics left");
  });
});

describe("morning reminder", () => {
  it("fires at 07:00 Cairo for each still-unapproved slot of that day, once", async () => {
    const t = await draftedWeek();
    await tickAt(t, "2026-01-18T04:59:00Z");
    expect(t.telegram.sent).toHaveLength(1); // only the drafts-ready message so far

    await tickAt(t, SUNDAY_MORNING);
    expect(t.telegram.sent).toHaveLength(2);
    expect(t.telegram.sent[1]).toContain("Sunday 18 Jan, 09:00");
    expect(t.telegram.sent[1]).toContain(`${BASE_URL}/dashboard`);

    await tickAt(t, "2026-01-18T05:05:00Z");
    expect(t.telegram.sent).toHaveLength(2);
  });

  it("is not sent for a slot that was approved", async () => {
    const t = await draftedWeek();
    await t.agent.post(`/dashboard/slots/${t.sunday}/approve`).expect(302);
    await tickAt(t, SUNDAY_MORNING);
    expect(t.telegram.sent).toHaveLength(1);
  });
});

describe("slot outcomes", () => {
  it("says when a slot was skipped because it was not approved, with the reason", async () => {
    const t = await draftedWeek();
    await tickAt(t, SUNDAY_SLOT);
    const last = t.telegram.sent.at(-1)!;
    expect(last).toContain("Sunday 18 Jan, 09:00");
    expect(last).toContain("Not approved in time");
  });

  it("says when an approved slot was missed", async () => {
    const t = await draftedWeek();
    await t.agent.post(`/dashboard/slots/${t.sunday}/approve`).expect(302);
    await tickAt(t, "2026-01-18T07:31:00Z");
    const last = t.telegram.sent.at(-1)!;
    expect(last).toContain("not published");
    expect(last).toContain("more than 30 minutes");
  });

  it("sends the post link when a post is published", async () => {
    const t = await draftedWeek();
    await t.agent.post(`/dashboard/slots/${t.sunday}/approve`).expect(302);
    await tickAt(t, SUNDAY_SLOT);
    expect(t.telegram.sent).toHaveLength(2);
    expect(t.telegram.sent[1]).toContain("https://www.linkedin.com/feed/update/urn:li:share:1/");
  });

  it("tells the owner to log in again, in one message, when LinkedIn rejects the token", async () => {
    const t = await draftedWeek();
    await t.agent.post(`/dashboard/slots/${t.sunday}/approve`).expect(302);
    t.linkedin.rejectToken = true;
    await tickAt(t, SUNDAY_SLOT);
    expect(t.telegram.sent).toHaveLength(2);
    expect(t.telegram.sent[1]).toContain("rejected");
    expect(t.telegram.sent[1]).toContain("Log in again");
    expect(t.telegram.sent[1]).toContain(`${BASE_URL}/login`);
  });

  it("reports a LinkedIn failure that is not a token problem", async () => {
    const t = await draftedWeek();
    await t.agent.post(`/dashboard/slots/${t.sunday}/approve`).expect(302);
    t.linkedin.failWith = new Error("boom");
    await tickAt(t, SUNDAY_SLOT);
    expect(t.telegram.sent).toHaveLength(2);
    expect(t.telegram.sent[1]).toContain("boom");
  });
});

describe("LinkedIn token expiry", () => {
  // signIn at FRIDAY gives a 60-day token, so it expires 2026-03-17T16:00:00Z.
  it("warns once at 7 days and once at 2 days before expiry", async () => {
    const t = await startAt(FRIDAY);
    const warnings = () => t.telegram.sent.filter((m) => m.includes("expires"));

    await tickAt(t, "2026-03-09T15:00:00Z"); // 8.04 days left
    expect(warnings()).toHaveLength(0);

    await tickAt(t, "2026-03-10T15:00:00Z"); // 7.04 days left: still more than 7
    expect(warnings()).toHaveLength(0);
    await tickAt(t, "2026-03-10T17:00:00Z"); // 6.96 days left
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toContain("7 days");
    expect(warnings()[0]).toContain(`${BASE_URL}/login`);

    await tickAt(t, "2026-03-12T17:00:00Z");
    expect(warnings()).toHaveLength(1);

    await tickAt(t, "2026-03-15T17:00:00Z"); // 1.96 days left
    expect(warnings()).toHaveLength(2);
    expect(warnings()[1]).toContain("2 days");

    await tickAt(t, "2026-03-16T17:00:00Z");
    expect(warnings()).toHaveLength(2);
  });

  it("sends only the 2-day warning when the first tick already finds less than 2 days left", async () => {
    const t = await startAt(FRIDAY);
    await tickAt(t, "2026-03-16T10:00:00Z");
    const warnings = t.telegram.sent.filter((m) => m.includes("expires"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("2 days");
  });

  it("warns again for the next token after the owner logs in again", async () => {
    const t = await startAt(FRIDAY);
    await tickAt(t, "2026-03-10T17:00:00Z");
    await signIn(t.app, t.linkedin, { expiresInSeconds: 60 * 24 * 3600 }); // new token from the new clock time
    await tickAt(t, "2026-05-08T17:00:00Z"); // 6.x days before the new expiry (Mar 10 + 60d = May 9)
    expect(t.telegram.sent.filter((m) => m.includes("expires"))).toHaveLength(2);
  });
});

describe("when Telegram is down", () => {
  it("still drafts the week", async () => {
    const t = await startAt(FRIDAY);
    t.telegram.failWith = new Error("telegram unreachable");
    await tickAt(t, FRIDAY);
    expect((await queueAt(t.agent)).match(/>awaiting approval</g)).toHaveLength(3);
  });

  it("still publishes an approved post", async () => {
    const t = await draftedWeek();
    await t.agent.post(`/dashboard/slots/${t.sunday}/approve`).expect(302);
    t.telegram.failWith = new Error("telegram unreachable");
    await tickAt(t, SUNDAY_SLOT);
    expect(t.linkedin.published).toHaveLength(1);
    expect((await queueAt(t.agent)).match(/>published</g)).toHaveLength(1);
  });
});

