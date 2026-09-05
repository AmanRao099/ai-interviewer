import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * Interview quota. Checked when an invite is created (not when the candidate
 * joins) so a recruiter never sends a link that will be rejected later.
 */

export class QuotaError extends Error {
  constructor(readonly used: number, readonly limit: number) {
    super(`Monthly interview quota reached (${used}/${limit}). Upgrade to send more invites.`);
    this.name = "QuotaError";
  }
}

function nextResetDate(from: Date): Date {
  return new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
}

export interface QuotaState {
  used: number;
  limit: number;
  remaining: number;
  resetAt: Date;
}

export async function getQuota(organizationId: string): Promise<QuotaState> {
  const org = await rollOverIfDue(organizationId);
  return {
    used: org.interviewsUsed,
    limit: org.monthlyQuota,
    remaining: Math.max(0, org.monthlyQuota - org.interviewsUsed),
    resetAt: org.quotaResetAt,
  };
}

/**
 * Atomically reserves one interview. The conditional `updateMany` means two
 * concurrent invite creations cannot both consume the last slot.
 */
export async function consumeQuota(organizationId: string): Promise<void> {
  const org = await rollOverIfDue(organizationId);

  const result = await prisma.organization.updateMany({
    where: { id: organizationId, interviewsUsed: { lt: org.monthlyQuota } },
    data: { interviewsUsed: { increment: 1 } },
  });

  if (result.count === 0) {
    throw new QuotaError(org.interviewsUsed, org.monthlyQuota);
  }
}

/** Returns a reserved slot, e.g. when invite creation fails after consuming. */
export async function releaseQuota(organizationId: string): Promise<void> {
  await prisma.organization.updateMany({
    where: { id: organizationId, interviewsUsed: { gt: 0 } },
    data: { interviewsUsed: { decrement: 1 } },
  });
}

async function rollOverIfDue(organizationId: string) {
  const now = new Date();
  // The due-date predicate makes rollover a single-winner operation. A
  // concurrent request cannot reset a counter after another request consumed.
  await prisma.organization.updateMany({
    where: { id: organizationId, quotaResetAt: { lte: now } },
    data: { interviewsUsed: 0, quotaResetAt: nextResetDate(now) },
  });

  return prisma.organization.findUniqueOrThrow({ where: { id: organizationId } });
}

/** Reserve quota and create its interview in the same transaction. */
export async function withQuotaReservation<T>(
  organizationId: string,
  create: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    const now = new Date();
    await tx.organization.updateMany({
      where: { id: organizationId, quotaResetAt: { lte: now } },
      data: { interviewsUsed: 0, quotaResetAt: nextResetDate(now) },
    });
    const org = await tx.organization.findUniqueOrThrow({ where: { id: organizationId } });
    const reserved = await tx.organization.updateMany({
      where: { id: organizationId, interviewsUsed: { lt: org.monthlyQuota } },
      data: { interviewsUsed: { increment: 1 } },
    });
    if (reserved.count === 0) throw new QuotaError(org.interviewsUsed, org.monthlyQuota);
    return create(tx);
  });
}
