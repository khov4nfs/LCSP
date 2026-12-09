# VBPL Backfill and Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an administrator load existing laws from the national legal database (VBPL) into the review queue with a resumable, polite scan, and import an approved VBPL law into the open DRAFT straight from VBPL, with no PDF.

**Architecture:** A new job kind `BACKFILL` (source `VBPL`) runs one batch per worker command; the API chains the next batch while the run state is `RUNNING`. A batch reads one sitemap file, pre-filters URLs by title slug, reads the gateway for the matches and posts candidates plus the cursor in one call. Approval of a VBPL candidate goes through `importFromUrl`, which recognizes a VBPL portal URL and imports a fixed HTML snapshot built from the gateway JSON.

**Tech Stack:** NestJS + Prisma (Postgres), zod contracts in `packages/contracts`, Python worker (`deepagents/tools/legal/discovery`), Next.js admin page with TanStack Query, `@lcsp/i18n`.

**Spec:** `docs/superpowers/specs/2026-12-09-vbpl-backfill-design.md` (builds on `2026-12-09-legal-discovery-design.md`; this branch already contains the discovery feature it extends).

## Global Constraints

- Contract value sets are `as const` objects in `packages/contracts`, SCREAMING_SNAKE_CASE, no enums or literal unions; Prisma enum members are SCREAMING_SNAKE_CASE too. Raw values never repeat in `apps/api` or `apps/web`.
- Every new or changed business function carries the five-heading comment (Business purpose / Business rules / Execution flow / Failure cases / Side effects); gate: `pnpm run check:business-logic-docs`. Never regenerate the baseline.
- All customer-facing copy is an `@lcsp/i18n` key in both `en` and `vi` (`packages/i18n/src/locales/{en,vi}/legal-discovery.ts`, same shape); no raw enum, id, UUID, hash or URL on screen. Web follows Atomic Design (`features/legal-discovery/components/{molecules,organisms}`), Tailwind v4.3 built-in utilities only, `config/`, `types/`, `utils/` siblings.
- API envelope `{ ok, data }` / problem; new routes go into `apps/api/src/app.routes.allowlist.json` (sorted); admin routes use `RbacGuard` + `RequireRoles(admin)`, worker routes `WorkerApiKeyGuard`.
- Politeness (existing, unchanged): https only, no redirects, at most 1 request per 2 s per source, 1 in flight, 20 MB response cap, 3 retries with backoff. Backfill is off unless `LEGAL_DISCOVERY_VBPL_BACKFILL_ENABLED=true` (default false). Discovery never changes the library without an administrator decision.
- Commit subjects: `type(scope): LCSP-446 <subject>`; end every commit message with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Never commit `deepagents/uv.lock` (`git checkout -- deepagents/uv.lock` after any `uv run`). `rtk` is not installed here; run commands without it.
- Test-driven: each task writes the failing test first and watches it fail.

**Test commands** (run from `apps/api` unless noted; Postgres test DB on port 55432):
- API unit/postgres: `DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:55432/lcsp_api_test?schema=public' NODE_OPTIONS=--experimental-vm-modules pnpm exec jest --config ./jest.config.ts <path>`
- Python: `cd deepagents && uv run pytest <file> -q`
- Web: after `pnpm run build:runtime-packages` (repo root), `TSX_TSCONFIG_PATH=../web/tsconfig.test.json pnpm --dir ../web exec node --experimental-test-module-mocks --import tsx --test --test-concurrency=1 tests/admin-legal-discovery-ui.test.tsx`
- Typecheck (repo root): `NODE_OPTIONS=--max-old-space-size=6144 pnpm exec tsc -b`

## Review Focus

Failure modes the spec implies but the task tests would not otherwise exercise (each gets a test in the named task):

