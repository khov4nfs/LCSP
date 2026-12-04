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

### [2026-12-01] [BILLING/GOVERNED-FIXTURE-BOOT] Use Explicit Recovery Configuration After Fixture Imports
- **Context / Symptom**: The real-HTTP Preparation billing test reached worker admission but failed before provider dispatch with `CAPABILITY_RECOVERY_STORE_UNAVAILABLE`.
- **Root Cause**: Importing shared pytest helpers in the subprocess removed environment names present in the developer's dotenv, including the fixture encryption key. A path override alone could not restore startup.
- **Resolution & Invariant**: Provide the fixture key and a disposable encrypted recovery path after importing helpers. Keep the exact model route at both sides of HTTP and assert the real admission, consume, provider sequence. The local PostgreSQL billing admission suite passed with these bindings.

### [2026-12-01] [ASSESSMENT/STREAM-TARGET-REDACTION] Validate technical targets before publication
- **Context / Symptom**: A repository step could record a partial target or a redaction marker as a customer-facing search string.
- **Root Cause**: Canonical projection decided whether to keep the target after worker truncation or generic stream redaction had already transformed it.
- **Resolution & Invariant**: Check recognized credentials against the full value before worker truncation, and validate the target before API publication. Regression tests assert the target is absent from both stream data and canonical detail while duration and result count survive.

### [2026-12-01] [DOCKER/WORKER-RUNTIME-DIRECTORIES] Audit the Final Image After Build Steps
- **Context / Symptom**: Docker sandbox E2E stopped at the development worker's merged-filesystem audit after the API and Web images passed.
- **Root Cause**: `Dockerfile.dev` recreated `/app/deepagents/tmp` after the build context excluded it. The release audit rejects the directory even when it is empty.
- **Resolution & Invariant**: Keep the application directory writable by the non-root worker and let Docker create the bind-mount target at startup. Verify the stopped, unmounted candidate and retain a self-check that rejects an empty copy of the runtime directory.


### [2026-12-01] [WEB/CI-TYPECHECK-AND-LINT] Verify Production Build and Callback Signatures Before Pushing
- **Context / Symptom**: CI `Web lint and production build` failed with `TS2322: Type '() => void' is not assignable to type '() => Promise<void>'` on `onRestore` in `AdminUserDetailPage`, alongside earlier ESLint errors (`react-hooks/set-state-in-effect` and `@typescript-eslint/no-explicit-any`).
- **Root Cause**: Scoped unit tests (`tsx --test`) do not run full Next.js TypeScript checking (`next build`) or ESLint rules, so mismatched async callback return types and strict React/TS lint rules were only caught on CI.
- **Resolution & Invariant**: Always run `pnpm --filter @lcsp/web lint` and `pnpm --filter @lcsp/web build` locally after modifying `apps/web` components or pages before pushing a PR. Match `() => Promise<void>` callback contracts (or type them as `() => void | Promise<void>`) and avoid synchronous `setState` in `useEffect` or `any` casts in tests.

### [2026-12-03] [PREPARATION/PAIR-SOURCE-CLOSURE] Coverage approval does not establish pair-level citation closure
- **Context / Symptom**: A grounded Rule–Requirement pair could pass while citing only one of multiple pinned requirement sources, or repeating a reference.
- **Root Cause**: The selected semantic verifier checked subset membership and collapsed duplicates into a set; the separate requirement coverage check did not guarantee complete pair-level citations.
- **Resolution & Invariant**: Every grounded pair must independently cite the full distinct source set of its requirement, including material conditions and exceptions. Reject duplicates and foreign references; retain the existing non-assessable path. A provider-free reproduction of the fetched function failed both negative controls and passed all three cases after the change. Full repository CI and legal semantic review are separate gates.

### [2026-12-03] [LEGAL-SOURCE/DRAFT-CONFLICT] Recover Only Known Draft Constraints
- **Context / Symptom**: Draft creation could return an open draft after a Prisma uniqueness error from the audit write.
- **Root Cause**: The recovery path treated every `P2002` in the transaction as a competing draft insert. With the PostgreSQL Prisma 7 adapter, a version-label collision identifies its index in `meta.driverAdapterError.cause.constraint.index`.
- **Resolution & Invariant**: Re-read the committed draft only after a conflict on the version label or the single-draft index. Keep audit and draft creation atomic, propagate unrelated uniqueness errors, and verify both legitimate recovery and audit rollback.

### [2026-12-03] [DATABASE/MIGRATION-TARGET] Verify the Target Before Applying a Migration
- **Context / Symptom**: A disposable verification command applied the single legal library migration to the development database, dropping its source parent and deletion receipt tables.
- **Root Cause**: `prisma migrate deploy` followed a fixture edit without an explicit test `DATABASE_URL`, so Prisma loaded the development datasource from local configuration.
- **Resolution & Invariant**: Put the disposable URL, port, and database name in the same command as `assert-disposable-database.mjs`; chain Prisma only after the guard succeeds. Check the target Prisma reports and retain it with the migration evidence.

### [2026-12-04] [PREPARATION/IMPORT-ACTIVATION] Count imported rules by their persisted origin
- **Context / Symptom**: The Vietnamese corpus API lifecycle imported a validated Assessment Rule successfully, then activation returned 422.
- **Root Cause**: The catalog projection applied the worker investigation-goal requirement to model-free imports, whose contract omits those goals.
- **Resolution & Invariant**: A current successful import identified by its server-generated run key counts its validated rules. Worker output still requires explicit investigation goals. Verify import through activation in `apps/api/test/vietnamese-corpus-lifecycle.e2e-spec.ts`.
