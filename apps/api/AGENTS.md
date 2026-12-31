# NestJS Backend Agent Instructions (`apps/api`)

- For assessment deletion, verify that the lease, open rule audits and runtime turns settle in the same transaction even when external cleanup fails.

- For HITL writes, verify that the case lock covers the check for an existing OPEN request and the new write. Test blocking a second question, allowing it after resolution, and replaying historical batch receipts.
- For human-request reads, test historical and audited answers together. Preserve the original answer and reject partial replay metadata. Keep write and replay validation on the full audit schema.
- For assessment privacy projections, verify original owner/integrity before redaction, retain original source digests separately, and hash actual exported bytes. Test historical evidence, question text, events and JSON/PDF downloads while keeping persisted originals and option submission identities intact.
- For enriched pinned citations, verify the strict HTTP view accepts emitted fields from a verified chunk and still reads historical citations without those fields.
- Pricing verification: omitted secondary token prices are intentionally free, including legacy UNSUPPORTED buckets; settlement must retain nonzero usage and charge configured buckets without opening a case solely for omitted rates. Missing model tariffs, malformed usage and conflicting replay still retain their existing guards.

- Payment-decision verification: test rejected/refunded receipts cannot credit again, distinct duplicate transfers can only record external refunds, outgoing/pending callbacks cannot credit, and concurrent refund-versus-credit commits at most one versioned decision with consistent ledger state.

- For ordered PostgreSQL claim APIs, verify the returned order separately from batch selection. Carry the original priority through `UPDATE ? RETURNING` and sort the final result with a stable tie-breaker.

## 1. Role & Scope

`apps/api` contains the core NestJS backend services. It enforces Clean Architecture (Hexagonal boundaries), thin controllers, domain-driven use-cases, and strict BOLA authorization.

---

## 2. Layer Responsibilities & Contrastive Examples

### Layer A: `controllers/` (Transport Layer)

- **Role**: Map HTTP routes, validate DTOs, extract authenticated user context, and return standard Result Envelope.
- **Rule**: NEVER query the database or execute business calculations inside controllers.

```typescript
// ❌ BAD: Controller performing database query directly
@Controller("documents")
export class DocumentController {
  constructor(private readonly prisma: PrismaService) {}

  @Get(":id")
  async getDocument(@Param("id") id: string) {
    const doc = await this.prisma.document.findUnique({ where: { id } });
    if (!doc) throw new NotFoundException();
    return doc; // ❌ Leaking bare model without envelope
  }
}

// ✅ GOOD: Thin controller delegating to Use-Case / Service
@Controller("documents")
export class DocumentController {
  constructor(private readonly getDocumentUseCase: GetDocumentUseCase) {}

  @Get(":id")
  async getDocument(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const doc = await this.getDocumentUseCase.execute({ id, actor: user });
    return { ok: true, data: doc };
  }
}
```

### Layer B: `services/` / `use-cases/` (Application & Domain Logic)

- **Role**: Enforce business invariants, owner/resource-scoped RBAC authorization, state transitions, and audit records.
- **Rule**: NEVER import `express.Request`, `Response`, or read HTTP cookies in services.
- **Documentation**: MUST include the 5-section JSDoc header before every business function.

```typescript
// ✅ GOOD: Pure business function with mandatory 5-section JSDoc
/**
 * Business purpose: Validates and transitions an assessment to SUBMITTED state.
 * Business rules: Only the assessment owner or an explicitly authorized Admin can submit.
 * Execution flow: 1. Verify existence -> 2. Check owner/resource-scoped RBAC -> 3. Mutate status -> 4. Emit audit log.
 * Failure cases: Throws AssessmentNotFoundError or PermissionDeniedProblem.
 * Side effects: Updates database row and publishes RabbitMQ domain event.
 */
async submitAssessment(input: SubmitAssessmentInput): Promise<AssessmentResult> {
  // Business logic execution
}
```

### Layer C: `dtos/` (Input Validation & Mass Assignment Prevention)

- **Rule**: NEVER accept raw unvalidated payloads. Always use DTOs with `class-validator`.

