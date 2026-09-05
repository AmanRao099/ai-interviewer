import "server-only";
import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { HttpError } from "./http";

/** Postgres atomic fixed windows, shared across serverless instances. No bearer/IP stored. */
export async function consumeRateLimit(scope: string, identity: string, limit: number, seconds = 60): Promise<void> {
  const window = Math.floor(Date.now() / (seconds * 1000));
  const key = createHash("sha256").update(`${scope}:${identity}:${window}`).digest("hex");
  const expiresAt = new Date((window + 1) * seconds * 1000);
  const rows = await prisma.$queryRaw<Array<{ count: number }>>`
    INSERT INTO "RateLimitBucket" ("key", "count", "expiresAt") VALUES (${key}, 1, (${expiresAt}::timestamptz AT TIME ZONE 'UTC'))
    ON CONFLICT ("key") DO UPDATE SET "count" = "RateLimitBucket"."count" + 1
    WHERE "RateLimitBucket"."count" < ${limit}
    RETURNING "count"`;
  if (rows.length !== 1) throw new HttpError(429, "Too many requests. Please try again shortly.");
}

export async function rateLimitRequest(req: Request, scope: string, identity?: string, limit = 60) {
  // Vercel overwrites x-vercel-forwarded-for. Other hosts must strip/set X-Forwarded-For at their trusted proxy.
  const ip = (req.headers.get("x-vercel-forwarded-for") ?? req.headers.get("x-forwarded-for"))?.split(",")[0]?.trim() ?? "unknown";
  await consumeRateLimit(`${scope}:ip`, ip, Math.max(120, limit));
  if (identity) await consumeRateLimit(scope, identity, limit);
}
