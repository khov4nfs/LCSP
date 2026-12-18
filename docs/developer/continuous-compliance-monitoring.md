# Continuous compliance monitoring

A compliance monitor belongs to the owner of a pinned baseline assessment. It tracks explicitly configured branches and, when enabled, published legal changes. Monitoring can propose a new assessment. A successful monitored assessment advances the monitor and its repository pins together. Earlier assessments and decisions remain in history.

## Schedule and webhook setup

| Setting | Default | Behaviour |
| --- | --- | --- |
| `COMPLIANCE_MONITORING_ENABLED` | `false` | Enables background polling, legal checks and GitHub hints. |
| `COMPLIANCE_MONITORING_POLL_INTERVAL_MS` | `900000` | Branch observation interval. |
| `COMPLIANCE_MONITORING_SETTLE_MS` | `600000` | Quiet period before planning a burst of commits. |
| `COMPLIANCE_MONITORING_BATCH_SIZE` | `20` | Batch size for due observations and planning. |
| `COMPLIANCE_MONITORING_LEGAL_SWEEP_INTERVAL_MS` | `3600000` | Regular check for published Rule Set changes and applicable date changes. |
| `COMPLIANCE_MONITORING_WEBHOOK_RATE_LIMIT` | `60` | Requests per minute for each monitor and source IP on one API instance. |
| `COMPLIANCE_MONITORING_FAILURE_THRESHOLD` | `5` | Consecutive failures that pause automation. |

The owner calls `POST /compliance-monitors/:monitorId/webhook-secret` to generate or rotate a signing secret. Store the returned value in GitHub's webhook configuration and use `POST /integrations/github/webhooks/:monitorId` with JSON content. LCSP verifies the raw bytes with GitHub's SHA-256 signature and keeps delivery receipts for deduplication. The route accepts up to 1 MB of uncompressed JSON. A valid hint makes matching repositories due for polling. The provider poll resolves the commits that can enter a plan. Polling also covers missed webhook deliveries.

Activation and reactivation messages move legal checks forward. The sweep verifies the active Rule Set and the baseline's stored audit manifests. Legal discovery candidates stay in the admin review workflow.

## Freshness and execution

`CURRENT` means monitoring observed no material change within the subscribed scope. Read the assessment for its compliance decision. `CODE_OUTDATED` or `LAW_OUTDATED` indicates observed divergence. `REVIEW_REQUIRED` indicates a plan or branch condition that needs human attention. `MONITORING_UNAVAILABLE` carries specific reasons such as lost access or a missing historical audit manifest.

- `NOTIFY_ONLY` records the plan summary and queues an email when enabled in the owner's notification preferences. Configured SMTP is required for delivery.
- `REQUIRE_APPROVAL` waits for the owner to approve a plan. The preview is rechecked before starting the reassessment.
- `AUTO_REASSESS` requires explicit consent, a known cost estimate, available wallet balance, a monthly cap and available concurrency. Plans with unresolved rules wait for approval. Exceeding the cap pauses the monitor.

## Resuming a paused monitor

1. Read the monitor's pause and freshness reasons.
2. For lost access, restore the repository connection. For a deleted branch, restore it or subscribe to the intended branch.
3. For a billing pause, verify the spend and policy cap. For an open circuit, investigate the repeated provider or reassessment failure before resuming.
4. Resume as the monitor owner. The next observation rechecks provider state. For an unverifiable legal baseline, complete a new assessment that records current legal dependency manifests.
