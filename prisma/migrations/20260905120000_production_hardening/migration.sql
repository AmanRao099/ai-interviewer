ALTER TABLE "Membership" ALTER COLUMN "role" SET DEFAULT 'VIEWER';
ALTER TABLE "InterviewSession" ADD COLUMN "agentJobId" TEXT,
  ADD COLUMN "completionRequestedAt" TIMESTAMP(3),
  ADD COLUMN "transcriptFinalizedAt" TIMESTAMP(3),
  ADD COLUMN "retentionUntil" TIMESTAMP(3);
ALTER TABLE "EvaluationReport" ADD COLUMN "leaseToken" TEXT;
ALTER TABLE "BackgroundJob" ADD COLUMN "leaseToken" TEXT;
CREATE INDEX "InterviewSession_retentionUntil_idx" ON "InterviewSession"("retentionUntil");
CREATE TABLE "RateLimitBucket" ("key" TEXT NOT NULL PRIMARY KEY, "count" INTEGER NOT NULL DEFAULT 1, "expiresAt" TIMESTAMP(3) NOT NULL);
CREATE INDEX "RateLimitBucket_expiresAt_idx" ON "RateLimitBucket"("expiresAt");