```typescript
// ❌ BAD: Accepting arbitrary untyped payload
@Post()
async create(@Body() body: any) { ... }

// ✅ GOOD: Strict DTO with class-validator
export class CreateAssessmentDto {
  @IsString()
  @IsNotEmpty()
  title!: string;

  @IsEnum(ASSESSMENT_STATUSES) // or validated contract value
  status!: AssessmentStatus;
}
```

---

## 3. Security Standards (OWASP API Security Top 10)

### BOLA Prevention (API1:2023)

- **Rule**: Every database query accessing a resource by ID MUST be scoped to the authenticated owner/resource relationship; active MVP authorization has no organization boundary.

```typescript
// ❌ BAD: Vulnerable to BOLA / IDOR (any authenticated user can read any document)
const doc = await prisma.document.findUnique({
  where: { id: documentId },
});

// ✅ GOOD: Scoped to the authenticated workspace
const doc = await prisma.document.findFirst({
  where: {
    id: documentId,
    ownerId: user.id,
  },
});
```

### Error Masking (RFC 7807)

- **Rule**: NEVER leak stack traces, SQL errors, or internal hostnames to production clients. Catch unexpected errors and transform them through the global Problem filter.

---

## 4. Verification Checklist (Before declaring complete)

- Google sign-in: verify a matching verified Gmail reuses its original active customer or admin account, retaining the role and MFA policy. Verify third-party or unverified email, ineligible accounts, and conflicting Google subjects cannot auto-link.

- [ ] For pricing lifecycle/time changes, keep current intervals ACTIVE until their actual exclusive end even with a successor; verify post-lock clock_timestamp guards, remaining-span edits preserving the successor and cancellation of that successor on PostgreSQL.

- [ ] For future-price cancellation, validate version and a fresh database clock after scope locking, restore only adjacent same-scope predecessor coverage atomically, preserve later schedules, and verify replay plus transaction rollback on PostgreSQL.

- [ ] For price creation, reject past starts using transaction database time before any inserts, including creation without replacement; keep successful idempotent replay valid after the original start passes.

- [ ] For legal-source commencement, verify that only the fenced rechunk attempt or its retry can replace reviewed document defaults using validated evidence. Keep verified dates, locator-level reviews and confirmed legal relations authoritative.
- [ ] For unresolved legal relation cards, verify that the exact reference span and its ancestor context supply the instrument label, while target IDs and effect eligibility remain as evaluated for the same library version.
- [ ] For article-level relation targets, verify the response includes every descendant in source order once, even if a descendant also has its own relation. Preserve the source preview and scope subtree reads to the selected graph.
- [ ] For legal wording reuse, verify same-date amendments against the pre-group wording in both orders and withhold the whole group on conflict. A pending amendment on a cited node or its ancestor blocks reuse even when no wording was produced. An explicit rejection closes that review issue.
- [ ] Customer usage charge displays must read owner-bound SETTLEMENT debits, never telemetry observations or USD reference estimates; retain null for missing settlement and zero only for a confirmed zero debit.
- [ ] Debit ON target-policy changes must keep schema, direct config and runtime rollout authority aligned; test wrong host/port/environment/database rejection, default OFF and the production test-override ban.

- [ ] Version-2 top-ups retain fractional model debits by projecting from microcredits, never legacy deltaCredits. Reservation retirement preserves history, releases holds without adding ledger credit, and rolls back on inconsistent wallet/hold/ledger data.
- [ ] For assessment technical targets, verify the publish handler drops credential-like values before generic stream redaction and that both the journal input and canonical activity omit the target while preserving duration and result counts.
- [ ] When an additive migration backfills an existing canonical table, update historical migration proofs to compare pre-existing fields across deploy and verify the new fields through dedicated constraints or integration tests.
- [ ] When validating migrations on a disposable database, set `DATABASE_URL`, `LCSP_TEST_POSTGRES_PORT`, and `LCSP_TEST_POSTGRES_DB` explicitly in the same command and run `test/scripts/assert-disposable-database.mjs` before Prisma. Confirm Prisma reports that target before counting the result as test evidence.

