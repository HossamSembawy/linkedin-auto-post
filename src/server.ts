import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { createApp } from "./app";
import { systemClock } from "./clock";
import { loadConfig } from "./config";
import { createLinkedIn } from "./linkedin";
import * as schema from "./db/schema";

const config = loadConfig();
const pool = new pg.Pool({ connectionString: config.databaseUrl });
// An idle connection dropped by Neon emits "error" on the pool; unhandled, it would crash the process.
pool.on("error", (err) => console.error("idle pg client error", err));
const db = drizzle(pool, { schema });

await migrate(db, { migrationsFolder: "./drizzle" });

const { app, settled } = createApp({
  db,
  clock: systemClock,
  config,
  // Real adapters and job sources are wired in by later tickets.
  adapters: {
    linkedin: createLinkedIn({ clientId: config.linkedinClientId, clientSecret: config.linkedinClientSecret }),
    llm: {},
    github: {},
    telegram: { sendMessage: async () => {} },
  },
  jobs: [],
});

const server = app.listen(config.port, () => console.log(`listening on :${config.port}`));

// On shutdown (e.g. Render redeploy), stop accepting requests and let in-flight tick work finish.
process.on("SIGTERM", () => {
  server.close();
  void settled().finally(() => pool.end().finally(() => process.exit(0)));
});
