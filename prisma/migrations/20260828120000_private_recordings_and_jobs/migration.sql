ALTER TABLE "InterviewSession"
  ADD COLUMN "recordingRoomSid" TEXT,
  ADD COLUMN "recordingObjectKey" TEXT;

UPDATE "InterviewSession"
SET "recordingRoomSid" = "livekitRoomSid"
WHERE "recordingEgressId" IS NOT NULL;

CREATE TABLE "BackgroundJob" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "runAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BackgroundJob_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BackgroundJob_sessionId_kind_key" ON "BackgroundJob"("sessionId", "kind");
CREATE INDEX "BackgroundJob_status_runAfter_idx" ON "BackgroundJob"("status", "runAfter");
ALTER TABLE "BackgroundJob" ADD CONSTRAINT "BackgroundJob_sessionId_fkey"
  FOREIGN KEY ("sessionId") REFERENCES "InterviewSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
