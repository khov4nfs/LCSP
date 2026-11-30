# Lessons Learned — Working Index

This is the concise pre-task lookup. The [incident archive](./lessons-learned.archive.md) preserves original symptoms, causes, test conditions, and dates. Read the relevant archived entry before changing a critical boundary. Add new incidents using the three-field schema below; periodically merge recurring rules into this index without discarding the archive.

## New incident schema

```markdown
### [YYYY-MM-DD] [STACK/INVARIANT] Short title
- **Context / Symptom**: Observable failure.
- **Root Cause**: Incorrect assumption or code path.
- **Resolution & Invariant**: Durable rule and regression evidence.
```

### [2026-11-29] [ASSESSMENT/DISCOVERY-BATCH-TESTS] Test fixtures must return the batch contract
- **Context / Symptom**: Discovery interaction tests stalled after the latest and start endpoints changed to one run per pinned repository.
- **Root Cause**: The browser mocks still returned a single run, so client schema parsing rejected both responses and the test waited for UI that could never render.
- **Resolution & Invariant**: Keep latest responses with `run` and `runs`, and start responses with `batchId`, `run`, and `runs`; verify a failed-run retry and a repository picker in scoped web tests.

### [2026-11-29] [MIGRATION/ADDITIVE-PROOF] Compare historical canonical fields across additive migrations
- **Context / Symptom**: The Assessment Root vertical migration proof reported changed canonical data after the repository-set migration.
- **Root Cause**: Its JSON snapshot compared every AssessmentCase column, including newly backfilled repository-set proof fields that did not exist in the pre-deploy schema.
- **Resolution & Invariant**: Exclude only the named additive fields from both sides of the historical-data comparison; retain migration-specific guards for the new repository set and continue comparing all older case fields.

## Process, architecture, and tooling

- Before creating a command/query, compare a neighboring module such as Auth: use a use-case folder, typed command, handler, registration index, and CQRS dispatch. Put shared validation outside service-to-handler callbacks. Keep a tested facade only if callers need it. [API/COMMAND-ARCHITECTURE-PARITY]
- Preserve existing AGENTS.md rules, five-section business documentation, explanatory comments, and local verification. Never commit, push, or open a PR without explicit instruction; PRs require assignee and labels. [PROCESS]
- Nest HTTP lifecycle code belongs in `platform/http`; move consumers instead of leaving re-export facades. Use `.js` NodeNext specifiers, typed injected config, safe parsing, and explicit enum mappings. [BACKEND/NESTJS]
- Verify Knip candidates have no consumers before removal. Use test globs, exclude `.venv` from Bandit, allow deliberately skipped CI jobs, and scope path filters to relevant changes. [DEVOPS/CI]
- Next server helpers require `server-only`; contract source imports must resolve for Next. Verify changed browser flows in Chromium. [FRONTEND, CONTRACTS]

## Authorization, persistence, and audit

- Scope resource lookups and row locks to the authenticated owner/resource before locking. Admin paths need explicit authority. A UUID is not authorization. [BACKEND/BOLA]
- CAS revisions must increase even with frozen clocks. Advance in-memory aggregate state only after commit. External cleanup needs a durable owner-bound lease outside long DB transactions. [BACKEND/CONCURRENCY]
- Replay only the exact Prisma unique constraint, including adapter metadata; reload the owner-scoped winner after rollback. Wrong constraints rethrow. [BACKEND/IDEMPOTENCY]
- Ordinary-read ALLOW requires primary audit or durable local fallback; both failing rejects ALLOW. DENY stays DENY. Persist sensitive download audit before bytes; keep event, audit and outbox records separate but atomic. [BACKEND/AUDIT]
- Separate customer assessment SSE from Admin operations SSE by RBAC route, projection, and client hook. [SECURITY/STREAMING]

## Legal sources, Rule Sets, and artifacts

- Immutable artifact publication: commit complete BUILDING authority, write/verify storage outside the DB transaction, then lock/revalidate all pins and hashes before ACTIVE. Resume same-digest retries; do not delete shared chunks. Normalize semantic pins and rebind foreign provenance to owner/parent on replay. [BACKEND/ARTIFACTS]
- Cancellation commits/audits `CANCEL_REQUESTED` before native stop; poll outside the transaction and close only on recognized terminal status. Submit/import/catalog paths share unresolved states and authenticated Admin actor. Catalog deletion takes the same lock as submission. Test races on PostgreSQL. [COMPLIANCE-RULE-SET]
- Rejection evidence needs unique immutable event identity and exact physical invocation plus receipt membership before `DOMAIN_REJECTED`. Preserve authorized owner-lifecycle deletion. Worker event/tool-call IDs alone are insufficient. [ASSESSMENT/RULE-REJECTION-JOURNAL]
- Diagnostics check Prisma's effective adapter target without revealing credentials. Canonicalize search before deduplication and bounding. [DIAGNOSTIC-DB, SEARCH]

