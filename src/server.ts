import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { createApp } from "./app";
import { systemClock } from "./clock";
import { loadConfig } from "./config";
import * as schema from "./db/schema";

const config = loadConfig();
const pool = new pg.Pool({ connectionString: config.databaseUrl });
const db = drizzle(pool, { schema });

await migrate(db, { migrationsFolder: "./drizzle" });

const { app } = createApp({
  db,
  clock: systemClock,
  config,
  // Real adapters and job sources are wired in by later tickets.
  adapters: {
    linkedin: {},
    llm: {},
    github: {},
    telegram: { sendMessage: async () => {} },
  },
  jobs: [],
});

app.listen(config.port, () => console.log(`listening on :${config.port}`));
