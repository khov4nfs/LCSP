# Completed responses and wallet concurrency

## Behavior

A customer-funded or sponsored invocation with COMPLETED and valid token evidence enters `PRICING_PENDING` when its pinned tariff is missing, unsupported for a reported bucket, or incomplete. Provider execution has finished: the wallet slot is released, while the reconciliation case remains in `INTEGRITY_REVIEW`.

- The server retains the original tariff pins, exposure and secret-free token/provider/tool evidence on the admission-owned case. No new table is added.
- `settled=false`, `calculatedMicrocredits=null`, `debitedMicrocredits=0`, `slotReleased=true`, `settledAt=null`. This is not a free or financially settled call.
- Callback identity is pinned by the existing settlement fingerprint. Identical concurrent/retried callbacks return the same acknowledgement; changed callbacks reject and never debit.
- A different logical operation can obtain the wallet slot. The same completed operation cannot dispatch again, including with the development resampling flag. New live calls still share the existing one-slot limit.
- The worker accepts this explicit server acknowledgement for encrypted answer replay and checkpointing. Recovery may delete capability material after acknowledgement, but the server retains pricing evidence independently of response TTL. Missing acknowledgement or an unknown outcome does not make an answer replayable.
- An Admin cannot confirm no usage for this state because actual token usage is already known.

## Boundaries

This change does not automatically collect deferred charges, change immutable historical prices, waive charges, or supply a fallback price. A later Admin resolution/collection workflow is separate work. Existing held price-error cases are not bulk rewritten; an identical valid completed callback may move an unresolved legacy invocation through the new path.

A fully returned response without valid usage enters `USAGE_PENDING`, releases its physical slot and keeps an `EVIDENCE_PENDING` case. Cost remains unknown and no receipt or debit is fabricated. The worker durably records completion before the settlement callback; after a crash it requires the saved authenticated response before replaying that completion. Identical callbacks are idempotent, changed callbacks reject, and the same logical operation cannot dispatch again. A later manual collection workflow remains separate.

Each wallet permits **3 concurrent physical invocations**. Admission locks the wallet row before counting active states, so a fourth concurrent request is rejected. Unknown outcomes still occupy one of the three slots, rather than blocking every other call in that wallet. This does not change runtime worker capacity or add a new queue.

Timeouts, failed requests without recognized quota refusal, malformed tool identities, wallet-integrity failures keep their existing held-slot behavior. The accepted structured quota-refusal path remains unchanged. Admin metering retains its existing wallet-free receipt behavior.

## Informational output and cost warnings

An output-limit stop and an actual charge above the original estimate are configuration observations, not financial reconciliation reasons. When usage and the pinned tariff are valid, COMPLETED and explicit MAX_TOKENS responses settle normally and release the physical slot. ON debits the actual calculated amount exactly once; SHADOW and OFF retain their existing non-debit behavior. The provider-facing output cap remains enforced and is not automatically increased.

The legacy fields `maximumExposureMicrocredits` / `initialExposureMicrocredits` retain their wire/storage names. The immutable initial value is now the cost estimate shown to Admin, not a hard spending ceiling. The mutable exposure still clears on settlement; reporting must never compare actual cost with that cleared zero. Existing signed-wallet accounting and the balance check before new admission remain unchanged.

AI token usage History shows a configuration-warning indicator. Details show the original estimate versus actual cost, and the configured output limit versus measured output. Warnings derive from existing receipts and admissions; the existing settlement audit event also records them. No table, migration, environment variable or manual decision is added. Missing historical values are not reconstructed from today's configuration.

The worker saves the provider stop reason before settlement so restart sends the same callback fingerprint. Timeout, unknown transport truncation, conflicting callbacks, missing usage and missing pricing retain their own handling. Historical unresolved cases are not bulk recharged or rewritten by this change.

## Deployment

Apply migrations `20261206100000_billing_pricing_pending` and `20261206110000_billing_usage_pending`, then deploy the updated contracts/API and worker together. The migration only adds an enum value and does not modify existing records. No new environment variable is needed. Do not roll back to an API that cannot read the new enum after pending records exist.

