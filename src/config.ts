import type { AppConfig } from "./app";

export interface ServerConfig extends AppConfig {
  databaseUrl: string;
  port: number;
  linkedinClientId: string;
  linkedinClientSecret: string;
  anthropicApiKey: string;
  telegramBotToken: string;
  /** The owner's chat; the only place notifications are ever sent. */
  telegramChatId: string;
  /** Read-only fine-grained token for the private hs-dhikr repository, and that repository as "owner/name". */
  githubToken: string;
  hsDhikrRepo: string;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const tokenEncryptionKey = required(env, "TOKEN_ENCRYPTION_KEY");
  if (Buffer.from(tokenEncryptionKey, "base64").length !== 32) {
    throw new Error("TOKEN_ENCRYPTION_KEY must be base64 of exactly 32 bytes");
  }
  const baseUrl = required(env, "BASE_URL").replace(/\/$/, "");
  return {
    tickSecret: required(env, "TICK_SECRET"),
    databaseUrl: required(env, "DATABASE_URL"),
    port: Number(env.PORT ?? 3000),
    baseUrl,
    ownerLinkedinSub: required(env, "OWNER_LINKEDIN_SUB"),
    sessionSecret: required(env, "SESSION_SECRET"),
    tokenEncryptionKey,
    // Cookies are Secure whenever the app is served over https (Render), so no env flag can be forgotten.
    secureCookies: baseUrl.startsWith("https://"),
    linkedinClientId: required(env, "LINKEDIN_CLIENT_ID"),
    linkedinClientSecret: required(env, "LINKEDIN_CLIENT_SECRET"),
    anthropicApiKey: required(env, "ANTHROPIC_API_KEY"),
    telegramBotToken: required(env, "TELEGRAM_BOT_TOKEN"),
    telegramChatId: required(env, "TELEGRAM_CHAT_ID"),
    githubToken: required(env, "GITHUB_TOKEN"),
    hsDhikrRepo: required(env, "HS_DHIKR_REPO"),
  };
}