## Billing and worker execution

- Admission exposure must cover every priced input/cache/reasoning/output bucket under provider bounds. Server route and configured ceilings outrank worker hints; enforce admitted output cap at dispatch. Missing customer tariff returns canonical 422. Keep pricing units and markup version aligned. [BILLING/PRICING, WORKER/ADMISSION]
- Settlement is atomic and idempotent across admission, receipt, wallet/ledger and review. Preserve signed balances, cache-write buckets and explicit zeros. Incomplete pinned rates go to durable review without debit/slot release. Recheck version/state and time after locks; expiry replay cannot overwrite in-flight consume. [BILLING/SETTLEMENT]
- Bind lease, deadline and physical invocation from Root through worker, local journal, consume and receipt. Provider usage is not output acceptance: begin at `NOT_EVALUATED`; require authenticated causation for verdict. Guard reconciliation mutations and distinguish platform funding. [BILLING/LEASE, OUTPUT-EVALUATION]
- Store encrypted response recovery before terminal settlement; use checkpoint-stable task IDs and dispatch only `ADMITTED` replays. Keep local ceilings and server slot release in sync. Delete recovery only after matching invocation and successful graph pending writes, including `deque`. [WORKER/RECOVERY]
- Payment pauses retain native checkpoints and wallet reason. Continue and admission each recheck solvency; cleanup failures must not replay paid calls. [ASSESSMENT/PAYMENT-REQUIRED]
- Reuse one inbound correlation ID through Root and retries. Offline physical-call tests need server-issued admission; production remains fail-closed. [PYTHON/TRACEABILITY]

## Other focused lessons

- Audit export bearer links require a configured high-entropy signing key at startup; count and measure payload bytes in PostgreSQL before transferring JSON, then read bounded keyset pages. Allocate versions under a database lock, commit export plus audit together, and verify canonical JSON digests before bytes. Signed downloads must durably audit before release. [AUDIT/EXPORT-INTEGRITY]

- Parse untrusted DOCX XML with `defusedxml` and test entity rejection. [SECURITY/PYTHON]
- Rootless archive fixtures use repository-relative paths; strip only a verified wrapper. [PYTHON/ARCHIVES]
- Discovery questions describe intended AI use; reuse accepted answers and pinned code after rule selection. [STACK: deepagents]
- Nested mobile dialogs preserve intrinsic card height and return focus to a mounted target; verify keyboard flows. [STACK: apps/web]

### [2026-11-28] [LEGAL-SOURCE/DELETION-CANCEL-PENDING] Native Cancellation Remains Unresolved
- **Context / Symptom**: Legal Source deletion impact reported an eligible source while an owned Rule Set Preparation run had `CANCEL_REQUESTED`; deleting then could remove source data before native worker termination was confirmed.
- **Root Cause**: The deletion service maintained its own four-state nonterminal list and omitted `CANCEL_REQUESTED`, while other preparation guards used the canonical unresolved-state contract.
- **Resolution & Invariant**: Derive deletion impact and transaction-time delete blocking from `RULE_SET_PREPARATION_UNRESOLVED_STATES`. A cancellation request is not terminal; keep source-owned data until a confirmed terminal native outcome. Preserve a PostgreSQL integration reproducer for this state.

### [2026-11-28] [LEGAL-SOURCE/ACTIVATION-INGEST-STALE-READ] Version Locks Require a Post-Lock Authority Read
- **Context / Symptom**: A Legal Source draft could activate after its validated document disappeared, and an ingestion worker could claim an older attempt after a retry incremented the persisted attempt while it waited for a lock.
- **Root Cause**: Both decisions used document/index rows loaded before acquiring the version lock. The lifecycle CAS checked only the version status, not the current corpus or attempt.
- **Resolution & Invariant**: Reload corpus, retrieval index, and ingestion attempt after the version lock and before mutation. An activation transaction at `Serializable` can still read a stale snapshot because its advisory-lock query comes before the row lock; use `ReadCommitted` under the existing lifecycle advisory lock plus version row lock so the post-lock query sees a newly committed document change. Preserve the initial invalid-input API response separately from a stale locked-state conflict. PostgreSQL interleaving tests must assert both the 409 race path and normal activation success.

