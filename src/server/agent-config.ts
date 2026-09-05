import "server-only";
import { prisma } from "@/lib/prisma";
import type { RoomJobContext } from "@/lib/livekit";
import { readTemplateSnapshot, snapshotTemplate } from "./template-snapshot";
import { HttpError } from "./http";

export async function loadAgentConfig(sessionId: string, roomName: string, roomSid: string, jobId: string): Promise<RoomJobContext> {
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.interviewSession.updateMany({
      where: { id: sessionId, livekitRoomName: roomName, livekitRoomSid: roomSid,
        status: "IN_PROGRESS", completionRequestedAt: null,
        OR: [{ agentJobId: null }, { agentJobId: jobId }] },
      data: { agentJobId: jobId },
    });
    if (claimed.count !== 1) throw new HttpError(409, "Interview agent is not authorized for this room");
    const session = await tx.interviewSession.findUniqueOrThrow({ where: { id: sessionId },
      include: { template: { include: { questions: { orderBy: { order: "asc" } } } } } });
    const template = readTemplateSnapshot(session.templateSnapshot) ?? snapshotTemplate(session.template);
    const last = await tx.transcriptTurn.aggregate({ where: { sessionId }, _max: { index: true } });
    const competencies = Array.isArray(template.competencies) ? template.competencies.flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item) || typeof item.key !== "string" || typeof item.label !== "string") return [];
      return [{ key: item.key, label: item.label }];
    }) : [];
    return {
      sessionId, roomSid, jobId, sessionStartedAt: session.startedAt!.getTime(),
      templateId: template.templateId, nextTranscriptIndex: (last._max.index ?? -1) + 1,
      candidateName: session.candidateName, roleTitle: template.roleTitle,
      jobDescription: template.jobDescription.slice(0, 6000), requiredSkills: template.requiredSkills,
      competencies, systemPrompt: template.systemPrompt, greeting: template.greeting,
      closingRemark: template.closingRemark, voiceId: template.voiceId, language: template.language,
      durationMinutes: template.durationMinutes, maxDurationMinutes: template.maxDurationMinutes,
      allowFollowUps: template.allowFollowUps, maxFollowUpsPerQ: template.maxFollowUpsPerQ,
      interruptible: template.interruptible,
      questions: template.questions.map((q) => ({ id: q.id, order: q.order, kind: q.kind,
        prompt: q.prompt, followUpHints: q.followUpHints, timeBudgetSec: q.timeBudgetSec, required: q.required })),
    };
  });
}
