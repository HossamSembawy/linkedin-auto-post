import request from "supertest";
import { describe, expect, it } from "vitest";
import { CARD_LIMITS, CARD_TEMPLATES, renderCard, type GeneratedCard } from "../src/card";
import { queueAt, startAt, tickAt, validPost } from "./helpers/harness";

const FRIDAY = "2026-01-16T16:00:00Z";
const SUNDAY_SLOT = "2026-01-18T07:00:00Z";

const isPng = (buf: Buffer) => buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
const size = (png: Buffer) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });

const samples: Record<(typeof CARD_TEMPLATES)[number], GeneratedCard> = {
  takeaway: { template: "takeaway", headline: "An index is a shortcut the database keeps for you", altText: "Takeaway card" },
  code: {
    template: "code",
    title: "Parameterised query",
    code: "const rows = await db.query(\n  'select * from users where id = $1',\n  [id],\n);",
    altText: "Code card",
  },
  diagram: { template: "diagram", title: "How a request flows", steps: ["Browser", "Express", "Postgres"], altText: "Diagram card" },
};

describe("the card renderer", () => {
  it.each(CARD_TEMPLATES)("returns a valid LinkedIn-sized PNG for the %s template", async (template) => {
    const png = await renderCard(samples[template]);
    expect(isPng(png)).toBe(true);
    expect(size(png)).toEqual({ width: 1200, height: 627 });
  });

  it("fits the largest code and diagram the limits allow inside the frame", async () => {
    const code = Array.from({ length: CARD_LIMITS.codeLines }, () => "x".repeat(CARD_LIMITS.codeLineChars)).join("\n");
    const steps = Array.from({ length: CARD_LIMITS.stepMax }, () => "W".repeat(CARD_LIMITS.stepChars));
    expect(isPng(await renderCard({ template: "code", title: "W".repeat(CARD_LIMITS.title), code, altText: "a" }))).toBe(true);
    expect(isPng(await renderCard({ template: "diagram", title: "W".repeat(CARD_LIMITS.title), steps, altText: "a" }))).toBe(true);
  });

  it("copes with long text and non-Latin characters without failing", async () => {
    const png = await renderCard({ template: "takeaway", headline: `${"word ".repeat(80)}مرحبا`, altText: "x" });
    expect(isPng(png)).toBe(true);
  });
});

async function draftedWeek() {
  const t = await startAt(FRIDAY);
  await tickAt(t, FRIDAY);
  const ids = [...(await queueAt(t.agent)).matchAll(/data-slot="(\d+)"/g)].map((m) => Number(m[1]));
  return { ...t, sunday: ids[0]!, tuesday: ids[1]!, wednesday: ids[2]! };
}
type Week = Awaited<ReturnType<typeof draftedWeek>>;

const card = (html: string, id: number) =>
  html.match(new RegExp(`<article class="slot" data-slot="${id}">[\\s\\S]*?</article>`))?.[0] ?? "";
const cardPng = async (t: Week, id: number) => {
  const res = await t.agent.get(`/dashboard/slots/${id}/card.png`).buffer(true).parse((r, cb) => {
    const chunks: Buffer[] = [];
    r.on("data", (c: Buffer) => chunks.push(c));
    r.on("end", () => cb(null, Buffer.concat(chunks)));
  });
  return res;
};

describe("a drafted topic post", () => {
  it("gets a card made from its content, shown in the queue preview with alt text", async () => {
    const t = await draftedWeek();
    expect(t.llm.cards).toHaveLength(3); // two topic posts and the hs.dhikr post
    expect(t.llm.cards[0]?.postText).toContain("Draft about");
    expect(t.llm.cards[0]?.topic).toBe(t.llm.topics[0]);

    const html = card(await queueAt(t.agent), t.sunday);
    expect(html).toContain(`src="/dashboard/slots/${t.sunday}/card.png"`);
    expect(html).toMatch(/alt="[^"]+"/);
    expect(html).toContain('data-card-template="takeaway"');
  });

  it("serves the card as a PNG to the owner only, never cached", async () => {
    const t = await draftedWeek();
    const res = await cardPng(t, t.sunday);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(isPng(res.body as Buffer)).toBe(true);
    await request(t.app).get(`/dashboard/slots/${t.sunday}/card.png`).expect(302).expect("location", "/login");
  });

  it("keeps a good draft when only its card cannot be made, tells the owner, and lets them make one", async () => {
    const t = await startAt(FRIDAY);
    t.llm.failCardWith = new Error("card model unavailable");
    await tickAt(t, FRIDAY);
    const html = await queueAt(t.agent);
    expect(html.match(/>awaiting approval</g)).toHaveLength(3);
    expect(html).not.toContain("card.png");
    expect(html).toContain("Make card");
    expect(t.telegram.sent.filter((m) => m.includes("image card could not be made"))).toHaveLength(3);

    t.llm.failCardWith = null;
    const id = Number(html.match(/data-slot="(\d+)"/)![1]);
    await t.agent.post(`/dashboard/slots/${id}/card`).expect(302);
    expect(card(await queueAt(t.agent), id)).toContain("card.png");
  });
});

