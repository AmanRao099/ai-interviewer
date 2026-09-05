import "server-only";
import { InterviewStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { inviteTokenLookupKeys, verifyInviteToken } from "@/lib/tokens";
import { readTemplateSnapshot, snapshotTemplate } from "@/server/template-snapshot";

/**
 * Token -> session resolution for the public candidate routes.
 *
 * The token is the only credential, so this is the single choke point where
 * signature, expiry and status are enforced. Failure reasons are deliberately
 * coarse: a scanner must not be able to distinguish "wrong token" from
 * "token for an interview that already finished".
 */

export type AccessFailure =
  | "invalid"
  | "expired"
  | "already_completed"
  | "revoked";

export type AccessResult =
  | { ok: true; session: ResolvedSession }
  | { ok: false; reason: AccessFailure };

export type ResolvedSession = NonNullable<
  Awaited<ReturnType<typeof loadSessionByToken>>
>;

function loadSessionByToken(token: string) {
  return prisma.interviewSession.findFirst({
    where: { token: { in: inviteTokenLookupKeys(token) } },
    include: {
      organization: {
        select: { id: true, name: true, logoUrl: true, brandColor: true, supportEmail: true },
      },
      template: {
        include: { questions: { orderBy: { order: "asc" } } },
      },
    },
  });
}

export async function resolveInterviewToken(
  token: string,
  options: { allowProcessing?: boolean } = {},
): Promise<AccessResult> {
  // Cheap signature check first — rejects scanning without touching Postgres.
  if (!verifyInviteToken(token)) return { ok: false, reason: "invalid" };

  const session = await loadSessionByToken(token);
  if (!session) return { ok: false, reason: "invalid" };

  if (
    session.status === InterviewStatus.COMPLETED ||
    session.status === InterviewStatus.FAILED ||
    session.status === InterviewStatus.ABANDONED ||
    (session.status === InterviewStatus.PROCESSING && !options.allowProcessing)
  ) {
    return { ok: false, reason: "already_completed" };
  }

  if (session.status === InterviewStatus.EXPIRED) {
    return { ok: false, reason: "revoked" };
  }

  if (session.expiresAt < new Date()) {
    // Lazily record the expiry so the recruiter's board reflects reality.
    if (session.status === InterviewStatus.PENDING) {
      await prisma.interviewSession.updateMany({
        where: { id: session.id, status: InterviewStatus.PENDING, expiresAt: { lt: new Date() } },
        data: { status: InterviewStatus.EXPIRED },
      });
    }
    return { ok: false, reason: "expired" };
  }

  return { ok: true, session };
}

export const ACCESS_MESSAGES: Record<AccessFailure, { title: string; body: string }> = {
  invalid: {
    title: "This interview link isn't valid",
    body: "Double-check the link from your invitation email, or ask your recruiter to send a new one.",
  },
  expired: {
    title: "This interview link has expired",
    body: "Interview links are time-limited. Ask your recruiter for a fresh invitation.",
  },
  already_completed: {
    title: "You've already completed this interview",
    body: "Your responses were submitted. The hiring team will be in touch.",
  },
  revoked: {
    title: "This interview is no longer available",
    body: "The hiring team closed this interview. Reach out to your recruiter if you think this is a mistake.",
  },
};

/** Client-visible session shape — never leaks rubrics or org internals. */
export function toCandidateView(session: ResolvedSession) {
  const interview = readTemplateSnapshot(session.templateSnapshot) ?? snapshotTemplate(session.template);
  return {
    sessionId: session.id,
    status: session.status,
    candidateName: session.candidateName,
    organization: {
      name: session.organization.name,
      logoUrl: session.organization.logoUrl,
      brandColor: session.organization.brandColor ?? "#4f46e5",
      supportEmail: session.organization.supportEmail,
    },
    interview: {
      roleTitle: interview.roleTitle,
      durationMinutes: interview.durationMinutes,
      maxDurationMinutes: interview.maxDurationMinutes,
      questionCount: interview.questions.length,
      recordVideo: interview.recordVideo,
      language: interview.language,
    },
    expiresAt: session.expiresAt.toISOString(),
  };
}

export type CandidateView = ReturnType<typeof toCandidateView>;
