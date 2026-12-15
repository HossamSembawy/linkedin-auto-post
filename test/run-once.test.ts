import request from "supertest";
import { describe, expect, it } from "vitest";
import { buildTestApp, TICK_SECRET } from "./helpers/harness";

const tick = (app: Parameters<typeof request>[0]) =>
  request(app).post("/cron/tick").set("x-cron-secret", TICK_SECRET);

describe("job run-once guarantee", () => {
  it("runs a job once when ticked repeatedly", async () => {
    let runs = 0;
    const { app, settled } = await buildTestApp({
      jobs: [() => [{ key: "draft-week:2026-W03", run: async () => void runs++ }]],
    });

    for (let i = 0; i < 3; i++) {
      await tick(app).expect(202);
      await settled();
    }

    expect(runs).toBe(1);
  });

  it("runs a job once when ticks overlap", async () => {
    let runs = 0;
    const { app, settled } = await buildTestApp({
      jobs: [
        () => [
          {
            key: "publish-slot:1",
            run: async () => {
              runs++;
              await new Promise((r) => setTimeout(r, 50)); // slow work spanning the other ticks
            },
          },
        ],
      ],
    });

    await Promise.all([tick(app), tick(app), tick(app), tick(app)]);
    await settled();

    expect(runs).toBe(1);
  });

  it("runs different job keys independently", async () => {
    const ran: string[] = [];
    const { app, settled } = await buildTestApp({
      jobs: [
        () => [
          { key: "a", run: async () => void ran.push("a") },
          { key: "b", run: async () => void ran.push("b") },
        ],
      ],
    });

    await tick(app);
    await settled();

    expect(ran.sort()).toEqual(["a", "b"]);
  });

  it("does not run a job again after it failed", async () => {
    let runs = 0;
    const { app, settled } = await buildTestApp({
      jobs: [
        () => [
          {
            key: "flaky",
            run: async () => {
              runs++;
              throw new Error("boom");
            },
          },
        ],
      ],
    });

    await tick(app);
    await settled();
    await tick(app);
    await settled();

    expect(runs).toBe(1);
  });
});
