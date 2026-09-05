"use server";

import { InterviewStatus, MemberRole, TemplateStatus } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { assertRole, requireOrg } from "@/server/auth";
import { QuotaError, withQuotaReservation } from "@/server/quota";
import {
  createInviteToken,
  inviteExpiry,
  inviteTokenStorageKey,
  inviteUrl,
} from "@/lib/tokens";
import { closeRoom, roomNameForSession } from "@/lib/livekit";
import { actionError, actionOk, type ActionResult } from "@/server/result";
import { entityId } from "@/lib/validation";
import { snapshotTemplate } from "@/server/template-snapshot";
import { enqueueBackgroundJob, inviteEmailJobKind, retryFailedJob, JOB_EVALUATE } from "@/server/background-jobs";
import { canEvaluate } from "@/lib/access-policy";
import { consumeRateLimit } from "@/server/rate-limit";
import { serverEnv } from "@/lib/env";

const candidateInput = z.object({
  name: z.string().min(1).max(120),
  email: z.string().email(),
  phone: z.string().max(40).optional(),
  resumeUrl: z.string().url().regex(/^https?:\/\//i, "Use an HTTP or HTTPS URL").optional().or(z.literal("")),
  linkedinUrl: z.string().url().regex(/^https?:\/\//i, "Use an HTTP or HTTPS URL").optional().or(z.literal("")),
});

const inviteInput = z.object({
  templateId: entityId,
  candidates: z.array(candidateInput).min(1).max(50),
  sendEmail: z.boolean().default(true),
});

export type InviteInput = z.infer<typeof inviteInput>;

export interface InviteResult {
  candidateEmail: string;
  sessionId: string;
  url: string;
  emailed: boolean;
  emailQueued?: boolean;
  emailError?: string;
}

/**
 * Creates one tokenized session per candidate and (optionally) emails them.
 * Quota and session persistence commit atomically per candidate. Email delivery
 * is queued afterward so provider latency cannot strand the action response.
 */
export async function createInvites(
  raw: InviteInput,
): Promise<ActionResult<InviteResult[]>> {
  const ctx = await requireOrg();
  assertRole(ctx, MemberRole.RECRUITER);

  const parsed = inviteInput.safeParse(raw);
  if (!parsed.success) return actionError(parsed.error.issues[0]?.message ?? "Invalid input");
  const input = parsed.data;

  const template = await prisma.interviewTemplate.findFirst({
    where: { id: input.templateId, organizationId: ctx.organization.id },
    include: { questions: { orderBy: { order: "asc" } } },
  });
  if (!template) return actionError("Interview template not found");
  if (template.status !== TemplateStatus.PUBLISHED)
    return actionError("Publish this template before inviting candidates.");
  if (template.questions.length === 0)
    return actionError("This template has no questions yet.");

  try { await consumeRateLimit("invite", ctx.organization.id, 60); } catch { return actionError("Too many requests. Please try again shortly."); }
  const results: InviteResult[] = [];
  const expiresAt = inviteExpiry();

  for (let index = 0; index < input.candidates.length; index += 1) {
    const c = input.candidates[index]!;
    try {
      const token = createInviteToken();
      const { candidate, session } = await withQuotaReservation(
        ctx.organization.id,
        async (tx) => {
          const candidate = await tx.candidate.upsert({
            where: {
              organizationId_email: {
                organizationId: ctx.organization.id,
                email: c.email.toLowerCase(),
              },
            },
            create: {
              organizationId: ctx.organization.id,
              email: c.email.toLowerCase(),
              name: c.name,
              phone: c.phone || null,
              resumeUrl: c.resumeUrl || null,
              linkedinUrl: c.linkedinUrl || null,
            },
            update: {
              name: c.name,
              ...(c.phone ? { phone: c.phone } : {}),
              ...(c.resumeUrl ? { resumeUrl: c.resumeUrl } : {}),
              ...(c.linkedinUrl ? { linkedinUrl: c.linkedinUrl } : {}),
            },
          });
          const session = await tx.interviewSession.create({
            data: {
              organizationId: ctx.organization.id,
              templateId: template.id,
              candidateId: candidate.id,
              createdById: ctx.user.id,
              token: inviteTokenStorageKey(token),
              expiresAt,
              candidateName: candidate.name,
              candidateEmail: candidate.email,
              questionsPlanned: template.questions.length,
              retentionUntil: new Date(Date.now() + serverEnv().INTERVIEW_RETENTION_DAYS * 86400_000),
              templateSnapshot: snapshotTemplate(template),
            },
          });
          if (input.sendEmail) await tx.backgroundJob.create({ data: { sessionId: session.id, kind: inviteEmailJobKind(expiresAt) } });
          return { candidate, session };
        },
      );

      const url = inviteUrl(token);
      results.push({
        candidateEmail: candidate.email,
        sessionId: session.id,
        url,
        emailed: false,
        emailQueued: input.sendEmail,
      });
    } catch (error) {
      if (error instanceof QuotaError) {
        results.push(...input.candidates.slice(index).map((candidate) => ({
          candidateEmail: candidate.email,
          sessionId: "",
          url: "",
          emailed: false,
          emailError: error.message,
        })));
        break;
      }
      console.error("[invite] creation failed", error);
      results.push({
        candidateEmail: c.email,
        sessionId: "",
        url: "",
        emailed: false,
        emailError: "Failed to create invite",
      });
    }
  }

  revalidatePath("/dashboard/candidates");
  revalidatePath("/dashboard");
  return actionOk(results);
}

/** Rotates the bearer and queues a fresh invitation atomically. Does not consume quota. */
export async function resendInvite(sessionId: string): Promise<ActionResult<null>> {
  const ctx = await requireOrg();
  assertRole(ctx, MemberRole.RECRUITER);

  const session = await prisma.interviewSession.findFirst({
    where: { id: sessionId, organizationId: ctx.organization.id },
    include: { template: true },
  });
  if (!session) return actionError("Session not found");
  if (session.status !== InterviewStatus.PENDING && session.status !== InterviewStatus.EXPIRED)
    return actionError("This interview has already started or finished.");

  const expiresAt = inviteExpiry();
  const replacementToken = createInviteToken();
  const transitioned = await prisma.$transaction(async (tx) => {
    const updated = await tx.interviewSession.updateMany({
    where: {
      id: session.id,
      organizationId: ctx.organization.id,
      status: session.status,
      token: session.token,
    },
    data: { expiresAt, token: inviteTokenStorageKey(replacementToken), status: InterviewStatus.PENDING },
  });
    if (updated.count) await tx.backgroundJob.create({ data: { sessionId: session.id, kind: inviteEmailJobKind(expiresAt) } });
    return updated;
  });
  if (transitioned.count === 0)
    return actionError("The interview state changed. Refresh and try again.");


  revalidatePath("/dashboard/candidates");
  return actionOk(null);
}

/** Invalidates the link. Kills the live room too if the candidate is mid-interview. */
export async function revokeInvite(sessionId: string): Promise<ActionResult<null>> {
  const ctx = await requireOrg();
  assertRole(ctx, MemberRole.RECRUITER);

  const session = await prisma.$transaction(async (tx) => {
    const now = new Date();
    const active = await tx.interviewSession.updateMany({
      where: {
        id: sessionId,
        organizationId: ctx.organization.id,
        status: InterviewStatus.IN_PROGRESS,
      },
      data: { status: InterviewStatus.EXPIRED, expiresAt: now, endedAt: now },
    });
    if (active.count === 1) {
      return tx.interviewSession.findUniqueOrThrow({
        where: { id: sessionId },
        select: { livekitRoomName: true },
      });
    }

    const pending = await tx.interviewSession.updateMany({
      where: {
        id: sessionId,
        organizationId: ctx.organization.id,
        status: InterviewStatus.PENDING,
      },
      data: { status: InterviewStatus.EXPIRED, expiresAt: now },
    });
    return pending.count === 1 ? { livekitRoomName: null } : null;
  });
  if (!session) return actionError("Only pending or active interviews can be revoked.");

  // State is committed first, so the room_finished webhook cannot claim this
  // session for evaluation while the room is being closed.
  if (session.livekitRoomName) {
    await closeRoom(session.livekitRoomName);
  }

  revalidatePath("/dashboard/candidates");
  return actionOk(null);
}

const reviewInput = z.object({
  reportId: entityId,
  overrideRecommendation: z
    .enum(["STRONG_HIRE", "HIRE", "HOLD", "PASS", "STRONG_PASS"])
    .optional(),
  overrideScore: z.number().min(1).max(10).optional(),
  note: z.string().max(4000).optional(),
});

/** Human verdict recorded alongside — never on top of — the model output. */
export async function upsertReview(
  raw: z.infer<typeof reviewInput>,
): Promise<ActionResult<null>> {
  const ctx = await requireOrg();
  assertRole(ctx, MemberRole.RECRUITER);

  const parsed = reviewInput.safeParse(raw);
  if (!parsed.success) return actionError(parsed.error.issues[0]?.message ?? "Invalid input");

  const report = await prisma.evaluationReport.findFirst({
    where: { id: parsed.data.reportId, session: { organizationId: ctx.organization.id } },
    select: { id: true, sessionId: true },
  });
  if (!report) return actionError("Report not found");

  await prisma.reportReview.upsert({
    where: { reportId_userId: { reportId: report.id, userId: ctx.user.id } },
    create: {
      reportId: report.id,
      userId: ctx.user.id,
      overrideRecommendation: parsed.data.overrideRecommendation ?? null,
      overrideScore: parsed.data.overrideScore ?? null,
      note: parsed.data.note ?? null,
    },
    update: {
      overrideRecommendation: parsed.data.overrideRecommendation ?? null,
      overrideScore: parsed.data.overrideScore ?? null,
      note: parsed.data.note ?? null,
    },
  });

  revalidatePath(`/dashboard/sessions/${report.sessionId}`);
  revalidatePath("/dashboard/candidates");
  return actionOk(null);
}

export async function roomNameFor(sessionId: string): Promise<string> {
  return roomNameForSession(sessionId);
}

/** Manually trigger or re-run evaluation for a session. */
export async function triggerEvaluation(
  sessionId: string,
): Promise<ActionResult<{ reportId: string }>> {
  const ctx = await requireOrg();
  assertRole(ctx, MemberRole.RECRUITER);

  const session = await prisma.interviewSession.findFirst({
    where: { id: sessionId, organizationId: ctx.organization.id },
    select: { id: true, status: true, endedAt: true, transcriptFinalizedAt: true },
  });
  if (!session) return actionError("Session not found");

  try {
    if (!canEvaluate(session) || !session.transcriptFinalizedAt) return actionError("The interview must be finalized before evaluation.");
    try { await consumeRateLimit("evaluate", ctx.organization.id, 5); } catch { return actionError("Too many requests. Please try again shortly."); }
    await enqueueBackgroundJob(sessionId, JOB_EVALUATE);
    await retryFailedJob(sessionId, JOB_EVALUATE);
    const report = await prisma.evaluationReport.findUnique({ where: { sessionId }, select: { id: true } });
    revalidatePath(`/dashboard/sessions/${sessionId}`);
    revalidatePath("/dashboard/candidates");
    revalidatePath("/dashboard");
    return actionOk({ reportId: report?.id ?? "" });
  } catch (error) {
    console.error("[evaluation] enqueue failed", error);
    return actionError("Could not queue evaluation. Please try again.");
  }
}
