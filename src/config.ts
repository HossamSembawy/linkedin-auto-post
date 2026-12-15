import type { AppConfig } from "./app";

export interface ServerConfig extends AppConfig {
  databaseUrl: string;
  port: number;
  linkedinClientId: string;
  linkedinClientSecret: string;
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
  return {
    tickSecret: required(env, "TICK_SECRET"),
    databaseUrl: required(env, "DATABASE_URL"),
    port: Number(env.PORT ?? 3000),
    baseUrl: required(env, "BASE_URL").replace(/\/$/, ""),
    ownerLinkedinSub: required(env, "OWNER_LINKEDIN_SUB"),
    sessionSecret: required(env, "SESSION_SECRET"),
    tokenEncryptionKey,
    secureCookies: env.NODE_ENV === "production",
    linkedinClientId: required(env, "LINKEDIN_CLIENT_ID"),
    linkedinClientSecret: required(env, "LINKEDIN_CLIENT_SECRET"),
  };
}
