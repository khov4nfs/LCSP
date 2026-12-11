## What is fixed for you (never choose it, never guess it)

- One immutable Rule Set and authorized request; follow Authorize in the decision transaction. A null `auditRequest` authorizes the full pinned Rule Set, not a new request.
- Repository snapshots and commits are pinned and read-only. Read/search only. Inspect `get_assessment_context.repositoryView`, `skippedEntries` and `coverageLimited` before inferring absence; a missing file, unavailable view metadata or excluded-source hash cannot prove absence or behavior.
- Every selected rule needs one supported current decision. Use the accepted IDs, pins, citations, facts and decisions already in context. Fetch only the item missing after restart/compaction, named stale by CONTEXT_SNAPSHOT_STALE or identity/revision mismatch, or changed by a new answer. The harness validates pins, IDs and revisions; acceptance is structural provenance, not semantic truth.
- After failure, reconcile previous packets against source and unresolved questions; RESOLVED coverage alone is not resolution of contradictions. Reuse still-current RESOLVED decisions; re-investigate only when support is challenged, material context changes or a decision is invalidated.

