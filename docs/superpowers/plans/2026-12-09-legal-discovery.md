# Automated Legal Discovery (2 sources) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Watch Công báo (RSS) and VBPL on a schedule, turn relevant new documents into admin-reviewable candidates, and raise read-only "needs update" alerts for library documents, with no LLM and no change to the library until an admin approves.

**Architecture:** An API timer enqueues `cron.legal-discovery.run.v1` through the outbox. A new Python boundary runs a source adapter, applies a config-driven relevance filter and posts pages to worker-facing API endpoints (worker API key). The API owns candidates, job state, observations and alerts in Postgres, dedups across sources, and on approval reuses `createNextVersion` (get-or-create DRAFT) and `importFromUrl`. A new admin page lists candidates and alerts.

**Tech Stack:** Python worker (`deepagents/`, pytest, requests, pika boundary), NestJS + Prisma + Jest (`apps/api`), `@lcsp/contracts` (zod), Next.js BFF and React (`apps/web`), `@lcsp/i18n`.

**Spec:** `docs/superpowers/specs/2026-12-09-legal-discovery-design.md`

## Global Constraints

- Prefix every shell command with `rtk` (repo `RTK.md`). Python tests: `cd deepagents && rtk uv run pytest <file> -v`. API tests: `cd apps/api && rtk pnpm exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts <path>`. Contracts tests live in `packages/contracts/test`, run with `rtk pnpm --filter @lcsp/contracts test`.
- Never auto-import, auto-activate, auto-create Rule Sets or modify library documents from discovery. No LLM anywhere in discovery.
- Do **not** reuse or produce `cron.legal-source.check-updates.v1`: its handler runs `OfficialLegalSourceAcquisition` (spec "Correction found while planning").
- Value sets: `as const` objects in `packages/contracts`, `SCREAMING_SNAKE_CASE`, no enums or literal unions; closed DB sets are Prisma enums; map at the persistence boundary only. Run `rg 'type [A-Za-z0-9_]+\s*=\s*"[^"]+"\s*\||\benum\b'` over changed TS before finishing.
- API envelope `{ ok, data }` / `{ ok: false, problem }` via `resultEnvelope` and the problem factory; HTTP status equals `problem.status`.
- Five-heading business-logic doc (Business purpose / Business rules / Execution flow / Failure cases / Side effects) on every new or changed business function, TS JSDoc or Python docstring. Run `rtk pnpm run check:business-logic-docs` and `rtk pnpm run test:business-logic-docs`. Never regenerate the baseline.
- Politeness: HTTPS only, per-adapter host allowlist, bounded response size, request-rate limit, exponential backoff retry, generic non-identifying User-Agent, per-source/job kill switch in configuration.
- Candidate import URLs must satisfy the existing import policy (HTTPS, port 443, hostname not an IP literal, public address): `safe-url-fetcher.service.ts`.
- Only one DRAFT may be open; approval uses `LegalSourceManagementService.createNextVersion` (library-wide advisory lock, returns the open DRAFT) and never bypasses it.
- Worker writes record the fixed audit actor `legal-discovery`; approve, dismiss, promote and acknowledge record the admin.
- Config is deploy-time in v1 (files and environment). No admin editor. CI never calls live sites; adapters are tested on recorded fixtures.
- Web: Atomic Design placement (`features/legal-discovery/components/{molecules,organisms}`, schemas/types/config in sibling dirs), `@lcsp/i18n` keys in en and vi for all copy, Tailwind v4.3 built-in utilities (search changed TSX for `-[`), BFF routes via `lib/server` helpers, client calls via `apiRequest` and `*-queries.ts`, mock payloads only under `apps/web/src/public/assets/mocks`, `react-hook-form` + `zod` only if a real form appears (none planned).
- `LCSPLogo` and brand rules are untouched (no branding added).
- After code changes run `graphify update .` if the CLI is installed (it was not on the planning machine; skip if missing).

## Review Focus

- RSS item with no parseable document number: candidate is kept under the `SOURCE:externalId` key, never dropped, never crashes the page (Task 4, Task 7).
- Same law published by both sources with different number spellings (`134/2025/QH15` vs `134-2025-QH15`): exactly one candidate holding both source refs (Task 7).
- Candidate for a law already in any library version, or already dismissed/imported: not proposed again, even after re-running the job (Task 7).
- Two admins approving different candidates at once, with no DRAFT open: both land in the same DRAFT, neither fails (Task 8).
- Source down, or response over the size limit, or HTML where RSS was expected: only that job fails, the cursor does not advance, last success time is unchanged (Task 5, Task 6, Task 7).

---

## File Structure

