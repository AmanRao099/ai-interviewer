import "server-only";
import { EvaluationStatus, InterviewStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { evaluateSession } from "@/lib/ai/evaluate";
import { sendInterviewInvite, sendReportReadyNotice } from "@/lib/email";
import { clientEnv } from "@/lib/env";
import { readTemplateSnapshot } from "@/server/template-snapshot";
import { inviteTokenFromStorage, inviteUrl } from "@/lib/tokens";

export const JOB_EVALUATE = "EVALUATE_INTERVIEW";
export const JOB_REPORT_EMAIL = "SEND_REPORT_EMAIL";
export const JOB_INVITE_EMAIL = "SEND_INVITE_EMAIL";
export function inviteEmailJobKind(expiresAt: Date): string {
  return `${JOB_INVITE_EMAIL}:${expiresAt.getTime()}`;
}
const MAX_ATTEMPTS = 3;
const LOCK_TIMEOUT_MS = 10 * 60_000;

export async function enqueueBackgroundJob(sessionId: string, kind: string): Promise<void> {
  await prisma.backgroundJob.upsert({
    where: { sessionId_kind: { sessionId, kind } },
    create: { sessionId, kind },
    update: {
      status: "PENDING",
      attempts: 0,
      runAfter: new Date(),
      lockedAt: null,
      lastError: null,
    },
  });

  // Automatically trigger processing in background without blocking caller
  void processBackgroundJobs(3).catch((err) => {
    console.error("[background-jobs] auto-trigger failed:", err);
  });
}

export async function processBackgroundJobs(limit = 5): Promise<{
  processed: number;
  completed: number;
  failed: number;
}> {
  let processed = 0;
  let completed = 0;
  let failed = 0;

  while (processed < limit) {
    const job = await claimNextJob();
    if (!job) break;
    processed += 1;

    try {
      await runJob(job.kind, job.sessionId);
      await prisma.backgroundJob.update({
        where: { id: job.id },
        data: { status: "COMPLETED", lockedAt: null, lastError: null },
      });
      completed += 1;
    } catch (error) {
      const message = errorMessage(error);
      const terminal = job.attempts >= MAX_ATTEMPTS;
      await prisma.backgroundJob.update({
        where: { id: job.id },
        data: terminal
          ? { status: "FAILED", lockedAt: null, lastError: message }
          : {
              status: "PENDING",
              lockedAt: null,
              lastError: message,
              runAfter: new Date(Date.now() + job.attempts * 60_000),
            },
      });
      failed += 1;
    }
  }

  return { processed, completed, failed };
}

async function claimNextJob() {
  const now = new Date();
  const staleLock = new Date(now.getTime() - LOCK_TIMEOUT_MS);
  const candidate = await prisma.backgroundJob.findFirst({
    where: {
      attempts: { lt: MAX_ATTEMPTS },
      OR: [
        { status: "PENDING", runAfter: { lte: now } },
        { status: "RUNNING", lockedAt: { lt: staleLock } },
      ],
    },
    orderBy: { runAfter: "asc" },
  });
  if (!candidate) return null;

  const claimed = await prisma.backgroundJob.updateMany({
    where: {
      id: candidate.id,
      status: candidate.status,
      updatedAt: candidate.updatedAt,
    },
    data: { status: "RUNNING", lockedAt: now, attempts: { increment: 1 } },
  });
  if (claimed.count === 0) return null;
  return prisma.backgroundJob.findUniqueOrThrow({ where: { id: candidate.id } });
}

async function runJob(kind: string, sessionId: string): Promise<void> {
  if (kind === JOB_EVALUATE) {
    const outcome = await evaluateSession({ sessionId });
    const session = await prisma.interviewSession.findUniqueOrThrow({
      where: { id: sessionId },
      select: { status: true },
    });
    if (outcome.status === EvaluationStatus.READY) {
      await enqueueBackgroundJob(sessionId, JOB_REPORT_EMAIL);
      return;
    }
    if (session.status === InterviewStatus.ABANDONED) return;
    throw new Error("Evaluation did not produce a ready report");
  }

  if (kind === JOB_REPORT_EMAIL) {
    await sendReportEmail(sessionId);
    return;
  }

  if (kind.startsWith(`${JOB_INVITE_EMAIL}:`)) {
    await sendInviteEmail(sessionId);
    return;
  }

  throw new Error(`Unknown background job kind: ${kind}`);
}

async function sendInviteEmail(sessionId: string): Promise<void> {
  const session = await prisma.interviewSession.findUniqueOrThrow({
    where: { id: sessionId },
    include: {
      template: { select: { roleTitle: true, durationMinutes: true } },
      organization: { select: { name: true, brandColor: true } },
    },
  });
  if (session.status !== InterviewStatus.PENDING) return;

  const snapshot = readTemplateSnapshot(session.templateSnapshot);
  const result = await sendInterviewInvite({
    to: session.candidateEmail,
    candidateName: session.candidateName,
    orgName: session.organization.name,
    roleTitle: snapshot?.roleTitle ?? session.template.roleTitle,
    durationMinutes: snapshot?.durationMinutes ?? session.template.durationMinutes,
    inviteUrl: inviteUrl(inviteTokenFromStorage(session.token)),
    expiresAt: session.expiresAt,
    brandColor: session.organization.brandColor,
    sessionId,
  });
  if (!result.ok) throw new Error(result.error);
}

async function sendReportEmail(sessionId: string): Promise<void> {
  const alreadySent = await prisma.emailLog.findFirst({
    where: { sessionId, template: "report_ready", error: null },
    select: { id: true },
  });
  if (alreadySent) return;

  const session = await prisma.interviewSession.findUniqueOrThrow({
    where: { id: sessionId },
    include: {
      template: { select: { roleTitle: true } },
      organization: { select: { name: true, brandColor: true } },
      createdBy: { select: { email: true, name: true } },
      report: { select: { overallScore: true, recommendation: true, status: true } },
    },
  });
  if (!session.createdBy?.email || session.report?.status !== EvaluationStatus.READY) return;

  const snapshot = readTemplateSnapshot(session.templateSnapshot);
  const result = await sendReportReadyNotice({
    to: session.createdBy.email,
    recruiterName: session.createdBy.name,
    candidateName: session.candidateName,
    roleTitle: snapshot?.roleTitle ?? session.template.roleTitle,
    overallScore: session.report.overallScore,
    recommendation: session.report.recommendation,
    reportUrl: `${clientEnv.appUrl}/dashboard/sessions/${session.id}`,
    brandColor: session.organization.brandColor,
    orgName: session.organization.name,
    sessionId: session.id,
  });
  if (!result.ok) throw new Error(result.error);
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 1000);
}
