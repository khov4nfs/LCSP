-- Commit the enum value before any later migration or transaction writes an incremental plan.
ALTER TYPE "ReassessmentExecutionMode" ADD VALUE 'INCREMENTAL';
