import request from "supertest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { createApp, type JobSource, type Adapters } from "../../src/app";
import * as schema from "../../src/db/schema";
import type { Clock } from "../../src/clock";
import type { LinkedInLogin, LinkedInPort } from "../../src/linkedin";

export const TICK_SECRET = "test-tick-secret";

export function fakeClock(start: string): Clock & { set(iso: string): void } {
  let current = new Date(start);
  return { now: () => current, set: (iso) => void (current = new Date(iso)) };
}

export const OWNER_SUB = "owner-member-id";
export const BASE_URL = "https://app.test";

/** Fake LinkedIn: tests register what an authorisation code will log in as. */
export function fakeLinkedIn(): LinkedInPort & { registerLogin(code: string, login: LinkedInLogin): void } {
  const logins = new Map<string, LinkedInLogin>();
  return {
    registerLogin: (code, login) => void logins.set(code, login),
    authorizeUrl: (state, redirectUri) =>
      `https://fake-linkedin.test/authorize?${new URLSearchParams({ state, redirect_uri: redirectUri })}`,
    exchangeCode: async (code) => {
      const login = logins.get(code);
      if (!login) throw new Error(`unknown code ${code}`);
      return login;
    },
  };
}

export function fakeAdapters(linkedin: LinkedInPort): Adapters {
  return { linkedin, llm: {}, github: {}, telegram: { sendMessage: async () => {} } };
}

export const SESSION_SECRET = "test-session-secret";
export const TOKEN_KEY = Buffer.alloc(32, 7).toString("base64");

export async function buildTestApp(
  opts: { jobs?: JobSource[]; startAt?: string; secureCookies?: boolean } = {},
) {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: "./drizzle" });
  const clock = fakeClock(opts.startAt ?? "2026-01-15T07:00:00Z");
  const linkedin = fakeLinkedIn();
  const built = createApp({
    db,
    clock,
    adapters: fakeAdapters(linkedin),
    config: {
      tickSecret: TICK_SECRET,
      baseUrl: BASE_URL,
      ownerLinkedinSub: OWNER_SUB,
      sessionSecret: SESSION_SECRET,
      tokenEncryptionKey: TOKEN_KEY,
      secureCookies: opts.secureCookies ?? false,
    },
    jobs: opts.jobs ?? [],
  });
  return { ...built, clock, linkedin, db };
}

/** POST /cron/tick with the correct secret by default; pass null to omit the header. */
export const tick = (app: Parameters<typeof request>[0], secret: string | null = TICK_SECRET) => {
  const req = request(app).post("/cron/tick");
  return secret === null ? req : req.set("x-cron-secret", secret);
};

let codeCounter = 0;

/** Runs the full OAuth flow against the fake LinkedIn and returns the cookie-holding agent. */
export async function signIn(
  app: Parameters<typeof request>[0],
  linkedin: ReturnType<typeof fakeLinkedIn>,
  login: Partial<LinkedInLogin> = {},
) {
  const agent = request.agent(app);
  const code = `code-${++codeCounter}`;
  linkedin.registerLogin(code, {
    memberId: OWNER_SUB,
    name: "Hossam Owner",
    accessToken: "access-token-1",
    expiresInSeconds: 60 * 24 * 3600,
    ...login,
  });
  const start = await agent.get("/auth/linkedin").expect(302);
  const state = new URL(start.headers.location as string).searchParams.get("state");
  const callback = await agent.get("/auth/linkedin/callback").query({ code, state });
  return { agent, start, callback };
}
