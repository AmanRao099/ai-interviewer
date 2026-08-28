import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { recordingSignedUrl } from "@/lib/livekit";
import { AuthError, getOrgContext } from "@/server/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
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
  const session = await prisma.interviewSession.findFirst({
    where: { id: sessionId, organizationId: ctx.organization.id },
    select: { recordingObjectKey: true },
  });
  if (!session?.recordingObjectKey) {
    return NextResponse.json({ ok: false, error: "Recording not found" }, { status: 404 });
  }

  const url = await recordingSignedUrl(session.recordingObjectKey);
  return NextResponse.redirect(url, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
