-- Why: Admin and customer token usage analytics (`UsageAnalyticsReader`) join every
-- `ModelUsageReceipt` telemetry row (thousands per 30-day window) against `AssessmentRuntimeEvent`
-- by `runId`, `eventType = 'MODEL_CALL_COMPLETED'`, and JSONB `settlement_invocation_id`.
-- Without an expression index, PostgreSQL performs repeated JSONB scans per `runId`, causing
-- production usage queries to exceed the 15s interactive transaction timeout.
--
-- How: Create a partial B-tree expression index scoped strictly to `MODEL_CALL_COMPLETED` runtime
-- events on `("runId", settlement_invocation_id)` so lateral lookups resolve in O(log N) time.
--
-- Invariants: Index is read-only metadata; preserves all existing row/constraint semantics and
-- remains small because non-terminal stream events are excluded by the partial WHERE clause.
CREATE INDEX IF NOT EXISTS "AssessmentRuntimeEvent_modelCallCompleted_lookup_idx"
ON "AssessmentRuntimeEvent" (
  "runId",
  (("outputSummaryJson"->'agentStreamEvent'->'data'->>'settlement_invocation_id'))
)
WHERE (("outputSummaryJson"->'agentStreamEvent'->>'eventType') = 'MODEL_CALL_COMPLETED');
