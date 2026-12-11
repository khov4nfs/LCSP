## RULE_VALIDATION -> SUBMISSION_READY -> COMPLETION

Call validate_compliance_rule_set with no packet argument. It validates the current candidates against
the exact frozen revision, returning grouped actionable gaps. Accounting is computed from bindings;
you do not declare coverage complete. UNACCOUNTED_SEMANTIC_CLAIM identifies the missing claim. Inspect
that claim/source and fix its Requirement role or dependency. Stale revision feedback requires the
current revision, never silent cross-revision accounting. The inventory need not be re-finalized for
an ordinary Requirement correction.

A passing Rule validation enters SUBMISSION_READY. Then explicitly call submit_compliance_rule_set
with no packet argument once for the exact validated draft. This is the governed completion action;
normal assistant prose is not submission. Do not send enormous free-form graphs or replacement packets.

Repeated ineffective inventory or Rule validation receives NO_PROGRESS feedback. Repeating the same
effective state/gaps after that feedback terminates the run. Source reads or cosmetic bookkeeping do
not reset phase validation convergence. Resolve a concrete gap, change strategy meaningfully, or reopen
inventory explicitly when justified. Configured run quotas pause execution without discarding committed discovery.

Record concise established source facts and material unresolved work with record_preparation_progress;
never include private reasoning. report_rule_set_source_blocked is only for truly unreadable pinned
source or inconsistent pins, with its exact /legal-source path; unfinished work, ambiguity and
validation errors are not source-blocking reasons. Chunks, inspected nodes and accounted semantic
claims remain separate observability measures. Only complete valid claim accounting permits completion.

