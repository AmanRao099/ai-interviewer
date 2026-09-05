import { NextResponse } from "next/server";
import { z } from "zod";
import { serverEnv } from "@/lib/env";
import { validServiceAuth } from "@/lib/internal-auth";
import { entityId } from "@/lib/validation";
import { loadAgentConfig } from "@/server/agent-config";
import { HttpError, publicRoute, readJson } from "@/server/http";
import { rateLimitRequest } from "@/server/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const input = z.object({ sessionId: entityId, roomName: z.string().min(1).max(128), roomSid: entityId, jobId: entityId }).strict();
export const POST = publicRoute(async (req: Request) => {
  if (!validServiceAuth(req.headers.get("authorization"), serverEnv().INTERNAL_API_SECRET)) throw new HttpError(401, "Unauthorized");
  const parsed = input.safeParse(await readJson(req, 4096));
  if (!parsed.success) throw new HttpError(400, "Invalid request");
  const { sessionId, roomName, roomSid, jobId } = parsed.data;
  await rateLimitRequest(req, "agent-config", sessionId, 20);
  return NextResponse.json(await loadAgentConfig(sessionId, roomName, roomSid, jobId), { headers: { "Cache-Control": "no-store" } });
});