- [ ] For GitHub Integration writes after provider I/O, lock and revalidate assessment, credential, and connection authority in the write transaction; commit snapshot/revocation audit with the mutation and verify PostgreSQL rollback/race behavior, not only mocked call order.
- [ ] Run fast scoped test for changed file: `pnpm --filter @lcsp/api exec jest --config ./jest.config.ts <path-to-spec>` (~2s)
- [ ] For assessment comparison, test selected audits against the full pinned catalogs. Omit matches outside both scopes after matching identities and preserve one-sided and compound lineage entries that touch either scope.
- [ ] Run architecture boundary check: `pnpm run check:architecture`
- [ ] Run business logic documentation audit: `pnpm run check:business-logic-docs`
- [ ] Run import policy check: `pnpm run check:imports`
- [ ] Before adding a command or query, inspect a comparable API module (such as `auth`) and match its use-case folder, typed request/command, handler registration index, and CQRS dispatch; keep shared validation outside service-to-handler callback wiring.
- [ ] Verify explanatory comments are added on all changed code, especially core domain, RBAC, transactions, and security boundaries.
- [ ] For changes to Assessment Root admission queries, run the full PostgreSQL capacity integration spec so the 10,001-command fairness case runs after the smaller fixtures.
- [ ] For PAT rotation changes, run PostgreSQL regressions for expiry, rollback and concurrent disconnect so stale rotations cannot restore credentials.
- [ ] Verify no controller imports `prisma` or `*repository*` directly.
- [ ] Verify HTTP lifecycle primitives (filters, interceptors, pipes, middlewares) strictly reside in `apps/api/src/platform/http/` without re-export facades.
- [ ] For optimistic CAS writes, verify the next revision is strictly newer and a stateful frozen-clock concurrency test permits exactly one writer.
- [ ] For destructive external cleanup, verify an owner-bound durable fence grants one renewable lease token until every side effect completes or the operation is safely rejected; concurrent requests must not share a cleanup claim, and interactive database transactions must not span external I/O.
- [ ] For Rule Set Preparation cancellation, commit and audit `CANCEL_REQUESTED` before contacting Agent Server; keep it unresolved until a recognized terminal native status is confirmed, and verify submission/reactivation cannot pass that fence.
- [ ] For selected-rule preparation, pass the authenticated Admin actor into cancellation audit and apply the canonical unresolved-state set to submit/import/catalog paths; verify `CANCEL_REQUESTED` cannot create a new revision or permit catalog deletion.
- [ ] For selected-rule activation, verify model-free imports with empty investigation goals can activate and worker results with empty goals remain uncounted.
- [ ] For selected-rule catalog deletion, take the catalog row lock before checking unresolved results and removing descendants; verify a PostgreSQL race against a submitting writer rather than relying only on mocked query order.
- [ ] When retiring a database table used by a trigger, inspect live function definitions in PostgreSQL and replace receipt-dependent branches in the same migration. Exercise the retained lifecycle and immutability rules after the table is gone.
- [ ] For Legal Source activation and ingestion, acquire the version lock before reloading corpus, retrieval index, and ingestion attempt; a pre-lock read is never mutation authority. A `Serializable` snapshot taken at the earlier advisory-lock query remains stale after waiting for the version lock, so verify the post-lock read on PostgreSQL with a competing document deletion and retain a normal activation success test.
- [ ] For official Legal Source snapshot registration, commit snapshot and audit in one transaction; classify only the exact snapshot-reference P2002 index, including Prisma 7 adapter metadata, then compare the committed winner outside the failed transaction. Test audit rollback and a real concurrent insert.
- [ ] For Legal Source draft creation, persist the version, copied corpus and actor-attributed audit in one transaction. Re-read the draft only for the exact version-label or single-draft unique constraint, including Prisma adapter metadata. Verify audit rollback and same-draft convergence.
- [ ] For Legal Source activation/index replay, compare all persisted authority fields before returning the original result; exact replay must remain read-only. Validate worker provenance URLs and booleans before snapshot persistence, and convert malformed URL escapes into typed import rejection.
- [ ] For diagnostic database isolation, compare the allowlist against the effective Prisma adapter target, not a separately read environment URL, and avoid exposing datasource credentials.
- [ ] For transaction-scoped aggregate saves, verify in-memory persistence state advances only after the outer transaction commits.
- [ ] Keep customer assessment SSE and ADMIN operations telemetry on separate RBAC routes; ADMIN streams must bind one validated operational resource, re-check its event boundary after subscription, and emit only its allowlisted public projection.
- [ ] For immutable artifact publication, commit complete BUILDING authority before external storage, bound and verify the storage operation, then lock and revalidate every identity/pin/schema/content field before atomically activating the artifact and completing its aggregate; same-digest retries resume and shared chunks are never compensating-deleted.
- [ ] For immutable artifact replay/read, normalize semantic identifiers consistently across handlers and loaders, and resolve every foreign provenance pin back to its authoritative owner and parent resource before accepting it.
- [ ] For immutable filesystem changes, test fresh publication and same-content retry on Windows. Preserve file sync before linking, round-trip verification, and directory sync on platforms that support it.
- [ ] For RBAC audit outages, verify ordinary-read ALLOW has deterministic durable local fallback plus degraded telemetry, both audit sinks failing rejects ALLOW, DENY remains DENY, and local recovery does not depend on RabbitMQ; sensitive downloads must persist business audit before returning bytes, while material AssessmentEvent, AuditEvent, and outbox rows remain separate but transactionally atomic.
- [ ] For Discovery outbox changes, verify that broker-confirmed work without a worker claim can recover once under the original identity, while claimed work does not replay.
- [ ] For Discovery matcher performance regressions, assert that range text is normalized once across rules using a deterministic work count in unit tests. Measure elapsed time in a controlled benchmark.
- [ ] For Root outbox recovery, verify the latest unreceived command can replay after five seconds and at one-minute intervals after that. Verify receipt, supersession, prior slot history and inactive assessments stop replay.
- [ ] For human answer review, verify uncertainty-held text reaches Root at the exact checkpoint without accepting a fact. Keep conflicting proposals out of this path and test re-wait without duplicate questions.
- [ ] For assessment deletion, verify against migrated PostgreSQL that billing admissions are detached, unused provider authority is closed, and settled history and wallet balances survive.
- [ ] For idempotent create races, classify only the exact Prisma unique constraint (including the installed adapter's source-derived metadata shape), cover that shape with a faithful regression fixture, reload owner-scoped allowlisted winner metadata outside the rolled-back transaction, and rethrow the original error for wrong constraints or a missing winner.
- [ ] For billable admission, calculate maximum exposure from every tariff-supported input/cache/reasoning bucket within the provider token bounds using the canonical integer calculator; verify a cache-write rate above ordinary input cannot produce an in-bound charge above `initialExposureMicrocredits`.
- [ ] For customer admission without an active effective tariff, verify the live HTTP/PostgreSQL path returns canonical 422 `modelPricingNoCoverage` and writes no admission; a worker mock of HTTP 422 alone does not prove the server contract.
- [ ] For billable settlement, retain 5-minute/1-hour cache-write counts across worker schema, replay fingerprint, calculator, and receipt; preserve explicit zero counts, and route completed usage with unsupported or incomplete pinned rates to durable PRICING_PENDING review without debit; release its physical slot, retain complete evidence and forbid redispatch. Unknown provider outcomes still retain their slots; completed responses lacking valid usage use USAGE_PENDING without a charge.
- [ ] For confirmed model usage, persist a separate `ModelOutputEvaluation` row tied to the physical invocation with `NOT_EVALUATED`; provider completion never implies schema/domain acceptance, and later verdicts must not change the financial receipt.
- [ ] For a rule-authoring rejection verdict, verify the persisted preparation journal event is uniquely constrained per run/event ID and immutable in PostgreSQL; a worker-supplied event ID is never server-generated proof. Require exact physical invocation causation and receipt tool-call membership before updating `ModelOutputEvaluation`, and test duplicate insertion and direct payload tamper at the DB boundary.
- [ ] For a PAYMENT_REQUIRED Assessment pause, persist the native checkpoint and distinct wallet reason; customer Continue must recheck the owner-bound shared wallet before enqueueing Root work, while the next billable admission independently locks and rechecks solvency.
- [ ] For reconciliation decisions, verify platform-sponsored cases use the platform advisory lock without requiring a customer wallet; when a sweeper opens a case, preserve the admission's actual provider correlation ID so independent evidence is checked against the dispatched request.
- [ ] For every Admin reconciliation mutation route, verify an explicit `BILLING_ACTIONS.reconciliationDecision` guard in addition to the Admin role; case read failures must preserve the request correlation ID and case identifiers must pass transport validation.
- [ ] For bounded keyword search, canonicalize once with the required Unicode form and locale-independent casing before filtering, stable deduplication and limit application; verify duplicates cannot consume query-predicate slots or weaken pinned-resource scope.
- [ ] For Admin overview, aggregate bounded buckets from Assessment creation and durable COMPLETE lifecycle events in PostgreSQL; never infer completion from `Assessment.updatedAt` or hydrate the full system-wide period in Node.js.
- [ ] For Audit exports, require a configured signing secret at startup; count and measure payload bytes in PostgreSQL before fetching JSON, read bounded keyset pages, serialize version allocation, commit export plus audit atomically, verify the artifact digest after JSONB storage, and persist download audit before returning bytes.
- [ ] Keep pure unit specs (`*.spec.ts` in `apps/api/src`) free of real PostgreSQL connections (`PrismaClient`, `Pool`, `Client`, `PrismaPg`, `ensure-test-postgres`); name DB-backed specs `*.postgres.spec.ts` or `*.integration.spec.ts` and verify with `node scripts/check-unit-test-isolation.mjs`.

- [ ] When reading or updating shared ModelUsageReceipt storage, scope observation analytics/counters/assessment detachment to TELEMETRY; preserve original telemetryEventId/observedInvocationId and never count financial settlement as another call. Test same-invocation telemetry + settlement for one analytics call, one debit and immutable financial receipt.

- [ ] When webhook ingress shares PaymentTransaction, keep processingComplete=false until atomic reconciliation commits; exclude pending rows from Admin reads/mutations/reporting. Verify signed concurrent callbacks create one receipt/outbox, replay credits once, and wallet rollback preserves the pending receipt and stable webhook alias.

- [ ] For sponsored system invocations, derive eligibility from persisted SYSTEM run context and pin shared published pricing independently of funding. Verify no customer wallet/ledger debit under ON; legacy sponsorship JSON must retain exact bigint rates and reject missing/mismatched pins rather than repricing historical usage.

- [ ] For GitHub archive wrapper changes, test both bare and tag-distance commit names with a pinned SHA, and reject conflicting terminal hashes even when the tag contains the expected SHA.
- [ ] For invocation-owned reconciliation, persist case key/state/JSON together on admission and retain stable historical case IDs. Combine missing-wallet integrity transition with case metadata in one UPDATE; D9 must commit integrity review and return422 without dropping FK checks. Decision replay in AuditEvent needs its own UPDATE/DELETE immutability check plus global-key serialization before wallet/platform/admission locks; an existing audit table is not automatically immutable for every event type. Provider log archives are read-only historical metadata, not worker release authority.

- [ ] For invocation-owned tool origins, use atomic set-union scoped by admission/invocation/run and preserve financial state/version. Test concurrent batches/replay/empty batches, reject foreign scope, return null for reused IDs across invocations, and retain origins after ciphertext TTL cleanup. Do not replace immutable receipt tool-call evidence with mutable origin metadata; verify recovery through a fresh Python process and preserve zero provider redispatch.

- For Admin AI configuration, verify public reads never return keys, internal reads bypass unsafe tracing, and model allowlisting uses the same managed settings as workers.
- For usage monitoring settings, verify the fixed policy key and version CAS cannot overwrite AI credentials; daily warnings use DB UTC day totals, preserve Admin RBAC, and never enable runtime enforcement.
- For historical usage enrichment, require physical settlement invocation ID plus run/assessment agreement for runtime timing; conflicting measurements remain unknown. Feature inference must expose provenance and must never alter settlement charges or pinned financial operation authority.

- Capacity policy verification: a malformed later bootstrap seed must not block reads or mutate a persisted policy; invalid first-use seeds must still fail closed.

- [ ] When adding or removing HTTP endpoints, run `src/app.routes.spec.ts` and update only the reviewed route entries in `app.routes.allowlist.json`.

- [ ] For PRICING_PENDING, verify OFF/ON callback replay is immutable, no receipt/debit is fabricated, next-operation concurrency works, same-operation redispatch and false no-usage decisions are rejected, and response recovery survives restart without inference.

- [ ] Fully returned responses with missing usage enter USAGE_PENDING without a receipt or debit, release one physical slot, reject changed callbacks and same-operation redispatch; at most three active wallet invocations pass the wallet-row lock. Timeout/crash release physical capacity while retaining financial evidence; genuine integrity cases remain held.

- [ ] Output-limit completion and actual cost above the immutable estimate are operational warnings: valid priced usage settles exactly once with no new reconciliation case. Reporting compares against initialExposureMicrocredits, never the mutable exposure cleared at settlement.

- Billing report verification: dashboard, trend and export must use the same UTC calendar window; the attention KPI and drilldown/export must include the same canonical unresolved-payment group.

- Resume verification: replacement assessment leases may retry uncertain operations with server-assigned monotonic ordinals; same-lease retries, live/completed attempts and prior integrity holds stay blocked. Verify late usage settles the original invocation exactly once without replacing the new attempt.

- Provider-adapter verification: legacy connections must remain valid without providerType; selecting a new provider requires key re-entry. Management capabilities must not change inference protocol, manufacture zero quota, follow credential-bearing redirects or attribute history without an exact provider request identity.

- Provider monitoring verification: use the owned disposable PostgreSQL target for lease/outbox tests; assert unchanged SYSTEM_AI version, one concurrent lease owner, millisecond-safe delivery acknowledgement, credential rotation fencing, no duplicate threshold enqueue and no ledger/receipt writes from history inspection. Never treat message IDs or matching time/model/counts as provider request attribution.

- Privacy-rule verification: cover qualified PII fields, Unicode JSON excerpts, signed URL parameters and valid Basic credentials; preserve generic source names, dates, counters and digests. Check numeric identifier JSON before generic card redaction, ensure no provider dispatch on blocked numeric PII, and retain immutable originals.
- For Root admission, test a released selected run with a still-valid lease and again after expiry. Confirm that later work starts, reconciliation preserves the checkpoint and only the matching command is retired.
- [ ] When changing model routing, run the five tariff-backed billing E2E suites against their pinned route and verify the runtime allowlist unit test against the actual deployment routes.
- [ ] For assessment decisions, test that a missing material customer fact or unrelated search receipt leaves coverage untouched. Verify shared receipts against each criterion and cited repository span.
- [ ] Recheck operator gaps under both search kinds, including mixed violations, direct submissions and decision reuse. Keep historical gap reads compatible and compare typed gaps with the PostgreSQL tracking projection.

- For pinned legal reads, verify a missing parent remains a 404. Child locator suggestions must stay within the authorized document and source version and must never substitute for a verified citation.
- Verify finalization with 194 decisions and one bulk read per pinned collection. A partial snapshot missing any selected version must block risk advancement.
- Verify territorial assumptions in both languages and mid-rationale, including an independent ANY alternative and a fact cited only on a sibling.
- For operational criteria, check direct decisions and reuse against the same rule and criterion pairs as Assessment Root. Preserve independent legal gaps and require a cited human dependency for adverse IP attribution.
- For scanned commencement clauses, verify the signed digest and official citation independently of corpus admission. Replay ambiguous OCR with different bytes and retain existing reviews unless the current attempt has explicit refresh permission.
- Verify Gazette page and CDN URL resolve to the same signed PDF digest. A legacy scan may share the commencement citation without acquiring Gazette file identity.
- For an approved Gazette addition, verify admission of the complete draft and rejection of a substituted original. Include the signed bytes, manifest and checksum without changing historical benchmark receipts.
