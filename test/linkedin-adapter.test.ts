import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createLinkedIn, LinkedInApiError, LinkedInTokenInvalidError } from "../src/linkedin";

interface Captured {
  method?: string;
  url?: string;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

/** A stand-in for api.linkedin.com that records requests and replies as told. */
async function startFakeLinkedIn(reply: { status: number; headers?: Record<string, string>; drop?: boolean }) {
  const requests: Captured[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
      if (reply.drop) {
        req.socket.destroy(); // the connection dies after LinkedIn has the request
        return;
      }
      res.writeHead(reply.status, reply.headers);
      res.end();
    });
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

async function publish(
  reply: { status: number; headers?: Record<string, string>; drop?: boolean },
  text = "Hello",
) {
  const fake = await startFakeLinkedIn(reply);
  open = fake;
  const linkedin = createLinkedIn({ clientId: "id", clientSecret: "secret", apiBaseUrl: fake.url });
  const result = linkedin.publishTextPost({ accessToken: "tok-123", authorUrn: "urn:li:person:abc", text });
  return { fake, result };
}

const CREATED = { status: 201, headers: { "x-restli-id": "urn:li:share:6844785523593134080" } };

describe("LinkedIn adapter: publishing a text post", () => {
  it("posts to the Posts API with the pinned headers and the PUBLIC / MAIN_FEED body", async () => {
    const { fake, result } = await publish(CREATED);

    expect(await result).toEqual({ postId: "urn:li:share:6844785523593134080" });
    const [request] = fake.requests;
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe("/rest/posts");
    expect(request?.headers.authorization).toBe("Bearer tok-123");
    expect(request?.headers["linkedin-version"]).toBe("202611");
    expect(request?.headers["x-restli-protocol-version"]).toBe("2.0.0");
    expect(request?.headers["content-type"]).toContain("application/json");
    expect(request?.body).toEqual({
      author: "urn:li:person:abc",
      commentary: "Hello",
      visibility: "PUBLIC",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    });
  });

  it("escapes characters reserved by LinkedIn's little text format", async () => {
    const { fake, result } = await publish(
      CREATED,
      "Use (parentheses), [brackets], {braces}, <angles>, @me, *stars*, _under_, ~tilde~, a|b and back\\slash",
    );
    await result;
    expect((fake.requests[0]?.body as { commentary: string }).commentary).toBe(
      "Use \\(parentheses\\), \\[brackets\\], \\{braces\\}, \\<angles\\>, \\@me, \\*stars\\*, \\_under\\_, \\~tilde\\~, a\\|b and back\\\\slash",
    );
  });

  it("keeps real hashtags as hashtags but escapes a # that isn't one", async () => {
    const { fake, result } = await publish(CREATED, "I like C# and #NodeJs and #backend.");
    await result;
    expect((fake.requests[0]?.body as { commentary: string }).commentary).toBe(
      "I like C\\# and #NodeJs and #backend.",
    );
  });

  it("keeps line breaks", async () => {
    const { fake, result } = await publish(CREATED, "Line one\n\nLine two");
    await result;
    expect((fake.requests[0]?.body as { commentary: string }).commentary).toBe("Line one\n\nLine two");
  });

  it.each([401, 403])("maps a %i response to a typed token-invalid error", async (status) => {
    const { result } = await publish({ status });
    await expect(result).rejects.toBeInstanceOf(LinkedInTokenInvalidError);
  });

  it("reports other failures as a plain API error, not as a bad token", async () => {
    const { result } = await publish({ status: 500 });
    await expect(result).rejects.toBeInstanceOf(LinkedInApiError);
    await expect(result).rejects.not.toBeInstanceOf(LinkedInTokenInvalidError);
  });

  it("says the post may be live when the connection fails after the request was sent", async () => {
    const { result } = await publish({ status: 201, drop: true });
    await expect(result).rejects.toBeInstanceOf(LinkedInApiError);
    await expect(result).rejects.toThrow(/may or may not be live/);
  });

  it("treats a success with no post ID as an error, since the post can't be linked", async () => {
    const { result } = await publish({ status: 201 });
    await expect(result).rejects.toBeInstanceOf(LinkedInApiError);
  });
});