1. **A library version holds at most 100 documents** (`LEGAL_SOURCE_LIMITS.maxDocumentsPerVersion`). Approving a 101st candidate must end as `IMPORT_FAILED` with `LEGAL_SOURCE_DOCUMENT_LIMIT_REACHED` shown in plain words and a retry that works after the draft is activated. (Task 7 copy test; Task 2 keeps the existing failure mapping.)
2. **Worker dies mid-batch or the page is posted twice**: re-posting the same page changes nothing and the cursor never moves without its candidates; Start on a RUNNING run with no progress for 30 minutes re-queues from the cursor. (Task 3)
3. **Two administrators press Start at once, or Stop during a batch**: exactly one command is queued; after Stop the next chained command is not queued and a command already in flight does no work. (Task 3, Task 6)
4. **A gateway document that is empty, has an unexpected JSON shape or a huge body**: skipped and counted during the scan; at approval it becomes `IMPORT_FAILED` with a plain reason, never a crash and never a truncated document. (Task 4, Task 5)
5. **Sitemap files containing non-document URLs, percent-encoded or very long slugs, or a changed layout**: non-document URLs ignored; a file with no document URLs or not XML stops the run with its own failure code instead of finishing with zero results. (Task 5)

---

### Task 1: Contracts, Prisma model and configuration

**Files:**
- Modify: `packages/contracts/src/legal-discovery/constants.ts`, `packages/contracts/src/legal-discovery/schemas.ts`, `packages/contracts/src/audit/export.ts`, `packages/contracts/src/legal-source/management.ts` (import rejection reasons), `packages/contracts/test/legal-discovery.spec.ts`
- Modify: `apps/api/prisma/schema.prisma` (append-only edits, do not run `prisma format`), create `apps/api/prisma/migrations/20261209020000_legal_discovery_backfill/migration.sql`
- Modify: `apps/api/src/modules/legal-discovery/infrastructure/discovery-status.mapper.ts`, `apps/api/src/config/{config.ts,config.types.ts,config.spec.ts}`

**Interfaces:**
- Produces (contracts): `LEGAL_DISCOVERY_JOB_KINDS.backfill = "BACKFILL"`; `LEGAL_DISCOVERY_RUN_STATES = { running: "RUNNING", stopped: "STOPPED", finished: "FINISHED" }` + `LegalDiscoveryRunState`; error codes `BACKFILL_DISABLED`, `BACKFILL_ALREADY_RUNNING`; audit types `legalDiscoveryBackfillStarted`, `legalDiscoveryBackfillStopped`; import rejection reason `SOURCE_RESPONSE_INVALID`.
- Produces (schemas): `backfillProgressSchema = { scannedUrls, gatewayReads, candidatesFound, skippedDocuments: int ≥ 0, fileIndex: int 1–4 }` and `BackfillProgress`; `discoveryPageRequestSchema` gains optional `progress: { scannedUrls, gatewayReads, skippedDocuments }` (batch deltas) and `finished: boolean` (default false); `rawCandidateSchema` gains `effectStatus: string (max 200) | null` (default null); `jobStateSchema` gains `runState: LegalDiscoveryRunState | null`, `progress: BackfillProgress | null`, `progressAt: string | null`; `sourceStatusListSchema` gains `backfillEnabled: boolean`; `candidateListQuerySchema` gains optional `source`.
- Produces (API config): `LegalDiscoveryConfig.vbplBackfillEnabled: boolean` from `LEGAL_DISCOVERY_VBPL_BACKFILL_ENABLED`, default `false`.
- Produces (Prisma): enum `LegalDiscoveryJobKind` gains `BACKFILL`; enum `LegalDiscoveryRunState { RUNNING STOPPED FINISHED }`; `LegalDiscoveryJobState` gains `runState LegalDiscoveryRunState?`, `runStartedAt DateTime?`, `progress Json?`, `progressAt DateTime?`; mapper functions `toPrismaRunState` / `fromPrismaRunState`.

