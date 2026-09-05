import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { serverEnv } from "@/lib/env";
import { validServiceAuth } from "@/lib/internal-auth";
import { entityId } from "@/lib/validation";
import { HttpError, publicRoute, readJson } from "@/server/http";

export const runtime = "nodejs";
const schema = z.object({ sessionId: entityId, roomSid: entityId, jobId: entityId }).strict();
export const POST = publicRoute(async (req: Request) => {
  if (!validServiceAuth(req.headers.get("authorization"), serverEnv().INTERNAL_API_SECRET)) throw new HttpError(401, "Unauthorized");
  const parsed = schema.safeParse(await readJson(req, 4096));
  if (!parsed.success) throw new HttpError(400, "Invalid request");
  const { sessionId, roomSid, jobId } = parsed.data;
  const result = await prisma.interviewSession.updateMany({ where: {
    id: sessionId, livekitRoomSid: roomSid, agentJobId: jobId, status: { in: ["IN_PROGRESS", "PROCESSING"] },
  }, data: { transcriptFinalizedAt: new Date() } });
  if (!result.count) throw new HttpError(409, "Interview is unavailable");
  return NextResponse.json({ ok: true });
});
