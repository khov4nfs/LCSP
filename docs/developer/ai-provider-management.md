# AI provider management and reconciliation

## Supported providers

TeamSocLo supports model discovery, quota/account checks and paginated request history. `CUSTOM` and the reserved `AWS_BEDROCK` identity do not claim these capabilities. The provider identity selects a management adapter; `ANTHROPIC`/`OPENAI`/`GOOGLE_GENAI` still select the inference protocol independently.

No additional database table, migration, broker or worker process is introduced. Existing `AiConfiguration` stores independent monitoring rows under `AI_PROVIDER_MONITORING:<connectionId>`. `SYSTEM_AI` remains the versioned model/key authority. Existing `OutboxMessage` stores quota emails; selected request evidence is stored in `AuditEvent`, without prompts, model responses or plaintext credentials.

## Configure in Admin

1. Open **AI configuration → Connections**. Select management provider **TeamSocLo**, the required API protocol and `https://gpt.teamsoclo.site/`. Enter the API key in its secret field.
2. Create a model referencing that connection. **Load models** works with the draft, before the first complete configuration save. Choose the exact returned model ID; dot and hyphen aliases remain distinct. Discovery does not invent context/output limits or prices.
3. Select a default model in **Assignments**, then **Save configuration**. Changing vendor identity or endpoint requires explicitly entering the key again.
4. Open the **Provider monitoring** tab. A single supported saved connection is selected automatically. **Check account** reads the provider account without generating model output, changing a wallet or sending a quota email. Provider quota is not an LCSP balance or a price.
5. Polling and email alerts now default to enabled, with threshold **80%** and recipient **minhpnq1807@gmail.com**. **Save monitoring** applies any later edits. This save is independent of model/key configuration.
6. Inspect the last check, quota snapshot and email delivery receipt. `Queued` means the outbox accepted the alert; `Sent` means SMTP acknowledged it. `Retrying` and final failure are distinct. A failed quota check retains the last successful snapshot and shows its stale status.

Monitoring defaults to enabled for supported connections with the Admin-approved email and threshold. Untouched legacy disabled defaults are upgraded; explicitly saved policies remain unchanged. No new environment variables are required. Existing SMTP configuration must work for email delivery; the API continues using its existing AI configuration encryption key. Upgrade all API replicas before enabling the new email event, so an old outbox publisher cannot consume a local-only event as a RabbitMQ message.

**Send alert now** fetches current quota from the saved provider connection and sends a real quota email to the approved Admin mailbox using the same subject and renderer as automatic warnings. Manual delivery can run below 80% for demonstration and is identified as requested by the administrator; it does not claim that the threshold was crossed. Missing quota/provider errors prevent sending. It does not mutate quota, re-arm the scheduled alert or debit a wallet. Success requires SMTP acknowledgement. The existing `/monitoring/test-email` route is retained for compatibility, but no simulated counts or `[TEST]` mail are used.

## Scheduling and alerts

The NestJS API owns one lifecycle timer at 60-second intervals, following the existing application scheduling pattern. It is not another worker process and does not require `@nestjs/schedule`. The per-process latch avoids overlapping ticks; PostgreSQL leases coordinate separate API instances. HTTP and SMTP run outside database transactions.

A successful snapshot is accepted only for the claimed lease and captured configuration version. Changing credentials/settings or deleting/disabling a connection fences obsolete results and queued alerts. Provider failures retain prior successful data and use bounded backoff; missing quota, a zero total or an unlimited account never becomes a fabricated exhausted balance.

The first valid sample at or above the configured threshold enqueues one alert. Continued high usage does not enqueue every minute or after a process restart. A valid sample below the threshold re-arms the next crossing; a changed key or alert policy starts a new policy cycle. An unchanged save does not re-arm it.

Snapshot state and alert enqueue commit together. Senders claim short outbox leases, send through the existing `MailService`, and acknowledge separately. Failed SMTP attempts retry with backoff and enter DLQ after five failures. A process crash after SMTP acceptance but before acknowledgement can cause a duplicate email; the design provides durable at-least-once delivery rather than an exactly-once SMTP promise.

Email contains connection name, observed quota percentage/counts, expiry and check time. A configuration link is derived only from the configured application origin. API keys, fingerprints and customer content are excluded.

## Request history and recovered usage

**Model reconciliation → case → View provider requests** reads one page of the selected API key's history. The page is not a list of calls attributed to that assessment. Pagination does not synchronize all history, update model prices or send quota emails.

Selecting **Review this request** re-fetches its exact ID. Missing, duplicate, failed or incomplete input/output evidence cannot be applied. The server archives the minimal selected projection with case/invocation identity and server-only credential generation, then returns its evidence ID.

A provider history `request_id` is not assumed to equal a model message/response ID. The current runtime's `_response_identity` stores response/message identity and does not establish the management API's request-ID/credential provenance. Existing cases therefore show **Manual attribution required**. Admin must check the request and original key before applying it. The exact-match classifier only reports `VERIFIED` when an invocation already has explicit matching request ID, connection ID and credential generation; no time/model/token heuristic creates that provenance.

**Fill usage for preview** copies only explicit safe integer counts, preserves absent cache/reasoning fields and does not replace an existing response/message ID. A conflicting recorded pricing-pending bucket rejects the prefill. The evidence ID is included in the review rationale. Unknown response identity remains for explicit Admin investigation rather than being replaced with a guessed request ID.

The existing **Review cost → Confirm settlement** remains the only financial path. It uses the original pinned tariff/debit authority, existing version/replay guards and atomic receipt/ledger behavior. Provider quota units and `per_token` are never treated as fees. Missing logs never prove zero usage, and selecting evidence never automatically releases a slot, settles or refunds a case.

## Verification

- Scoped API/Jest tests cover adapters, fixed endpoints, secret redaction, management routes, policy validation, threshold crossings, timer overlap, credential fencing, SMTP outcomes and history attribution.
- `apps/api/test/ai-provider-monitoring.pg.test.ts` uses only its fixed disposable database at port 5441. It verifies concurrent leases, expiration, rotation fencing, atomic outbox enqueue, rollback, delivery retry/DLQ and audit evidence without ledger/receipt writes. Run the disposable-database guard before schema setup; never point this test at `lcsp_local` or prod.
- Web tests cover public-view identity preservation and safe settlement prefill. Browser tests in `tests/e2e/admin/admin-ai-provider-management.spec.ts` exercise both flows at desktop and mobile widths with provider/mail/financial fixtures, not live billable calls.
- Existing worker configuration and Admin settlement regressions remain part of the final verification.

To stop monitoring, disable each policy in Admin. Before rolling back to a release without the local quota-email consumer, allow pending events to be delivered or cancelled by the current release. No customer balance or model route needs to be reset.

### Email template assets in development

Nest `watchAssets` keeps HTML templates and inline PNG logos synchronized with the running build. Without it, adding a template during `start:dev` can cause ENOENT before SMTP. An already-running watcher must be restarted once after changing its configuration; copying the missing asset into its build restores the current process without interruption.
