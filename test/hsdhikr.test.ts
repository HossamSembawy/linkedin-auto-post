import { describe, expect, it } from "vitest";
import { ASPECTS } from "../src/hsdhikr";
import { INSTAGRAM_URL } from "../src/post-rules";
import { queueAt, startAt, tickAt, validHsDhikrPost, validPost } from "./helpers/harness";

// Winter, Cairo = UTC+2. Drafting is due Friday 18:00 Cairo (16:00Z) for the week starting Sunday.
const FRIDAY = "2026-01-16T16:00:00Z";
const NEXT_FRIDAY = "2026-01-23T16:00:00Z";
const WEDNESDAY_SLOT = "2026-01-21T07:00:00Z";
const COMMITS = [
  { sha: "a1", message: "Add the tap counter\n\nTaps are stored locally.", committedAt: new Date("2026-01-12T10:00:00Z") },
  { sha: "b2", message: "Fix the counter resetting on rotate", committedAt: new Date("2026-01-13T10:00:00Z") },
];

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082", "hex");
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 1)]);

async function draftedWeek(setup?: (t: Awaited<ReturnType<typeof startAt>>) => void) {
  const t = await startAt(FRIDAY);
  setup?.(t);
  await tickAt(t, FRIDAY);
  const ids = [...(await queueAt(t.agent)).matchAll(/data-slot="(\d+)"/g)].map((m) => Number(m[1]));
  return { ...t, sunday: ids[0]!, wednesday: ids[2]! };
}
type Week = Awaited<ReturnType<typeof draftedWeek>>;

const card = (html: string, id: number) =>
  html.match(new RegExp(`<article class="slot" data-slot="${id}">[\\s\\S]*?</article>`))?.[0] ?? "";
const cardPng = (t: Week, id: number) =>
  t.agent.get(`/dashboard/slots/${id}/card.png`).buffer(true).parse((r, cb) => {
    const chunks: Buffer[] = [];
    r.on("data", (c: Buffer) => chunks.push(c));
    r.on("end", () => cb(null, Buffer.concat(chunks)));
  });
const upload = (t: Week, id: number, file: Buffer, filename: string, altText?: string) => {
  const req = t.agent.post(`/dashboard/slots/${id}/upload`).attach("image", file, filename);
  return altText === undefined ? req : req.field("altText", altText);
};

describe("the Wednesday hs.dhikr draft", () => {
  it("is built from the past week's commits, read from GitHub when drafting starts", async () => {
    const t = await draftedWeek((x) => (x.github.commits = COMMITS));
    expect(t.github.requested).toEqual([new Date("2026-01-09T16:00:00Z")]); // seven days before drafting
    const [asked] = t.llm.hsdhikr;
    expect(asked?.commits.map((c) => c.message)).toEqual(COMMITS.map((c) => c.message));
    expect(asked?.aspect).toBeUndefined();

    const html = card(await queueAt(t.agent), t.wednesday);
    expect(html).toContain(">awaiting approval<");
    expect(html).toContain("hs.dhikr post");
    expect(html).toContain("Add the tap counter"); // the fake writes its opening from the first commit
    expect(html).toContain(INSTAGRAM_URL);
  });

  it("with no commits writes about an aspect not yet covered, and records it as covered", async () => {
    const week1 = await draftedWeek();
    const first = week1.llm.hsdhikr[0]?.aspect;
    expect(first).toBeDefined();
    expect(ASPECTS).toContain(first);
    expect(week1.llm.hsdhikr[0]?.commits).toEqual([]);

    await tickAt(week1, NEXT_FRIDAY);
    const second = week1.llm.hsdhikr.at(-1)?.aspect;
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
  });

  it("does not use up an aspect when the week's commits are used", async () => {
    const t = await draftedWeek((x) => (x.github.commits = COMMITS));
    t.github.commits = [];
    await tickAt(t, NEXT_FRIDAY);
    expect(t.llm.hsdhikr.at(-1)?.aspect).toBe(ASPECTS[0]);
  });

  it("goes through the same checks as a topic post: a draft without the Instagram link is rewritten and then reviewed", async () => {
    // The queue feeds the drafts in order: two topic posts, then the hs.dhikr post and its rewrite.
    const t = await draftedWeek((x) => {
      x.llm.draftQueue = [validPost("Topic one"), validPost("Topic two"), validPost("No link here"), validHsDhikrPost("Fixed")];
    });
    expect(t.llm.hsdhikr).toHaveLength(2);
    expect(t.llm.hsdhikr[1]?.feedback?.reasons.join(" ")).toContain("Instagram");
    expect(t.llm.reviewedKinds.at(-1)).toBe("hsdhikr");
    expect(card(await queueAt(t.agent), t.wednesday)).toContain(">awaiting approval<");
  });

  it("gets a template card made from its content when there is no upload", async () => {
    const t = await draftedWeek();
    const html = card(await queueAt(t.agent), t.wednesday);
    expect(html).toContain('data-card-template="takeaway"');
    expect(t.llm.cards.at(-1)?.postText).toContain(INSTAGRAM_URL);
    expect((await cardPng(t, t.wednesday)).status).toBe(200);
  });

  it("is skipped with a reason, and the owner alerted, when GitHub cannot be read", async () => {
    const t = await draftedWeek((x) => (x.github.failWith = new Error("GitHub rejected the request (HTTP 401)")));
    const html = card(await queueAt(t.agent), t.wednesday);
    expect(html).toContain(">skipped<");
    expect(html).toContain("hs-dhikr");
    expect(html).toContain("HTTP 401");
    expect(t.telegram.sent.some((m) => m.includes("HTTP 401"))).toBe(true);
    expect(t.llm.hsdhikr).toHaveLength(0);
    // the topic posts are not affected
    expect(card(await queueAt(t.agent), t.sunday)).toContain(">awaiting approval<");
  });

  it("offers editing, skipping and card changes but not a topic swap or a regenerate", async () => {
    const t = await draftedWeek();
    const html = card(await queueAt(t.agent), t.wednesday);
    expect(html).toContain("Edit");
    expect(html).toContain("Skip");
    expect(html).not.toContain("Swap topic");
    expect(html).not.toContain("/regenerate");
    expect(html).not.toContain("coming in a later release");
  });

  it("keeps the Instagram link rule when the owner edits the text", async () => {
    const t = await draftedWeek();
    const without = validPost("My own words");
    const res = await t.agent.post(`/dashboard/slots/${t.wednesday}/edit`).type("form").send({ text: without });
    expect(res.status).toBe(422);
    expect(res.text).toContain("Instagram");
    await t.agent.post(`/dashboard/slots/${t.wednesday}/edit`).type("form").send({ text: validHsDhikrPost("My own words") }).expect(302);
  });
});