```
packages/contracts/src/legal-discovery/{index,constants,schemas}.ts      Task 1
packages/contracts/test/legal-discovery.contract.test.ts                  Task 1
apps/api/prisma/schema.prisma + migrations/20261209*_legal_discovery/     Task 2
deepagents/config/legal_discovery_relevance.json                          Task 3
deepagents/tools/legal/discovery/{models,relevance}.py                    Task 3
deepagents/tools/legal/discovery/{http_client}.py                         Task 4
deepagents/tools/legal/discovery/adapters/{base,congbao}.py               Task 4
deepagents/tools/legal/discovery/adapters/vbpl.py                         Task 5
deepagents/tools/legal/discovery/boundary.py                              Task 6
deepagents/tests/fixtures/legal_discovery/*, deepagents/tests/test_legal_discovery_*.py
apps/api/src/modules/legal-discovery/                                     Tasks 7-9
apps/web/src/features/legal-discovery/, apps/web/src/app/(admin)/admin/legal-discovery/,
  apps/web/src/app/api/admin/legal-discovery/, apps/web/src/lib/server/legal-discovery-proxy.ts,
  apps/web/src/lib/api/legal-discovery-queries.ts, packages/i18n locales   Task 10
docs/superpowers/research/2026-12-09-legal-discovery-source-recon.md      Task 0
```

---

### Task 0: Source reconnaissance (time-boxed spike)

Settles the two open risks and produces the fixtures later tasks use. No production code.

**Files:**
- Create: `docs/superpowers/research/2026-12-09-legal-discovery-source-recon.md`
- Create: `deepagents/tests/fixtures/legal_discovery/congbao_rss.xml`, `congbao_detail.html`, `vbpl_listing.<json|html>` (only if a listing exists), `vbpl_document.<json|html>`

**Interfaces:**
- Produces: the recon note's decisions, used by Tasks 4, 5, 7: (a) which RSS fields exist and how often a document number is present; (b) whether VBPL has a stable, polite listing endpoint (yes/no and URL, params, pagination); (c) the field/value that signals legal-effect status and amendment in VBPL; (d) each source's terms/robots and the request rate chosen; (e) how many library `documentId`s are number-shaped (query a dev DB or `OFFICIAL_LEGAL_CORPUS`).

- [ ] **Step 1: Fetch `https://congbao.chinhphu.vn/cac-van-ban-moi-ban-hanh.rss` once, with a generic User-Agent, save to `congbao_rss.xml` (trim to ~20 items), and fetch one item's detail page to `congbao_detail.html`.**
- [ ] **Step 2: Inspect `crawl_vbpl_document.py` and the VBPL gateway (`vbpl-bientap-gateway.moj.gov.vn`) for a listing or search call that returns recent documents; at most 10 requests, one per second. Save one response per kind as a fixture.**
- [ ] **Step 3: Write the recon note answering (a)-(e), ending with a one-line decision: `VBPL_DISCOVERY: BUILD | SKIP` (SKIP means Task 5 builds only `check_update`).**
- [ ] **Step 4: Commit** `docs: legal discovery source recon and fixtures`

---

### Task 1: Contracts

**Files:**
- Create: `packages/contracts/src/legal-discovery/{index,constants,schemas}.ts`; add `"./legal-discovery": "./src/legal-discovery/index.ts"` to `packages/contracts/package.json` exports
- Test: `packages/contracts/test/legal-discovery.contract.test.ts`

**Interfaces:**
- Produces (constants, all `as const`, with derived types): `LEGAL_DISCOVERY_SOURCES {congBao:"CONG_BAO", vbpl:"VBPL"}`; `LEGAL_DISCOVERY_JOB_KINDS {discover:"DISCOVER", checkLibrary:"CHECK_LIBRARY"}`; `LEGAL_DISCOVERY_CANDIDATE_STATUSES {pendingReview, filteredOut, approved, imported, importFailed, dismissed}` (values `PENDING_REVIEW`, `FILTERED_OUT`, `APPROVED`, `IMPORTED`, `IMPORT_FAILED`, `DISMISSED`); `LEGAL_DISCOVERY_ALERT_STATUSES {open:"OPEN", acknowledged:"ACKNOWLEDGED"}`; `LEGAL_DISCOVERY_ALERT_REASONS {effectStatusChanged, contentChanged}`; `LEGAL_DISCOVERY_RUN_COMMAND = "cron.legal-discovery.run.v1"`; `LEGAL_DISCOVERY_SYSTEM_ACTOR = "legal-discovery"`; `LEGAL_DISCOVERY_ERROR_CODES` (at least `CANDIDATE_NOT_FOUND`, `CANDIDATE_STATE_INVALID`, `ALERT_NOT_FOUND`, `IMPORT_URL_REJECTED`).
- Produces (zod schemas + inferred types): `rawCandidateSchema {source, externalId, documentNumber|null, title, documentType|null, issuingBody|null, issuedDate|null, effectiveDate|null, sourceUrl, relevanceScore, matchedReasons: string[], passedFilter: boolean}`; `discoveryPageRequestSchema {source, jobKind, candidates: RawCandidate[], nextCursor: string|null}`; `jobFailureRequestSchema {source, jobKind, failureCode}`; `jobStateSchema {source, jobKind, cursor, lastSuccessAt, lastFailureAt, lastFailureCode}`; `libraryDocumentForCheckSchema {documentId, sourceUrl, sourceEffectStatus, source}`; `observationRequestSchema {documentId, source, effectStatus, contentSha256}`; `candidateViewSchema`, `candidateListSchema`, `alertViewSchema`, `alertListSchema`, `sourceStatusListSchema`; `runCommandPayloadSchema {source, jobKind}`.

