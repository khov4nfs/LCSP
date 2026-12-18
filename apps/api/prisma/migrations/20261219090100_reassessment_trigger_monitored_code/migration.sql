-- Continuous monitoring may start reassessments (LCSP-452 C1); history must show they were system-proposed.
ALTER TYPE "ReassessmentTriggerType" ADD VALUE IF NOT EXISTS 'MONITORED_CODE_REASSESSMENT';
