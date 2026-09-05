import { prisma } from "@/lib/prisma";
import { NextResponse } from "next/server";
import { closeRoom } from "@/lib/livekit";
import { resolveInterviewToken } from "@/server/interview-access";
import { requestInterviewCompletion, finishInterviewRoom } from "@/server/session-lifecycle";
import { publicRoute, HttpError } from "@/server/http";
import { rateLimitRequest } from "@/server/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const POST = publicRoute(async (req: Request, { params }: { params: Promise<{ token: string }> }) => {
  const { token } = await params;
  await rateLimitRequest(req, "complete", token, 20);
  const result = await resolveInterviewToken(token, { allowProcessing: true });
  if (!result.ok) {
    if (result.reason === "already_completed") return NextResponse.json({ ok: true });
    throw new HttpError(410, "Interview is unavailable");
  }
  const session = result.session;
  if (session.status === "PROCESSING") return NextResponse.json({ ok: true });
  if (session.status !== "IN_PROGRESS" || !session.livekitRoomName || !session.livekitRoomSid) throw new HttpError(409, "Interview has not started");
  if (!(await requestInterviewCompletion(session.id, session.livekitRoomSid))) {
    const finalized = await prisma.interviewSession.findFirst({ where: { id: session.id, livekitRoomSid: session.livekitRoomSid,
      status: { in: ["PROCESSING", "COMPLETED", "FAILED", "ABANDONED"] } }, select: { id: true } });
    if (finalized) return NextResponse.json({ ok: true });
    throw new HttpError(409, "Interview state changed. Please refresh.");
  }
  // This endpoint requests shutdown; only a confirmed room closure may finalize.
  // Retry is safe when a previous deletion succeeded but the response was lost.
  if (await closeRoom(session.livekitRoomName)) {
    await finishInterviewRoom(session.livekitRoomName, session.livekitRoomSid);
  } else {
    throw new HttpError(503, "Could not confirm interview completion. Please retry.");
  }
  return NextResponse.json({ ok: true });
});
