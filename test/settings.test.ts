import request from "supertest";
import { describe, expect, it } from "vitest";
import { DEFAULT_PROFILE } from "../src/settings";
import { queueAt, startAt, tickAt } from "./helpers/harness";

const FRIDAY = "2026-01-16T16:00:00Z";

const samples = ["First post I wrote.", "Second post I wrote.", "Third post I wrote."];
const form = (over: Record<string, unknown> = {}) => ({
  samples,
  role: "junior full-stack developer",
  location: "Dubai or remote",
  keywords: "TypeScript, React, Node.js",
  ...over,
});

const save = (t: Awaited<ReturnType<typeof startAt>>, body: Record<string, unknown> = form()) =>
  t.agent.post("/dashboard/settings").type("form").send(body);
const page = async (t: Awaited<ReturnType<typeof startAt>>) => (await t.agent.get("/dashboard/settings").expect(200)).text;

describe("the settings page", () => {
  it("shows the defaults until settings are saved", async () => {
    const t = await startAt(FRIDAY);
    const html = await page(t);
    expect(html).toContain(DEFAULT_PROFILE.role);
    expect(html).toContain("Cairo or remote");
    expect(html).toContain("Node.js, Express, PostgreSQL");
  });

  it("saves writing samples and target-role details, and shows them next time", async () => {
    const t = await startAt(FRIDAY);
    await save(t).expect(302).expect("location", "/dashboard/settings?saved=1");
    const html = await page(t);
    for (const sample of samples) expect(html).toContain(sample);
    expect(html).toContain("junior full-stack developer");
    expect(html).toContain("Dubai or remote");
    expect(html).toContain("TypeScript, React, Node.js");
  });

  it("lets the owner edit what they saved", async () => {
    const t = await startAt(FRIDAY);
    await save(t).expect(302);
    await save(t, form({ role: "backend engineer", samples: ["Only new one.", "Another.", "And a third."] })).expect(302);
    const html = await page(t);
    expect(html).toContain("backend engineer");
    expect(html).toContain("Only new one.");
    expect(html).not.toContain("First post I wrote.");
  });

  it("ignores blank sample boxes, and takes 3 to 5 samples", async () => {
    const t = await startAt(FRIDAY);
    await save(t, form({ samples: ["a one", "", "a two", "a three", "  "] })).expect(302);
    await save(t, form({ samples: ["1", "2", "3", "4", "5"] })).expect(302);
  });

  it.each([
    ["too few samples", { samples: ["one", "two"] }, "3 to 5 writing samples"],
    ["too many samples", { samples: ["1", "2", "3", "4", "5", "6"] }, "3 to 5 writing samples"],
    ["no role", { role: " " }, "target role"],
    ["no keywords", { keywords: " , " }, "keywords"],
  ])("refuses %s, says why, keeps what was typed and saves nothing", async (_name, over, message) => {
    const t = await startAt(FRIDAY);
    const res = await save(t, form({ role: "my typed role", ...over })).expect(422);
    expect(res.text).toContain(message);
    if (!("role" in over)) expect(res.text).toContain("my typed role");
    expect(await page(t)).toContain(DEFAULT_PROFILE.role);
  });

  it("escapes what it shows", async () => {
    const t = await startAt(FRIDAY);
    await save(t, form({ samples: ["<script>alert(1)</script>", "b", "c"] })).expect(302);
    const html = await page(t);
    expect(html).not.toContain("<script>alert(1)");
    expect(html).toContain("&lt;script&gt;");
  });

  it("needs the owner to be signed in", async () => {
    const t = await startAt(FRIDAY);
    await request(t.app).get("/dashboard/settings").expect(302).expect("location", "/login");
    await request(t.app).post("/dashboard/settings").type("form").send(form()).expect(302).expect("location", "/login");
  });
});

describe("drafting uses the settings", () => {
  it("sends the default profile to the LLM until settings are saved", async () => {
    const t = await startAt(FRIDAY);
    await tickAt(t, FRIDAY);
    expect(t.llm.profiles.length).toBeGreaterThan(0);
    for (const profile of t.llm.profiles) expect(profile).toEqual(DEFAULT_PROFILE);
  });

  it("sends the saved samples and target role with every draft and rewrite", async () => {
    const t = await startAt(FRIDAY);
    await save(t).expect(302);
    t.llm.draftQueue = ["too short #a #b #c"]; // forces a rewrite of the first draft
    await tickAt(t, FRIDAY);

    const expected = {
      role: "junior full-stack developer",
      location: "Dubai or remote",
      keywords: ["TypeScript", "React", "Node.js"],
      writingSamples: samples,
    };
    expect(t.llm.profiles).toHaveLength(3); // draft, rewrite, second slot
    for (const profile of t.llm.profiles) expect(profile).toEqual(expected);
  });

  it("uses the settings as they are when the owner regenerates a draft", async () => {
    const t = await startAt(FRIDAY);
    await tickAt(t, FRIDAY);
    const id = Number((await queueAt(t.agent)).match(/data-slot="(\d+)"/)![1]);
    await save(t).expect(302);
    await t.agent.post(`/dashboard/slots/${id}/regenerate`).expect(302);
    expect(t.llm.profiles.at(-1)?.writingSamples).toEqual(samples);
  });
});
