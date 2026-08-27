"use server";

import { InterviewStatus, MemberRole, TemplateStatus } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { assertRole, requireOrg } from "@/server/auth";
import { consumeQuota, QuotaError, releaseQuota } from "@/server/quota";
import {
  createInviteToken,
  inviteExpiry,
  inviteTokenFromStorage,
  inviteTokenStorageKey,
  inviteUrl,
} from "@/lib/tokens";
import { sendInterviewInvite } from "@/lib/email";
import { closeRoom, roomNameForSession } from "@/lib/livekit";
import { actionError, actionOk, type ActionResult } from "@/server/result";
import { entityId } from "@/lib/validation";
import { readTemplateSnapshot, snapshotTemplate } from "@/server/template-snapshot";

const candidateInput = z.object({
  name: z.string().min(1).max(120),
  email: z.string().email(),
  phone: z.string().max(40).optional(),
  resumeUrl: z.string().url().optional().or(z.literal("")),
  linkedinUrl: z.string().url().optional().or(z.literal("")),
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
  emailError?: string;
}

/**
 * Creates one tokenized session per candidate and (optionally) emails them.
 * Quota is consumed per candidate and released if that candidate's row fails,
 * so a partial batch never over-charges the organization.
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

  const results: InviteResult[] = [];
  const expiresAt = inviteExpiry();

  for (const c of input.candidates) {
    try {
      await consumeQuota(ctx.organization.id);
    } catch (error) {
      if (error instanceof QuotaError) {
        const skipped = input.candidates.slice(results.length);
        results.push(
          ...skipped.map((candidate) => ({
            candidateEmail: candidate.email,
            sessionId: "",
            url: "",
            emailed: false,
            emailError: error.message,
          })),
        );
        break;
      }
      throw error;
    }

    try {
      const candidate = await prisma.candidate.upsert({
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

      const token = createInviteToken();
      const session = await prisma.interviewSession.create({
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
          templateSnapshot: snapshotTemplate(template),
        },
      });

      const url = inviteUrl(token);
      let emailed = false;
      let emailError: string | undefined;

      if (input.sendEmail) {
        const res = await sendInterviewInvite({
          to: candidate.email,
          candidateName: candidate.name,
          orgName: ctx.organization.name,
          roleTitle: template.roleTitle,
          durationMinutes: template.durationMinutes,
          inviteUrl: url,
          expiresAt,
          brandColor: ctx.organization.brandColor,
          sessionId: session.id,
        });
        emailed = res.ok;
        if (!res.ok) emailError = res.error;
      }

      results.push({
        candidateEmail: candidate.email,
        sessionId: session.id,
        url,
        emailed,
        emailError,
      });
    } catch (error) {
      await releaseQuota(ctx.organization.id);
      results.push({
        candidateEmail: c.email,
        sessionId: "",
        url: "",
        emailed: false,
        emailError: error instanceof Error ? error.message : "Failed to create invite",
      });
    }
  }

  revalidatePath("/dashboard/candidates");
  revalidatePath("/dashboard");
  return actionOk(results);
}

/** Re-sends the existing link and extends its expiry. Does not consume quota. */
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

  const snapshot = readTemplateSnapshot(session.templateSnapshot);
  const expiresAt = inviteExpiry();
  await prisma.interviewSession.update({
    where: { id: session.id },
    data: { expiresAt, status: InterviewStatus.PENDING },
  });

  const res = await sendInterviewInvite({
    to: session.candidateEmail,
    candidateName: session.candidateName,
    orgName: ctx.organization.name,
    roleTitle: snapshot?.roleTitle ?? session.template.roleTitle,
    durationMinutes: snapshot?.durationMinutes ?? session.template.durationMinutes,
    inviteUrl: inviteUrl(inviteTokenFromStorage(session.token)),
    expiresAt,
    brandColor: ctx.organization.brandColor,
    sessionId: session.id,
  });

  revalidatePath("/dashboard/candidates");
  return res.ok ? actionOk(null) : actionError(res.error);
}

/** Invalidates the link. Kills the live room too if the candidate is mid-interview. */
export async function revokeInvite(sessionId: string): Promise<ActionResult<null>> {
  const ctx = await requireOrg();
  assertRole(ctx, MemberRole.RECRUITER);

  const session = await prisma.interviewSession.findFirst({
    where: { id: sessionId, organizationId: ctx.organization.id },
    select: { id: true, status: true, livekitRoomName: true },
  });
  if (!session) return actionError("Session not found");

  const revoked = await prisma.interviewSession.updateMany({
    where: {
      id: session.id,
      status: { in: [InterviewStatus.PENDING, InterviewStatus.IN_PROGRESS] },
    },
    data: {
      status: InterviewStatus.EXPIRED,
      expiresAt: new Date(),
      ...(session.status === InterviewStatus.IN_PROGRESS ? { endedAt: new Date() } : {}),
    },
  });
  if (revoked.count === 0) return actionError("Only pending or active interviews can be revoked.");

  // State is committed first, so the room_finished webhook cannot claim this
  // session for evaluation while the room is being closed.
  if (session.status === InterviewStatus.IN_PROGRESS && session.livekitRoomName) {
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
  return actionOk(null);
}

export async function roomNameFor(sessionId: string): Promise<string> {
  return roomNameForSession(sessionId);
}
