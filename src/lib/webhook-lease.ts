const PROCESSING_PREFIX = "processing:";
export const WEBHOOK_LEASE_MS = 6 * 60_000;

export function createProcessingLease(now = new Date()): string {
  return `${PROCESSING_PREFIX}${now.toISOString()}`;
}

export function hasFreshProcessingLease(error: string | null, now = Date.now()): boolean {
  if (!error?.startsWith(PROCESSING_PREFIX)) return false;
  const startedAt = Date.parse(error.slice(PROCESSING_PREFIX.length));
  return Number.isFinite(startedAt) && now - startedAt < WEBHOOK_LEASE_MS;
}