## Admin UI implemented on local

The page now uses server-filtered Needs attention / Resolved tabs with 20-row pagination only when needed. Rows show persisted customer and assessment names, model, business issue, physical slot impact, actual receipt debit and localized update time. Unknown names and unsettled amounts remain explicitly unavailable; exposure is not presented as a charge.

Details separate Details and Actions. The execution status explains same-wallet AI waiting without implying account suspension; recorded start and update times are visible, while the financial review state stays in technical details. Token buckets show only explicit saved counts; technical identities, exposure and audit notes are collapsed. No-usage confirmation is hidden for USAGE_PENDING, PRICING_PENDING and IN_FLIGHT; backend validation remains authoritative. Desktop tables become cards on narrow screens, with bounded modal scrolling.

Local demo: run `pnpm --filter @lcsp/api exec tsx scripts/seed-model-reconciliation-demo.ts`. It refuses non-loopback targets and databases other than lcsp_local, refuses unrelated pending migrations, and preserves existing demo decisions on repeat runs. Five Demo-prefixed owner/assessment cases cover timeout, missing usage, missing pinned price, missing cache-write TTL price and confirmed quota refusal. No provider dispatch, real user/wallet changes, synthetic ledger debits or payment calls are made. These fixtures illustrate state handling; they are not evidence that the provider actually failed.

Open `http://localhost:3001/admin/model-reconciliation`. The existing local Admin account can inspect them. API and web stay running.

## Local verification

- RED reproductions confirmed the former one-call limit and held completed-missing-usage response before implementation.
- Three disposable-PostgreSQL suites: 92 passed, one existing skip. These cover the four-request/three-admission race, retained timeout slot, exact callbacks, no redispatch, missing usage without receipt/debit, and completed pricing review.
- Billing/API mapper unit tests: 229 passed across 40 suites; admission and operational-warning contract tests: 14 passed.
- Worker regression suites: 171 passed with one existing skip, including sync/async missing usage, replay after restart, and server-backed encrypted recovery without creating SQLite. The native checkpoint PostgreSQL rehearsal remains skipped when its test database URL is absent.
- Reconciliation UI: 16 scoped tests and five Chromium flows passed. The running local database page was also verified at 1440/390/320px without submitting financial actions.
- API/Web TypeScript, changed-file lint, business documentation checks/tests, import/contract checks and whitespace checks passed. Architecture checking reports zero errors and three existing compliance-rule-set warnings.
- Both additive enum migrations are applied to lcsp_local. Only the isolated missing-usage demo was updated to USAGE_PENDING; production and real wallet balances were not touched. API and web remain running.

Operational-warning verification: 25 scoped usage/reconciliation UI tests and three additional Chromium History/Details flows passed. ON, SHADOW and OFF estimate-overrun cases settle normally; explicit MAX_TOKENS completion releases the slot. No new database migration is needed for warnings.

## Admin settlement with recovered usage

Admin can enter provider-confirmed token counts and a request/response reference, review the server-calculated cost, then explicitly confirm settlement. Preview reads the original pinned tariff and original debit authority; it does not create a receipt, debit a wallet or call the provider. Missing original rates remain unresolved rather than falling back to current prices. Known recorded token buckets cannot be replaced with cheaper values.

The confirmation token binds the reviewed evidence, actor, case version, tariff, debit mode and wallet balance. A stale review requires another preview. Confirmation uses the existing wallet/admission locks and atomic settlement transaction; exact concurrent retries return the same receipt and debit once. Original OFF/SHADOW invocations are not retroactively charged by current ON configuration. Worker callbacks cannot supply Admin authority.

The local demonstration adds a sixth synthetic case, `recon-demo-settlement`, with its own 1,000-credit opening ledger entry. Entering 12,000 input and 1,500 output tokens at 2,010 credits per million tokens settles 27.135 credits and leaves 972.865 credits. No real customer balance or provider request is involved. Screenshots are under `reports/model-reconciliation-settlement/`.
