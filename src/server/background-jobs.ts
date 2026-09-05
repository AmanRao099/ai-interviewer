import { randomUUID } from "node:crypto";
import type { BackgroundJob } from "@prisma/client";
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
  await prisma.backgroundJob.createMany({ data: [{ sessionId, kind }], skipDuplicates: true });
}

/** Deliberate operator retry; normal enqueue never revives failed/completed work. */
export async function retryFailedJob(sessionId: string, kind: string): Promise<boolean> {
  const result = await prisma.backgroundJob.updateMany({
    where: { sessionId, kind, status: "FAILED" },
    data: { status: "PENDING", attempts: 0, runAfter: new Date(), leaseToken: null, lockedAt: null, lastError: null },
  });
  return result.count === 1;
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
      await prisma.backgroundJob.updateMany({
        where: { id: job.id, status: "RUNNING", leaseToken: job.leaseToken },
        data: { status: "COMPLETED", lockedAt: null, leaseToken: null, lastError: null },
      });
      completed += 1;
    } catch (error) {
      const message = errorMessage(error);
      const terminal = job.attempts >= MAX_ATTEMPTS;
      await prisma.backgroundJob.updateMany({
        where: { id: job.id, status: "RUNNING", leaseToken: job.leaseToken },
        data: terminal
          ? { status: "FAILED", lockedAt: null, leaseToken: null, lastError: message }
          : {
              status: "PENDING",
              lockedAt: null, leaseToken: null,
              lastError: message,
              runAfter: new Date(Date.now() + job.attempts * 60_000),
            },
      });
      failed += 1;
    }
  }

  return { processed, completed, failed };
}

export async function claimNextJob() {
  const now = new Date();
  const stale = new Date(now.getTime() - LOCK_TIMEOUT_MS);
  return prisma.$transaction(async (tx) => {
    await tx.backgroundJob.updateMany({ where: { status: "RUNNING", lockedAt: { lt: stale }, attempts: { gte: MAX_ATTEMPTS } },
      data: { status: "FAILED", lockedAt: null, leaseToken: null, lastError: "Worker lease expired at maximum attempts" } });
    const rows = await tx.$queryRaw<BackgroundJob[]>`
      SELECT * FROM "BackgroundJob" WHERE "attempts" < ${MAX_ATTEMPTS}
      AND (("status" = 'PENDING' AND "runAfter" <= (${now}::timestamptz AT TIME ZONE 'UTC')) OR ("status" = 'RUNNING' AND "lockedAt" < (${stale}::timestamptz AT TIME ZONE 'UTC')))
      ORDER BY "runAfter" ASC FOR UPDATE SKIP LOCKED LIMIT 1`;
    const candidate = rows[0];
    if (!candidate) return null;
    return tx.backgroundJob.update({ where: { id: candidate.id },
      data: { status: "RUNNING", lockedAt: now, leaseToken: randomUUID(), attempts: { increment: 1 } } });
  });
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
    await sendInviteEmail(sessionId, kind);
    return;
  }

  throw new Error(`Unknown background job kind: ${kind}`);
}

async function sendInviteEmail(sessionId: string, kind: string): Promise<void> {
  const session = await prisma.interviewSession.findUniqueOrThrow({
    where: { id: sessionId },
    include: {
      template: { select: { roleTitle: true, durationMinutes: true } },
      organization: { select: { name: true, brandColor: true } },
    },
  });
  if (session.status !== InterviewStatus.PENDING || session.expiresAt <= new Date() || kind !== inviteEmailJobKind(session.expiresAt)) return;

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
