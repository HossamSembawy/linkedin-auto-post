import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "./db";
import { linkedinCredentials } from "./db/schema";

const ROW_ID = 1;

/** AES-256-GCM; stored as base64 `iv.tag.ciphertext`. `key` is base64 of 32 bytes. */
function encrypt(plaintext: string, key: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString("base64")).join(".");
}

function decrypt(stored: string, key: string): string {
  const [iv, tag, data] = stored.split(".").map((p) => Buffer.from(p, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv!);
  decipher.setAuthTag(tag!);
  return Buffer.concat([decipher.update(data!), decipher.final()]).toString("utf8");
}

/** Replace the stored token with a fresh one from a login. */
export async function saveAccessToken(
  db: Db,
  key: string,
  token: { accessToken: string; issuedAt: Date; expiresAt: Date },
): Promise<void> {
  const row = {
    encryptedToken: encrypt(token.accessToken, key),
    issuedAt: token.issuedAt,
    expiresAt: token.expiresAt,
    invalidatedAt: null, // a fresh login makes the token usable again
  };
  await db
    .insert(linkedinCredentials)
    .values({ id: ROW_ID, ...row })
    .onConflictDoUpdate({ target: linkedinCredentials.id, set: row });
}

export async function loadAccessToken(db: Db, key: string): Promise<string | null> {
  const [row] = await db.select().from(linkedinCredentials).where(eq(linkedinCredentials.id, ROW_ID));
  return row ? decrypt(row.encryptedToken, key) : null;
}

export interface TokenStatus {
  expiresAt: Date;
  /** Non-null once LinkedIn has rejected the token. */
  invalidatedAt: Date | null;
}

export async function loadTokenStatus(db: Db): Promise<TokenStatus | null> {
  const [row] = await db
    .select({ expiresAt: linkedinCredentials.expiresAt, invalidatedAt: linkedinCredentials.invalidatedAt })
    .from(linkedinCredentials)
    .where(eq(linkedinCredentials.id, ROW_ID));
  return row ?? null;
}

export async function markTokenInvalid(db: Db, now: Date): Promise<void> {
  await db.update(linkedinCredentials).set({ invalidatedAt: now }).where(eq(linkedinCredentials.id, ROW_ID));
}
