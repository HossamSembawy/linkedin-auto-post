import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";

const valid = {
  TICK_SECRET: "t",
  DATABASE_URL: "postgres://x",
  BASE_URL: "https://app.example",
  OWNER_LINKEDIN_SUB: "abc",
  SESSION_SECRET: "s",
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
  LINKEDIN_CLIENT_ID: "id",
  LINKEDIN_CLIENT_SECRET: "secret",
  ANTHROPIC_API_KEY: "key",
  TELEGRAM_BOT_TOKEN: "bot",
  TELEGRAM_CHAT_ID: "123",
};

describe("loadConfig", () => {
  it("reads a complete environment", () => {
    expect(loadConfig(valid)).toMatchObject({ baseUrl: "https://app.example", ownerLinkedinSub: "abc", port: 3000 });
  });

  it("uses secure cookies when the app is served over https, not on localhost", () => {
    expect(loadConfig(valid).secureCookies).toBe(true);
    expect(loadConfig({ ...valid, BASE_URL: "http://localhost:3000" }).secureCookies).toBe(false);
  });

  it("names the missing variable", () => {
    const env: NodeJS.ProcessEnv = { ...valid };
    delete env.OWNER_LINKEDIN_SUB;
    expect(() => loadConfig(env)).toThrow(/OWNER_LINKEDIN_SUB/);
  });

  it("rejects an encryption key that is not 32 bytes", () => {
    const short = Buffer.alloc(16, 1).toString("base64");
    expect(() => loadConfig({ ...valid, TOKEN_ENCRYPTION_KEY: short })).toThrow(/TOKEN_ENCRYPTION_KEY/);
  });
});
