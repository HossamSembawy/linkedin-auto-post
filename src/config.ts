import type { AppConfig } from "./app";

export interface ServerConfig extends AppConfig {
  databaseUrl: string;
  port: number;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return {
    tickSecret: required(env, "TICK_SECRET"),
    databaseUrl: required(env, "DATABASE_URL"),
    port: Number(env.PORT ?? 3000),
  };
}