- [ ] **Step 1: Write failing tests** in `legal-discovery.contract.test.ts`: `rawCandidateSchema accepts a candidate with null documentNumber`; `rawCandidateSchema rejects a non-https sourceUrl`; `discoveryPageRequestSchema rejects an unknown source`; `candidate status values are SCREAMING_SNAKE_CASE` (every value matches `/^[A-Z][A-Z0-9_]*$/`).
- [ ] **Step 2: Run `rtk pnpm --filter @lcsp/contracts test`; expect FAIL (module missing).**
- [ ] **Step 3: Implement the constants and schemas above, plus `rtk pnpm run check:contracts` clean.**
- [ ] **Step 4: Run the contracts test and `rtk pnpm run check:contracts`; expect PASS.**
- [ ] **Step 5: Commit** `feat(contracts): legal discovery contract`

---

### Task 2: Persistence

**Files:**
- Modify: `apps/api/prisma/schema.prisma`
- Create: `apps/api/prisma/migrations/20261209010000_legal_discovery/migration.sql` (new forward migration only; never edit applied ones)
- Test: `apps/api/src/modules/legal-discovery/infrastructure/legal-discovery.persistence.postgres.spec.ts`

**Interfaces:**
- Produces Prisma models and enums (members `SCREAMING_SNAKE_CASE`, matching Task 1 values): `LegalDiscoveryCandidate` (unique `candidateKey`; `sourceRefs` Json array of `{source, externalId, url}`; `importUrl`; `status`; `relevanceScore`; `matchedReasons` Json; metadata fields from `RawCandidate`; `decidedBy`, `decidedAt`, `importedDocumentRowId?`, `failureCode?`; `discoveredAt`); `LegalDiscoveryJobState` (unique `[source, jobKind]`; `cursor`, `lastSuccessAt`, `lastFailureAt`, `lastFailureCode`); `LegalDocumentObservation` (unique `documentId`; `effectStatus`, `contentSha256`, `observedAt`); `LegalDocumentUpdateAlert` (unique `[documentId, fingerprint]`; `reason`, `status`, `detail` Json, `acknowledgedBy?`, `acknowledgedAt?`, `createdAt`).
- Produces `apps/api/src/modules/legal-discovery/infrastructure/discovery-status.mapper.ts`: `toPrismaCandidateStatus(c: LegalDiscoveryCandidateStatus)` and `fromPrismaCandidateStatus(p)` (and the same pair for alert status, source, job kind).

- [ ] **Step 1: Write failing postgres spec:** `rejects two candidates with the same candidateKey`; `rejects two alerts with the same documentId and fingerprint`; `mapper round-trips every candidate status`.
- [ ] **Step 2: Run the spec through `rtk pnpm --dir apps/api run test:db -- legal-discovery.persistence`; expect FAIL.**
- [ ] **Step 3: Add the models/enums, generate the migration with `rtk pnpm --dir apps/api exec prisma migrate dev --name legal_discovery --create-only` against a disposable DB, and write the mapper.**
- [ ] **Step 4: Run the spec; expect PASS. Run `rtk pnpm run typecheck`.**
- [ ] **Step 5: Commit** `feat(api): legal discovery persistence`

---

### Task 3: Relevance filter (Python, pure)

**Files:**
- Create: `deepagents/config/legal_discovery_relevance.json`, `deepagents/tools/legal/discovery/{__init__,models,relevance}.py`
- Test: `deepagents/tests/test_legal_discovery_relevance.py`

