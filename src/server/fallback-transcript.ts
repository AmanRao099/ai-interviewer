import "server-only";
import { Prisma, Speaker } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { transcriptBufferSchema } from "@/lib/ai/schemas";

const storedBufferSchema = transcriptBufferSchema.extend({
  turnCount: z.number().int().optional(),
  flushedAt: z.string().optional(),
});

/**
 * Recovers browser-captured turns only when it has more candidate evidence than
 * the authoritative agent transcript. Exact matches are skipped to minimize
 * duplication; the recovery remains visibly recorded as a session event.
 */
export async function recoverFallbackTranscript(sessionId: string): Promise<number> {
  const session = await prisma.interviewSession.findUnique({
    where: { id: sessionId },
    select: {
      fallbackBuffer: true,
      turns: { orderBy: { index: "asc" } },
    },
  });
  if (!session?.fallbackBuffer) return 0;

  const parsed = storedBufferSchema.safeParse(session.fallbackBuffer);
  if (!parsed.success) return 0;

  const browserCandidateTurns = parsed.data.turns.filter((turn) => turn.speaker === "CANDIDATE");
  const agentCandidateTurns = session.turns.filter((turn) => turn.speaker === Speaker.CANDIDATE);
  if (browserCandidateTurns.length <= agentCandidateTurns.length) return 0;

  const key = (speaker: string, text: string) =>
    `${speaker}:${text.trim().replace(/\s+/g, " ").toLocaleLowerCase()}`;
  const existing = new Set(session.turns.map((turn) => key(turn.speaker, turn.text)));
  const missing = parsed.data.turns.filter((turn) => {
    const turnKey = key(turn.speaker, turn.text);
    if (!turn.text.trim() || existing.has(turnKey)) return false;
    existing.add(turnKey);
    return true;
  });
  if (missing.length === 0) return 0;

  const nextIndex = (session.turns.at(-1)?.index ?? -1) + 1;
  const inserted = await prisma.transcriptTurn.createMany({
    data: missing.map((turn, offset) => ({
      sessionId,
      index: nextIndex + offset,
      speaker: turn.speaker as Speaker,
      text: turn.text.trim(),
      startMs: turn.startMs,
      endMs: turn.endMs ?? null,
      interrupted: turn.interrupted ?? false,
    })),
    skipDuplicates: true,
  });

  if (inserted.count > 0) {
    await prisma.sessionEvent.create({
      data: {
        sessionId,
        type: "fallback_transcript_recovered",
        payload: {
          inserted: inserted.count,
          reason: parsed.data.reason,
        } as Prisma.InputJsonValue,
      },
    });
  }
  return inserted.count;
}
