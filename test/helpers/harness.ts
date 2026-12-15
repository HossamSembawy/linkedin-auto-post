import request from "supertest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { createApp, type JobSource, type Adapters } from "../../src/app";
import * as schema from "../../src/db/schema";
import type { Clock } from "../../src/clock";

export const TICK_SECRET = "test-tick-secret";

export function fakeClock(start: string): Clock & { set(iso: string): void } {
  let current = new Date(start);
  return { now: () => current, set: (iso) => void (current = new Date(iso)) };
}

export function fakeAdapters(): Adapters {
  return { linkedin: {}, llm: {}, github: {}, telegram: { sendMessage: async () => {} } };
}

export async function buildTestApp(opts: { jobs?: JobSource[]; startAt?: string } = {}) {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: "./drizzle" });
  const clock = fakeClock(opts.startAt ?? "2026-01-15T07:00:00Z");
  const built = createApp({
    db,
    clock,
    adapters: fakeAdapters(),
    config: { tickSecret: TICK_SECRET },
    jobs: opts.jobs ?? [],
  });
  return { ...built, clock };
}

/** POST /cron/tick with the correct secret by default; pass null to omit the header. */
export const tick = (app: Parameters<typeof request>[0], secret: string | null = TICK_SECRET) => {
  const req = request(app).post("/cron/tick");
  return secret === null ? req : req.set("x-cron-secret", secret);
};