### [2026-11-28] [LEGAL-SOURCE/SNAPSHOT-AUDIT-UNIQUE-RACE] Snapshot Registration Shares Audit Commit and Exact Race Recovery
- **Context / Symptom**: A failed audit left an immutable official-source snapshot committed; simultaneous identical registrations could surface Prisma P2002 instead of returning the existing snapshot.
- **Root Cause**: Snapshot creation and audit used separate writes, and replay only checked before insertion. Prisma 7's PostgreSQL adapter puts the violated index in `meta.driverAdapterError.cause.constraint.index`, not always `meta.target`.
- **Resolution & Invariant**: Create snapshot and audit in one transaction. After rollback on the exact `LegalSourceSnapshot_snapshotRef_key` unique race, reload the committed winner and compare every immutable field; mismatched payload returns 409, unrelated constraints propagate. Keep both rollback and concurrent PostgreSQL tests.

### [2026-11-28] [LEGAL-SOURCE/CATALOG-AUDIT-ATOMICITY] Catalog Mutations And Audit Must Share A Transaction
- **Context / Symptom**: A creation audit failure left a LegalSource committed, while metadata updates had no audit; a broad P2002 handler could misclassify an AuditEvent conflict as a slug collision.
- **Root Cause**: Creation wrote the source and audit through separate Prisma clients, update omitted audit, and the retry classifier checked only the P2002 code.
- **Resolution & Invariant**: Create or update a source and write the actor/correlation-attributed AuditEvent in one transaction. Retry only an exact LegalSource.slug unique violation, including the Prisma adapter's index metadata; all other failures roll back and propagate. Preserve both scoped RED/GREEN tests and a dedicated PostgreSQL transaction test.

### [2026-11-28] [LEGAL-SOURCE/REPLAY-AND-WORKER-INPUT] Type Annotations Do Not Protect Runtime Replay Or Provenance
- **Context / Symptom**: A reused activation or index key accepted changed evidence; official-source worker payloads accepted malformed URLs or missing boolean identity; malformed URL escapes emitted raw URIError.
- **Root Cause**: Replay compared only a subset of immutable fields, worker request TypeScript types vanished at runtime, and filename decoding lacked a typed rejection path.
- **Resolution & Invariant**: Compare every persisted business-authority field on replay; validate required provenance URL and boolean at the service boundary before persistence; translate malformed URL decoding into the established import rejection. Preserve exact replay success plus mismatched replay and malformed input regression tests.

### [2026-11-28] [AUDIT/EXPORT-INTEGRITY] Export Proof Must Be Bounded And Atomic
- **Context / Symptom**: A valid Admin export could read an unbounded year of events, commit READY before its audit event, and issue signed download links with a public fallback key; the download path did not check the persisted digest or record its own audit.
- **Root Cause**: Export construction, version allocation, audit persistence, and signed download were implemented as separate happy-path operations without a shared durability or integrity boundary.
- **Resolution & Invariant**: Reject missing signing keys at startup; count and measure bytes in PostgreSQL before fetching JSON, read keyset pages under a frozen time boundary, and cap output bytes; allocate version under a PostgreSQL advisory lock and commit export plus audit together; verify a canonical digest and record download audit before bytes. Preserve RED/GREEN tests and run the gated PostgreSQL race/rollback test in CI.

### [2026-11-28] [ADMIN/OVERVIEW-ACTIVITY-AUTHORITY] Dashboard Metrics Need Bounded Durable Facts
- **Context / Symptom**: Admin overview loaded every Assessment in a 90-day period, counted a later `updatedAt` as a new completion, and the web chart replaced real zero counts with fixture numbers.
- **Root Cause**: The handler projected records into Node.js and derived completion from mutable Assessment state; the consumer used truthy fallbacks for valid zeros.
- **Resolution & Invariant**: Aggregate fixed activity buckets in PostgreSQL from Assessment creation and durable COMPLETE lifecycle events; return zero as zero without sample bars. Session creation is labelled as last sign in, not last activity. Preserve RED/GREEN unit and PostgreSQL regressions.

