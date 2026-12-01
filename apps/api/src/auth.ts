import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

import type pg from "pg";
import type { DemoUser } from "@demo/contracts";

/** Writers recheck after listing locks and before booking/wallet locks. SHARE
 * keeps account tombstoning from passing an in-flight authenticated operation. */
export async function activeSession(client: pg.Pool | pg.PoolClient, cookie: string | undefined, lock = false): Promise<DemoUser | null> {
  const token = sessionToken(cookie);
  if (!token) return null;
  const result = await client.query<DemoUser>(`SELECT u.id,u.name,u.email FROM demo_sessions s JOIN demo_users u ON u.id=s.user_id
    WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND u.deleted_at IS NULL${lock ? " FOR SHARE OF u" : ""}`, [hashToken(token)]);
  return result.rows[0] ?? null;
}

const derive = promisify(scrypt);
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const key = await derive(password, salt, 64) as Buffer;
  return `scrypt:${salt}:${key.toString("hex")}`;
}

// Unknown accounts still run scrypt with the same parameters.
const dummyHash = `scrypt:${"0".repeat(32)}:${"0".repeat(128)}`;
export async function verifyPassword(password: string, stored: string = dummyHash): Promise<boolean> {
  const [algorithm, salt, encoded] = stored.split(":");
  if (algorithm !== "scrypt" || !salt || !encoded || !/^[a-f0-9]{128}$/.test(encoded)) return false;
  const actual = await derive(password, salt, 64) as Buffer;
  return timingSafeEqual(actual, Buffer.from(encoded, "hex"));
}
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
export function sessionToken(cookie: string | undefined): string | undefined {
  const matches = (cookie ?? "").split(";").map((value) => value.trim()).filter((value) => value.startsWith("demo_session="));
  if (matches.length !== 1) return undefined;
  const value = matches[0]!.slice("demo_session=".length);
  return /^[a-f0-9]{64}$/.test(value) ? value : undefined;
}

export const SESSION_SECONDS = 60 * 60 * 24 * 7;
export function sessionCookie(token: string, secure: boolean, maxAge = SESSION_SECONDS): string {
  return `demo_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}
