import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createGithub } from "../src/github";

/** A stand-in for api.github.com that records requests and replies with the given status and body. */
async function startFakeGithub(status: number, body: unknown) {
  const requests: { url?: string; headers: http.IncomingHttpHeaders }[] = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers });
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, requests, close: () => new Promise((resolve) => server.close(resolve)) };
}

let open: { close(): Promise<unknown> } | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const SINCE = new Date("2026-01-09T16:00:00Z");

describe("GitHub adapter", () => {
  it("asks the repo's commits endpoint for the commits since a time, with the read-only token", async () => {
    const fake = (open = await startFakeGithub(200, []));
    const github = createGithub({ token: "ghp_secret", repo: "owner/hs-dhikr", apiBaseUrl: fake.url });
    await github.recentCommits(SINCE);
    const [req] = fake.requests;
    const url = new URL(req!.url!, fake.url);
    expect(url.pathname).toBe("/repos/owner/hs-dhikr/commits");
    expect(url.searchParams.get("since")).toBe("2026-01-09T16:00:00.000Z");
    expect(req!.headers.authorization).toBe("Bearer ghp_secret");
    expect(req!.headers.accept).toBe("application/vnd.github+json");
  });

  it("returns each commit's message and date, and nothing else about the code", async () => {
    const fake = (open = await startFakeGithub(200, [
      { sha: "abc123", commit: { message: "Add the counter\n\nIt counts taps.", committer: { date: "2026-01-12T10:00:00Z" } }, files: ["secret.ts"] },
    ]));
    const github = createGithub({ token: "t", repo: "owner/hs-dhikr", apiBaseUrl: fake.url });
    expect(await github.recentCommits(SINCE)).toEqual([
      { sha: "abc123", message: "Add the counter\n\nIt counts taps.", committedAt: new Date("2026-01-12T10:00:00Z") },
    ]);
  });

  it("throws, without leaking the token, when GitHub rejects the request", async () => {
    const fake = (open = await startFakeGithub(401, { message: "Bad credentials" }));
    const github = createGithub({ token: "ghp_secret", repo: "owner/hs-dhikr", apiBaseUrl: fake.url });
    const failure = await github.recentCommits(SINCE).then(() => null, (err: Error) => err);
    expect(failure?.message).toContain("401");
    expect(failure?.message).not.toContain("ghp_secret");
  });

  it("throws, without leaking the token, when GitHub cannot be reached", async () => {
    const github = createGithub({ token: "ghp_secret", repo: "owner/hs-dhikr", apiBaseUrl: "http://127.0.0.1:1" });
    const failure = await github.recentCommits(SINCE).then(() => null, (err: Error) => err);
    expect(failure).not.toBeNull();
    expect(failure?.message).not.toContain("ghp_secret");
  });

  it("throws when the answer is not a list of commits", async () => {
    const fake = (open = await startFakeGithub(200, { not: "a list" }));
    const github = createGithub({ token: "t", repo: "owner/hs-dhikr", apiBaseUrl: fake.url });
    await expect(github.recentCommits(SINCE)).rejects.toThrow(/unexpected/i);
  });
});
