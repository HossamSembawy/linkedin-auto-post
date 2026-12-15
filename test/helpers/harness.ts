import request from "supertest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { createApp, type JobSource, type Adapters } from "../../src/app";
import * as schema from "../../src/db/schema";
import type { Clock } from "../../src/clock";
import { LinkedInTokenInvalidError, type LinkedInLogin, type LinkedInPort } from "../../src/linkedin";
import type { LlmPort } from "../../src/llm";
import { createNotifier, notificationJobs, type TelegramPort } from "../../src/notifier";
import { publishJobs } from "../../src/publishing";
import { weeklyJobs } from "../../src/weekly";

export const TICK_SECRET = "test-tick-secret";

export function fakeClock(start: string): Clock & { set(iso: string): void } {
  let current = new Date(start);
  return { now: () => current, set: (iso) => void (current = new Date(iso)) };
}

export const OWNER_SUB = "owner-member-id";
export const BASE_URL = "https://app.test";

export interface FakeLinkedIn extends LinkedInPort {
  registerLogin(code: string, login: LinkedInLogin): void;
  /** Every post it was asked to publish, in order. */
  published: { accessToken: string; authorUrn: string; text: string }[];
  /** When set, publishing is rejected as LinkedIn would reject a bad token (401/403). */
  rejectToken: boolean;
  failWith: Error | null;
}

/** Fake LinkedIn: tests register what an authorisation code will log in as, and see what was published. */
export function fakeLinkedIn(): FakeLinkedIn {
  const logins = new Map<string, LinkedInLogin>();
  const fake: FakeLinkedIn = {
    published: [],
    rejectToken: false,
    failWith: null,
    registerLogin: (code, login) => void logins.set(code, login),
    authorizeUrl: (state, redirectUri) =>
      `https://fake-linkedin.test/authorize?${new URLSearchParams({ state, redirect_uri: redirectUri })}`,
    exchangeCode: async (code) => {
      const login = logins.get(code);
      if (!login) throw new Error(`unknown code ${code}`);
      return login;
    },
    publishTextPost: async (post) => {
      if (fake.rejectToken) throw new LinkedInTokenInvalidError();
      if (fake.failWith) throw fake.failWith;
      fake.published.push(post);
      return { postId: `urn:li:share:${fake.published.length}` };
    },
  };
  return fake;
}

export interface FakeLlm extends LlmPort {
  /** Topics it was asked to write about, in order. */
  topics: string[];
  /** Whether each request asked for the open-to-work closing line, in order. */
  openToWork: boolean[];
  failWith: Error | null;
  /** Fails only the next request, then behaves normally again. */
  failNextWith: Error | null;
  fixedText: string | null;
}

/** Fake Claude: records the topics it was asked about; tests can make it fail or return fixed text. */
export function fakeLlm(): FakeLlm {
  const fake: FakeLlm = {
    topics: [],
    openToWork: [],
    failWith: null,
    failNextWith: null,
    fixedText: null,
    draftTopicPost: async ({ topic, openToWork }) => {
      fake.topics.push(topic);
      fake.openToWork.push(openToWork);
      if (fake.failNextWith) {
        const err = fake.failNextWith;
        fake.failNextWith = null;
        throw err;
      }
      if (fake.failWith) throw fake.failWith;
      return fake.fixedText ?? `Draft about ${topic}`;
    },
  };
  return fake;
}

export interface FakeTelegram extends TelegramPort {
  /** Every message it was asked to send to the owner chat, in order. */
  sent: string[];
  failWith: Error | null;
}

/** Fake Telegram: records messages; tests can make sending fail. */
export function fakeTelegram(): FakeTelegram {
  const fake: FakeTelegram = {
    sent: [],
    failWith: null,
    sendMessage: async (text) => {
      if (fake.failWith) throw fake.failWith;
      fake.sent.push(text);
    },
  };
  return fake;
}

export function fakeAdapters(linkedin: LinkedInPort, llm: LlmPort, telegram: TelegramPort): Adapters {
  return { linkedin, llm, github: {}, telegram };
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
  const llm = fakeLlm();
  const telegram = fakeTelegram();
  const notifier = createNotifier(telegram, BASE_URL);
  const built = createApp({
    db,
    clock,
    adapters: fakeAdapters(linkedin, llm, telegram),
    config: {
      tickSecret: TICK_SECRET,
      baseUrl: BASE_URL,
      ownerLinkedinSub: OWNER_SUB,
      sessionSecret: SESSION_SECRET,
      tokenEncryptionKey: TOKEN_KEY,
      secureCookies: opts.secureCookies ?? false,
    },
    jobs: opts.jobs ?? [
      weeklyJobs({ db, llm, notifier }),
      publishJobs({ db, linkedin, notifier, tokenEncryptionKey: TOKEN_KEY, ownerLinkedinSub: OWNER_SUB }),
      notificationJobs({ db, notifier }),
    ],
  });
  return { ...built, clock, linkedin, llm, telegram, db };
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

type TestApp = Awaited<ReturnType<typeof buildTestApp>>;

/** A built app plus an owner who has signed in, with the clock at `iso`. */
export async function startAt(iso: string) {
  const built = await buildTestApp({ startAt: iso });
  const { agent } = await signIn(built.app, built.linkedin);
  return { ...built, agent };
}

/** Moves the fake clock to `iso`, ticks the app, and waits for the background work to finish. */
export async function tickAt(built: TestApp, iso: string) {
  built.clock.set(iso);
  await tick(built.app).expect(202);
  await built.settled();
}

export async function queueAt(agent: Awaited<ReturnType<typeof signIn>>["agent"]) {
  return (await agent.get("/dashboard").expect(200)).text;
}