### [2026-11-28] [GITHUB-INTEGRATION/POST-PROVIDER-AUTHORITY] External I/O Does Not Preserve Commit Authority
- **Context / Symptom**: A repository connection or immutable snapshot could be published after the assessment changed state, the credential was rotated, or audit persistence failed; two cache instances could also delete each other's files.
- **Root Cause**: Provider calls separated the first authorization read from the write transaction, audit ran after commit, and cache cleanup owned a shared root instead of the failed attempt's files.
- **Resolution & Invariant**: Revalidate and lock owner, lifecycle, credential and connection rows inside the write transaction after provider I/O; commit required audit with the domain write and outbox. Give each cache instance its own directory and delete only its temporary capture on failure. PostgreSQL tests must prove rollback and lock ordering, including a writer that commits while the contender waits; worker/API crash rehearsals remain separate from unit tests.

### [2026-11-28] [GITHUB-INTEGRATION/HYDRATION-DELIVERY-ACK] HTTP Bytes Do Not Prove Ticket Finalization
- **Context / Symptom**: An archive response could finish while the server's subsequent ticket update failed, leaving a worker with usable bytes and a `RUNNING` hydration ticket.
- **Root Cause**: HTTP response completion and PostgreSQL finalization cannot share one atomic commit; retrying only inside the server cannot cover a later process failure.
- **Resolution & Invariant**: Include the exact trusted ticket ID in the archive response and require the worker to validate the archive then perform an idempotent, worker-authenticated completion ACK before returning bytes to hydration. A failed ACK never becomes a successful worker download. On a later archive GET, only verified terminal-Root reconciliation may change an abandoned `RUNNING` ticket to retryable `FAILED`; an active Root keeps it blocked. Test API command dispatch, worker fail-closed behavior, and the PostgreSQL runtime-row race.

### [2026-11-29] [WORKER/FULL-SOURCE-E2E-DOTENV-SCRUB] Test Fixture Cleared Recovery Key Before Admission
- **Context / Symptom**: The live Full-Source boundary E2E failed with `CAPABILITY_RECOVERY_STORE_UNAVAILABLE` before provider dispatch, while direct recovery-store initialization and the Selected-Rule path passed.
- **Root Cause**: Importing Python test helpers loaded `conftest.py`, which clears environment keys found in the repository `.env`. The subprocess had received `WORKER_ENVELOPE_ENCRYPTION_KEY`, but it was removed before `UsageMeteringMiddleware` initialized its recovery store.
- **Resolution & Invariant**: Set the test-only recovery key and unique SQLite path after helper imports and before admission; remove the fixture store after subprocess exit. Keep the production fail-closed behavior. For cross-language subprocess tests, verify environment state after imported test fixtures have run, not only at process creation.

### [2026-11-29] [WORKER/PYTEST-GLOBAL-MIDDLEWARE-STORE] Shared Middleware Reused Earlier Test's SQLite
- **Context / Symptom**: Governed runner and selected-rule tests passed alone but failed in a suite with duplicate admission evidence or exhausted local budget; 19 additional tests lacked a recovery key depending on fixture order.
- **Root Cause**: Pytest autouse environment isolation could run after the test key fixture, and the process-global `MODEL_GOVERNANCE_MIDDLEWARE` retained a cached `_recovery_store` across cases even when each case received a new SQLite path.
- **Resolution & Invariant**: Make the test key fixture depend on environment isolation, and clear the middleware's cached store handle at each governed fixture setup. Preserve production singleton behavior; test fixtures must not share capability rows or physical IDs. The four adjacent Python suites then passed 47/47 together.

### [2026-11-29] [BILLING/SHADOW-E2E-RECONCILIATION-POSTURE] Local ON Setting Changed a Default-OFF Assertion
- **Context / Symptom**: Phase C settlement E2E passed 16/17 under the developer's intentional `PROVIDER_RECONCILIATION_AUTOMATED_RELEASE=ON`; the default-closed assertion received the later window-validation error instead of the closed-gate error.
- **Root Cause**: The suite set `MODEL_USAGE_DEBIT=SHADOW` but inherited the local reconciliation release setting, then assumed the release gate was OFF until one test explicitly enabled it.
- **Resolution & Invariant**: Pin the suite's initial reconciliation gate to OFF and restore the caller's environment afterward; the one ON test restores OFF in its own finally block. Keep production and `.env` unchanged. A test of a default-closed safety boundary must declare its own starting posture.

### [2026-11-29] [WORKER/STARTUP-KEY-TEST-DOTENV] Missing-Key Test Reloaded the Local Key
- **Context / Symptom**: A worker startup fail-closed test failed when run in the developer workspace even after deleting `WORKER_ENVELOPE_ENCRYPTION_KEY` with `monkeypatch`.
- **Root Cause**: `run_consumer()` calls `load_runtime_env()` first, and that helper repopulated the key from the user-owned `.env`, so the test no longer exercised the missing-key state.
- **Resolution & Invariant**: Stub dotenv loading only in the missing/corrupt-key test and set its environment explicitly. Keep the production startup guard and local `.env` intact; safety tests must control every configuration source that can refill a supposedly absent secret.

