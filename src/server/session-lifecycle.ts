import "server-only";
import { prisma } from "@/lib/prisma";

/** SID and state are checked under a row lock, including during replacement/revoke races. */
export async function finishInterviewRoom(roomName: string, roomSid: string) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "InterviewSession" WHERE "livekitRoomName" = ${roomName} FOR UPDATE`;
    const session = await tx.interviewSession.findUnique({ where: { livekitRoomName: roomName } });
    if (!session || session.livekitRoomSid !== roomSid || !["IN_PROGRESS", "PROCESSING"].includes(session.status)) return null;
    if (session.status === "IN_PROGRESS") {
      const now = new Date();
      await tx.interviewSession.update({ where: { id: session.id }, data: {
        status: "PROCESSING", endedAt: now,
        durationSec: session.startedAt ? Math.max(0, Math.round((now.getTime() - session.startedAt.getTime()) / 1000)) : null,
      } });
    }
    // Outbox insert and finalization commit together. Normal enqueue never resets a job.
    await tx.backgroundJob.createMany({ data: [{ sessionId: session.id, kind: "EVALUATE_INTERVIEW", runAfter: new Date(Date.now() + 30_000) }], skipDuplicates: true });
    return session;
  });
}

export async function requestInterviewCompletion(sessionId: string, roomSid: string | null): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "InterviewSession" WHERE "id" = ${sessionId} FOR UPDATE`;
    const session = await tx.interviewSession.findUnique({ where: { id: sessionId } });
    if (!session || session.status !== "IN_PROGRESS" || session.livekitRoomSid !== roomSid) return false;
    if (!session.completionRequestedAt) await tx.interviewSession.update({
      where: { id: sessionId }, data: { completionRequestedAt: new Date() },
    });
    // This marker prevents subsequent joins from replacing the room before deletion.
    return true;
  });
}
