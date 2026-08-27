import { InterviewStatus, Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { transcriptBufferSchema, integrityFlagSchema } from "@/lib/ai/schemas";
import { resolveInterviewToken } from "@/server/interview-access";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const payloadSchema = z.object({
  buffer: transcriptBufferSchema,
  flags: z.array(integrityFlagSchema).max(50).optional(),
}).superRefine(({ buffer }, ctx) => {
  const characters = buffer.turns.reduce((total, turn) => total + turn.text.length, 0);
  if (characters > 200_000) {
    ctx.addIssue({ code: "custom", message: "Transcript buffer is too large" });
  }
});

/**
 * Fallback transcript sink.
 *
 * The agent writes the authoritative, scored transcript server-side. The
 * browser buffer is untrusted recovery evidence, so it is stored separately
 * and never inserted into TranscriptTurn or consumed by evaluation.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const result = await resolveInterviewToken(token, { allowProcessing: true });

  // A completed session is a normal outcome for a late beacon — accept quietly
  // rather than making the browser retry.
  if (!result.ok) {
    return NextResponse.json({ ok: true, ignored: true }, { status: 202 });
  }

  const body = await req.json().catch(() => null);
  const parsed = payloadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid payload" },
      { status: 400 },
    );
  }

  const sessionId = result.session.id;
  const { buffer, flags } = parsed.data;

  if (
    result.session.status !== InterviewStatus.IN_PROGRESS &&
    result.session.status !== InterviewStatus.PROCESSING
  ) {
    return NextResponse.json({ ok: true, ignored: true }, { status: 202 });
  }

  if (flags?.length) {
    await prisma.integrityFlag.createMany({
      data: flags.map((f) => ({
        sessionId,
        kind: f.kind,
        atMs: f.atMs,
        detail: f.detail ?? null,
        severity: f.severity,
      })),
    });
  }

  await prisma.interviewSession.update({
    where: { id: sessionId },
    data: {
      fallbackBuffer: {
        reason: buffer.reason,
        turnCount: buffer.turns.length,
        flushedAt: new Date().toISOString(),
        turns: buffer.turns,
      } as Prisma.InputJsonValue,
    },
  });

  return NextResponse.json({ ok: true, persisted: buffer.turns.length });
}
