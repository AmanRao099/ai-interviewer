import { InterviewStatus } from "@prisma/client";
import { EgressStatus } from "livekit-server-sdk";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { stopRecording, webhookReceiver } from "@/lib/livekit";
import { enqueueBackgroundJob, JOB_EVALUATE } from "@/server/background-jobs";
import {
  claimWebhookEvent,
  completeWebhookEvent,
  failWebhookEvent,
} from "@/server/webhook-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * LiveKit webhook receiver. Signature-verified, idempotent via WebhookEvent.
 *
 * The important edge: `room_finished` is what closes the loop into evaluation.
 * LiveKit retries on non-2xx. Processing stays attached to the request so a
 * failure can be reported and retried instead of being lost after an early ACK.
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

  const claim = await claimWebhookEvent({
    source: "livekit",
    eventId,
    type: event.event,
    payload: JSON.parse(raw),
  });
  if (claim.status === "duplicate") {
    return NextResponse.json({ ok: true, duplicate: true });
  }
  if (claim.status === "busy") {
    return NextResponse.json({ ok: false, error: "Event is already processing" }, { status: 409 });
  }

  const roomName = event.room?.name;

  try {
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
        await finishSession(roomName, event.room?.sid);
      }
      break;
    }

    case "egress_ended": {
      const info = event.egressInfo;
      const objectKey = info?.fileResults[0]?.filename;
      if (info?.egressId && info.status === EgressStatus.EGRESS_COMPLETE && objectKey) {
        await attachRecording(info.egressId, objectKey);
      }
      break;
    }

    default:
      break;
    }

    await completeWebhookEvent("livekit", eventId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    await failWebhookEvent("livekit", eventId, error).catch(console.error);
    return NextResponse.json({ ok: false, error: "Webhook processing failed" }, { status: 500 });
  }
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
 * Room closed -> stop recording, compute duration, and durably enqueue
 * evaluation. The webhook stays short; the database job survives process loss.
 */
async function finishSession(roomName: string, roomSid?: string) {
  const session = await prisma.interviewSession.findUnique({
    where: { livekitRoomName: roomName },
    include: {
      template: { select: { roleTitle: true } },
      organization: { select: { name: true, brandColor: true } },
      createdBy: { select: { email: true, name: true } },
    },
  });
  if (!session) return;
  // A replacement room may reuse the stable room name. Never let a delayed
  // room_finished event from the old SID finalize the new active room.
  if (roomSid && session.livekitRoomSid && roomSid !== session.livekitRoomSid) return;
  if (
    session.status === InterviewStatus.COMPLETED ||
    session.status === InterviewStatus.EXPIRED ||
    session.status === InterviewStatus.ABANDONED ||
    session.status === InterviewStatus.FAILED ||
    session.status === InterviewStatus.PENDING
  ) return;

  // Claim finalization before side effects. A revoke commits EXPIRED first and
  // therefore cannot race this transition into evaluation.
  if (session.status === InterviewStatus.IN_PROGRESS) {
    const claim = await prisma.interviewSession.updateMany({
      where: { id: session.id, status: InterviewStatus.IN_PROGRESS },
      data: { status: InterviewStatus.PROCESSING },
    });
    if (claim.count === 0) return;
  }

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
      endedAt: session.endedAt ?? endedAt,
      durationSec: session.durationSec ?? durationSec,
    },
  });

  await enqueueBackgroundJob(session.id, JOB_EVALUATE);
}

async function attachRecording(egressId: string, objectKey: string) {
  const session = await prisma.interviewSession.findFirst({
    where: { recordingEgressId: egressId },
    select: { id: true },
  });
  if (!session) return;

  await prisma.interviewSession.update({
    where: { id: session.id },
    data: { recordingObjectKey: objectKey },
  });
}
