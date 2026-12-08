-- Add NOTIFICATION outbox aggregate type and HITL Notification / NotificationPreference tables.
ALTER TYPE "OutboxAggregateType" ADD VALUE IF NOT EXISTS 'NOTIFICATION';

CREATE TYPE "NotificationType" AS ENUM ('HUMAN_INPUT_REQUIRED');

CREATE TYPE "NotificationResolutionState" AS ENUM (
  'OPEN',
  'RESOLVED',
  'SUPERSEDED',
  'CANCELLED'
);

CREATE TABLE "Notification" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "recipientUserId" TEXT NOT NULL,
  "type" "NotificationType" NOT NULL,
  "assessmentId" TEXT NOT NULL,
  "humanRequestId" UUID NOT NULL,
  "batchKey" TEXT NOT NULL,
  "resolutionState" "NotificationResolutionState" NOT NULL DEFAULT 'OPEN',
  "dedupeKey" TEXT NOT NULL,
  "metadata" JSONB NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "readAt" TIMESTAMPTZ(3),
  "resolvedAt" TIMESTAMPTZ(3),
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Notification_dedupeKey_key" ON "Notification"("dedupeKey");
CREATE INDEX "Notification_recipientUserId_createdAt_id_idx" ON "Notification"("recipientUserId", "createdAt" DESC, "id");
CREATE INDEX "Notification_recipientUserId_readAt_createdAt_idx" ON "Notification"("recipientUserId", "readAt", "createdAt" DESC);
CREATE INDEX "Notification_assessmentId_humanRequestId_idx" ON "Notification"("assessmentId", "humanRequestId");
CREATE INDEX "Notification_humanRequestId_resolutionState_idx" ON "Notification"("humanRequestId", "resolutionState");

ALTER TABLE "Notification"
  ADD CONSTRAINT "Notification_recipientUserId_fkey"
  FOREIGN KEY ("recipientUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

ALTER TABLE "Notification"
  ADD CONSTRAINT "Notification_assessmentId_fkey"
  FOREIGN KEY ("assessmentId") REFERENCES "Assessment"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

ALTER TABLE "Notification"
  ADD CONSTRAINT "Notification_humanRequestId_fkey"
  FOREIGN KEY ("humanRequestId") REFERENCES "AssessmentHumanRequest"("requestId") ON DELETE CASCADE ON UPDATE RESTRICT;

CREATE TABLE "NotificationPreference" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId" TEXT NOT NULL,
  "inAppEnabled" BOOLEAN NOT NULL DEFAULT true,
  "emailEnabled" BOOLEAN NOT NULL DEFAULT true,
  "desktopEnabled" BOOLEAN NOT NULL DEFAULT false,
  "locale" TEXT NOT NULL DEFAULT 'vi',
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "NotificationPreference_userId_key" ON "NotificationPreference"("userId");

ALTER TABLE "NotificationPreference"
  ADD CONSTRAINT "NotificationPreference_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE RESTRICT;
