import { describe, expect, it } from "vitest";
import { buildTestApp, signIn, tick } from "./helpers/harness";

type Built = Awaited<ReturnType<typeof buildTestApp>>;

/** Ticks the app at `iso` (fake clock), waits for the background work, and returns the queue page. */
async function tickAt(built: Built, iso: string) {
  built.clock.set(iso);
  await tick(built.app).expect(202);
  await built.settled();
}

async function queueAt(built: Built, agent: Awaited<ReturnType<typeof signIn>>["agent"]) {
  return (await agent.get("/dashboard").expect(200)).text;
}

async function startAt(iso: string) {
  const built = await buildTestApp({ startAt: iso });
  const { agent } = await signIn(built.app, built.linkedin);
  return { ...built, agent };
}

const slotCount = (html: string) => (html.match(/data-slot=/g) ?? []).length;

describe("weekly plan", () => {
  it("plans next week's three slots at 09:00 Cairo, once however often it ticks", async () => {
    const t = await startAt("2026-01-14T10:00:00Z"); // Wed, 12:00 in Cairo
    await tickAt(t, "2026-01-14T10:00:00Z");
    await tickAt(t, "2026-01-14T10:15:00Z");
    await tickAt(t, "2026-01-15T10:00:00Z");

    const html = await queueAt(t, t.agent);
    expect(slotCount(html)).toBe(3);
    expect(html).toContain("Sunday 18 Jan, 09:00");
    expect(html).toContain("Tuesday 20 Jan, 09:00");
    expect(html).toContain("Wednesday 21 Jan, 09:00");
  });

  it("keeps 09:00 Cairo when the week after a spring DST change is planned", async () => {
    // Egypt's DST starts Fri 24 Apr 2026; ticking before it plans a week that falls after it.
    const t = await startAt("2026-04-23T10:00:00Z");
    await tickAt(t, "2026-04-23T10:00:00Z");

    const html = await queueAt(t, t.agent);
    expect(html).toContain("Sunday 26 Apr, 09:00");
    expect(html).toContain("Tuesday 28 Apr, 09:00");
    expect(html).toContain("Wednesday 29 Apr, 09:00");
  });

  it("keeps 09:00 Cairo when the week after an autumn DST change is planned", async () => {
    // DST ends Thu 29 Oct 2026; ticking that day plans the week starting Sun 1 Nov.
    const t = await startAt("2026-10-29T10:00:00Z");
    await tickAt(t, "2026-10-29T10:00:00Z");

    const html = await queueAt(t, t.agent);
    expect(html).toContain("Sunday 1 Nov, 09:00");
    expect(html).toContain("Wednesday 4 Nov, 09:00");
  });

  it("plans the following Sunday when ticked on a Sunday", async () => {
    const t = await startAt("2026-01-18T10:00:00Z");
    await tickAt(t, "2026-01-18T10:00:00Z");

    const html = await queueAt(t, t.agent);
    expect(html).toContain("Sunday 25 Jan, 09:00");
  });

  it("uses Cairo's date, not UTC's, to decide which week is next", async () => {
    // 22:30Z on Saturday is already Sunday 00:30 in Cairo, so next Sunday is the 25th.
    const t = await startAt("2026-01-17T22:30:00Z");
    await tickAt(t, "2026-01-17T22:30:00Z");

    const html = await queueAt(t, t.agent);
    expect(html).toContain("Sunday 25 Jan, 09:00");
    expect(html).not.toContain("Sunday 18 Jan");
  });
});