- [ ] **Step 1: Write failing tests.** In `legal-discovery.spec.ts`: the new schemas parse a valid object and reject a negative counter and a `fileIndex` of 5; `rawCandidateSchema` accepts a candidate without `effectStatus` (defaults to null); `jobStateSchema` accepts a state with `runState: null`. In `config.spec.ts`: `legalDiscovery.vbplBackfillEnabled` is `false` by default and `true` when the env var is `"true"` (the existing full-object equality assertion must be updated deliberately).
- [ ] **Step 2: Run them; expect FAIL** (missing exports/keys).
- [ ] **Step 3: Implement** the contract constants and schemas, the Prisma changes and a hand-written migration (generate with `pnpm exec prisma migrate diff --from-schema <old> --to-schema <new> --script`, as Task 2 of the previous plan did), the mapper functions, the config key, and run `pnpm exec prisma generate`.
- [ ] **Step 4: Rebuild and run** `pnpm run build:runtime-packages`, the contracts spec and `src/config`; expect PASS. Run `pnpm run check:contracts`.
- [ ] **Step 5: Commit** `feat(contracts): LCSP-446 backfill job kind, run state and progress contracts`.

### Task 2: Ingestion rules: effect-status filter, VBPL-first import URL, source filter

**Files:**
- Modify: `apps/api/src/modules/legal-discovery/application/services/legal-discovery-ingestion.service.ts` (`recordCandidate`, `mergeIntoExisting`), `.../legal-discovery-review.service.ts` (`listCandidates`), `.../presentation/http/legal-discovery-admin.controller.ts` (pass `source`)
- Test: the two services' existing `*.postgres.spec.ts` files

**Interfaces:**
- Consumes: Task 1 contracts; `classifyEffectStatus(raw: string): LegalDiscoveryEffectState | null` from `domain/effect-state.ts`.
- Produces: a candidate carrying a non-null `effectStatus` is stored only when its classified state is `IN_FORCE`, `PARTLY_EXPIRED` or `NOT_YET_IN_FORCE`; otherwise it is counted in `skipped` and not stored (a null `effectStatus`, as from Công báo, is never filtered). When both sources hold a law the candidate's `importUrl` is the VBPL URL. `listCandidates` filters by `source` (a candidate qualifies when any `sourceRefs` entry has that source).

- [ ] **Step 1: Write failing postgres tests:** (a) VBPL candidate with `effectStatus` "Hết hiệu lực toàn bộ", with "Ngưng hiệu lực" and with an unrecognized text are skipped and not stored; "Còn hiệu lực", "Hết hiệu lực một phần" and "Chưa có hiệu lực" are stored; (b) Công báo first then VBPL → `importUrl` is the VBPL URL and both refs are kept; VBPL first then Công báo → `importUrl` stays VBPL; (c) `listCandidates({source: VBPL})` returns only candidates with a VBPL reference, `{source: CONG_BAO}` the others, and keyset paging still returns `nextCursor`.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement.** Document the changed rules in the existing business-rule comments (the Công báo-preferred sentence in `recordPage`/`mergeIntoExisting` is replaced). Use a JSON containment filter on `sourceRefs` for `source`.
- [ ] **Step 4: Run** `src/modules/legal-discovery`; expect PASS.
- [ ] **Step 5: Commit** `feat(api): LCSP-446 filter backfill candidates by effect, prefer the VBPL import address`.

### Task 3: Backfill run control (start, stop, stall, chaining) and worker endpoints

**Files:**
- Create: `apps/api/src/modules/legal-discovery/application/services/legal-discovery-backfill.service.ts` (+ `.postgres.spec.ts`)
- Modify: `legal-discovery-ingestion.service.ts` (`recordPage`, `recordFailure`, `getJobState`, `listJobStates`), `legal-discovery.module.ts`, `presentation/http/legal-discovery-admin.controller.ts` (+ its spec), `apps/api/src/app.routes.allowlist.json`, `apps/api/src/modules/legal-discovery/config/legal-discovery-jobs.config.ts`