**Interfaces:**
- Produces `models.py` frozen dataclasses: `RawCandidate(source, external_id, document_number: str|None, title, document_type: str|None, issuing_body: str|None, issued_date: str|None, effective_date: str|None, source_url)`; `DiscoveryPage(candidates: tuple[RawCandidate, ...], next_cursor: str|None)`; `UpdateObservation(document_id, effect_status: str, content_sha256: str)`.
- Produces `relevance.py`: `@dataclass(frozen=True) RelevanceResult(score: float, reasons: tuple[str, ...], passed: bool)`; `RelevanceFilter.from_file(path: Path) -> RelevanceFilter`; `RelevanceFilter.evaluate(candidate: RawCandidate) -> RelevanceResult`. Matching is accent- and case-insensitive (`Đ`→`d`). Config JSON keys: `keywordGroups` (name → keywords, with weights), `documentTypes`, `issuingBodies`, `threshold`. Seed groups: technology, AI, data protection, cybersecurity, electronic transactions.

- [ ] **Step 1: Write failing tests:** `evaluate passes "Luật Trí tuệ nhân tạo" with an AI reason`; `evaluate matches regardless of diacritics ("tri tue nhan tao")`; `evaluate fails an agriculture decree below threshold`; `evaluate returns the matched group names as reasons`; `from_file rejects a config missing threshold`.
- [ ] **Step 2: Run `cd deepagents && rtk uv run pytest tests/test_legal_discovery_relevance.py -v`; expect FAIL.**
- [ ] **Step 3: Implement. Normalize with `unicodedata` NFD plus explicit `đ→d`; score is the sum of matched group weights, capped at 1.0.**
- [ ] **Step 4: Run the tests; expect PASS.**
- [ ] **Step 5: Commit** `feat(legal-discovery): relevance filter and models`

---

### Task 4: Polite HTTP client, adapter interface, Công báo adapter

**Files:**
- Create: `deepagents/tools/legal/discovery/http_client.py`, `adapters/{__init__,base,congbao}.py`
- Test: `deepagents/tests/test_legal_discovery_congbao.py`, `deepagents/tests/test_legal_discovery_http_client.py`

**Interfaces:**
- Consumes: Task 3 models; fixtures from Task 0.
- Produces `http_client.py`: `PoliteHttpClient(allowed_hosts: frozenset[str], max_bytes: int, min_interval_seconds: float, user_agent: str, session: requests.Session | None = None)` with `get(url: str, *, expected_content_types: tuple[str, ...]) -> bytes`; raises `SourceUnavailableError` (retryable: timeouts, 429, 5xx after backoff) and `SourceRejectedError` (non-retryable: host not allowlisted, non-HTTPS, too large, wrong content type).
- Produces `adapters/base.py`: `class LegalSourceAdapter(Protocol)`: `source: str`; `discover(self, cursor: str | None) -> DiscoveryPage`; `check_update(self, document_ref: str) -> UpdateObservation`.
- Produces `adapters/congbao.py`: `CongBaoAdapter(client: PoliteHttpClient)` implementing the protocol. `discover` parses the RSS; takes the number from the RSS fields or the title, and only if absent fetches the item's detail page once; the cursor is the newest `pubDate` seen; items at or before the cursor are skipped. `check_update(document_ref)` takes the library document's Công báo `sourceUrl`, reads the effect status the page shows (vocabulary `SOURCE_EFFECT_STATUS_NAMES` in `crawl_congbao_docx.py`) and hashes the normalized document text from the same representation every time. If recon (d) finds the page shows no effect status, the Công báo `CHECK_LIBRARY` job defaults to disabled in Task 9 and this method raises `SourceRejectedError("CONGBAO_CHECK_UNSUPPORTED")`.

- [ ] **Step 1: Write failing tests:** `get rejects a host outside the allowlist`; `get rejects http`; `get raises SourceRejectedError when the body exceeds max_bytes`; `get retries a 503 with backoff then raises SourceUnavailableError`; `get enforces min_interval_seconds between calls` (inject a fake clock); `discover parses every item of congbao_rss.xml`; `discover skips items at or before the cursor`; `discover keeps an item with no number (document_number is None)`; `discover fetches the detail page only for items without a number`; `discover raises SourceRejectedError when the body is HTML not RSS`.
- [ ] **Step 2: Run the two test files; expect FAIL.**
- [ ] **Step 3: Implement. Reuse the `requests` retry/adapter setup of `crawl_congbao_docx.py`, parse XML with `defusedxml`. User-Agent default is a generic string such as `legal-discovery/1.0`.**
- [ ] **Step 4: Run the tests; expect PASS.**
- [ ] **Step 5: Commit** `feat(legal-discovery): polite client and Cong bao adapter`

---

### Task 5: VBPL adapter

**Files:**
- Create: `deepagents/tools/legal/discovery/adapters/vbpl.py`
- Test: `deepagents/tests/test_legal_discovery_vbpl.py`