### [2026-11-29] [BILLING/LATE-WEAK-CALLBACK-INTEGRITY-REGRESSION] Weak Callback Downgraded Review Case
- **Context / Symptom**: A `COMPLETED` callback with missing pinned tariff correctly created `INTEGRITY_REVIEW`, but a later `FAILED` or `OUTCOME_UNKNOWN` callback for the same physical invocation changed the case to `OPEN`.
- **Root Cause**: The weak-callback upsert used `state: OPEN` in both create and update paths, treating a later callback with less evidence as authority to clear an existing financial anomaly.
- **Resolution & Invariant**: Create a new uncertain case as `OPEN`, but never overwrite an existing case state or conflicting evidence from weaker callback data. Keep exposure and slot held until an audited resolution; test callback sequences, not only each callback in isolation.

### [2026-11-29] [WORKER/SETTLEMENT-TIMEOUT-CHECKPOINT] Do Not Turn Post-Provider Timeout into Redispatch
- **Context / Symptom**: An adversarial review proposed throwing immediately when the settlement HTTP response is lost, because the model wrapper currently returns the provider answer.
- **Root Cause**: That proposal conflated settlement uncertainty with permission to use the answer. ADR-028 retains the unresolved slot and blocks the next paid admission, while the already received answer must enter the graph checkpoint to avoid replaying the physical provider call.
- **Resolution & Invariant**: Keep the encrypted answer, usage evidence and capability envelope pending on settlement timeout; do not invent a terminal receipt or clear the slot. Test sync and async paths, and require an end-to-end checkpoint/restart proof before changing this policy. A new model call remains subject to server admission; the worker must not treat a timeout as no usage.

### [2026-11-29] [WORKER/NATIVE-MESSAGE-ID-CHECKPOINT-CLEANUP] Generated Message ID Prevented Response Cleanup
- **Context / Symptom**: A paid answer survived a real worker process restart and LangGraph Continue on PostgreSQL, but its encrypted local recovery row remained after the native model pending write succeeded.
- **Root Cause**: The provider-style answer had no `message.id`; LangGraph assigned one during checkpoint persistence. The cleanup hook required byte-for-byte equality of serialized messages, so it treated the generated ID as a different answer and silently deferred cleanup until TTL.
- **Resolution & Invariant**: Ignore only a native-generated ID when the encrypted original had no ID. Preserve exact run/task, server invocation marker, content, tool calls, usage and any original provider ID. Keep a process-restart/PostgreSQL reproducer and a negative test for changed provider IDs. A SQLite backup taken before cleanup still retains encrypted ciphertext; deployment backup retention is a separate operational requirement.

### [2026-11-29] [WORKER/PHYSICAL-MARKER-FIELD-CHECKPOINT-CLEANUP] Checkpoint Read the Wrong Marker Field
- **Context / Symptom**: Independent Prompt 8 review found a response that had been checkpointed but whose encrypted recovery row remained until TTL.
- **Root Cause**: The production metering middleware stamped the server invocation ID in `AIMessage.response_metadata`, while the checkpoint cleanup hook read `AIMessage.additional_kwargs`. Earlier tests hand-built the marker in the wrong field and therefore missed the production path.
- **Resolution & Invariant**: Read the marker from `response_metadata`, the single production source; keep all run/task/invocation/message comparisons. A focused test must call `_stamp_physical_invocation_id()` before checkpointing and fail when cleanup reads another field. Native PostgreSQL Continue and wrong-binding tests must remain GREEN.

### [2026-11-29] [BILLING/RECOVERY-CAPABILITY-PREMATURE-DELETE] Unresolved Capability Could Be Deleted
- **Context / Symptom**: After moving worker recovery ciphertext to the NestJS API, a worker callback could delete the only capability artifact while its admission was still `IN_FLIGHT`.
- **Root Cause**: The recovery `DELETE` branch trusted the worker request and did not check the server-owned admission state. A crash afterward would leave the concurrency slot unresolved without recovery material.
- **Resolution & Invariant**: Permit capability deletion only after a terminal admission state, checked by NestJS against PostgreSQL. Keep a RED/GREEN E2E assertion that `IN_FLIGHT` deletion returns 409. Never use a worker callback alone as proof that recovery data may be discarded.

