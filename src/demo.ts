import { PGlite } from "@electric-sql/pglite";
import { randomBytes } from "node:crypto";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { createApp } from "./app";
import { validateCard } from "./card";
import { systemClock } from "./clock";
import * as schema from "./db/schema";
import type { Commit, GithubPort } from "./github";
import type { LlmPort } from "./llm";
import type { LinkedInPort } from "./linkedin";
import { createNotifier } from "./notifier";
import { INSTAGRAM_URL } from "./post-rules";
import { loadProfile } from "./settings";
import { draftWeek, nextSunday, planWeek } from "./weekly";

export const DEMO_OWNER = "demo-owner";
export const DEMO_TICK_SECRET = "demo";

const DAY = 24 * 3600 * 1000;

/** What the demo "commits" look like: a plausible week of work on the app. */
const demoCommits = (now: Date): Commit[] =>
  [
    "Add a tap counter that survives closing the app",
    "Fix the counter resetting when the phone rotates",
    "Add a reminder screen with a daily notification time",
  ].map((message, i) => ({ sha: `demo${i}`, message, committedAt: new Date(now.getTime() - (i + 1) * DAY) }));

const demoGithub = (now: Date): GithubPort => ({ recentCommits: async () => demoCommits(now) });

const demoLinkedIn: LinkedInPort = {
  // "Sign in" bounces straight back to the app, as if LinkedIn had approved it.
  authorizeUrl: (state, redirectUri) => `${redirectUri}?${new URLSearchParams({ code: "demo", state })}`,
  exchangeCode: async () => ({ memberId: DEMO_OWNER, name: "Demo Owner", accessToken: "demo-token", expiresInSeconds: 60 * 24 * 3600 }),
  publishPost: async (post) => {
    console.log(`[demo] would publish to LinkedIn (${post.text.length} characters${post.image ? ", with an image" : ""})`);
    return { postId: `urn:li:share:demo-${Date.now()}` };
  },
};

const body = (lines: string[]) => lines.join("\n\n");

/** Canned posts that satisfy the real rules (80 to 150 words, three hashtags), so the demo shows real behaviour. */
const demoLlm: LlmPort = {
  draftTopicPost: async ({ topic, openToWork }) =>
    body([
      `Here is something I only understood after trying it myself: ${topic.replace(/[.?!]+$/, "")}.`,
      "When I first read about it, the explanation sounded simple and I nodded along. Then I tried to use it in a small project and found out how many details I had skipped. Writing it down step by step made the gaps obvious.",
      "What helped most was building the smallest example I could, breaking it on purpose, and fixing it again. Each mistake taught me one more rule that the documentation takes for granted.",
      "If you are learning the same thing, try explaining it to a friend who has never coded. The questions they ask are usually the ones that matter.",
      ...(openToWork ? ["I am open to junior backend roles, so if this resonates, say hello."] : []),
      "#softwareengineering #learning #backend",
    ]),
  draftHsDhikrPost: async ({ commits, aspect, openToWork }) =>
    body([
      commits.length > 0
        ? `This week I asked an AI to help me build "${commits[0]?.message.split("\n")[0]}" in my app, and the lesson was about direction, not code.`
        : `A note on directing an AI to build my own app: ${aspect}.`,
      "I did not hand over the whole idea at once. I broke the work into small pieces, asked for one at a time, and read every change before accepting it. When the AI got something wrong, such as a screen that reset itself, I described the symptom instead of guessing at the cause, and we found it together.",
      "The part that mattered most was checking its work with tests I understood.",
      ...(openToWork ? ["I am open to junior backend roles, so if this resonates, say hello."] : []),
      `See the app: ${INSTAGRAM_URL}`,
      "#softwareengineering #ai #buildinpublic",
    ]),
  draftCard: async ({ topic, template }) =>
    validateCard({
      template: template ?? "takeaway",
      headline: topic.length > 150 ? `${topic.slice(0, 147)}...` : topic,
      title: "Demo card",
      code: "const answer = 42;",
      steps: ["Idea", "Build", "Check"],
      altText: "A demo image card",
    }),
  reviewPost: async () => ({ pass: true, reasons: [] }),
};

/**
 * The real app, running on an in-memory database with pretend LinkedIn, Claude, GitHub and Telegram,
 * and one week of drafts already waiting. For looking around: nothing leaves the machine.
 */
export async function createDemo(options: { port?: number } = {}) {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: "./drizzle" });

  const now = systemClock.now();
  const baseUrl = `http://localhost:${options.port ?? 3000}`;
  const telegram = { sendMessage: async (text: string) => void console.log(`[demo] Telegram message: ${text}`) };
  const github = demoGithub(now);
  const notifier = createNotifier(telegram, baseUrl);

  const { app, settled } = createApp({
    db,
    clock: systemClock,
    adapters: { linkedin: demoLinkedIn, llm: demoLlm, github, telegram },
    config: {
      tickSecret: DEMO_TICK_SECRET,
      baseUrl,
      ownerLinkedinSub: DEMO_OWNER,
      sessionSecret: randomBytes(16).toString("hex"),
      tokenEncryptionKey: randomBytes(32).toString("base64"),
      secureCookies: false,
    },
    jobs: [],
  });

  const sunday = nextSunday(now);
  await planWeek(db, sunday);
  await draftWeek(db, { llm: demoLlm, github, notifier }, sunday, now);

  return { app, settled, llm: demoLlm, profile: () => loadProfile(db), close: () => client.close() };
}
