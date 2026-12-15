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
  GITHUB_TOKEN: "ghp_x",
  HS_DHIKR_REPO: "owner/hs-dhikr",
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

  it("reads the GitHub token and the hs-dhikr repository, and names them when missing", () => {
    expect(loadConfig(valid)).toMatchObject({ githubToken: "ghp_x", hsDhikrRepo: "owner/hs-dhikr" });
    for (const name of ["GITHUB_TOKEN", "HS_DHIKR_REPO"]) {
      const env: NodeJS.ProcessEnv = { ...valid };
      delete env[name];
      expect(() => loadConfig(env)).toThrow(new RegExp(name));
    }
  });

  it("rejects an encryption key that is not 32 bytes", () => {
    const short = Buffer.alloc(16, 1).toString("base64");
    expect(() => loadConfig({ ...valid, TOKEN_ENCRYPTION_KEY: short })).toThrow(/TOKEN_ENCRYPTION_KEY/);
  });
});
