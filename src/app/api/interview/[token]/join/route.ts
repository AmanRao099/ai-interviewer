import { InterviewStatus, Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hashIp, inviteTokenLookupKeys } from "@/lib/tokens";
import { joinRequestSchema } from "@/lib/ai/schemas";
import {
  ACCESS_MESSAGES,
  resolveInterviewToken,
} from "@/server/interview-access";
import {
  candidateToken,
  closeRoom,
  ensureInterviewRoom,
  roomNameForSession,
  startRecording,
} from "@/lib/livekit";
import { HttpError, publicRoute, readJson } from "@/server/http";
import { rateLimitRequest } from "@/server/rate-limit";
import { clientEnv, isLiveKitConfigured } from "@/lib/env";
import { readTemplateSnapshot, snapshotTemplate } from "@/server/template-snapshot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Candidate joins the room.
 *
 * The room receives identifiers only. The trusted worker retrieves its private
 * configuration after the join transaction commits. Recording starts
 * last because a recording failure must not block the interview.
 */
async function handlePost(
  req: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  await rateLimitRequest(req, "join", token, 12);
  const result = await resolveInterviewToken(token);

  if (!result.ok) {
    return NextResponse.json(
      { ok: false, reason: result.reason, ...ACCESS_MESSAGES[result.reason] },
      { status: result.reason === "invalid" ? 404 : 410 },
    );
  }

  const body = await readJson(req, 4096);
  const parsed = joinRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }

  return prisma.$transaction(async (tx) => {
  await tx.$queryRaw`SELECT "id" FROM "InterviewSession" WHERE "id" = ${result.session.id} FOR UPDATE`;
  const session = await tx.interviewSession.findUniqueOrThrow({ where: { id: result.session.id } });
  if (!inviteTokenLookupKeys(token).includes(session.token) || !["PENDING", "IN_PROGRESS"].includes(session.status) || session.completionRequestedAt || session.expiresAt <= new Date()) {
    throw new HttpError(410, "This interview is no longer available.");
  }
  const isRejoin = session.status === InterviewStatus.IN_PROGRESS;
  const template = readTemplateSnapshot(session.templateSnapshot) ?? snapshotTemplate(result.session.template);

  if (template.questions.length === 0) {
    return NextResponse.json(
      { ok: false, error: "This interview is not configured yet. Contact your recruiter." },
      { status: 409 },
    );
  }

  // Fail with an explanation rather than a stack trace when the SFU has not
  // been set up yet — this is the first thing a new deployment gets wrong.
  if (!isLiveKitConfigured()) {
    return NextResponse.json(
      {
        ok: false,
        error: "Video is not configured on this deployment yet. Contact your recruiter.",
      },
      { status: 503 },
    );
  }

  const roomName = session.livekitRoomName ?? roomNameForSession(session.id);
  let roomSid: string;
  try {
    const room = await ensureInterviewRoom(roomName, session.id);
    roomSid = room.sid;
  } catch (error) {
    console.error("[join] room creation failed", error);
    return NextResponse.json(
      {
        ok: false,
        error: "Could not start the interview room. Please retry in a moment.",

      },
      { status: 502 },
    );
  }

  // Token lifetime = hard cap + 10 minutes of slack for device hiccups.
  const ttl = template.maxDurationMinutes * 60 + 600;
  const jwt = await candidateToken({
    roomName,
    identity: `candidate-${session.id}`,
    name: session.candidateName,
    ttlSeconds: ttl,
  });

  const forwarded = req.headers.get("x-forwarded-for");
  const ip = forwarded?.split(",")[0]?.trim() ?? "unknown";

  const joined = await tx.interviewSession.updateMany({
    where: {
      id: session.id,
      status: { in: [InterviewStatus.PENDING, InterviewStatus.IN_PROGRESS] },
    },
    data: {
      status: InterviewStatus.IN_PROGRESS,
      livekitRoomName: roomName,
      livekitRoomSid: roomSid,
      ...(session.livekitRoomSid !== roomSid ? { agentJobId: null, transcriptFinalizedAt: null } : {}),
      startedAt: session.startedAt ?? new Date(),
      consentedAt: session.consentedAt ?? new Date(),
      consentIpHash: session.consentIpHash ?? hashIp(ip),
      userAgent: req.headers.get("user-agent")?.slice(0, 300) ?? null,
      ...(isRejoin ? { reconnectCount: { increment: 1 } } : {}),
    },
  });
  if (joined.count === 0) {
    await closeRoom(roomName);
    return NextResponse.json(
      { ok: false, error: "This interview is no longer available." },
      { status: 410 },
    );
  }

  await tx.sessionEvent.create({
    data: {
      sessionId: session.id,
      type: isRejoin ? "candidate_rejoined" : "candidate_joined",
      payload: parsed.data.deviceCheck as unknown as Prisma.InputJsonValue,
    },
  });

  // Claim recording per room SID before starting egress. Concurrent join calls
  // for the same room cannot start duplicates; a replacement room gets a new
  // recording even when the previous room had an egress ID.
  if (template.recordVideo) {
    const recordingClaim = await tx.interviewSession.updateMany({
      where: {
        id: session.id,
        status: InterviewStatus.IN_PROGRESS,
        livekitRoomSid: roomSid,
        OR: [
          { recordingRoomSid: null },
          { recordingRoomSid: { not: roomSid } },
        ],
      },
      data: {
        recordingRoomSid: roomSid,
        recordingEgressId: null,
        recordingObjectKey: null,
      },
    });
    if (recordingClaim.count === 0) {
      return joinResponse(jwt, roomName, session.id, template.maxDurationMinutes, template.questions.length);
    }

    try {
      const egressId = await startRecording(roomName, session.id, roomSid);
      if (egressId) {
        await tx.interviewSession.updateMany({
          where: { id: session.id, recordingRoomSid: roomSid },
          data: { recordingEgressId: egressId },
        });
      }
    } catch (error) {
      await tx.interviewSession.updateMany({
        where: { id: session.id, recordingRoomSid: roomSid },
        data: { recordingRoomSid: null, recordingEgressId: null },
      });
      await tx.sessionEvent.create({
        data: {
          sessionId: session.id,
          type: "egress_failed",
          payload: { message: error instanceof Error ? error.message : "unknown" },
        },
      });
    }
  }

  return joinResponse(jwt, roomName, session.id, template.maxDurationMinutes, template.questions.length);
  }, { timeout: 30_000, maxWait: 10_000 });
}

function joinResponse(
  jwt: string,
  roomName: string,
  sessionId: string,
  maxDurationMinutes: number,
  questionCount: number,
) {
  return NextResponse.json(
    {
      ok: true,
      token: jwt,
      serverUrl: clientEnv.livekitUrl,
      roomName,
      sessionId,
      maxDurationSeconds: maxDurationMinutes * 60,
      questionCount,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}


export const POST = publicRoute(handlePost);