**Interfaces:**
- Consumes: Task 1 (contracts, Prisma, config); `OutboxRepository.enqueue(input, tx?)`; `LEGAL_DISCOVERY_RUN_COMMAND`.
- Produces: `LegalDiscoveryBackfillService.start(input: { actorId: string; correlationId: string }): Promise<JobState>`, `.stop(input: same): Promise<JobState>`, `.afterPage(tx: Prisma.TransactionClient, input: { nextCursor: string | null; finished: boolean; progress?: PageProgress; correlationId: string }): Promise<void>`. Admin routes `POST admin/legal-discovery/backfill/start` and `.../backfill/stop` (both return the job state). `GET sources/status` now includes the BACKFILL job state and `backfillEnabled`. Worker `GET job-state` returns `runState`, `progress` (Task 6 relies on `runState`).
- Rules (spec §1.1, 1.4–1.8): Start is refused with `BACKFILL_DISABLED` (409) when the flag is off and with `BACKFILL_ALREADY_RUNNING` (409) when RUNNING with progress in the last 30 minutes; a RUNNING run with no progress for 30 minutes counts as stalled and Start re-queues from the cursor; STOPPED resumes from the cursor; FINISHED resets cursor and progress to start over; the claim is one conditional update so concurrent Starts queue one command. Command idempotency keys are unique per run and per cursor (include the run start time). `recordPage` for BACKFILL accumulates `progress`, stamps `progressAt`, sets FINISHED when `finished`, else queues the next command in the same transaction while the state is RUNNING. `recordFailure` for BACKFILL sets STOPPED (the failure code stays visible). The scheduler never schedules BACKFILL; the job is listed for status (`supported`) only while `vbplBackfillEnabled`.

- [ ] **Step 1: Write failing postgres tests** for each rule above, including: two simultaneous `start` calls queue exactly one outbox message; a page recorded while STOPPED queues nothing; the same page posted twice leaves progress counters and the queued command count unchanged (idempotent on the cursor); `finished: true` ends FINISHED and queues nothing; a recorded failure stops the run and keeps the cursor; the stall rule with a `progressAt` 31 minutes old; audit events written for start and stop; controller spec for the two routes (guards, envelope) and allowlist test.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement** the service and wire it into `recordPage` (inside its existing transaction), `recordFailure`, the controller, the module and the allowlist.
- [ ] **Step 4: Run** `src/modules/legal-discovery src/app.routes`; expect PASS.
- [ ] **Step 5: Commit** `feat(api): LCSP-446 resumable VBPL backfill run control`.

### Task 4: Importing a VBPL document at approval

**Files:**
- Create: `apps/api/src/modules/legal-source/domain/vbpl-document.ts` (+ `.spec.ts`), fixture reuse `deepagents/tests/fixtures/legal_discovery/vbpl_document.json` (copy into `apps/api/src/modules/legal-source/domain/__fixtures__/` for the TS tests)
- Modify: `apps/api/src/modules/legal-source/application/services/safe-url-fetcher.service.ts`, `.../legal-source-document.service.ts` (`importFromUrl`), their specs