describe("changing a card", () => {
  const post = (t: Week, id: number, body: Record<string, string> = {}) =>
    t.agent.post(`/dashboard/slots/${id}/card`).type("form").send(body);

  it("regenerating replaces the image with a new one", async () => {
    const t = await draftedWeek();
    const before = (await cardPng(t, t.sunday)).body as Buffer;
    await post(t, t.sunday).expect(302);
    const after = (await cardPng(t, t.sunday)).body as Buffer;
    expect(isPng(after)).toBe(true);
    expect(after.equals(before)).toBe(false);
    expect(t.llm.cards.at(-1)?.template).toBe("takeaway"); // same type unless the owner switches it
  });

  it("switching the type asks for that template and replaces the card", async () => {
    const t = await draftedWeek();
    await post(t, t.sunday, { template: "code" }).expect(302);
    expect(t.llm.cards.at(-1)?.template).toBe("code");
    expect(card(await queueAt(t.agent), t.sunday)).toContain('data-card-template="code"');
    await post(t, t.sunday, { template: "diagram" }).expect(302);
    expect(card(await queueAt(t.agent), t.sunday)).toContain('data-card-template="diagram"');
  });

  it("refuses a template that does not exist", async () => {
    const t = await draftedWeek();
    await post(t, t.sunday, { template: "hologram" }).expect(422);
  });

  it("sends an approved slot back to awaiting approval, since the approval was for another image", async () => {
    const t = await draftedWeek();
    await t.agent.post(`/dashboard/slots/${t.sunday}/approve`);
    await post(t, t.sunday).expect(302);
    expect(card(await queueAt(t.agent), t.sunday)).toContain(">awaiting approval<");
  });

  it("keeps the old card when the new one cannot be made", async () => {
    const t = await draftedWeek();
    const before = (await cardPng(t, t.sunday)).body as Buffer;
    t.llm.failCardWith = new Error("down");
    await post(t, t.sunday).expect(502);
    expect(((await cardPng(t, t.sunday)).body as Buffer).equals(before)).toBe(true);
  });

  it("is refused once the slot has moved on", async () => {
    const t = await draftedWeek();
    await t.agent.post(`/dashboard/slots/${t.sunday}/skip`);
    await post(t, t.sunday).expect(409);
    await t.agent.post(`/dashboard/slots/${t.wednesday}/skip`);
    await post(t, t.wednesday).expect(409);
  });

  it("makes a new card when the draft is regenerated, and keeps the card when the owner edits the text", async () => {
    const t = await draftedWeek();
    const made = t.llm.cards.length;
    await t.agent.post(`/dashboard/slots/${t.sunday}/edit`).type("form").send({ text: validPost("Edited by the owner") }).expect(302);
    expect(t.llm.cards).toHaveLength(made);
    await t.agent.post(`/dashboard/slots/${t.sunday}/regenerate`).expect(302);
    expect(t.llm.cards).toHaveLength(made + 1);
  });
});

describe("publishing a post with its card", () => {
  it("uploads the stored card with its alt text along with the post", async () => {
    const t = await draftedWeek();
    const png = (await cardPng(t, t.sunday)).body as Buffer;
    const alt = card(await queueAt(t.agent), t.sunday).match(/alt="([^"]+)"/)![1];
    await t.agent.post(`/dashboard/slots/${t.sunday}/approve`);
    await tickAt(t, SUNDAY_SLOT);

    expect(t.linkedin.published).toHaveLength(1);
    const image = t.linkedin.published[0]!.image!;
    expect(image.png.equals(png)).toBe(true);
    expect(image.altText).toBe(alt);
  });

  it("fails the slot, creates no text-only post and alerts when the image upload fails", async () => {
    const t = await draftedWeek();
    await t.agent.post(`/dashboard/slots/${t.sunday}/approve`);
    t.linkedin.failImage = true;
    await tickAt(t, SUNDAY_SLOT);

    expect(t.linkedin.published).toHaveLength(0);
    const html = card(await queueAt(t.agent), t.sunday);
    expect(html).toContain(">failed<");
    expect(html).toContain("No post was created");
    expect(t.telegram.sent.at(-1)).toContain("No post was created");
  });
});