**Interfaces:**
- Consumes: Task 4 `PoliteHttpClient`, `LegalSourceAdapter`; recon decisions (Task 0 `VBPL_DISCOVERY`).
- Produces: `VbplAdapter(client: PoliteHttpClient)`. `check_update(document_ref)` always: `document_ref` is the library document's `sourceUrl`; locate the gateway ID as `crawl_vbpl_document.py` does; return `UpdateObservation(document_id, effect_status, content_sha256)` where the hash is over the normalized text from the same representation every time. `discover(cursor)`: if recon says BUILD, implement against the recorded listing; if SKIP, raise `SourceRejectedError("VBPL_DISCOVERY_UNSUPPORTED")`, and Task 6 never schedules that job.

- [ ] **Step 1: Write failing tests:** `check_update returns the effect status from the vbpl_document fixture`; `check_update hash is stable for the same document fetched twice`; `check_update hash changes when the fixture text changes`; `check_update rejects a sourceUrl outside vbpl.vn`; and, only if BUILD, `discover parses the listing fixture` and `discover resumes after the cursor`.
- [ ] **Step 2: Run `rtk uv run pytest tests/test_legal_discovery_vbpl.py -v`; expect FAIL.**
- [ ] **Step 3: Implement against the fixtures; factor shared parsing from `crawl_vbpl_document.py` by import, do not copy it.**
- [ ] **Step 4: Run the tests; expect PASS.**
- [ ] **Step 5: Commit** `feat(legal-discovery): VBPL adapter`

---

### Task 6: Worker boundary and API client

**Files:**
- Create: `deepagents/tools/legal/discovery/boundary.py`
- Modify: `deepagents/tools/common/capabilities/agent_runtime/invocation.py` (add boundary), `deepagents/tools/common/capabilities/platform/api_client.py` (add methods)
- Test: `deepagents/tests/test_legal_discovery_boundary.py`; update any manifest/queue-binding test that enumerates `AGENT_INVOCATION_BOUNDARIES` (`rtk rg "AGENT_INVOCATION_BOUNDARIES|invocation_boundary_manifest" deepagents/tests`)

**Interfaces:**
- Consumes: Tasks 3-5; Task 1 command payload `{source, jobKind}`; Task 7 endpoints (paths fixed below).
- Produces `WorkerApiClient` methods, each using the worker API key header: `get_discovery_job_state(source: str, job_kind: str) -> dict` (`GET /internal/legal-discovery/job-state`); `post_discovery_page(payload: dict) -> dict` (`POST /internal/legal-discovery/pages`); `post_discovery_failure(payload: dict) -> dict` (`POST /internal/legal-discovery/failures`); `list_library_documents_for_check(source: str) -> list[dict]` (`GET /internal/legal-discovery/library-documents`); `post_document_observation(payload: dict) -> dict` (`POST /internal/legal-discovery/observations`).
- Produces `LegalDiscoveryBoundary(AgentBoundaryBase)` with `source_event = "cron.legal-discovery.run.v1"`, `requires_rbac = False`, `retry_delays_seconds = (60, 300, 1800)`, `handle(message, correlationId) -> dict`. Registered as `AgentInvocationBoundary("legal_discovery_requested", "tools.legal.discovery.boundary:LegalDiscoveryBoundary", "legal.legal-discovery", "cron.legal-discovery.run.v1")`.
- Behavior: `DISCOVER` reads job state, calls `adapter.discover(cursor)`, evaluates each candidate with `RelevanceFilter`, posts one page (candidates and `nextCursor` together). `CHECK_LIBRARY` lists library documents for the source, calls `check_update` per document and posts observations; a failure on one document is recorded and skipped. A `SourceUnavailableError` is retryable and posts a failure record; a `SourceRejectedError` is a `NonRetryableAgentBoundaryError` and posts a failure record. The kill switch lives only in the API scheduler (Task 9); the boundary has no second flag.

- [ ] **Step 1: Write failing tests** with a fake API client and fake adapters: `DISCOVER posts candidates and nextCursor in one call`; `DISCOVER posts passedFilter=false for a candidate below threshold`; `DISCOVER on SourceUnavailableError posts a failure and re-raises as retryable`; `DISCOVER never posts a cursor when the adapter fails`; `CHECK_LIBRARY skips a document whose check fails and still posts the others`; `boundary_bindings contains the legal_discovery_requested queue`.
- [ ] **Step 2: Run the new test and the manifest tests; expect FAIL.**
- [ ] **Step 3: Implement the boundary and API client methods; build the adapter and `PoliteHttpClient` from worker config (allowed hosts, rate limit) in one factory function `build_adapter(source: str, config) -> LegalSourceAdapter`.**
- [ ] **Step 4: Run `rtk uv run pytest tests/test_legal_discovery_boundary.py tests/test_agent_runtime_rabbitmq_consumer.py -v`; expect PASS. Run `rtk pnpm run check:security:python`.**
- [ ] **Step 5: Commit** `feat(legal-discovery): worker boundary`

