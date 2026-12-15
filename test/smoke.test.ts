import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { runSmoke } from "../src/smoke";
import { BASE_URL, buildTestApp } from "./helpers/harness";

let open: http.Server | undefined;
afterEach(() => new Promise<void>((resolve) => (open ? open.close(() => resolve()) : resolve())));

const listen = async (server: http.Server) => {
  open = server;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

describe("the post-deploy smoke check", () => {
  it("passes against a healthy app: health, a rejected wrong tick secret, and the LinkedIn sign-in redirect", async () => {
    const { app } = await buildTestApp({ secureCookies: true }); // as production derives it from an https BASE_URL
    const url = await listen(http.createServer(app));
    const results = await runSmoke(url, { loginHost: "fake-linkedin.test", publicUrl: BASE_URL });
    expect(results.map((r) => r.name)).toEqual(["health", "tick rejects a wrong secret", "dashboard needs sign-in", "LinkedIn login redirect"]);
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });

  it("fails each check that is broken, and says why", async () => {
    const broken = http.createServer((req, res) => {
      if (req.url === "/health") res.writeHead(503).end("{}");
      else res.writeHead(202).end("{}"); // accepts any tick, serves the dashboard to anyone, never redirects to LinkedIn
    });
    const results = await runSmoke(await listen(broken), { loginHost: "www.linkedin.com" });
    expect(results.every((r) => !r.ok)).toBe(true);
    expect(results.every((r) => r.detail.length > 0)).toBe(true);
  });

  it("fails every check, rather than throwing, when the app cannot be reached", async () => {
    const results = await runSmoke("http://127.0.0.1:1", { loginHost: "www.linkedin.com" });
    expect(results).toHaveLength(4);
    expect(results.every((r) => !r.ok)).toBe(true);
  });
});

describe("the smoke check's redirect_uri comparison", () => {
  it("fails when the app is set up for a different address than the one it is served at", async () => {
    const { app } = await buildTestApp();
    const url = await listen(http.createServer(app));
    const results = await runSmoke(url, { loginHost: "fake-linkedin.test" }); // the app thinks it is https://app.test
    const login = results.find((r) => r.name === "LinkedIn login redirect");
    expect(login?.ok).toBe(false);
    expect(login?.detail).toContain("redirect_uri");
  });
});
