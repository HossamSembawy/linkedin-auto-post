import { timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import express, { type Express } from "express";
import type { Clock } from "./clock";
import type { Db } from "./db";
import { claimJob, finishJob } from "./job-runs";

/** External adapters. Later tickets flesh out each port; production wires real ones, tests fakes. */
export interface Adapters {
  linkedin: object;
  llm: object;
  github: object;
  telegram: { sendMessage(text: string): Promise<void> };
}

export interface Job {
  /** Unique per unit of work, e.g. "publish-slot:42". A key runs at most once, ever. */
  key: string;
  run(): Promise<void>;
}

/** Works out which jobs are due at `now`. Later tickets contribute sources (planner, drafting, publishing...). */
export type JobSource = (now: Date) => Job[];

export interface AppConfig {
  tickSecret: string;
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

  const runDueJobs = async () => {
    const due = deps.jobs.flatMap((source) => source(deps.clock.now()));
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
    const work = runDueJobs().finally(() => pending.delete(work));
    pending.add(work);
    res.status(202).json({ accepted: true });
  });

  /** Resolves once all background tick work started so far has finished (used by tests and shutdown). */
  const settled = async () => {
    while (pending.size > 0) await Promise.all([...pending]);
  };

  return { app, settled };
}