---

### Task 7: API worker-facing ingestion

**Files:**
- Create under `apps/api/src/modules/legal-discovery/`: `legal-discovery.module.ts`, `domain/legal-document-number.ts`, `application/services/legal-discovery-ingestion.service.ts`, `application/services/legal-document-observation.service.ts`, `presentation/http/legal-discovery-worker.controller.ts`
- Modify: `apps/api/src/app.module.ts` (register module); export what is needed from `LegalSourceModule`
- Test: `domain/legal-document-number.spec.ts`, `application/services/legal-discovery-ingestion.service.spec.ts`, `legal-document-observation.service.spec.ts`, `legal-discovery-worker.controller.spec.ts`

**Interfaces:**
- Consumes: Tasks 1, 2.
- Produces `normalizeLegalDocumentNumber(raw: string): string | null`: trims, removes diacritics (`Đ`→`D`), uppercases, turns `/` and whitespace into `-`, returns `null` when no `<number>-<year>-<suffix>` shape can be read. Check `document-graph.ts` `legalDocumentIdentifiers` first and reuse a shared helper if it already does this.
- Produces `LegalDiscoveryIngestionService`: `recordPage(input: {source, jobKind, candidates, nextCursor, correlationId}): Promise<{created: number; merged: number; skipped: number}>` (one transaction: upsert candidates and advance cursor and `lastSuccessAt`); `recordFailure(input: {source, jobKind, failureCode}): Promise<void>` (never touches cursor); `getJobState(source, jobKind): Promise<JobState>`; `listLibraryDocumentsForCheck(source): Promise<LibraryDocumentForCheck[]>` (documents of the ACTIVE version whose `sourceUrl` host belongs to the source).
- Candidate rules in `recordPage`: key = normalized number, else `${source}:${externalId}`; same key from another source merges the source ref and keeps Công báo as `importUrl` (later changed: the VBPL address wins, see the VBPL backfill plan); skip when a library document in any version matches by normalized `documentId` or by `sourceUrl`; never move a `DISMISSED`/`IMPORTED`/`APPROVED` candidate back; `passedFilter=false` stores `FILTERED_OUT`; a re-posted identical page changes nothing.
- Produces `LegalDocumentObservationService.record(input: {documentId, source, effectStatus, contentSha256}): Promise<{alertCreated: boolean}>`: first observation is baseline for the hash, but still compares `effectStatus` with the library document's `sourceEffectStatus`; alert fingerprint is a hash of `(reason, observed state)`.
- Worker controller, guarded by `WorkerApiKeyGuard` like `legal-source-ingestion.controller.ts`, mounts `internal/legal-discovery`: `GET job-state`, `POST pages`, `POST failures`, `GET library-documents`, `POST observations`; request bodies validated with Task 1 schemas.

- [ ] **Step 1: Write failing tests:** `normalizeLegalDocumentNumber maps "134/2025/QH15" and "134-2025-QH15" to the same key`; `...maps "33/2026/QĐ-TTg" to "33-2026-QD-TTG"`; `...returns null for "Công văn"`; `recordPage merges a Cong bao and a VBPL item with the same number into one candidate with two source refs`; `recordPage keeps a candidate without a number under SOURCE:externalId`; `recordPage skips a law already in the library by documentId`; `recordPage skips a law already in the library by sourceUrl`; `recordPage does not resurrect a DISMISSED candidate`; `recordPage stores FILTERED_OUT when passedFilter is false`; `recordPage is idempotent for the same page`; `recordPage advances the cursor in the same transaction (a failure after upsert rolls back the cursor)`; `recordFailure leaves the cursor and lastSuccessAt unchanged`; `observation record creates an alert when effectStatus differs from the library sourceEffectStatus`; `observation record alerts once for the same change observed twice`; `observation record treats the first hash as baseline without an alert`; `observation record alerts when the hash differs from the previous observation`; `worker controller rejects a request without the worker API key`.
- [ ] **Step 2: Run the specs with the Jest command from Global Constraints; expect FAIL.**
- [ ] **Step 3: Implement the services and controller with five-heading JSDoc on each business function; audit actor `LEGAL_DISCOVERY_SYSTEM_ACTOR`.**
- [ ] **Step 4: Run the specs; expect PASS. Run `rtk pnpm run check:business-logic-docs`.**
- [ ] **Step 5: Commit** `feat(api): legal discovery ingestion`

---

