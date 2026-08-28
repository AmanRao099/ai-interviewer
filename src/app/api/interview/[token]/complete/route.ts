import { InterviewStatus } from "@prisma/client";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { closeRoom, stopRecording } from "@/lib/livekit";
import { resolveInterviewToken } from "@/server/interview-access";
import { enqueueBackgroundJob, JOB_EVALUATE } from "@/server/background-jobs";
import { evaluateSession } from "@/lib/ai/evaluate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Candidate-authenticated completion signal. Ensures immediate finalization and evaluation. */
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const result = await resolveInterviewToken(token, { allowProcessing: true });
  if (!result.ok) {
    if (result.reason === "already_completed") return NextResponse.json({ ok: true });
    return NextResponse.json({ ok: false, error: "Interview is unavailable" }, { status: 410 });
  }

  const session = result.session;
  if (
    session.status !== InterviewStatus.IN_PROGRESS &&
    session.status !== InterviewStatus.PROCESSING
  ) {
    return NextResponse.json({ ok: true, reason: "already_completed" });
  }

  const endedAt = new Date();
  const durationSec = session.startedAt
    ? Math.max(1, Math.round((endedAt.getTime() - session.startedAt.getTime()) / 1000))
    : null;

  await prisma.interviewSession.update({
    where: { id: session.id },
    data: {
      status: InterviewStatus.PROCESSING,
      endedAt: session.endedAt ?? endedAt,
      durationSec: session.durationSec ?? durationSec,
    },
  });

  if (session.recordingEgressId) {
    await stopRecording(session.recordingEgressId).catch((err) => {
      console.warn("[complete] stopRecording failed:", err);
    });
  }

  if (session.livekitRoomName) {
    await closeRoom(session.livekitRoomName).catch((err) => {
      console.warn("[complete] closeRoom failed:", err);
    });
  }

  await enqueueBackgroundJob(session.id, JOB_EVALUATE);

  // Trigger evaluation immediately without waiting
  void evaluateSession({ sessionId: session.id }).catch((err) => {
    console.error("[complete] evaluateSession background execution failed:", err);
  });

  return NextResponse.json({ ok: true });
}
