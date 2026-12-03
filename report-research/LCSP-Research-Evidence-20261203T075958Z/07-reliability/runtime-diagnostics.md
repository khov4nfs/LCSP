# Runtime diagnostics

The assessment's stored execution state is `RUNNING`, and the locally stored audit request is `RUNNING`. The read snapshot reports an active lease of `False`. The most recent scoped physical slot was recorded as released at `2026-12-03T06:18:34.527Z`. Its admission and outbox receipts are exported separately. Coverage is `{'NO_DECISION': 4, 'NOT_APPLICABLE': 2}`.

These records establish a divergence between the domain's running label and the absence of an observed active lease after physical slot release. They do not identify the failure that preceded release, the current broker message state, or a worker process exit. Checkpoint IDs and parent IDs are included, but serialized checkpoint payload is withheld. No accepted terminal outcome has been inferred and no retry was requested.

Unavailable evidence includes queue depth per request, current worker process assignment, heartbeat/lease renewal history, and a durable final completion receipt for this incomplete audit. No service was restarted.
