import { HttpError, publicRoute } from "@/server/http";
import { rateLimitRequest } from "@/server/rate-limit";
import { validServiceAuth } from "@/lib/internal-auth";
import { NextResponse } from "next/server";
import { serverEnv } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import { processBackgroundJobs } from "@/server/background-jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function handleGET(req: Request) {
  if (!validServiceAuth(req.headers.get("authorization"), serverEnv().CRON_SECRET ?? serverEnv().INTERNAL_API_SECRET)) throw new HttpError(401, "Unauthorized");
  await rateLimitRequest(req, "cron", "service", 5);

  await prisma.rateLimitBucket.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 3600_000) } } });
  const result = await processBackgroundJobs(1);
  return NextResponse.json({ ok: true, ...result });
}
export const GET = publicRoute(handleGET);