describe("uploading a screenshot for a slot", () => {
  it("replaces the card with the uploaded image, with the owner's alt text", async () => {
    const t = await draftedWeek();
    await upload(t, t.wednesday, PNG, "shot.png", "The counter screen of hs.dhikr").expect(302);

    const html = card(await queueAt(t.agent), t.wednesday);
    expect(html).toContain('data-card-template="upload"');
    expect(html).toContain('alt="The counter screen of hs.dhikr"');
    const res = await cardPng(t, t.wednesday);
    expect(res.headers["content-type"]).toBe("image/png");
    expect((res.body as Buffer).equals(PNG)).toBe(true);
  });

  it("accepts a JPEG and serves it as one", async () => {
    const t = await draftedWeek();
    await upload(t, t.wednesday, JPEG, "frame.jpg", "A video frame").expect(302);
    const res = await cardPng(t, t.wednesday);
    expect(res.headers["content-type"]).toBe("image/jpeg");
    expect((res.body as Buffer).equals(JPEG)).toBe(true);
  });

  it("is what gets published, and an approval is withdrawn by the change", async () => {
    const t = await draftedWeek();
    await t.agent.post(`/dashboard/slots/${t.wednesday}/approve`).expect(302);
    await upload(t, t.wednesday, PNG, "shot.png", "Screenshot").expect(302);
    expect(card(await queueAt(t.agent), t.wednesday)).toContain(">awaiting approval<");

    await t.agent.post(`/dashboard/slots/${t.wednesday}/approve`).expect(302);
    await tickAt(t, WEDNESDAY_SLOT);
    const post = t.linkedin.published.find((p) => p.text.includes(INSTAGRAM_URL));
    expect(post?.image?.png.equals(PNG)).toBe(true);
    expect(post?.image?.altText).toBe("Screenshot");
  });

  it("needs alt text: without it the owner is asked to describe the image, and nothing changes", async () => {
    const t = await draftedWeek();
    const before = (await cardPng(t, t.wednesday)).body as Buffer;
    const res = await upload(t, t.wednesday, PNG, "shot.png", "   ");
    expect(res.status).toBe(422);
    expect(res.text).toContain("alt text");
    expect(((await cardPng(t, t.wednesday)).body as Buffer).equals(before)).toBe(true);
  });

  it("refuses a file that is not a PNG or JPEG, or no file at all", async () => {
    const t = await draftedWeek();
    expect((await upload(t, t.wednesday, Buffer.from("<script>alert(1)</script>"), "x.png", "alt")).status).toBe(422);
    const none = await t.agent.post(`/dashboard/slots/${t.wednesday}/upload`).field("altText", "alt");
    expect(none.status).toBe(422);
  });

  it("refuses a file that is too large", async () => {
    const t = await draftedWeek();
    const big = Buffer.concat([PNG, Buffer.alloc(6 * 1024 * 1024)]);
    expect((await upload(t, t.wednesday, big, "big.png", "alt")).status).toBe(413);
  });

  it("can be replaced by a template card again", async () => {
    const t = await draftedWeek();
    await upload(t, t.wednesday, PNG, "shot.png", "Screenshot").expect(302);
    await t.agent.post(`/dashboard/slots/${t.wednesday}/card`).type("form").send({}).expect(302);
    expect(card(await queueAt(t.agent), t.wednesday)).toContain('data-card-template="takeaway"');
  });

  it("is refused once the slot can no longer be changed", async () => {
    const t = await draftedWeek();
    await t.agent.post(`/dashboard/slots/${t.wednesday}/skip`).expect(302);
    expect((await upload(t, t.wednesday, PNG, "shot.png", "alt")).status).toBe(409);
  });

  it("is for the signed-in owner only", async () => {
    const t = await draftedWeek();
    const { default: request } = await import("supertest");
    await request(t.app).post(`/dashboard/slots/${t.wednesday}/upload`).attach("image", PNG, "shot.png").field("altText", "x").expect(302).expect("location", "/login");
  });
});
