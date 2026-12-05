# Usage analytics: recorded identity and metric definitions

## Execution classification

Agent role identifies the execution owner. Feature identifies the work performed by a physical model attempt.
The worker binds both before admission and includes the feature in its telemetry callback, including failed attempts.

| Agent role | Default feature | Work |
| --- | --- | --- |
| root | AGENT_MODEL | General orchestration |
| assessment-root | ASSESSMENT | Compliance assessment |
| repository-researcher | SOURCE_READER | Read-only repository investigation |
| rule-set-preparation | RULE_SET_PREPARATION | Rule-set preparation |
| claim-author | RULE_SET_PREPARATION | Extract legal claims from assigned source articles |
| response-transform | RESPONSE_TRANSFORM | Response language/format transformation |

Explicit internal operations, such as SUMMARIZATION, override the default only within their execution scope.
Assessment Root, Repository researcher, Rule-set preparation and Claim author each have governed context summarization; these calls keep their respective role and use the SUMMARIZATION feature. Claim-author summaries must not be attributed to their preparation coordinator.
Custom roles remain AGENT_MODEL. No missing operation is automatically called SYNTHESIS.
The researcher replaces the parent's role middleware rather than inheriting assessment-root attribution.

## Metric definitions

| Metric | Source and meaning |
| --- | --- |
| Calls | Unique persisted physical invocation observations in the filtered interval; retries are separate calls, not separate assessments |
| Tokens | Sum of provider-reported known values; absent values remain unavailable and are never estimated as zero |
| Credits debited | Confirmed financial settlement debits linked to the invocation; telemetry alone does not charge a wallet |
| Error rate | FAILED physical attempts divided by all observed physical attempts; unresolved attempts are separately counted |
| Duration | Monotonic elapsed milliseconds after the STARTED telemetry acknowledgement until the terminal observation is prepared; includes local response handling, excludes admission, initial telemetry acknowledgement and the final telemetry write |
| Average duration | Arithmetic mean of available recorded durations; absent timings are excluded, not zero-filled |

The callback's operationType and durationMs pass through contract validation, the request mapper and the billing usage kernel into telemetry rows in ModelUsageReceipt.
STARTED to terminal updates preserve one observation per invocation. A replay cannot change an existing feature.
Known duration may be unavailable after process recovery without a retained start tick; it is never reconstructed from arbitrary wall-clock timestamps.

## Historical data and UI

Analysis lists all six declared execution roles and seven feature categories, including entries with zero calls in the selected interval. Default model selection is not an execution role; UNKNOWN appears when actually observed.
Inventory zero rows exist only in the display projection: they create no telemetry, charges or donut slices. Observed aggregates, including missing evidence, remain unchanged.
Historical classification can use an exact linked runtime event or a contextual inference. Invocation details expose RECORDED, RUNTIME_EVENT, CONTEXT_INFERRED or UNKNOWN provenance.
Inferred classifications are labeled and counted; this change does not relabel historical records as measured data.
An absent role in a filtered report means there are no attributed calls in that report, not that its configured model is unavailable.

## Verification

- Python classification tests cover the six role defaults, explicit summary precedence, researcher isolation, failed-attempt metadata and measured duration.
- API tests exercise callback schema, mapper, lifecycle updates, conflicting feature replay, and analytics projections.
- The scoped Postgres E2E uses a disposable loopback test database and the real Python serializer/HTTP client, checks persisted feature/timing and matching report aggregates. It does not call a paid provider.
- Web tests preserve the complete zero-call inventory without modifying observed usage or treating missing evidence as zero.

Deploy the API and worker changes together. New worker callbacks contain additional optional telemetry fields; older workers remain compatible but cannot supply missing historical evidence.
