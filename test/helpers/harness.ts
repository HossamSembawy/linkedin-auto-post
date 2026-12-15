import request from "supertest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { createApp, type JobSource, type Adapters } from "../../src/app";
import * as schema from "../../src/db/schema";
import type { Clock } from "../../src/clock";
import { LinkedInApiError, LinkedInTokenInvalidError, type LinkedInLogin, type LinkedInPort } from "../../src/linkedin";
import type { DraftingProfile } from "../../src/settings";
import type { DraftFeedback, LlmPort, Verdict } from "../../src/llm";
import type { SlotKind } from "../../src/db/schema";
import type { CardContent, CardTemplate } from "../../src/card";
import type { Commit, GithubPort } from "../../src/github";
import { INSTAGRAM_URL } from "../../src/post-rules";
import { createNotifier, notificationJobs, type TelegramPort } from "../../src/notifier";
import { publishJobs } from "../../src/publishing";
import { topicAlertJobs } from "../../src/topics";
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
  published: { accessToken: string; authorUrn: string; text: string; image?: { png: Buffer; altText: string } }[];
  /** When set, an image upload fails: nothing is published, as the real adapter guarantees. */
  failImage: boolean;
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
    failImage: false,
    failWith: null,
    registerLogin: (code, login) => void logins.set(code, login),
    authorizeUrl: (state, redirectUri) =>
      `https://fake-linkedin.test/authorize?${new URLSearchParams({ state, redirect_uri: redirectUri })}`,
    exchangeCode: async (code) => {
      const login = logins.get(code);
      if (!login) throw new Error(`unknown code ${code}`);
      return login;
    },
    publishPost: async (post) => {
      if (fake.rejectToken) throw new LinkedInTokenInvalidError();
      if (fake.failImage && post.image) throw new LinkedInApiError("LinkedIn image upload failed (upload: status 500). No post was created.");
      if (fake.failWith) throw fake.failWith;
      fake.published.push(post);
      return { postId: `urn:li:share:${fake.published.length}` };
    },
  };
  return fake;
}

/** A post that passes the format rules: 90 words, three hashtags, no links. */
export const validPost = (opening = "A short note on something I learned") =>
  `${opening}. ${"I keep practising it in small steps and writing down what I notice. ".repeat(7)}#nodejs #backend #learning`;

/** A valid hs.dhikr post: the same format rules, plus the Instagram link. */
export const validHsDhikrPost = (opening = "A note on directing the AI that built my app") =>
  validPost(opening).replace(" #nodejs", ` ${INSTAGRAM_URL} #nodejs`);

export interface FakeGithub extends GithubPort {
  /** Commits it returns, whatever the date asked for. */
  commits: Commit[];
  /** The `since` of every request, in order. */
  requested: Date[];
  failWith: Error | null;
}

/** Fake GitHub: tests script the week's commits or make the fetch fail. */
export function fakeGithub(): FakeGithub {
  const fake: FakeGithub = {
    commits: [],
    requested: [],
    failWith: null,
    recentCommits: async (since) => {
      fake.requested.push(since);
      if (fake.failWith) throw fake.failWith;
      return fake.commits;
    },
  };
  return fake;
}

export interface FakeLlm extends LlmPort {
  /** Topics it was asked to write about, in order (one entry per draft or rewrite). */
  topics: string[];
  /** Whether each request asked for the open-to-work closing line, in order. */
  openToWork: boolean[];
  /** The owner profile (target role and writing samples) sent with each request, in order. */
  profiles: DraftingProfile[];
  /** The rewrite feedback sent with each request, in order (undefined for a first draft). */
  feedback: (DraftFeedback | undefined)[];
  /** What it was asked to make a card from, in order (template is the forced type, if any). */
  cards: { postText: string; topic: string; template?: CardTemplate }[];
  /** When set, making a card fails with this error. */
  failCardWith: Error | null;
  /** What it was asked to write an hs.dhikr post from, in order (one entry per draft or rewrite). */
  hsdhikr: { commits: Commit[]; aspect?: string; openToWork: boolean; feedback?: DraftFeedback }[];
  /** Every text it was asked to review, in order. */
  reviewed: string[];
  /** The kind of post each review was for, in order. */
  reviewedKinds: SlotKind[];
  /** Texts to return from the next requests, in order; after they run out it writes a valid post. */
  draftQueue: string[];
  /** Verdicts to return from the next reviews, in order; after they run out it returns `defaultVerdict`. */
  verdictQueue: Verdict[];
  defaultVerdict: Verdict;
  failWith: Error | null;
  /** When set, the safety review fails with this error (the real one throws when no usable verdict comes back). */
  failReviewWith: Error | null;
  /** Fails only the next request, then behaves normally again. */
  failNextWith: Error | null;
  /** When set, every draft is this text. */
  fixedText: string | null;
}

