import request from "supertest";
import { describe, expect, it } from "vitest";
import { buildTestApp, TICK_SECRET } from "./helpers/harness";

describe("POST /cron/tick", () => {
  it("answers 202 for the correct secret", async () => {
    const { app } = await buildTestApp();
    await request(app).post("/cron/tick").set("x-cron-secret", TICK_SECRET).expect(202);
  });

  it("answers 401 when the secret is missing", async () => {
    const { app } = await buildTestApp();
    await request(app).post("/cron/tick").expect(401);
  });

  it("answers 401 when the secret is wrong", async () => {
    const { app } = await buildTestApp();
    await request(app).post("/cron/tick").set("x-cron-secret", "nope").expect(401);
  });

  it("does not run any job for an unauthorised tick", async () => {
    let runs = 0;
    const { app, settled } = await buildTestApp({
      jobs: [() => [{ key: "j", run: async () => void runs++ }]],
    });
    await request(app).post("/cron/tick").set("x-cron-secret", "nope").expect(401);
    await settled();
    expect(runs).toBe(0);
  });
});
