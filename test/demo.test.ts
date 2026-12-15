import request from "supertest";
import { describe, expect, it } from "vitest";
import { createDemo } from "../src/demo";
import { checkPostRules } from "../src/post-rules";

describe("the demo", () => {
  it("lets a visitor sign in with the fake LinkedIn and review a seeded week of drafts, with no accounts or keys", async () => {
    const demo = await createDemo();
    const agent = request.agent(demo.app);
    const start = await agent.get("/auth/linkedin").expect(302);
    const callback = new URL(start.headers.location as string, "http://localhost");
    await agent.get(`${callback.pathname}${callback.search}`).expect(302).expect("location", "/dashboard");

    const html = (await agent.get("/dashboard").expect(200)).text;
    expect(html.match(/>awaiting approval</g)).toHaveLength(3);
    expect(html.match(/card\.png/g)).toHaveLength(3);
    expect(html).toContain("hs.dhikr post");
  });

  it("writes drafts that pass the same rules as real ones", async () => {
    const demo = await createDemo();
    const topic = await demo.llm.draftTopicPost({ topic: "How indexes speed up queries", openToWork: false, profile: await demo.profile() });
    expect(checkPostRules(topic, "topic")).toEqual([]);
    const hs = await demo.llm.draftHsDhikrPost({ commits: [], aspect: "something", openToWork: true, profile: await demo.profile() });
    expect(checkPostRules(hs, "hsdhikr")).toEqual([]);
  });

  it("keeps the dashboard behind the sign-in", async () => {
    const demo = await createDemo();
    await request(demo.app).get("/dashboard").expect(302).expect("location", "/login");
  });
});
