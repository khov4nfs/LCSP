-- Continuous monitoring enqueues owner e-mails transactionally with the state change (LCSP-452 C5b).
ALTER TYPE "OutboxAggregateType" ADD VALUE IF NOT EXISTS 'COMPLIANCE_MONITOR';