### Task 8: API admin operations

**Files:**
- Create: `apps/api/src/modules/legal-discovery/application/services/legal-discovery-review.service.ts`, `presentation/http/legal-discovery-admin.controller.ts`
- Test: `legal-discovery-review.service.spec.ts`, `legal-discovery-admin.controller.spec.ts`, `legal-discovery-approval.integration.spec.ts` (postgres)

**Interfaces:**
- Consumes: Tasks 1, 2, 7; `LegalSourceManagementService.createNextVersion` (returns the open DRAFT or creates one) and `LegalSourceDocumentService.importFromUrl({versionId, actorId, correlationId, request: {url}})`.
- Produces `LegalDiscoveryReviewService`: `listCandidates(filter: {status?, limit, cursor?})`; `approve(input: {candidateId, actorId, correlationId}): Promise<CandidateView>` (claims `PENDING_REVIEW`/`FILTERED_OUT`/`IMPORT_FAILED` → `APPROVED`, gets-or-creates the DRAFT, imports `importUrl`, then `IMPORTED` with `importedDocumentRowId`, or `IMPORT_FAILED` with the rejection code; never activates a version); `dismiss(...)`; `promote(...)` (`FILTERED_OUT` → `PENDING_REVIEW`); `listAlerts(filter)`; `acknowledgeAlert(...)`; `listSourceStatus()` (job states per source and job kind). Every decision writes an audit event with the admin as actor.
- Produces admin controller at `admin/legal-discovery`, same `RbacGuard` + `@RequireRoles(AUTH_USER_ROLES.admin)` as `LegalSourceAdminController`: `GET candidates`, `POST candidates/:id/approve`, `POST candidates/:id/dismiss`, `POST candidates/:id/promote`, `GET alerts`, `POST alerts/:id/acknowledge`, `GET sources/status`. The approve response includes the target DRAFT version id so the UI can name it.

- [ ] **Step 1: Write failing tests:** `approve imports into the open DRAFT and marks IMPORTED`; `approve creates a DRAFT from the default base version when none is open`; `approve never calls activate`; `approve marks IMPORT_FAILED with the rejection code when import is rejected`; `approve on an already IMPORTED candidate fails with CANDIDATE_STATE_INVALID`; `two concurrent approvals of different candidates with no DRAFT end in one shared DRAFT` (postgres integration); `dismiss then approve fails with CANDIDATE_STATE_INVALID`; `promote only accepts FILTERED_OUT`; `acknowledgeAlert is idempotent`; `non-admin gets 403 on every route`; `failure responses use the problem envelope with matching status`.
- [ ] **Step 2: Run the specs; expect FAIL.**
- [ ] **Step 3: Implement. Use a conditional update (`updateMany` on the allowed source statuses) as the claim so a double click cannot import twice.**
- [ ] **Step 4: Run the unit specs and `rtk pnpm --dir apps/api run test:db -- legal-discovery`; expect PASS. Run `rtk pnpm run check:business-logic-docs`.**
- [ ] **Step 5: Commit** `feat(api): legal discovery admin review`

---

### Task 9: Scheduler

**Files:**
- Create: `apps/api/src/modules/legal-discovery/infrastructure/scheduling/legal-discovery-scheduler.service.ts`
- Modify: `apps/api/src/config/config.ts` (config keys), `packages/contracts/src/outbox` aggregate type list if it is a closed set, `legal-discovery.module.ts`
- Test: `legal-discovery-scheduler.service.spec.ts`

**Interfaces:**
- Consumes: Task 1 `LEGAL_DISCOVERY_RUN_COMMAND`, `runCommandPayloadSchema`; `OutboxRepository.enqueue(input: OutboxMessageInput)` (`aggregateType`, `aggregateId`, `eventType`, `payload`, `idempotencyKey`).
- Produces `LegalDiscoveryScheduler` following `BillingReconciliationSweeperService`: `onModuleInit` starts one timer per enabled job; `tick(source, jobKind, now: Date): Promise<void>` enqueues one command whose `idempotencyKey` is `${source}:${jobKind}:${intervalBucket}` so several API instances enqueue once. Config keys `legalDiscovery.enabled` (default `false`) and per job `legalDiscovery.<congBao|vbpl>.<discover|checkLibrary>.{enabled,intervalMs}`; defaults 6 h Công báo discover, 24 h VBPL discover (only if recon says BUILD), 24 h `checkLibrary` per source.