**Interfaces:**
- Produces: `parseVbplPortalUrl(url: string): { gatewayId: string; gatewayUrl: string; slug: string } | null` (host `vbpl.vn`, path `/van-ban/chi-tiet/<slug>--<id>` with a numeric or UUID id; anything else returns null); `buildVbplSnapshot(gatewayJson: unknown, portalUrl: string): { html: string; title: string; effectStatus: string | null; effectiveDate: string | null }` (throws `ImportRejectedError(SOURCE_RESPONSE_INVALID)` for a bad shape and `RESPONSE_EMPTY` for empty content); `SafeUrlFetcherService.fetch(rawUrl: string, options?: { additionalContentTypes?: readonly string[] }): Promise<FetchedDocument>` (default behaviour unchanged).
- Behaviour: in `importFromUrl`, a VBPL portal URL is imported as: fetch `gatewayUrl` through the safe fetcher allowing `application/json`; build the snapshot; `addDocument` with `bytes` = UTF-8 HTML, `declaredType` `text/html`, `fileName` `<slug>.html` (cleaned), `origin` URL import, `sourceUrl` = the **portal URL**, provenance `{ requestedUrl: portal URL, finalUrl: gateway URL, retrievedAt, httpStatus, ... }`, `sourceEffectStatus` = gateway effect name (≤ 80 chars), `effectiveDate` from `effFrom`, `title` = number plus title (≤ 240 chars), default corpus role and structure profile `AUTO`. A snapshot over `maxDocumentBytes` fails with the existing too-large problem, never truncated. Other URLs behave exactly as before.

- [ ] **Step 1: Write failing tests:** `parseVbplPortalUrl` accepts numeric (`...--59419`) and UUID ids, rejects other hosts, `http://`, a path without `--<id>` and a lookalike host; `buildVbplSnapshot` on the recorded fixture returns HTML containing the title, number and content and the effect status text; empty content → `RESPONSE_EMPTY`; JSON missing `data` → `SOURCE_RESPONSE_INVALID`; the fetcher accepts a JSON response only when `application/json` is passed in `additionalContentTypes` (a JSON response without it is still `CONTENT_TYPE_NOT_ALLOWED`); `importFromUrl` with a VBPL portal URL calls `addDocument` with `sourceUrl` equal to the portal URL, media type HTML and the gateway effect status, with a fake fetcher; an oversized snapshot is rejected; a Công báo URL still takes the old path.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement.** Pin the gateway host in code next to the URL parser (the VBPL gateway is the only extra JSON host).
- [ ] **Step 4: Run** `src/modules/legal-source`; expect PASS. Also run the legal-source integration specs that use `importFromUrl`.
- [ ] **Step 5: Commit** `feat(api): LCSP-446 import approved VBPL documents from the gateway`.

### Task 5: Python backfill adapter (sitemap, slug pre-filter, gateway reads)

**Files:**
- Modify: `deepagents/tools/legal/discovery/adapters/vbpl.py`, `.../models.py`, `.../relevance.py`, `.../factory.py`, `deepagents/config/legal_discovery_relevance.json`, `deepagents/tools/legal/discovery/adapters/base.py` (protocol)
- Test: `deepagents/tests/test_legal_discovery_vbpl_backfill.py`; fixtures `deepagents/tests/fixtures/legal_discovery/{vbpl_sitemap_1.xml,vbpl_sitemap_nonxml.html}` (record 30–40 real URLs including numeric and UUID ids, site-page URLs and one percent-encoded slug)

**Interfaces:**
- Produces: `RawCandidate` gains `effect_status: str | None = None`; `BackfillBatch(candidates: tuple[RawCandidate, ...], next_cursor: str, finished: bool, scanned_urls: int, gateway_reads: int, skipped_documents: int)`; `VbplAdapter.backfill_batch(cursor: str | None, *, max_gateway_reads: int, relevance: RelevanceFilter) -> BackfillBatch` (cursor format `"<fileIndex>:<offset>"`, start `"1:0"`, files 1–4); `RelevanceFilter.matches_slug(slug: str) -> bool` (keyword groups only, hyphens read as spaces, accent-insensitive); config section `"backfill": { "excludedNumberSuffixes": ["UBND", "HDND"], "maxGatewayReads": 100, "maxConsecutiveFailures": 10 }` in the relevance JSON; `SOURCE_SETTINGS["VBPL"].allowed_hosts` gains `vbpl.vn`.
- Rules: only `/van-ban/chi-tiet/` URLs count; no slug match → skipped without a request; a match is read from the gateway, a document whose number suffix is a local-authority one is skipped, a malformed or empty gateway document is skipped and counted, the rest become candidates carrying the gateway's number, type, issuing agency, issue date, effective date and effect status, with the portal URL as `source_url` and the gateway id as `external_id`; the full relevance filter runs on the real metadata (rejects are still returned, `passed` false, to be stored as filtered out); the batch stops after `max_gateway_reads` and returns the cursor after the last URL examined; after `maxConsecutiveFailures` consecutive gateway failures raise `SourceUnavailableError("BACKFILL_TOO_MANY_FAILURES")`; a body that is not an XML `urlset`, or a file 1–4 with no document URLs, raises `SourceRejectedError("SITEMAP_SHAPE_CHANGED")`; `finished` is true when the end of file 4 is reached.

