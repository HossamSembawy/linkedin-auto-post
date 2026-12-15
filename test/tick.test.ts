import { describe, expect, it } from "vitest";
import { buildTestApp, tick } from "./helpers/harness";

describe("POST /cron/tick", () => {
  it("answers 202 for the correct secret", async () => {
    const { app } = await buildTestApp();
    await tick(app).expect(202);
  });

  it("answers 401 when the secret is missing", async () => {
    const { app } = await buildTestApp();
    await tick(app, null).expect(401);
  });

  it("answers 401 when the secret is wrong", async () => {
    const { app } = await buildTestApp();
    await tick(app, "nope").expect(401);
  });

  it("does not run any job for an unauthorised tick", async () => {
    let runs = 0;
    const { app, settled } = await buildTestApp({
      jobs: [() => [{ key: "j", run: async () => void runs++ }]],
    });
    await tick(app, "nope").expect(401);
    await settled();
    expect(runs).toBe(0);
  });
});
