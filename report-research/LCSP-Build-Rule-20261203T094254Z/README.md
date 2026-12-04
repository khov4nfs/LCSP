# LCSP Build Rule

Batch `a41c06d2-08ed-4b0d-912a-f0c578ed3e01`.

- Execution outcomes {'FAILED': 6, 'SUCCEEDED': 4}
- Failure codes {'LEGAL_RULE_SCOPE_REVIEW_REQUIRED': 5, 'MODEL_TIMEOUT': 1}
- Persisted output or draft bodies 6/10
- Runs with a Semantic Verifier completion event 6/10
- Runs with normalized semanticValidation 0/10

Sources include PreparationRuleBatch, PreparationRuleResult, RuleSetPreparationRun and bounded AssessmentRuntimeEvent summaries, read in a PostgreSQL read-only transaction. Phoenix SQLite was opened read-only. 0 spans contained an exact batch run ID in their attributes. The raw verifier input and output were not recovered. The worker consumes structured_response and persists completion events and optional normalized rule checks. Missing completion events leave invocation status unverified.

DERIVED input uses the canonical review_payload projection over saved input and output. A derived payload can differ from the exact model input after repair or server normalization. Draft preview events can be truncated. A stored PASSED event records a runtime outcome for an attempt. It does not imply independent gold review or semantic accuracy. No batch was started or modified during export.
