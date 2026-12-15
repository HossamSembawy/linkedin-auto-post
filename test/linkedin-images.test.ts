import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createLinkedIn, LinkedInApiError, LinkedInTokenInvalidError } from "../src/linkedin";

interface Captured {
  method?: string;
  url?: string;
  headers: http.IncomingHttpHeaders;
  raw: Buffer;
  json: unknown;
}

type Step = "init" | "upload" | "post";

/** A stand-in for api.linkedin.com and its upload host: records every request, fails the steps it is told to. */
async function startFake(failing: Partial<Record<Step, number>> = {}) {
  const requests: Captured[] = [];
  let base = "";
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      const isJson = (req.headers["content-type"] ?? "").includes("json");
      requests.push({ method: req.method, url: req.url, headers: req.headers, raw, json: isJson ? JSON.parse(raw.toString()) : null });
      const step: Step = req.url?.startsWith("/rest/images") ? "init" : req.url?.startsWith("/upload") ? "upload" : "post";
      const status = failing[step];
      if (status) {
        res.writeHead(status).end();
      } else if (step === "init") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ value: { uploadUrl: `${base}/upload/abc`, image: "urn:li:image:IMG1", uploadUrlExpiresAt: 1 } }));
      } else if (step === "upload") {
        res.writeHead(201).end();
      } else {
        res.writeHead(201, { "x-restli-id": "urn:li:share:99" }).end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, requests, close: () => new Promise((resolve) => server.close(resolve)) };
}

let open: { close(): Promise<unknown> } | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);

async function publishWithImage(failing: Partial<Record<Step, number>> = {}) {
  const fake = (open = await startFake(failing));
  const linkedin = createLinkedIn({ clientId: "id", clientSecret: "secret", apiBaseUrl: fake.base });
  const result = linkedin.publishPost({
    accessToken: "tok-123",
    authorUrn: "urn:li:person:abc",
    text: "Hello",
    image: { png: PNG, altText: "A diagram of a queue" },
  });
  return { fake, result };
}

describe("LinkedIn adapter: publishing a post with an image", () => {
  it("initializes the upload, uploads the bytes, then creates the post referencing the image with its alt text", async () => {
    const { fake, result } = await publishWithImage();
    expect(await result).toEqual({ postId: "urn:li:share:99" });

    const [init, upload, post] = fake.requests;
    expect(fake.requests).toHaveLength(3);

    expect(init?.method).toBe("POST");
    expect(init?.url).toBe("/rest/images?action=initializeUpload");
    expect(init?.headers.authorization).toBe("Bearer tok-123");
    expect(init?.headers["linkedin-version"]).toBe("202611");
    expect(init?.headers["x-restli-protocol-version"]).toBe("2.0.0");
    expect(init?.json).toEqual({ initializeUploadRequest: { owner: "urn:li:person:abc" } });

    expect(upload?.method).toBe("PUT");
    expect(upload?.url).toBe("/upload/abc");
    expect(upload?.headers.authorization).toBe("Bearer tok-123");
    expect(upload?.raw.equals(PNG)).toBe(true);

    expect(post?.method).toBe("POST");
    expect(post?.url).toBe("/rest/posts");
    expect(post?.json).toEqual({
      author: "urn:li:person:abc",
      commentary: "Hello",
      visibility: "PUBLIC",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      content: { media: { id: "urn:li:image:IMG1", altText: "A diagram of a queue" } },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    });
  });

  it.each([
    ["the upload cannot be initialized", { init: 500 } as const, 1],
    ["the image bytes cannot be uploaded", { upload: 500 } as const, 2],
  ])("creates no post when %s, and says so", async (_name, failing, calls) => {
    const { fake, result } = await publishWithImage(failing);
    await expect(result).rejects.toBeInstanceOf(LinkedInApiError);
    await expect(result).rejects.toThrow(/No post was created/);
    expect(fake.requests).toHaveLength(calls);
    expect(fake.requests.some((r) => r.url === "/rest/posts")).toBe(false);
  });

  it.each([
    ["init", { init: 401 } as const],
    ["upload", { upload: 403 } as const],
  ])("reports a rejected token at the %s step as a bad token, with no post created", async (_name, failing) => {
    const { fake, result } = await publishWithImage(failing);
    await expect(result).rejects.toBeInstanceOf(LinkedInTokenInvalidError);
    expect(fake.requests.some((r) => r.url === "/rest/posts")).toBe(false);
  });

  it("still makes no image calls for a post without an image", async () => {
    const fake = (open = await startFake());
    const linkedin = createLinkedIn({ clientId: "id", clientSecret: "secret", apiBaseUrl: fake.base });
    await linkedin.publishPost({ accessToken: "tok", authorUrn: "urn:li:person:abc", text: "Hello" });
    expect(fake.requests.map((r) => r.url)).toEqual(["/rest/posts"]);
    expect((fake.requests[0]?.json as { content?: unknown }).content).toBeUndefined();
  });
});