### [2026-11-29] [BILLING/PREPARATION-SYSTEM-ACTOR-MISMATCH] Admission and Telemetry Disagreed on System Identity
- **Context / Symptom**: Moving attempt telemetry to the NestJS API made a real selected-rule preparation run fail with HTTP 403 even though admission had accepted its system sponsorship.
- **Root Cause**: Admission compared `requestedBy` to the raw string `SYSTEM`, while usage ownership used the canonical `RULE_SET_PREPARATION_SYSTEM_ACTOR`. A preparation run could pass one boundary and fail the next.
- **Resolution & Invariant**: Both paths now use the same contract constant; E2E fixtures use the canonical actor and verify live Python worker admission plus telemetry through NestJS. New cross-service actor checks must compare canonical contract values, not local strings.

### [2026-11-29] [BILLING/ATTEMPT-TELEMETRY-ADMISSION-BINDING] Worker Key Did Not Prove Invocation Ownership
- **Context / Symptom**: An authenticated worker callback could submit `attemptStatus` for an arbitrary `invocationId` while `/internal/billing/usage` checked only that its Assessment or Preparation run existed.
- **Root Cause**: The ownership lookup attributed the callback by workflow ID without comparing the physical invocation, run, role and provider/model to `BillableInvocationAdmission`.
- **Resolution & Invariant**: For callbacks with `attemptStatus`, resolve the server-issued admission and require exact pinned context before writing usage. Accept legitimate late usage against the original admission rather than the runtime's current lease. Keep legacy usage callbacks without attempt status on their existing compatibility path. Unit tests cover a borrowed run, missing admission and late callback; PostgreSQL E2E remains required before marking M1 complete.

### [2026-11-29] [BILLING/RUN-SAFETY-CACHE-TOKEN-EXPOSURE] Cached Input Evaded the Run Token Ceiling
- **Context / Symptom**: The new PostgreSQL run-budget service initially treated `inputTokens` as the full input count even when a provider reported separate cached input and cache-write buckets. A response with 80 uncached and 30 cached tokens appeared below a 100-token bound.
- **Root Cause**: `inputTokens` is a disjoint uncached bucket in current usage telemetry; the run safety ceiling applies to all input tokens. The server-side migration copied the old token-only shortcut without summing the cache buckets.
- **Resolution & Invariant**: Use `inputTokensIncludingCache` when supplied, otherwise sum uncached, cached-read and cache-write tokens before comparing with the reserved input bound. Contradictory inclusive totals and over-bound usage remain `OUTCOME_UNKNOWN`, retain exposure and stop the run. Keep a PostgreSQL E2E reproducer that fails when cache tokens are omitted from the ceiling.

### [2026-11-29] [BILLING/RUN-SAFETY-JSONB-REPLAY] Key Order Broke Idempotent Usage Replay
- **Context / Symptom**: A lost settlement response retried with identical token values could receive HTTP 409 after PostgreSQL loaded JSONB with a different object key order.
- **Root Cause**: The initial run-budget settlement compared `JSON.stringify` text of the stored JSONB object with the incoming worker object, treating insertion order as evidence identity.
- **Resolution & Invariant**: Compare canonical sorted-content fingerprints for replay while preserving conflict on changed values. The PostgreSQL E2E test deliberately reverses keys relative to the persisted representation and requires HTTP 200.

### [2026-11-29] [BILLING/RUN-SAFETY-LEGACY-RESET] Existing SQLite Run Could Restart With Zero Server Count
- **Context / Symptom**: A preparation run with prior billable invocations but no PostgreSQL run-budget row could be initialized after migration with fresh zero counters, allowing extra physical calls.
- **Root Cause**: The first server INIT only checked that the preparation run existed; it did not distinguish a genuinely new run from a pre-M2 run whose counters lived in SQLite.
- **Resolution & Invariant**: Refuse first INIT if the run already has any billable invocation and no server budget. Drain old workers during cutover and reconcile or migrate legacy runs in M3; never silently reset a safety ceiling.
### [2026-11-29] [WORKER/M3-LEGACY-BACKEND-STARTUP] Legacy SQLite Switch Could Reopen Container-Local Journal
- **Context / Symptom**: During M3 inventory, the broker consumer could still start with explicit SQLite backend switches even though the default recovery and telemetry paths had moved to NestJS.
- **Root Cause**: The startup path relied on default API selection in lower-level helpers and still called the SQLite telemetry drainer; no top-level guard rejected legacy backend configuration before broker startup.
- **Resolution & Invariant**: Reject both legacy backend switches before constructing the worker client or broker, and do not launch the local telemetry drainer. Isolated legacy adapter tests remain available until migration, but production worker startup must not select a container-local paid-state journal.

