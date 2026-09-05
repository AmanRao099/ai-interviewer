import { publicRoute } from "@/server/http";
import { rateLimitRequest } from "@/server/rate-limit";
import { NextResponse } from "next/server";
import { recordingForOrganization } from "@/server/recording-access";
import { recordingSignedUrl } from "@/lib/livekit";
import { AuthError, getOrgContext } from "@/server/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(
  req: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  let ctx;
  try {
    ctx = await getOrgContext();
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }
    throw error;
  }

  const { sessionId } = await params;
  await rateLimitRequest(req, "recording", sessionId, 30);
  const objectKey = await recordingForOrganization(sessionId, ctx.organization.id);
  if (!objectKey) {
    return NextResponse.json({ ok: false, error: "Recording not found" }, { status: 404 });
  }

  const url = await recordingSignedUrl(objectKey);
  return NextResponse.redirect(url, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
export const GET = publicRoute(handleGET);