- [ ] **Step 1: Write failing tests** against fakes of `PoliteHttpClient` (like `test_legal_discovery_congbao.py`): slug pre-filter makes no gateway request for non-matching slugs; numeric and UUID ids both read; local-authority and malformed documents skipped and counted; budget stop and cursor arithmetic across two batches (resuming from the returned cursor yields the rest with no repeats); file rollover `1:` → `2:0`; finished flag at end of file 4; non-document and site-page URLs ignored; percent-encoded slug handled; consecutive-failure stop; `SITEMAP_SHAPE_CHANGED` for HTML body and for an empty `urlset`.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement** with `defusedxml` for the sitemap (as the Công báo adapter does).
- [ ] **Step 4: Run** the new file plus the existing `test_legal_discovery_*.py`; expect PASS. `git checkout -- deepagents/uv.lock`.
- [ ] **Step 5: Commit** `feat(discovery): LCSP-446 VBPL backfill adapter`.

### Task 6: Worker boundary and API client for BACKFILL

**Files:**
- Modify: `deepagents/tools/legal/discovery/boundary.py`, `deepagents/tools/common/capabilities/platform/api_client.py` (only if the job-state call needs new fields), `deepagents/tests/test_legal_discovery_boundary.py`

**Interfaces:**
- Consumes: Task 3 (`runState` in the job-state response, page request `progress` and `finished`), Task 5 (`backfill_batch`).
- Produces: `JOB_BACKFILL = "BACKFILL"` accepted only for source `VBPL`; `LegalDiscoveryBoundary._backfill(adapter, source, correlation_id) -> dict`; candidate payloads carry `effectStatus`.
- Rules: read the job state; when `runState` is not `RUNNING` return `{"status": "STOPPED", ...}` doing no work and posting nothing; otherwise run one batch and post its candidates (through `_postable_candidates`), the new cursor, `progress` deltas and `finished` in one `post_discovery_page` call; a transient source error or `SourceUnavailableError` records the failure (the API then stops the run) and returns FAILED; a rejected source records the failure and raises non-retryable; API 4xx/5xx handling is the existing one.

- [ ] **Step 1: Write failing tests:** BACKFILL for CONG_BAO is rejected as an invalid command; a stopped run posts nothing and makes no adapter call; a running run posts candidates, cursor, progress and `finished`; `effectStatus` is in the payload; `BACKFILL_TOO_MANY_FAILURES` and `SITEMAP_SHAPE_CHANGED` each record a failure with that code.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** all `test_legal_discovery_*.py` and `test_deep_agent_project.py`; expect PASS. `git checkout -- deepagents/uv.lock`.
- [ ] **Step 5: Commit** `feat(discovery): LCSP-446 worker runs VBPL backfill batches`.

### Task 7: Administrator page: backfill panel, paging, source filter, copy

**Files:**
- Create: `apps/web/src/features/legal-discovery/components/molecules/backfill-panel.tsx`, `.../candidate-source-filter.tsx`; BFF routes `apps/web/src/app/api/admin/legal-discovery/backfill/{start,stop}/route.ts` (reuse the existing proxy helper like the other discovery routes)
- Modify: `apps/web/src/lib/api/legal-discovery-queries.ts`, `.../components/organisms/legal-discovery-page.tsx`, `.../config/legal-discovery.config.ts`, `.../utils/legal-discovery-display.ts`, `packages/i18n/src/locales/{en,vi}/legal-discovery.ts`, `apps/web/tests/admin-legal-discovery-ui.test.tsx`

