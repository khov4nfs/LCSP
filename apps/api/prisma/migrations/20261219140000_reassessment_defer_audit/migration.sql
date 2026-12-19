-- Customer can choose to run the affected rules of a reassessment later instead of at confirm time.
ALTER TABLE "AssessmentReassessment" ADD COLUMN "deferAudit" BOOLEAN NOT NULL DEFAULT false;
