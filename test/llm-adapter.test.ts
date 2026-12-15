import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createLlm } from "../src/llm";
import { DEFAULT_PROFILE } from "../src/settings";

/** A stand-in for the Messages API: records request bodies and replies with one text block. */
async function startFakeClaude(replyText: string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const bodies: any[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      bodies.push(JSON.parse(raw));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: replyText }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, bodies, close: () => new Promise((resolve) => server.close(resolve)) };
}

let open: { close(): Promise<unknown> } | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

async function review(replyText: string) {
  const fake = (open = await startFakeClaude(replyText));
  const llm = createLlm({ apiKey: "key", baseUrl: fake.url });
  return { fake, result: llm.reviewPost({ text: "A post", topic: "Indexes", profile: DEFAULT_PROFILE }) };
}

describe("the Claude adapter's safety review", () => {
  it("returns the verdict and asks for it as structured JSON", async () => {
    const { fake, result } = await review(JSON.stringify({ pass: false, reasons: ["It is political."] }));
    await expect(result).resolves.toEqual({ pass: false, reasons: ["It is political."] });
    expect(fake.bodies[0].output_config.format.type).toBe("json_schema");
    expect(fake.bodies[0].messages[0].content).toContain("A post");
  });

  it("gives a failing verdict with no reasons a reason, so the writer has something to act on", async () => {
    const { result } = await review(JSON.stringify({ pass: false, reasons: [] }));
    const verdict = await result;
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons).toHaveLength(1);
  });

  it("throws when the reply is not JSON or has the wrong shape", async () => {
    await expect((await review("looks fine to me")).result).rejects.toThrow(/not valid JSON/);
    await open?.close();
    await expect((await review(JSON.stringify({ ok: true }))).result).rejects.toThrow(/wrong shape/);
  });
});

describe("the Claude adapter's rewrite request", () => {
  it("sends the rejected draft and its reasons back as the conversation so far", async () => {
    const fake = (open = await startFakeClaude("A rewritten post"));
    const llm = createLlm({ apiKey: "key", baseUrl: fake.url });
    const text = await llm.draftTopicPost({
      topic: "Indexes",
      openToWork: false,
      profile: DEFAULT_PROFILE,
      feedback: { previousDraft: "Old draft", reasons: ["Too short."] },
    });
    expect(text).toBe("A rewritten post");
    const messages = fake.bodies[0].messages;
    expect(messages.map((m: { role: string }) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(messages[1].content).toBe("Old draft");
    expect(messages[2].content).toContain("Too short.");
  });
});

describe("the Claude adapter's drafting request", () => {
  it("tells Claude the target role and shows it the owner's writing samples", async () => {
    const fake = (open = await startFakeClaude("A post"));
    const llm = createLlm({ apiKey: "key", baseUrl: fake.url });
    await llm.draftTopicPost({
      topic: "Indexes",
      openToWork: false,
      profile: { role: "platform engineer", location: "Berlin", keywords: ["Go", "Kubernetes"], writingSamples: ["My own sample text."] },
    });
    const system: string = fake.bodies[0].system;
    for (const part of ["platform engineer", "Berlin", "Kubernetes", "My own sample text."]) expect(system).toContain(part);
  });
});

describe("the Claude adapter's card request", () => {
  const reply = (card: unknown) => startFakeClaude(JSON.stringify(card));

  it("returns the validated card content and asks for structured JSON, forcing a template when told to", async () => {
    const fake = (open = await reply({ template: "diagram", headline: "", title: "Request flow", code: "", steps: ["A", "B"], altText: "A to B" }));
    const llm = createLlm({ apiKey: "key", baseUrl: fake.url });
    const card = await llm.draftCard({ postText: "A post", topic: "Indexes", template: "diagram" });
    expect(card).toEqual({ template: "diagram", title: "Request flow", steps: ["A", "B"], altText: "A to B" });
    expect(fake.bodies[0].output_config.format.type).toBe("json_schema");
    expect(fake.bodies[0].messages[0].content).toContain('Use the "diagram" template');
  });

  it("rejects content a card cannot show", async () => {
    const fake = (open = await reply({ template: "takeaway", headline: "x".repeat(200), title: "", code: "", steps: [], altText: "alt" }));
    const llm = createLlm({ apiKey: "key", baseUrl: fake.url });
    await expect(llm.draftCard({ postText: "A post", topic: "Indexes" })).rejects.toThrow(/longer than 160/);
  });

  it("turns arrows and curly quotes into plain text the card font can draw, and refuses what it cannot draw", async () => {
    const fake = (open = await reply({ template: "diagram", headline: "", title: "Flow \u2192 done", code: "", steps: ["A \u2192 B", "It\u2019s C"], altText: "alt" }));
    const llm = createLlm({ apiKey: "key", baseUrl: fake.url });
    const card = await llm.draftCard({ postText: "A post", topic: "Indexes" });
    expect(card).toMatchObject({ title: "Flow -> done", steps: ["A -> B", "It's C"] });

    await open.close();
    const arabic = (open = await reply({ template: "takeaway", headline: "\u0645\u0631\u062d\u0628\u0627", title: "", code: "", steps: [], altText: "alt" }));
    const llm2 = createLlm({ apiKey: "key", baseUrl: arabic.url });
    await expect(llm2.draftCard({ postText: "A post", topic: "Indexes" })).rejects.toThrow(/cannot draw/);
  });

  it("rejects a card of a different type than the one asked for", async () => {
    const fake = (open = await reply({ template: "takeaway", headline: "Short", title: "", code: "", steps: [], altText: "alt" }));
    const llm = createLlm({ apiKey: "key", baseUrl: fake.url });
    await expect(llm.draftCard({ postText: "A post", topic: "Indexes", template: "code" })).rejects.toThrow(/not the code card/);
  });
});
