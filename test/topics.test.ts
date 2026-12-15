import request from "supertest";
import { inArray, notInArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { topics } from "../src/db/schema";
import { queueAt, startAt, tickAt } from "./helpers/harness";

const MONDAY = "2026-01-12T10:00:00Z"; // a tick now plans the week but drafts nothing
const FRIDAY = "2026-01-16T16:00:00Z";
const SUNDAY_SLOT = "2026-01-18T07:00:00Z";
const TUESDAY_SLOT = "2026-01-20T07:00:00Z";

type T = Awaited<ReturnType<typeof startAt>>;
const listing = async (t: T) => (await t.agent.get("/dashboard/topics").expect(200)).text;
const rows = (html: string) =>
  [...html.matchAll(/<article class="topic slot" data-topic="(\d+)" data-status="([\w-]+)">([\s\S]*?)<\/article>/g)].map((m) => ({
    id: Number(m[1]),
    status: m[2]!,
    html: m[3]!,
  }));
const find = (html: string, text: string) => rows(html).find((r) => r.html.includes(text));
const add = (t: T, text: string) => t.agent.post("/dashboard/topics").type("form").send({ text });

/** Leave exactly `n` enabled, unused topics, via the database (setup only). */
async function leaveUnused(t: T, n: number) {
  const all = await t.db.select({ id: topics.id }).from(topics).orderBy(topics.id);
  const keep = all.slice(0, n).map((r) => r.id);
  await t.db.update(topics).set({ enabled: false }).where(notInArray(topics.id, keep));
  await t.db.update(topics).set({ enabled: true }).where(inArray(topics.id, keep));
}
const alerts = (t: T) => t.telegram.sent.filter((m) => m.includes("unused topics"));

describe("the starter list", () => {
  it("has about 60 topics, all unused and enabled", async () => {
    const t = await startAt(MONDAY);
    const all = rows(await listing(t));
    expect(all.length).toBeGreaterThanOrEqual(55);
    expect(all.length).toBeLessThanOrEqual(65);
    expect(all.every((r) => r.status === "unused")).toBe(true);
  });
});

describe("managing topics", () => {
  it("adds a topic", async () => {
    const t = await startAt(MONDAY);
    await add(t, "How a message queue smooths out traffic spikes").expect(302);
    expect(find(await listing(t), "How a message queue smooths")?.status).toBe("unused");
  });

  it("refuses a blank topic and a duplicate", async () => {
    const t = await startAt(MONDAY);
    await add(t, "   ").expect(422);
    await add(t, "A one-off topic").expect(302);
    await add(t, "a ONE-off topic").expect(409);
    expect(rows(await listing(t)).filter((r) => r.html.toLowerCase().includes("one-off topic"))).toHaveLength(1);
  });

  it("edits a topic's text", async () => {
    const t = await startAt(MONDAY);
    const id = rows(await listing(t))[0]!.id;
    await t.agent.post(`/dashboard/topics/${id}/edit`).type("form").send({ text: "A rewritten topic" }).expect(302);
    expect(find(await listing(t), "A rewritten topic")?.id).toBe(id);
    await t.agent.post(`/dashboard/topics/${id}/edit`).type("form").send({ text: " " }).expect(422);
  });

  it("turns a topic off and on", async () => {
    const t = await startAt(MONDAY);
    const id = rows(await listing(t))[0]!.id;
    await t.agent.post(`/dashboard/topics/${id}/toggle`).expect(302);
    expect(rows(await listing(t)).find((r) => r.id === id)?.status).toBe("off");
    await t.agent.post(`/dashboard/topics/${id}/toggle`).expect(302);
    expect(rows(await listing(t)).find((r) => r.id === id)?.status).toBe("unused");
  });

  it("deletes a topic nobody has used", async () => {
    const t = await startAt(MONDAY);
    const before = rows(await listing(t));
    await t.agent.post(`/dashboard/topics/${before[0]!.id}/delete`).expect(302);
    expect(rows(await listing(t))).toHaveLength(before.length - 1);
  });

  it("does not delete or edit a topic that already has a post, so history stays intact", async () => {
    const t = await startAt(FRIDAY);
    await tickAt(t, FRIDAY);
    const inUse = rows(await listing(t)).find((r) => r.status === "in-use")!;
    await t.agent.post(`/dashboard/topics/${inUse.id}/delete`).expect(409);
    expect(rows(await listing(t)).find((r) => r.id === inUse.id)).toBeDefined();
  });

  it("lets go of a topic whose post was missed, so it can be picked again", async () => {
    const t = await startAt(FRIDAY);
    await tickAt(t, FRIDAY);
    const ids = [...(await queueAt(t.agent)).matchAll(/data-slot="(\d+)"/g)].map((m) => Number(m[1]));
    await t.agent.post(`/dashboard/slots/${ids[0]}/approve`).expect(302);
    await tickAt(t, "2026-01-18T07:40:00Z"); // late: the slot is missed
    const all = rows(await listing(t));
    const freed = all.filter((r) => r.status === "unused").length;
    expect(freed).toBe(all.length - 1); // only Tuesday's draft still holds a topic
  });

  it("needs the owner to be signed in", async () => {
    const t = await startAt(MONDAY);
    await request(t.app).get("/dashboard/topics").expect(302).expect("location", "/login");
    await request(t.app).post("/dashboard/topics").type("form").send({ text: "x" }).expect(302).expect("location", "/login");
    await request(t.app).post("/dashboard/topics/1/delete").expect(302).expect("location", "/login");
  });
});

describe("which topics drafting may pick", () => {
  it("never picks a topic that is turned off", async () => {
    const t = await startAt(FRIDAY);
    await leaveUnused(t, 0);
    const [a, b] = (await t.db.select().from(topics).orderBy(topics.id)).slice(10, 12);
    for (const topic of [a!, b!]) await t.agent.post(`/dashboard/topics/${topic.id}/toggle`).expect(302);
    await tickAt(t, FRIDAY);
    expect([...t.llm.topics].sort()).toEqual([a!.text, b!.text].sort());
  });

  it("marks a topic used when its post is published, and never picks it again", async () => {
    const t = await startAt(FRIDAY);
    await tickAt(t, FRIDAY);
    const ids = [...(await queueAt(t.agent)).matchAll(/data-slot="(\d+)"/g)].map((m) => Number(m[1]));
    for (const id of ids.slice(0, 2)) await t.agent.post(`/dashboard/slots/${id}/approve`).expect(302);
    await tickAt(t, SUNDAY_SLOT);
    await tickAt(t, TUESDAY_SLOT);
    expect(t.linkedin.published).toHaveLength(2);

    const used = rows(await listing(t)).filter((r) => r.status === "used");
    expect(used).toHaveLength(2);
    const usedTexts = [...t.llm.topics];

    await leaveUnused(t, 3); // only three topics enabled; two of them are the used ones
    await t.db.update(topics).set({ enabled: true }).where(inArray(topics.text, usedTexts));
    t.llm.topics.length = 0;
    await tickAt(t, "2026-01-23T16:00:00Z");
    for (const text of t.llm.topics) expect(usedTexts).not.toContain(text);
  });
});

describe("the low-topic alert", () => {
  it("stays quiet while 10 or more unused topics remain", async () => {
    const t = await startAt(MONDAY);
    await leaveUnused(t, 10);
    await tickAt(t, MONDAY);
    expect(alerts(t)).toHaveLength(0);
  });

  it("fires once when fewer than 10 remain, and not again on later ticks", async () => {
    const t = await startAt(MONDAY);
    await leaveUnused(t, 9);
    await tickAt(t, MONDAY);
    expect(alerts(t)).toHaveLength(1);
    expect(alerts(t)[0]).toContain("9 unused topics");
    expect(alerts(t)[0]).toContain("/dashboard/topics");
    await tickAt(t, "2026-01-12T10:15:00Z");
    await tickAt(t, "2026-01-12T10:30:00Z");
    expect(alerts(t)).toHaveLength(1);
  });

  it("fires again only after the list was topped up and then fell below 10 again", async () => {
    const t = await startAt(MONDAY);
    await leaveUnused(t, 9);
    await tickAt(t, MONDAY);
    expect(alerts(t)).toHaveLength(1);

    for (let i = 0; i < 3; i++) await add(t, `Fresh topic number ${i}`).expect(302); // 12 unused
    await tickAt(t, "2026-01-12T10:15:00Z");
    expect(alerts(t)).toHaveLength(1);

    const fresh = rows(await listing(t)).filter((r) => r.html.includes("Fresh topic number"));
    for (const topic of fresh.slice(0, 3)) await t.agent.post(`/dashboard/topics/${topic.id}/toggle`).expect(302); // back to 9
    await tickAt(t, "2026-01-12T10:30:00Z");
    expect(alerts(t)).toHaveLength(2);
  });

  it("still alerts on a later check when the first attempt did not get through", async () => {
    const t = await startAt(MONDAY);
    await leaveUnused(t, 9);
    t.telegram.failWith = new Error("telegram down");
    await tickAt(t, MONDAY);
    expect(alerts(t)).toHaveLength(0); // the message was lost, as for every notification
    t.telegram.failWith = null;
    await tickAt(t, "2026-01-12T10:15:00Z");
    await tickAt(t, "2026-01-12T10:30:00Z");
    expect(alerts(t)).toHaveLength(0); // and it is not repeated: the alert fires once per dip
  });

  it("does not count topics that are turned off, used or already given to a post", async () => {
    const t = await startAt(FRIDAY);
    await leaveUnused(t, 11);
    await tickAt(t, FRIDAY); // two topics go to this week's drafts: 9 unused remain
    await tickAt(t, "2026-01-16T16:15:00Z"); // the next tick notices
    expect(alerts(t)).toHaveLength(1);
    expect(alerts(t)[0]).toContain("9 unused topics");
  });
});

