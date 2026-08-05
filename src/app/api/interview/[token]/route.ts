import { NextResponse } from "next/server";
import {
  ACCESS_MESSAGES,
  resolveInterviewToken,
  toCandidateView,
} from "@/server/interview-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Session state for the pre-interview check screen. Public by design. */
export async function GET(
  _req: Request,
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

  return NextResponse.json(
    { ok: true, session: toCandidateView(result.session) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
