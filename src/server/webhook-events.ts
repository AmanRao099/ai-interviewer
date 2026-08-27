import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createProcessingLease, hasFreshProcessingLease } from "@/lib/webhook-lease";

type ClaimInput = {
  source: string;
  eventId: string;
  type: string;
  payload: Prisma.InputJsonValue;
};

export type WebhookClaim =
  | { status: "claimed" }
  | { status: "duplicate" }
  | { status: "busy" };

/**
 * Claims a webhook delivery with a short processing lease.
 *
 * A failed handler leaves an error that a retry may atomically replace with a
 * new lease. A process that dies without recording the failure is recovered
 * after the lease expires. This keeps provider retries useful without allowing
 * concurrent deliveries to run the same side effect twice.
 */
export async function claimWebhookEvent(input: ClaimInput): Promise<WebhookClaim> {
  const lease = createProcessingLease();

  try {
    await prisma.webhookEvent.create({
      data: { ...input, error: lease },
    });
    return { status: "claimed" };
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
  }

  const existing = await prisma.webhookEvent.findUnique({
    where: { source_eventId: { source: input.source, eventId: input.eventId } },
  });
  if (!existing) throw new Error("Webhook claim disappeared after unique conflict");
  if (existing.processedAt) return { status: "duplicate" };
  if (hasFreshProcessingLease(existing.error)) return { status: "busy" };

  const claimed = await prisma.webhookEvent.updateMany({
    where: {
      id: existing.id,
      processedAt: null,
      error: existing.error,
    },
    data: { error: lease },
  });

  return claimed.count === 1 ? { status: "claimed" } : { status: "busy" };
}

export async function completeWebhookEvent(source: string, eventId: string): Promise<void> {
  await prisma.webhookEvent.update({
    where: { source_eventId: { source, eventId } },
    data: { processedAt: new Date(), error: null },
  });
}

export async function failWebhookEvent(
  source: string,
  eventId: string,
  error: unknown,
): Promise<void> {
  await prisma.webhookEvent.updateMany({
    where: { source, eventId, processedAt: null },
    data: { error: errorMessage(error) },
  });
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 1000);
}
