-- A rule the auditor concluded it cannot settle after bounded investigation is recorded as an honest terminal outcome
-- instead of being forced into COMPLIANT or NON_COMPLIANT. The new value is only written by application code after
-- this migration has committed; no existing row or constraint changes.
ALTER TYPE "RuleDecisionComplianceOutcome" ADD VALUE IF NOT EXISTS 'INSUFFICIENT_EVIDENCE';
