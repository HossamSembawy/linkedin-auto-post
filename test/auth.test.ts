import request from "supertest";
import { describe, expect, it } from "vitest";
import { buildTestApp, OWNER_SUB, signIn } from "./helpers/harness";

describe("owner sign-in", () => {
  it("sends the browser to LinkedIn to authorise, returning to our callback", async () => {
    const { app } = await buildTestApp();
    const res = await request(app).get("/auth/linkedin").expect(302);
    const target = new URL(res.headers.location as string);
    expect(target.host).toBe("fake-linkedin.test");
    expect(target.searchParams.get("redirect_uri")).toBe("https://app.test/auth/linkedin/callback");
  });

  it("lets the owner log in and reach the dashboard", async () => {
    const { app, linkedin } = await buildTestApp();
    const { agent, callback } = await signIn(app, linkedin);

    expect(callback.status).toBe(302);
    expect(callback.headers.location).toBe("/dashboard");
    const dashboard = await agent.get("/dashboard").expect(200);
    expect(dashboard.text).toContain("Hossam Owner");
  });

  it("refuses a non-owner LinkedIn account and gives it no session", async () => {
    const { app, linkedin } = await buildTestApp();
    const { agent, callback } = await signIn(app, linkedin, { memberId: "someone-else" });

    expect(callback.status).toBe(403);
    await agent.get("/dashboard").expect(302).expect("location", "/login");
  });

  it("refuses a callback whose state does not match the login attempt", async () => {
    const { app, linkedin } = await buildTestApp();
    linkedin.registerLogin("c", {
      memberId: "owner-member-id",
      name: "x",
      accessToken: "t",
      expiresInSeconds: 100,
    });
    const agent = request.agent(app);
    await agent.get("/auth/linkedin");
    await agent.get("/auth/linkedin/callback").query({ code: "c", state: "forged" }).expect(400);
    await agent.get("/dashboard").expect(302).expect("location", "/login");
  });
});

describe("when LinkedIn fails", () => {
  it("shows a retryable error and gives no session if the token exchange fails", async () => {
    const { app } = await buildTestApp();
    const agent = request.agent(app);
    const start = await agent.get("/auth/linkedin");
    const state = new URL(start.headers.location as string).searchParams.get("state");

    // No login registered for this code, so the fake LinkedIn rejects the exchange.
    const res = await agent.get("/auth/linkedin/callback").query({ code: "rejected", state }).expect(502);
    expect(res.text).toContain("/login");
    await agent.get("/dashboard").expect(302).expect("location", "/login");
  });
});

describe("dashboard access", () => {
  it("redirects to login without an owner session", async () => {
    const { app } = await buildTestApp();
    await request(app).get("/dashboard").expect(302).expect("location", "/login");
  });

  it("offers Sign in with LinkedIn on the login page", async () => {
    const { app } = await buildTestApp();
    const res = await request(app).get("/login").expect(200);
    expect(res.text).toContain('href="/auth/linkedin"');
  });

  it("rejects a tampered session cookie", async () => {
    const { app } = await buildTestApp();
    await request(app)
      .get("/dashboard")
      .set("Cookie", "session=eyJzdWIiOiJvd25lci1tZW1iZXItaWQifQ.forged")
      .expect(302);
  });

  it("logs out: the session stops working", async () => {
    const { app, linkedin } = await buildTestApp();
    const { agent } = await signIn(app, linkedin);
    await agent.post("/logout").expect(302).expect("location", "/login");
    await agent.get("/dashboard").expect(302).expect("location", "/login");
  });

  it("is mobile friendly", async () => {
    const { app, linkedin } = await buildTestApp();
    const { agent } = await signIn(app, linkedin);
    const res = await agent.get("/dashboard");
    expect(res.text).toContain('name="viewport"');
  });
});

describe("session cookie", () => {
  it("is httpOnly, and secure in production", async () => {
    const { app, linkedin } = await buildTestApp({ secureCookies: true });
    linkedin.registerLogin("c", {
      memberId: OWNER_SUB,
      name: "Owner",
      accessToken: "t",
      expiresInSeconds: 100,
    });
    // The cookie jar won't resend Secure cookies over http, so carry the state cookie by hand.
    const start = await request(app).get("/auth/linkedin");
    const stateCookie = (start.headers["set-cookie"] as unknown as string[])[0]!;
    const state = new URL(start.headers.location as string).searchParams.get("state");

    const callback = await request(app)
      .get("/auth/linkedin/callback")
      .query({ code: "c", state })
      .set("Cookie", stateCookie.split(";")[0]!);

    const cookie = (callback.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("session="));
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
  });
});
