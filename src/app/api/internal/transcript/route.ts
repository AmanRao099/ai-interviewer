import { validServiceAuth } from "@/lib/internal-auth";
import { readTemplateSnapshot, snapshotTemplate } from "@/server/template-snapshot";
import { HttpError, publicRoute, readJson } from "@/server/http";
import { consumeRateLimit } from "@/server/rate-limit";
import { Speaker } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { serverEnv } from "@/lib/env";
import { entityId } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Authoritative transcript sink written by the agent worker.
 *
 * The agent owns turn indices, so `skipDuplicates` plus the
 * `@@unique([sessionId, index])` constraint makes retries idempotent. Browser buffers are untrusted diagnostics
 * and never enter the scored transcript.
 */
const bodySchema = z.object({
  sessionId: entityId,
  roomSid: entityId,
  jobId: entityId,
  turns: z
    .array(
      z.object({
        index: z.number().int().min(0),
        speaker: z.enum(["AGENT", "CANDIDATE", "SYSTEM"]),
        text: z.string().min(1).max(16_000),
        startMs: z.number().int().min(0),
        endMs: z.number().int().min(0).nullable().optional(),
        confidence: z.number().min(0).max(1).nullable().optional(),
        interrupted: z.boolean().optional(),
        questionSpecId: entityId.nullable().optional(),
      }),
    )
    .min(1)
    .max(200),
  questionsAsked: z.number().int().min(0).optional(),
});

async function handlePost(req: Request) {
  if (!validServiceAuth(req.headers.get("authorization"), serverEnv().INTERNAL_API_SECRET)) throw new HttpError(401, "Unauthorized");
  const parsed = bodySchema.safeParse(await readJson(req, 512_000));
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid payload" },
      { status: 400 },
    );
  }

  const { sessionId, roomSid, jobId, turns, questionsAsked } = parsed.data;
  await consumeRateLimit("transcript", sessionId, 180);
  return prisma.$transaction(async (tx) => {
  await tx.$queryRaw`SELECT "id" FROM "InterviewSession" WHERE "id" = ${sessionId} FOR UPDATE`;
  const session = await tx.interviewSession.findUnique({ where: { id: sessionId },
    include: { template: { include: { questions: true } } } });
  if (!session || session.livekitRoomSid !== roomSid || session.agentJobId !== jobId || session.transcriptFinalizedAt
    || !["IN_PROGRESS", "PROCESSING"].includes(session.status)) throw new HttpError(409, "Interview is unavailable");
  const plan = readTemplateSnapshot(session.templateSnapshot) ?? snapshotTemplate(session.template);
  const ids = new Set(plan.questions.map((q) => q.id));
  if (turns.some((t) => t.questionSpecId && !ids.has(t.questionSpecId))
    || (questionsAsked !== undefined && questionsAsked > plan.questions.length)) throw new HttpError(400, "Invalid transcript attribution");

  const result = await tx.transcriptTurn.createMany({
    data: turns.map((t) => ({
      sessionId,
      index: t.index,
      speaker: t.speaker as Speaker,
      text: t.text,
      startMs: t.startMs,
      endMs: t.endMs ?? null,
      confidence: t.confidence ?? null,
      interrupted: t.interrupted ?? false,
      questionSpecId: t.questionSpecId ?? null,
    })),
    skipDuplicates: true,
  });

  if (questionsAsked !== undefined) {
    await tx.interviewSession.updateMany({
      where: { id: sessionId, questionsAsked: { lt: questionsAsked } },
      data: { questionsAsked },
    });
  }

  return NextResponse.json({ ok: true, inserted: result.count });
  });
}
export const POST = publicRoute(handlePost);
