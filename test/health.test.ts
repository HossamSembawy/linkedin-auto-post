import request from "supertest";
import { describe, expect, it } from "vitest";
import { buildTestApp } from "./helpers/harness";

describe("GET /health", () => {
  it("reports ok when the app and database are up", async () => {
    const { app } = await buildTestApp();
    const res = await request(app).get("/health").expect(200);
    expect(res.body).toEqual({ status: "ok" });
  });
});
