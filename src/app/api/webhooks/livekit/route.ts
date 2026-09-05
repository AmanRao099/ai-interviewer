import { publicRoute, readText } from "@/server/http";
import { createHash } from "node:crypto";
import { EgressStatus } from "livekit-server-sdk";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { stopRecording, webhookReceiver } from "@/lib/livekit";
import { finishInterviewRoom } from "@/server/session-lifecycle";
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
async function handlePost(req: Request) {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) {
    return NextResponse.json({ ok: false, error: "Missing signature" }, { status: 401 });
  }

  const raw = await readText(req, 1_000_000);

  let event;
  try {
    event = await webhookReceiver().receive(raw, authHeader);
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid signature" }, { status: 401 });
  }

  const eventId = event.id || createHash("sha256").update(raw).digest("hex");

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
      if (roomName && event.room?.sid) {
        const finished = await finishInterviewRoom(roomName, event.room.sid);
        if (finished?.recordingEgressId) await stopRecording(finished.recordingEgressId);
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

    await completeWebhookEvent("livekit", eventId, claim.lease);
    return NextResponse.json({ ok: true });
  } catch (error) {
    await failWebhookEvent("livekit", eventId, error, claim.lease).catch(console.error);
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
async function attachRecording(egressId: string, objectKey: string) {
  const session = await prisma.interviewSession.findFirst({
    where: { recordingEgressId: egressId },
    select: { id: true, recordingRoomSid: true },
  });
  if (!session || objectKey !== `sessions/${session.id}/${session.recordingRoomSid}.mp4`) return;

  await prisma.interviewSession.updateMany({
    where: { id: session.id, recordingEgressId: egressId, recordingRoomSid: session.recordingRoomSid },
    data: { recordingObjectKey: objectKey },
  });
}
export const POST = publicRoute(handlePost);
