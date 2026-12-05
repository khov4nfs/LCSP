-- Completed responses with missing usage no longer occupy a physical wallet slot; financial review remains open.
ALTER TYPE "AdmissionState" ADD VALUE IF NOT EXISTS 'USAGE_PENDING';
