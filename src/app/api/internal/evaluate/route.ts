import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { evaluateSession } from "@/lib/ai/evaluate";
import { serverEnv } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Manual / retry entrypoint for evaluation. Used by the agent worker when it
 * ends an interview cleanly, and by the dashboard's "regenerate report" action.
 *
 * Guarded by a bearer secret rather than a user session because the agent
 * process has no user context.
 */
export async function POST(req: Request) {
  const provided = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const expected = serverEnv().INTERNAL_API_SECRET;

  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as { sessionId?: string } | null;
  if (!body?.sessionId) {
    return NextResponse.json({ ok: false, error: "sessionId is required" }, { status: 400 });
  }

  try {
    const outcome = await evaluateSession({ sessionId: body.sessionId });
    return NextResponse.json({ ok: true, ...outcome });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Evaluation failed" },
      { status: 500 },
    );
  }
}