### [2026-11-29] [WORKER/M3-CAUSATION-SOURCE] Legacy Backend Switch Could Grant Verdict from Local Index
- **Context / Symptom**: Rule-authoring rejection attribution still selected a SQLite tool-call causation index when `WORKER_RECOVERY_BACKEND=SQLITE` was present.
- **Root Cause**: The production helper accepted a worker database path and branched on an environment switch, even after the authoritative recovery index had moved to NestJS.
- **Resolution & Invariant**: Resolve physical invocation causation only through the authenticated recovery API; a missing or ambiguous match leaves the rejection without a physical verdict. Keep SQLite index tests isolated from production attribution. Do not delete unidentified legacy recovery rows merely because their admission IDs are absent from currently running databases.

### [2026-11-29] [WORKER/M3-STARTUP-SWEEP-SOURCE] Stale SQLite Switch Skipped Server Recovery Artifacts
- **Context / Symptom**: A worker startup sweep with a legacy SQLite backend variable returned no recovery work even though the server had an encrypted in-flight capability and usage evidence.
- **Root Cause**: `sweep_and_recover_capabilities_on_startup` selected the local adapter from an environment variable and ignored the authoritative API store.
- **Resolution & Invariant**: Production startup always constructs the API recovery store; isolated legacy tests must inject their adapter explicitly. A stale backend variable cannot silently skip server-held paid evidence or create a worker-local database.

### [2026-11-29] [WORKER/M3-CHECKPOINT-AND-METERING-FALLBACK] Legacy Switch Survived API Migration
- **Context / Symptom**: Recovery startup was API-backed, but checkpoint cleanup, attempt telemetry and the middleware recovery factory still selected SQLite when old environment variables were present.
- **Root Cause**: Migration changed defaults without removing lower-level backend-selection branches; a standalone runner or checkpoint hook could still use a container-local journal.
- **Resolution & Invariant**: Select NestJS API in every uninjected runtime path; isolated legacy tests must inject their SQLite adapter explicitly. A direct recovery sweeper call without a store fails closed. Keep RED tests for stale legacy switches, native checkpoint acknowledgement and zero local file creation.

### [2026-11-29] [WORKER/M3-CAUSATION-FALLBACK] Missing Adapter Method Reopened SQLite
- **Context / Symptom**: Tool-call causation in the model middleware fell back to a local SQLite path when the selected recovery store lacked a causation method.
- **Root Cause**: Method presence was used as backend selection, so an incomplete API adapter could silently change persistence authority.
- **Resolution & Invariant**: Require an explicit causation method on the selected store and fail closed when it is missing. Legacy SQLite tests supply a store that implements the same method; production never selects it implicitly. Keep the RED regression test for an incomplete store and zero local file creation.

### [2026-11-30] [WORKER/M3-NULL-STORE-FALLBACK] Null Legacy Store Reopened the Default Journal
- **Context / Symptom**: An injected `state.store=None` selected the environment's SQLite telemetry path through `or` despite the API migration.
- **Root Cause**: Attribute presence chose the legacy branch, then a falsey value triggered path fallback.
- **Resolution & Invariant**: A legacy adapter requires a concrete injected path; null or malformed values fail closed before journal creation. Keep a fresh-process import test so normal API metering does not load the SQLite telemetry module.

### [2026-11-30] [WORKER/M3-LEGACY-SQLITE-ISOLATION] SQLite Adapter Remained in Runtime Modules
- **Context / Symptom**: API-backed worker paths were green, but the runtime modules still defined SQLite recovery and run-admission classes, making accidental imports and future fallback easy.
- **Root Cause**: The migration changed the selected backend before separating legacy persistence code from runtime policy and recovery orchestration.
- **Resolution & Invariant**: Keep SQLite implementations in `deepagents/legacy_sqlite/` for explicit legacy tests and data forensics; runtime modules must not define or select them implicitly. Verify native PostgreSQL Continue and HTTP settlement on the same invocation trace before claiming the recovery handoff works. Do not delete unidentified local recovery rows, especially responses without terminal ACK.

