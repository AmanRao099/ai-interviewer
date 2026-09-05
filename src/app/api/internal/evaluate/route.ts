import { z } from "zod";
import { entityId } from "@/lib/validation";
import { HttpError, publicRoute, readJson } from "@/server/http";
import { rateLimitRequest } from "@/server/rate-limit";
import { validServiceAuth } from "@/lib/internal-auth";
import { NextResponse } from "next/server";
import { evaluateSession } from "@/lib/ai/evaluate";
import { serverEnv } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Manual / retry entrypoint for already-finalized sessions. Live interview
 * completion is owned exclusively by the LiveKit room_finished webhook.
 *
 * Guarded by a bearer secret rather than a user session because the agent
 * process has no user context.
 */
async function handlePOST(req: Request) {
  if (!validServiceAuth(req.headers.get("authorization"), serverEnv().INTERNAL_API_SECRET)) throw new HttpError(401, "Unauthorized");
  await rateLimitRequest(req, "evaluate", "service", 5);

  const parsed = z.object({ sessionId: entityId }).strict().safeParse(await readJson(req, 4096));
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: "sessionId is required" }, { status: 400 });
  }

  try {
    const outcome = await evaluateSession({ sessionId: parsed.data.sessionId });
    return NextResponse.json({ ok: true, ...outcome });
  } catch (error) {
    console.error("[evaluation] request failed", error);
    return NextResponse.json(
      { ok: false, error: "Evaluation could not be completed" },
      { status: 500 },
    );
  }
}
export const POST = publicRoute(handlePOST);
