import { Speaker } from "@prisma/client";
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
});

/**
 * Fallback transcript sink.
 *
 * The agent writes authoritative turns server-side, but if the agent process
 * dies or the data channel drops we would otherwise lose the interview. The
 * browser keeps its own rolling buffer and flushes it here on a heartbeat, on
 * disconnect (via sendBeacon), and on completion.
 *
 * Turns are keyed by `index`, so replaying an overlapping buffer is safe.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const result = await resolveInterviewToken(token);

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

  // Only fill gaps: never overwrite a turn the agent already wrote.
  const existing = await prisma.transcriptTurn.findMany({
    where: { sessionId },
    select: { index: true },
  });
  const taken = new Set(existing.map((t) => t.index));

  const rows = buffer.turns
    .map((turn, i) => ({ turn, index: i }))
    .filter(({ index }) => !taken.has(index))
    .map(({ turn, index }) => ({
      sessionId,
      index,
      speaker: turn.speaker as Speaker,
      text: turn.text,
      startMs: turn.startMs,
      endMs: turn.endMs ?? null,
      interrupted: turn.interrupted ?? false,
    }));

  if (rows.length > 0) {
    await prisma.transcriptTurn.createMany({ data: rows, skipDuplicates: true });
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
      },
    },
  });

  return NextResponse.json({ ok: true, persisted: rows.length });
}
