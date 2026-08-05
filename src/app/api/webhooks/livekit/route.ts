import { InterviewStatus } from "@prisma/client";
import { after, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { recordingPublicUrl, stopRecording, webhookReceiver } from "@/lib/livekit";
import { evaluateSession } from "@/lib/ai/evaluate";
import { sendReportReadyNotice } from "@/lib/email";
import { clientEnv } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Evaluation runs in `after()`, but the platform still needs a generous ceiling.
export const maxDuration = 300;

/**
 * LiveKit webhook receiver. Signature-verified, idempotent via WebhookEvent.
 *
 * The important edge: `room_finished` is what closes the loop into evaluation.
 * LiveKit retries on non-2xx, so we ACK fast and do the slow work in `after()`.
 */
export async function POST(req: Request) {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) {
    return NextResponse.json({ ok: false, error: "Missing signature" }, { status: 401 });
  }

  const raw = await req.text();

  let event;
  try {
    event = await webhookReceiver().receive(raw, authHeader);
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid signature" }, { status: 401 });
  }

  const eventId = event.id ?? `${event.event}-${event.createdAt ?? Date.now()}`;

  // Idempotency gate: the unique constraint makes a duplicate delivery a no-op.
  try {
    await prisma.webhookEvent.create({
      data: {
        source: "livekit",
        eventId,
        type: event.event,
        payload: JSON.parse(raw),
      },
    });
  } catch {
    return NextResponse.json({ ok: true, duplicate: true });
  }

  const roomName = event.room?.name;

  switch (event.event) {
    case "room_started": {
      if (roomName) await logEvent(roomName, "room_started");
      break;
    }

    case "participant_joined": {
      if (roomName && event.participant?.identity?.startsWith("agent")) {
        await markAgent(roomName, event.participant.identity);
      }
      break;
    }

    case "room_finished": {
      if (roomName) {
        // ACK now; evaluation can take a minute.
        after(() => finishSession(roomName).catch(console.error));
      }
      break;
    }

    case "egress_ended": {
      const egressId = event.egressInfo?.egressId;
      if (egressId) await attachRecording(egressId);
      break;
    }

    default:
      break;
  }

  await prisma.webhookEvent.updateMany({
    where: { source: "livekit", eventId },
    data: { processedAt: new Date() },
  });

  return NextResponse.json({ ok: true });
}

async function logEvent(roomName: string, type: string) {
  const session = await prisma.interviewSession.findUnique({
    where: { livekitRoomName: roomName },
    select: { id: true },
  });
  if (!session) return;
  await prisma.sessionEvent.create({ data: { sessionId: session.id, type } });
}

async function markAgent(roomName: string, identity: string) {
  await prisma.interviewSession.updateMany({
    where: { livekitRoomName: roomName },
    data: { agentIdentity: identity },
  });
}

/**
 * Room closed -> stop recording, compute duration, run evaluation, notify the
 * recruiter. Each step is independently guarded so a failure late in the chain
 * cannot roll back progress made earlier.
 */
async function finishSession(roomName: string) {
  const session = await prisma.interviewSession.findUnique({
    where: { livekitRoomName: roomName },
    include: {
      template: { select: { roleTitle: true } },
      organization: { select: { name: true, brandColor: true } },
      createdBy: { select: { email: true, name: true } },
    },
  });
  if (!session) return;
  if (session.status === InterviewStatus.COMPLETED) return;

  if (session.recordingEgressId) {
    await stopRecording(session.recordingEgressId);
  }

  const endedAt = new Date();
  const durationSec = session.startedAt
    ? Math.round((endedAt.getTime() - session.startedAt.getTime()) / 1000)
    : null;

  await prisma.interviewSession.update({
    where: { id: session.id },
    data: {
      endedAt,
      durationSec,
      status: InterviewStatus.PROCESSING,
      recordingUrl: session.recordingUrl ?? recordingPublicUrl(session.id),
    },
  });

  const outcome = await evaluateSession({ sessionId: session.id });

  if (outcome.status === "READY" && session.createdBy?.email) {
    await sendReportReadyNotice({
      to: session.createdBy.email,
      recruiterName: session.createdBy.name,
      candidateName: session.candidateName,
      roleTitle: session.template.roleTitle,
      overallScore: outcome.overallScore,
      recommendation: null,
      reportUrl: `${clientEnv.appUrl}/dashboard/sessions/${session.id}`,
      brandColor: session.organization.brandColor,
      orgName: session.organization.name,
      sessionId: session.id,
    });
  }
}

async function attachRecording(egressId: string) {
  const session = await prisma.interviewSession.findFirst({
    where: { recordingEgressId: egressId },
    select: { id: true },
  });
  if (!session) return;

  await prisma.interviewSession.update({
    where: { id: session.id },
    data: { recordingUrl: recordingPublicUrl(session.id) },
  });
}
