import { timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import express, { type Express } from "express";
import type { Clock } from "./clock";
import type { Db } from "./db";
import { authRoutes } from "./auth-routes";
import { dashboardRoutes } from "./dashboard-routes";
import { claimJob, finishJob } from "./job-runs";
import type { GithubPort } from "./github";
import type { LinkedInPort } from "./linkedin";
import type { LlmPort } from "./llm";

/** External adapters. Later tickets flesh out each port; production wires real ones, tests fakes. */
export interface Adapters {
  linkedin: LinkedInPort;
  llm: LlmPort;
  github: GithubPort;
  telegram: { sendMessage(text: string): Promise<void> };
}

export interface Job {
  /** Unique per unit of work, e.g. "publish-slot:42". A key runs at most once, ever. */
  key: string;
  run(): Promise<void>;
}

/** Works out which jobs are due at `now`. Later tickets contribute sources (planner, drafting, publishing...). */
export type JobSource = (now: Date) => Job[] | Promise<Job[]>;

export interface AppConfig {
  tickSecret: string;
  /** Public origin of the app, used to build the OAuth redirect URI. */
  baseUrl: string;
  /** LinkedIn member ID (OIDC `sub`) of the one account allowed in. */
  ownerLinkedinSub: string;
  sessionSecret: string;
  /** base64 of 32 random bytes; encrypts the stored LinkedIn token. */
  tokenEncryptionKey: string;
  /** True when served over https, so cookies are only sent over HTTPS. */
  secureCookies: boolean;
}

export interface AppDeps {
  db: Db;
  clock: Clock;
  adapters: Adapters;
  config: AppConfig;
  jobs: JobSource[];
}

function secretMatches(provided: string | undefined, expected: string): boolean {
  if (provided === undefined) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createApp(deps: AppDeps): { app: Express; settled: () => Promise<void> } {
  const app = express();
  const pending = new Set<Promise<void>>();

  // Order matters: authRoutes guards everything under /dashboard, so it must be mounted first.
  app.use(authRoutes(deps));
  app.use(dashboardRoutes(deps));

  const runDueJobs = async () => {
    const now = deps.clock.now();
    const due = (await Promise.all(deps.jobs.map((source) => source(now)))).flat();
    for (const job of due) {
      try {
        if (!(await claimJob(deps.db, job.key, deps.clock.now()))) continue;
        await job.run();
        await finishJob(deps.db, job.key, deps.clock.now());
      } catch (err) {
        console.error(`job ${job.key} failed`, err);
      }
    }
  };

  app.get("/health", async (_req, res) => {
    try {
      await deps.db.execute(sql`select 1`);
      res.json({ status: "ok" });
    } catch {
      res.status(503).json({ status: "unavailable" });
    }
  });

  app.post("/cron/tick", (req, res) => {
    if (!secretMatches(req.header("x-cron-secret"), deps.config.tickSecret)) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    const work: Promise<void> = runDueJobs()
      .catch((err) => console.error("tick failed", err)) // e.g. a job source could not read the database
      .finally(() => pending.delete(work));
    pending.add(work);
    res.status(202).json({ accepted: true });
  });

  /** Resolves once all background tick work started so far has finished (used by tests and shutdown). */
  const settled = async () => {
    while (pending.size > 0) await Promise.all([...pending]);
  };

  return { app, settled };
}
