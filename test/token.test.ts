import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { loadAccessToken } from "../src/token-store";
import { buildTestApp, signIn, TOKEN_KEY } from "./helpers/harness";

const DAY = 24 * 3600;

describe("stored LinkedIn token", () => {
  it("is saved on login and never in plaintext", async () => {
    const { app, linkedin, db } = await buildTestApp();
    await signIn(app, linkedin, { accessToken: "secret-token-abc" });

    expect(await loadAccessToken(db, TOKEN_KEY)).toBe("secret-token-abc");

    const raw = await db.execute(sql`select * from linkedin_credentials`);
    expect(JSON.stringify(raw.rows)).not.toContain("secret-token-abc");
  });

  it("is replaced by each new login", async () => {
    const { app, linkedin, db } = await buildTestApp();
    await signIn(app, linkedin, { accessToken: "first-token" });
    await signIn(app, linkedin, { accessToken: "second-token" });

    expect(await loadAccessToken(db, TOKEN_KEY)).toBe("second-token");
    const raw = await db.execute(sql`select count(*)::int as n from linkedin_credentials`);
    expect(raw.rows[0]).toEqual({ n: 1 });
  });

  it("is not stored when a non-owner logs in", async () => {
    const { app, linkedin, db } = await buildTestApp();
    await signIn(app, linkedin, { memberId: "intruder", accessToken: "intruder-token" });
    expect(await loadAccessToken(db, TOKEN_KEY)).toBeNull();
  });
});

describe("status bar", () => {
  it("shows the days left before the token expires, driven by the clock", async () => {
    const { app, linkedin, clock } = await buildTestApp({ startAt: "2026-03-01T10:00:00Z" });
    const { agent } = await signIn(app, linkedin, { expiresInSeconds: 60 * DAY });

    expect((await agent.get("/dashboard")).text).toContain("Token: 60 days left");

    clock.set("2026-03-06T10:00:00Z");
    expect((await agent.get("/dashboard")).text).toContain("Token: 55 days left");
  });

  it("says the token has expired once it has", async () => {
    const { app, linkedin, clock } = await buildTestApp({ startAt: "2026-03-01T10:00:00Z" });
    const { agent } = await signIn(app, linkedin, { expiresInSeconds: 2 * DAY });

    clock.set("2026-03-04T10:00:00Z");
    expect((await agent.get("/dashboard")).text).toContain("Token expired. Log in again.");
  });
});