- [ ] **Step 1: Write failing tests:** `tick enqueues cron.legal-discovery.run.v1 with source and jobKind`; `tick in the same interval bucket twice produces one outbox message`; `onModuleInit starts no timer when legalDiscovery.enabled is false`; `onModuleInit skips a disabled job`; `a tick that throws does not stop later ticks`.
- [ ] **Step 2: Run the spec; expect FAIL.**
- [ ] **Step 3: Implement; add the config keys with the defaults above and document them in the deploy env docs where the billing sweeper keys are documented.**
- [ ] **Step 4: Run the spec; expect PASS.**
- [ ] **Step 5: Commit** `feat(api): legal discovery scheduler`

---

### Task 10: Admin web page

**Files:**
- Create: `apps/web/src/app/(admin)/admin/legal-discovery/page.tsx`; `apps/web/src/app/api/admin/legal-discovery/{candidates,alerts,sources}/route.ts` (and `[id]/{approve,dismiss,promote,acknowledge}` routes); `apps/web/src/lib/server/legal-discovery-proxy.ts`; `apps/web/src/lib/api/legal-discovery-queries.ts`; `apps/web/src/features/legal-discovery/components/molecules/{candidate-row,alert-row,source-status-strip,approve-candidate-dialog}.tsx`, `components/organisms/legal-discovery-page.tsx`; `features/legal-discovery/config/legal-discovery.config.ts`; i18n keys in `packages/i18n/src/locales` (en and vi); mocks under `apps/web/src/public/assets/mocks/legal-discovery/*.json`
- Modify: admin navigation to link the page (find where `legal-source-versions` is linked); `apps/web/src/lib/server/legal-source-proxy.ts` pattern is the model for the proxy
- Test: `apps/web/tests/legal-discovery-page.test.ts` (match how neighboring `tests/*.test.ts` render and mock)

**Interfaces:**
- Consumes: Task 8 endpoints and Task 1 view schemas (BFF validates responses with them).
- Produces: a page with two tabs, **Candidates** (status filter default `PENDING_REVIEW`, rows show title, number, source badges, matched reasons, approve and dismiss; `FILTERED_OUT` rows offer promote) and **Alerts** (acknowledge); a header strip with each source's last successful run and last failure code, read-only; the approve dialog names the target DRAFT before confirming and shows `IMPORT_FAILED` with a retry. Query hooks `useLegalDiscoveryCandidates`, `useLegalDiscoveryAlerts`, `useLegalDiscoverySourceStatus`, `useApproveCandidate`, `useDismissCandidate`, `usePromoteCandidate`, `useAcknowledgeAlert` (invalidate their lists).

- [ ] **Step 1: Write failing web tests:** `renders the empty state when there are no candidates`; `renders the loading and error states`; `shows matched reasons and both source badges for a merged candidate`; `approve dialog names the target draft version`; `an IMPORT_FAILED candidate shows retry`; `acknowledging an alert removes it from the open list`; `all visible copy comes from i18n keys` (no literal strings; keys exist in en and vi).
- [ ] **Step 2: Run the web test from `rtk pnpm run test:web`-style command used by neighbors; expect FAIL.**
- [ ] **Step 3: Implement. Reuse existing atoms and molecules (badges, empty state, dialog) before adding new ones; no `-[` Tailwind arbitrary values where a built-in exists.**
- [ ] **Step 4: Run the web tests, `rtk pnpm run typecheck`, `rtk rg -n -- '-\[' <changed tsx>`; expect PASS and no built-in-equivalent arbitrary values.**
- [ ] **Step 5: Commit** `feat(web): legal discovery admin page`

---

### Task 11: End-to-end check and gates

**Files:**
- Create: `apps/api/test/legal-discovery.e2e-spec.ts`
- Modify: `docs/implementation/legal-source-management-implementation.md` (add a "Discovery" section), `.env`/deploy docs for the new config keys

**Interfaces:**
- Consumes: Tasks 1-10.

- [ ] **Step 1: Write the failing e2e test:** a worker-key `POST pages` with one Công báo and one VBPL item of the same law produces one `PENDING_REVIEW` candidate; an admin `approve` puts the document in the open DRAFT and the ACTIVE version is unchanged; a worker `POST observations` with a changed effect status creates one alert, repeated, still one.
- [ ] **Step 2: Run `rtk pnpm --dir apps/api test:e2e -- legal-discovery`; expect FAIL, then fix integration gaps until PASS.**
- [ ] **Step 3: Run the full gates:** `rtk pnpm run lint`, `rtk pnpm run check:architecture`, `rtk pnpm run check:dead-code`, `rtk pnpm run check:business-logic-docs`, `rtk pnpm run test:business-logic-docs`, `cd deepagents && rtk uv run pytest`; each exits 0.
- [ ] **Step 4: Run the literal-union and enum search from Global Constraints over changed files; expect no matches in new code.**
- [ ] **Step 5: Commit** `docs: legal discovery implementation notes and e2e`