**Interfaces:**
- Consumes: Task 1 and 3 contracts; admin routes from Task 3.
- Produces: `useStartLegalDiscoveryBackfillMutation()`, `useStopLegalDiscoveryBackfillMutation()` (invalidate the source-status query); `useLegalDiscoveryCandidatesQuery(status, source?)` becomes an infinite query using `nextCursor`; `<BackfillPanel state={JobState | undefined} enabled={boolean} busy onStart onStop />`; `<CandidateSourceFilter value onChange />`; `isBackfillStalled(state, now?)` in `utils` (running with `progressAt` older than 30 minutes).
- Copy needed (en + vi, same keys): panel title and description, Start / Resume / Start again / Stop, run states (running, stopped, finished, looks stalled), progress line (file N of 4, URLs scanned, documents read, candidates found), source filter (all / Official Gazette / national legal database), "Show more", and failure texts for `BACKFILL_TOO_MANY_FAILURES`, `SITEMAP_SHAPE_CHANGED`, `LEGAL_SOURCE_DOCUMENT_LIMIT_REACHED`, `SOURCE_RESPONSE_INVALID`, `BACKFILL_DISABLED`.

- [ ] **Step 1: Write failing UI tests:** the panel is hidden when `backfillEnabled` is false; shows Start before any run, progress while running with a Stop button, Resume when stopped, Start again when finished, and the "looks stalled" text for a stale running state; Start/Stop POST to the right BFF routes; no raw `RUNNING`/`STOPPED`/`BACKFILL_*` text appears; "Show more" appears only with a `nextCursor` and appends the next page; the source filter requests `source=VBPL`; an `IMPORT_FAILED` candidate with `LEGAL_SOURCE_DOCUMENT_LIMIT_REACHED` shows its plain-language copy (Review Focus 1); the existing "keeps English and Vietnamese copy in step" test passes.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement,** following the existing components' style, `rg -- '-\[' apps/web/src/features/legal-discovery` shows no built-in-equivalent arbitrary Tailwind values.
- [ ] **Step 4: Rebuild packages and run** the discovery UI test and `admin-routes`, `admin-locale-switch`; expect PASS (two legal-source version-page tests fail without these changes too: ignore, as on this branch).
- [ ] **Step 5: Commit** `feat(web): LCSP-446 backfill panel, paging and source filter on the discovery page`.

### Task 8: Documentation and whole-branch verification

**Files:**
- Modify: `docs/implementation/legal-source-management-implementation.md` (backfill section, env var `LEGAL_DISCOVERY_VBPL_BACKFILL_ENABLED`, the 100-documents-per-version note, how to run and stop it), `docs/superpowers/specs/2026-12-09-legal-discovery-design.md` and `docs/superpowers/plans/2026-12-09-legal-discovery.md` (one-line note that the VBPL import address now wins over Công báo)

- [ ] **Step 1:** Write the documentation.
- [ ] **Step 2: Run everything:** `pnpm run build:runtime-packages`; full API unit suite; discovery e2e (`LCSP_TEST_POSTGRES_*` env as in `package.json` `test:e2e`, spec `test/legal-discovery.e2e-spec.ts`, extended with one backfill start → page → chained command → finished flow); full Python suite (expect only the 10 known baseline failures); web discovery UI tests; `tsc -b`; ESLint on changed `apps/api` and `apps/web` files; `pnpm run check:contracts`, `check:imports`, `check:architecture`, `check:business-logic-docs`, `test:business-logic-docs`.
- [ ] **Step 3: Commit** `docs(discovery): LCSP-446 document VBPL backfill`.