### [2026-11-30] [WORKER/M3-LEGACY-TEST-FIXTURE-DRIFT] Offline Rehearsal Exhausted Its Own Ceiling
- **Context / Symptom**: Legacy offline rehearsal and preparation usage tests failed after server-issued admission became mandatory, despite the production API path working.
- **Root Cause**: The rehearsal injected a three-method recovery mock that could not persist a paid response; framework retries consumed the local call budget. Other legacy fixtures omitted execution context, bounded model route identity or expected an unknown prompt subtotal despite complete uncached usage.
- **Resolution & Invariant**: Use a test-only server admission authority plus the full encrypted API recovery interface and explicit route/token bounds in offline model tests. Keep `MISSING_EXECUTION_CONTEXT` and positive token bounds in production; assert normalized token buckets that the fixture actually reports. Preserve the 87-test legacy regression suite.

### [2026-11-30] [WORKER/LEGACY-RECOVERY-PORT] Development Resample Lost During SQLite Isolation
- **Context / Symptom**: Porting Prompt 8 onto the newer develop branch moved `CapabilityRecoveryStore` to `legacy_sqlite/`, but its existing development-only duplicate-step replacement was left behind in the removed runtime class. The resample test failed with a SQLite unique constraint.
- **Root Cause**: A large class move resolved a merge conflict by preserving the target runtime module without carrying a newer behavior into the explicit legacy adapter.
- **Resolution & Invariant**: Keep server-backed production recovery free of SQLite while preserving the explicit non-production resample flag in the legacy adapter. Run both duplicate-step fail-closed and development-resample tests after such moves; never let the flag weaken production uniqueness.

### [2026-11-30] [ASSESSMENT/HUMAN-REQUEST-OWNER-LOOKUP] Foreign Runtime Hydrated Before Ownership Check
- **Context / Symptom**: Prompt 10 security review found that the shared human-request owner guard read an assessment and its runtime by ID before rejecting a foreign owner. The guard is used by customer request reads, answers and runtime-control reads.
- **Root Cause**: The owner predicate lived only in an application-side comparison after `findUnique`, so the persistence query could materialize another customer's row even though the response was masked.
- **Resolution & Invariant**: Put both assessment ID and actor owner ID into the database read predicate, retaining the existing masked 404. A regression test must assert the Prisma query shape and that an id-only lookup is never called. Owner/resource scoping applies before hydration, not merely before response serialization.

### [2026-11-30] [WORKER/DEPENDENCY-TRIAD-RESOLUTION] Isolated Deepagents Bump Broke CI Install
- **Context / Symptom**: PR CI could not install the worker because `deepagents==0.7.42` required `langchain-core>=1.8.5` and `langgraph>=1.2.24`, while the project pinned `1.8.1` and `1.2.18`.
- **Root Cause**: An automated single-package bump was merged without resolving the three coupled Python packages as one stack; local tests using an existing virtual environment did not exercise a fresh editable install.
- **Resolution & Invariant**: Restore the last compatible `deepagents==0.7.38` pin, regenerate `uv.lock`, and verify the dev dependency resolver. Upgrade the triad together in a dedicated follow-up with fresh-environment tests.

### [2026-11-30] [BILLING/E2E-FK-RESET-AND-RACE] New Recovery Tables Exposed Fixture Drift
- **Context / Symptom**: Full API E2E failed when pricing tests truncated admissions without their new recovery and causation children. A reconciliation concurrency test intermittently received two successful responses.
- **Root Cause**: PostgreSQL requires every referencing table in a bounded `TRUNCATE`; prior suites also left LLM usage rows referencing assessments. The race test chose `FLAG_INTEGRITY_REVIEW` and `CONFIRM_NO_USAGE`, which are valid sequential transitions in one order, so `[200, 200]` was allowed.
- **Resolution & Invariant**: Reset the new child rows and usage telemetry before parent records, and race two independently keyed terminal resolutions when asserting one winner. Keep both billing E2E suites green on the same disposable database without broad cascading deletion.

### [2026-11-30] [ASSESSMENT/ROOT-CAPACITY-HOST-PSI] Host Pressure Masqueraded as Cgroup Evidence
- **Context / Symptom**: Linux CI reported CPU pressure although the worker cgroup observer returned no pressure data, allowing the strict Root capacity path to treat host telemetry as container evidence.
- **Root Cause**: `resource_measurements()` read `/proc/pressure` before checking whether a cgroup was observable, and retained host values when the development fallback was disabled.
- **Resolution & Invariant**: On Linux without an observed cgroup or explicitly enabled development fallback, leave CPU and disk pressure unknown so Root admission fails closed. Keep an unskipped fixture that simulates host PSI without a cgroup, because macOS skips the Linux-only integration tests.

