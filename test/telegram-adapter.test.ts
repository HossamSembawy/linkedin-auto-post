import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createTelegram } from "../src/telegram";

/** A stand-in for api.telegram.org that records requests and replies with the given status. */
async function startFakeTelegram(status: number) {
  const requests: { url?: string; body: unknown }[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      requests.push({ url: req.url, body: JSON.parse(raw) });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: status === 200 }));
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

describe("Telegram adapter", () => {
  it("sends the text to the configured chat through the bot's sendMessage method", async () => {
    const fake = (open = await startFakeTelegram(200));
    const telegram = createTelegram({ botToken: "123:secret", chatId: "42", apiBaseUrl: fake.url });
    await telegram.sendMessage("Drafts are ready");
    expect(fake.requests).toEqual([{ url: "/bot123:secret/sendMessage", body: { chat_id: "42", text: "Drafts are ready" } }]);
  });

  it("throws when Telegram rejects the message, without leaking the bot token", async () => {
    const fake = (open = await startFakeTelegram(400));
    const telegram = createTelegram({ botToken: "123:secret", chatId: "42", apiBaseUrl: fake.url });
    const failure = await telegram.sendMessage("hi").then(() => null, (err: Error) => err);
    expect(failure?.message).toContain("400");
    expect(failure?.message).not.toContain("secret");
  });

  it("throws, without leaking the bot token, when Telegram cannot be reached", async () => {
    const telegram = createTelegram({ botToken: "123:secret", chatId: "42", apiBaseUrl: "http://127.0.0.1:1" });
    const failure = await telegram.sendMessage("hi").then(() => null, (err: Error) => err);
    expect(failure).not.toBeNull();
    expect(failure?.message).not.toContain("secret");
  });
});
