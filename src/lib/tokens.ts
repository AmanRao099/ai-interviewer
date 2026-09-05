import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { serverEnv } from "@/lib/env";

/**
 * Invite tokens are `<random>.<sig>`.
 *
 * The random half is what the DB stores and looks up. The signature half lets
 * us reject forged/scanned tokens with zero database round-trips, which keeps
 * the fully public `/interview/[token]` route cheap to abuse.
 */

const RANDOM_BYTES = 24; // 192 bits
const SIG_LENGTH = 16;

function sign(raw: string): string {
  return createHmac("sha256", serverEnv().TOKEN_SIGNING_SECRET)
    .update(raw)
    .digest("base64url")
    .slice(0, SIG_LENGTH);
}

export function createInviteToken(): string {
  const raw = randomBytes(RANDOM_BYTES).toString("base64url");
  return `${raw}.${sign(raw)}`;
}

/** Store only the random lookup key, never the directly usable bearer token. */
export function inviteTokenStorageKey(token: string): string {
  return token.split(".", 1)[0] ?? token;
}

/** Reconstruct a signed token; legacy rows that stored the full token still work. */
export function inviteTokenFromStorage(stored: string): string {
  return stored.includes(".") ? stored : `${stored}.${sign(stored)}`;
}

export function inviteTokenLookupKeys(token: string): string[] {
  const raw = token.split(".", 1)[0];
  return raw && raw !== token ? [raw, token] : [token];
}

/** Constant-time signature check. Returns false for any malformed input. */
export function verifyInviteToken(token: string): boolean {
  const parts = token.split(".");
  if (parts.length !== 2) return false;

  const [raw, sig] = parts;
  if (!raw || !/^[A-Za-z0-9_-]{32}$/.test(raw) || !sig || sig.length !== SIG_LENGTH) return false;

  const expected = Buffer.from(sign(raw));
  const actual = Buffer.from(sig);
  if (expected.length !== actual.length) return false;

  return timingSafeEqual(expected, actual);
}

export function inviteUrl(token: string): string {
  const base = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
  return `${base.replace(/\/$/, "")}/interview/${token}`;
}

export function inviteExpiry(): Date {
  return new Date(Date.now() + serverEnv().INVITE_TTL_HOURS * 3600_000);
}

/**
 * One-way hash for consent audit. We record that a specific client consented
 * without retaining the raw IP address.
 */
export function hashIp(ip: string): string {
  return createHmac("sha256", serverEnv().TOKEN_SIGNING_SECRET)
    .update(ip)
    .digest("hex")
    .slice(0, 32);
}

/** SHA-256 style hash for API keys; separate helper so the intent is explicit. */
export function hashApiKey(key: string): string {
  return createHmac("sha256", serverEnv().TOKEN_SIGNING_SECRET)
    .update(key)
    .digest("hex");
}

export function createApiKey(): { key: string; prefix: string; hashed: string } {
  const raw = randomBytes(24).toString("base64url");
  const key = `ivk_${raw}`;
  return { key, prefix: key.slice(0, 12), hashed: hashApiKey(key) };
}
