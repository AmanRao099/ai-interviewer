import { timingSafeEqual } from "node:crypto";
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
 * `@@unique([sessionId, index])` constraint makes retries idempotent and lets
 * the browser fallback buffer fill only the gaps the agent never reached.
 */
const bodySchema = z.object({
  sessionId: entityId,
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

export async function POST(req: Request) {
  const provided = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const expected = serverEnv().INTERNAL_API_SECRET;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid payload" },
      { status: 400 },
    );
  }

  const { sessionId, turns, questionsAsked } = parsed.data;

  const result = await prisma.transcriptTurn.createMany({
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
    await prisma.interviewSession.updateMany({
      where: { id: sessionId, questionsAsked: { lt: questionsAsked } },
      data: { questionsAsked },
    });
  }

  return NextResponse.json({ ok: true, inserted: result.count });
}
