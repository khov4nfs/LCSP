-- CreateEnum
CREATE TYPE "LegalDiscoveryRunState" AS ENUM ('RUNNING', 'STOPPED', 'FINISHED');

-- AlterEnum
ALTER TYPE "LegalDiscoveryJobKind" ADD VALUE 'BACKFILL';

-- AlterTable
ALTER TABLE "LegalDiscoveryJobState" ADD COLUMN     "progress" JSONB,
ADD COLUMN     "progressAt" TIMESTAMP(3),
ADD COLUMN     "runStartedAt" TIMESTAMP(3),
ADD COLUMN     "runState" "LegalDiscoveryRunState";