describe("Friday drafting", () => {
  const FRIDAY_18_CAIRO = "2026-01-16T16:00:00Z";

  it("drafts both topic slots at 18:00 Cairo on Friday, leaving the hs.dhikr slot planned", async () => {
    const t = await startAt(FRIDAY_18_CAIRO);
    await tickAt(t, FRIDAY_18_CAIRO);

    const html = await queueAt(t, t.agent);
    expect(html.match(/awaiting approval/g)).toHaveLength(2);
    expect(html.match(/Draft about /g)).toHaveLength(2);
    expect(html).toMatch(/<article[^>]*>(?:(?!<\/article>)[\s\S])*hs\.dhikr(?:(?!<\/article>)[\s\S])*>planned</);
    expect(t.llm.topics).toHaveLength(2);
  });

  it("gives each draft a different topic", async () => {
    const t = await startAt(FRIDAY_18_CAIRO);
    await tickAt(t, FRIDAY_18_CAIRO);
    expect(new Set(t.llm.topics).size).toBe(2);
  });

  it("does not draft before 18:00 Cairo on Friday", async () => {
    const t = await startAt("2026-01-16T15:59:00Z");
    await tickAt(t, "2026-01-16T15:59:00Z");

    expect(t.llm.topics).toHaveLength(0);
    expect(await queueAt(t, t.agent)).not.toContain("awaiting approval");
  });

  it("still drafts on Saturday if Friday's tick was missed", async () => {
    const t = await startAt("2026-01-17T08:00:00Z");
    await tickAt(t, "2026-01-17T08:00:00Z");
    expect(t.llm.topics).toHaveLength(2);
  });

  it("does not draft the following week on Sunday", async () => {
    const t = await startAt("2026-01-18T10:00:00Z");
    await tickAt(t, "2026-01-18T10:00:00Z");
    expect(t.llm.topics).toHaveLength(0);
  });

  it("drafts each week once however often it ticks", async () => {
    const t = await startAt(FRIDAY_18_CAIRO);
    await tickAt(t, FRIDAY_18_CAIRO);
    await tickAt(t, "2026-01-16T16:15:00Z");
    await tickAt(t, "2026-01-17T09:00:00Z");
    expect(t.llm.topics).toHaveLength(2);
  });

  it("never reuses a topic, and the starter list covers at least ten", async () => {
    const t = await startAt(FRIDAY_18_CAIRO);
    for (const friday of ["2026-01-16", "2026-01-23", "2026-01-30", "2026-02-06", "2026-02-13"]) {
      await tickAt(t, `${friday}T16:00:00Z`);
    }
    expect(t.llm.topics).toHaveLength(10);
    expect(new Set(t.llm.topics).size).toBe(10);
  });

  it("does not hand a topic whose draft just failed to the next slot", async () => {
    const t = await startAt(FRIDAY_18_CAIRO);
    t.llm.failNextWith = new Error("timeout");
    await tickAt(t, FRIDAY_18_CAIRO);

    expect(t.llm.topics).toHaveLength(2);
    expect(new Set(t.llm.topics).size).toBe(2);
    const html = await queueAt(t, t.agent);
    expect(html.match(/>skipped</g)).toHaveLength(1);
    expect(html.match(/awaiting approval/g)).toHaveLength(1);
  });

  it("asks for the open-to-work closing line on about one post in eight", async () => {
    const t = await startAt(FRIDAY_18_CAIRO);
    for (const friday of ["2026-01-16", "2026-01-23", "2026-01-30", "2026-02-06", "2026-02-13", "2026-02-20", "2026-02-27", "2026-03-06"]) {
      await tickAt(t, `${friday}T16:00:00Z`);
    }
    // 8 weeks = 16 topic posts: 2 should carry the line, and the same run must decide the same way again.
    expect(t.llm.topics).toHaveLength(16);
    expect(t.llm.openToWork.filter(Boolean)).toHaveLength(2);
  });

  it("skips a slot whose drafting fails, and shows the reason in the queue", async () => {
    const t = await startAt(FRIDAY_18_CAIRO);
    t.llm.failWith = new Error("model unavailable");
    await tickAt(t, FRIDAY_18_CAIRO);

    const html = await queueAt(t, t.agent);
    expect(html.match(/>skipped</g)).toHaveLength(2);
    expect(html).toContain("Drafting failed: model unavailable");
  });
});

describe("LinkedIn-style preview", () => {
  const FRIDAY = "2026-01-16T16:00:00Z";
  const previewOf = (html: string) => ({
    visible: html.match(/<span class="preview-visible">([\s\S]*?)<\/span>/)?.[1],
    seeMore: html.includes('class="see-more"'),
    folded: html.match(/<span class="preview-folded">([\s\S]*?)<\/span>/)?.[1],
  });

  it("cuts a long single-paragraph draft at the fold and offers 'see more'", async () => {
    const t = await startAt(FRIDAY);
    t.llm.fixedText = "word ".repeat(80).trim();
    await tickAt(t, FRIDAY);

    const preview = previewOf(await queueAt(t, t.agent));
    expect(preview.seeMore).toBe(true);
    expect(preview.visible!.length).toBeLessThanOrEqual(210);
    expect(preview.visible!.length).toBeGreaterThan(150);
    expect(preview.folded!.length).toBeGreaterThan(100);
  });

  it("cuts after three lines even when they are short", async () => {
    const t = await startAt(FRIDAY);
    t.llm.fixedText = "Hook line\nsecond line\nthird line\nfourth line";
    await tickAt(t, FRIDAY);

    const preview = previewOf(await queueAt(t, t.agent));
    expect(preview.visible).toContain("third line");
    expect(preview.visible).not.toContain("fourth line");
    expect(preview.folded).toContain("fourth line");
  });

  it("shows a short draft whole, with no 'see more'", async () => {
    const t = await startAt(FRIDAY);
    t.llm.fixedText = "A short post.";
    await tickAt(t, FRIDAY);

    const preview = previewOf(await queueAt(t, t.agent));
    expect(preview.visible).toBe("A short post.");
    expect(preview.seeMore).toBe(false);
  });

  it("escapes draft text so it cannot inject markup", async () => {
    const t = await startAt(FRIDAY);
    t.llm.fixedText = "<script>alert(1)</script> hello";
    await tickAt(t, FRIDAY);

    const html = await queueAt(t, t.agent);
    expect(html).not.toContain("<script>alert(1)");
    expect(html).toContain("&lt;script&gt;");
  });
});
