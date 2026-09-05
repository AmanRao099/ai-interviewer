import { publicRoute } from "@/server/http";
import { rateLimitRequest } from "@/server/rate-limit";
import { NextResponse } from "next/server";
import {
  ACCESS_MESSAGES,
  resolveInterviewToken,
  toCandidateView,
} from "@/server/interview-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Session state for the pre-interview check screen. Public by design. */
async function handleGET(
  req: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  await rateLimitRequest(req, "access", token, 90);
  const result = await resolveInterviewToken(token);

  if (!result.ok) {
    return NextResponse.json(
      { ok: false, reason: result.reason, ...ACCESS_MESSAGES[result.reason] },
      { status: result.reason === "invalid" ? 404 : 410 },
    );
  }

  return NextResponse.json(
    { ok: true, session: toCandidateView(result.session) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
export const GET = publicRoute(handleGET);