/** Fake Claude: records what it was asked; tests script its drafts and verdicts or make it fail. */
export function fakeLlm(): FakeLlm {
  const fake: FakeLlm = {
    topics: [],
    openToWork: [],
    profiles: [],
    feedback: [],
    cards: [],
    failCardWith: null,
    hsdhikr: [],
    reviewed: [],
    reviewedKinds: [],
    draftQueue: [],
    verdictQueue: [],
    defaultVerdict: { pass: true, reasons: [] },
    failWith: null,
    failReviewWith: null,
    failNextWith: null,
    fixedText: null,
    draftTopicPost: async ({ topic, openToWork, profile, feedback }) => {
      fake.profiles.push(profile);
      fake.topics.push(topic);
      fake.openToWork.push(openToWork);
      fake.feedback.push(feedback);
      if (fake.failNextWith) {
        const err = fake.failNextWith;
        fake.failNextWith = null;
        throw err;
      }
      if (fake.failWith) throw fake.failWith;
      return fake.draftQueue.shift() ?? fake.fixedText ?? validPost(`Draft about ${topic}`);
    },
    draftHsDhikrPost: async ({ commits, aspect, openToWork, feedback }) => {
      fake.hsdhikr.push({ commits, aspect, openToWork, feedback });
      if (fake.failWith) throw fake.failWith;
      return fake.draftQueue.shift() ?? fake.fixedText ?? validHsDhikrPost(`Week note: ${aspect ?? commits[0]?.message ?? "commits"}`);
    },
    draftCard: async (input) => {
      fake.cards.push(input);
      if (fake.failCardWith) throw fake.failCardWith;
      const n = fake.cards.length; // each card differs, so a regenerated image can be told from the old one
      const template = input.template ?? "takeaway";
      const altText = `A ${template} card about ${input.topic} (${n})`;
      const content: CardContent =
        template === "code"
          ? { template, title: `Snippet ${n}`, code: `const n = ${n};`, altText }
          : template === "diagram"
            ? { template, title: `Flow ${n}`, steps: ["In", "Process", "Out"], altText }
            : { template, headline: `Takeaway number ${n}`, altText };
      return content;
    },
    reviewPost: async ({ text, kind }) => {
      fake.reviewed.push(text);
      fake.reviewedKinds.push(kind ?? "topic");
      if (fake.failReviewWith) throw fake.failReviewWith;
      return fake.verdictQueue.shift() ?? fake.defaultVerdict;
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

export function fakeAdapters(linkedin: LinkedInPort, llm: LlmPort, github: GithubPort, telegram: TelegramPort): Adapters {
  return { linkedin, llm, github, telegram };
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
  const github = fakeGithub();
  const telegram = fakeTelegram();
  const notifier = createNotifier(telegram, BASE_URL);
  const built = createApp({
    db,
    clock,
    adapters: fakeAdapters(linkedin, llm, github, telegram),
    config: {
      tickSecret: TICK_SECRET,
      baseUrl: BASE_URL,
      ownerLinkedinSub: OWNER_SUB,
      sessionSecret: SESSION_SECRET,
      tokenEncryptionKey: TOKEN_KEY,
      secureCookies: opts.secureCookies ?? false,
    },
    jobs: opts.jobs ?? [
      weeklyJobs({ db, llm, github, notifier }),
      publishJobs({ db, linkedin, notifier, tokenEncryptionKey: TOKEN_KEY, ownerLinkedinSub: OWNER_SUB }),
      notificationJobs({ db, notifier }),
      topicAlertJobs({ db, notifier }),
    ],
  });
  return { ...built, clock, linkedin, llm, github, telegram, db };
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
