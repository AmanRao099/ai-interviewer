import "server-only";
import { prisma } from "@/lib/prisma";

/** Organization scope must be applied before any storage signing operation. */
export async function recordingForOrganization(sessionId: string, organizationId: string) {
  const session = await prisma.interviewSession.findFirst({
    where: { id: sessionId, organizationId },
    select: { recordingObjectKey: true, recordingRoomSid: true },
  });
  if (!session?.recordingObjectKey || !session.recordingRoomSid) return null;
  if (session.recordingObjectKey !== `sessions/${sessionId}/${session.recordingRoomSid}.mp4`) return null;
  return session.recordingObjectKey;
}
