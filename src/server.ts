import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { createApp } from "./app";
import { systemClock } from "./clock";
import { loadConfig } from "./config";
import { createGithub } from "./github";
import { createLinkedIn } from "./linkedin";
import { createLlm } from "./llm";
import { createNotifier, notificationJobs } from "./notifier";
import { createTelegram } from "./telegram";
import { publishJobs } from "./publishing";
import { topicAlertJobs } from "./topics";
import { weeklyJobs } from "./weekly";
import * as schema from "./db/schema";

const config = loadConfig();
const pool = new pg.Pool({ connectionString: config.databaseUrl });
// An idle connection dropped by Neon emits "error" on the pool; unhandled, it would crash the process.
pool.on("error", (err) => console.error("idle pg client error", err));
const db = drizzle(pool, { schema });

await migrate(db, { migrationsFolder: "./drizzle" });

const llm = createLlm({ apiKey: config.anthropicApiKey });
const linkedin = createLinkedIn({ clientId: config.linkedinClientId, clientSecret: config.linkedinClientSecret });

const github = createGithub({ token: config.githubToken, repo: config.hsDhikrRepo });
const telegram = createTelegram({ botToken: config.telegramBotToken, chatId: config.telegramChatId });
const notifier = createNotifier(telegram, config.baseUrl);

const { app, settled } = createApp({
  db,
  clock: systemClock,
  config,
  adapters: { linkedin, llm, github, telegram },
  jobs: [
    weeklyJobs({ db, llm, github, notifier }),
    publishJobs({
      db,
      linkedin,
      notifier,
      tokenEncryptionKey: config.tokenEncryptionKey,
      ownerLinkedinSub: config.ownerLinkedinSub,
    }),
    notificationJobs({ db, notifier }),
    topicAlertJobs({ db, notifier }),
  ],
});

const server = app.listen(config.port, () => console.log(`listening on :${config.port}`));

// On shutdown (e.g. Render redeploy), stop accepting requests and let in-flight tick work finish.
process.on("SIGTERM", () => {
  server.close();
  void settled().finally(() => pool.end().finally(() => process.exit(0)));
});
