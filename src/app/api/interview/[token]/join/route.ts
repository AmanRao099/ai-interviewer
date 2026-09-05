import { InterviewStatus, Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hashIp } from "@/lib/tokens";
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
  type RoomJobContext,
} from "@/lib/livekit";
import { clientEnv, isLiveKitConfigured } from "@/lib/env";
import { readTemplateSnapshot, snapshotTemplate } from "@/server/template-snapshot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Candidate joins the room.
 *
 * Order matters: create the room WITH its job context before minting the token,
 * so the agent worker never sees a room without instructions. Recording starts
 * last because a recording failure must not block the interview.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const result = await resolveInterviewToken(token);

  if (!result.ok) {
    return NextResponse.json(
      { ok: false, reason: result.reason, ...ACCESS_MESSAGES[result.reason] },
      { status: result.reason === "invalid" ? 404 : 410 },
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = joinRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }

  const session = result.session;
  const template = readTemplateSnapshot(session.templateSnapshot) ?? snapshotTemplate(session.template);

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
  const lastTurn = await prisma.transcriptTurn.aggregate({
    where: { sessionId: session.id },
    _max: { index: true },
  });
  const isRejoin = session.status === InterviewStatus.IN_PROGRESS;
  // Reserve a disjoint index range for any replacement agent. This remains
  // collision-safe even if the previous worker's final flush arrives late.
  const transcriptRunFloor = isRejoin ? (session.reconnectCount + 1) * 1_000_000 : 0;

  const job: RoomJobContext = {
    sessionId: session.id,
    templateId: template.templateId,
    nextTranscriptIndex: Math.max((lastTurn._max.index ?? -1) + 1, transcriptRunFloor),
    candidateName: session.candidateName,
    roleTitle: template.roleTitle,
    jobDescription: template.jobDescription.slice(0, 6000),
    requiredSkills: template.requiredSkills,
    competencies: normalizeCompetencies(template.competencies),
    systemPrompt: template.systemPrompt,
    greeting: template.greeting,
    closingRemark: template.closingRemark,
    voiceId: template.voiceId,
    language: template.language,
    durationMinutes: template.durationMinutes,
    maxDurationMinutes: template.maxDurationMinutes,
    allowFollowUps: template.allowFollowUps,
    maxFollowUpsPerQ: template.maxFollowUpsPerQ,
    interruptible: template.interruptible,
    questions: template.questions.map((q) => ({
      id: q.id,
      order: q.order,
      kind: q.kind,
      prompt: q.prompt,
      followUpHints: q.followUpHints,
      timeBudgetSec: q.timeBudgetSec,
      required: q.required,
    })),
  };

  let roomSid: string;
  try {
    const room = await ensureInterviewRoom(roomName, job);
    roomSid = room.sid;
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: "Could not start the interview room. Please retry in a moment.",
        detail: error instanceof Error ? error.message : undefined,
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

  const joined = await prisma.interviewSession.updateMany({
    where: {
      id: session.id,
      status: { in: [InterviewStatus.PENDING, InterviewStatus.IN_PROGRESS] },
    },
    data: {
      status: InterviewStatus.IN_PROGRESS,
      livekitRoomName: roomName,
      livekitRoomSid: roomSid,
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

  await prisma.sessionEvent.create({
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
    const recordingClaim = await prisma.interviewSession.updateMany({
      where: {
        id: session.id,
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
        await prisma.interviewSession.updateMany({
          where: { id: session.id, recordingRoomSid: roomSid },
          data: { recordingEgressId: egressId },
        });
      }
    } catch (error) {
      await prisma.interviewSession.updateMany({
        where: { id: session.id, recordingRoomSid: roomSid },
        data: { recordingRoomSid: null, recordingEgressId: null },
      });
      await prisma.sessionEvent.create({
        data: {
          sessionId: session.id,
          type: "egress_failed",
          payload: { message: error instanceof Error ? error.message : "unknown" },
        },
      });
    }
  }

  return joinResponse(jwt, roomName, session.id, template.maxDurationMinutes, template.questions.length);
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

/** Template.competencies is free-form JSON; coerce defensively. */
function normalizeCompetencies(
  value: Prisma.JsonValue,
): Array<{ key: string; label: string; description?: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return [];
    const record = item as Record<string, unknown>;
    const key = typeof record.key === "string" ? record.key : null;
    const label = typeof record.label === "string" ? record.label : key;
    if (!key || !label) return [];
    return [
      {
        key,
        label,
        description: typeof record.description === "string" ? record.description : undefined,
      },
    ];
  });
}
