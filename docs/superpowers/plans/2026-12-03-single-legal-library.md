# Single Legal Library Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the `LegalSource` parent so `LegalSourceVersion` is the root of one legal library, with one open draft enforced by the database.

**Architecture:** Add the parent-free version list and create-draft path first (additive), move the web onto it, delete the source-level API, web and contracts, and only then drop the parent in a final destructive migration together with the fixture fixes. Every task leaves the repo compiling and its own tests green.

**Tech Stack:** NestJS + Prisma (Postgres), Zod contracts (`packages/contracts`), Next.js BFF + React, TanStack Query, `@lcsp/i18n`.

**Spec:** `docs/superpowers/specs/2026-12-03-single-legal-library-design.md`

**Prerequisite (ask the user before Task 1):** the ticket number and the base branch for this work. It is a separate ticket from LCSP-999 and must not be committed on `feat/LCSP-999-rule-set-diff-guard`. Branch and commit formats are enforced by `scripts/check-branch-name.mjs` and `scripts/check-commit-message.mjs`; below, `LCSP-<n>` stands for that ticket. Commits end with the `Co-Authored-By` line the session gives.

## Global Constraints

- New forward migration only, named `20261203090000_single_legal_library`; never edit applied migrations. It is destructive and says so in a comment.
- Version label is `legal-library.v<N>`; prefix constant lives in `packages/contracts`.
- Draft creation lock: `pg_advisory_xact_lock(hashtext('lcsp:legal-library-draft'))` (blocking); backstop is a partial unique index allowing one DRAFT `LegalSourceVersion`.
- Contract value sets are `as const` objects, no enums or literal unions (`pnpm run check:contracts`).
- API envelope `{ ok, data }` / `{ ok: false, problem }` via `resultEnvelope` and the problem factory.
- Every new or changed business function carries the five-heading JSDoc (`pnpm run check:business-logic-docs`).
- Web: copy only via `@lcsp/i18n` keys in en and vi (`packages/i18n/src/locales/{en,vi}/pages.ts`); schemas, types and config in sibling `schemas/`, `types/`, `config/`; Atomic Design placement; Tailwind v4.3 built-ins instead of `-[` values; BFF routes through `lib/server` helpers; mock payloads only under `apps/web/src/public/assets/mocks`.
- Surfaces keep "Legal Source Version" wording and `legal-source-*` names; the unrelated route `/api/assessments/[id]/legal-sources/[documentRowId]` stays.
- Removed API routes are registered in `tests/fixtures/retired-routes.json` in that file's existing `{ method, path }` format.

## Review Focus

- Zero versions in a fresh database: list is empty with `canCreateVersion: true`; the first draft is `legal-library.v1`, empty, and cannot be activated (Task 3 tests).
- Two simultaneous "start version" requests: one draft, both callers get its id (Task 3).
- A bookmarked `/admin/legal-sources/<uuid>` or `/admin/legal-sources`: redirects to the version list, not a 404 (Task 6).
- A client still calling a removed admin source API route: retired-route response (Task 7).
- A seed or fixture that inserts a second DRAFT: fails loudly instead of silently passing (Task 8).

---

### Task 1: Contracts for the version list

**Files:**
- Modify: `packages/contracts/src/legal-source/management.ts` (near `legalSourceVersionSummarySchema`, line ~426)
- Test: `packages/contracts/test/legal-library-versions.spec.ts`

**Interfaces:**
- Produces: `LEGAL_LIBRARY_VERSION_LABEL_PREFIX = "legal-library"`; `legalLibraryVersionListSchema` = `z.strictObject({ items: z.array(legalSourceVersionSummarySchema), canCreateVersion: z.boolean(), openDraftVersionId: z.string().nullable() })`; type `LegalLibraryVersionList`. `createLegalSourceVersionRequestSchema` keeps its shape; only its comment changes to "any existing version".

- [ ] **Step 1: Write the failing test** `legal-library-versions.spec.ts`: parses an empty list `{ items: [], canCreateVersion: true, openDraftVersionId: null }`; parses a list with one summary; rejects an extra key; `createLegalSourceVersionRequestSchema` still parses `{}` and `{ basedOnVersionId: <uuid> }`.
- [ ] **Step 2: Run** `pnpm --filter @lcsp/contracts test` — Expected: FAIL (schema not exported).
- [ ] **Step 3: Add the constant and schema** in `management.ts`; confirm they are re-exported from the package index.
- [ ] **Step 4: Run** the same command plus `pnpm run check:contracts` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(contracts): LCSP-<n> add legal library version list contract`.

### Task 2: Version policy (pure)

**Files:**
- Create: `apps/api/src/modules/legal-source/domain/legal-library-version-policy.ts`
- Test: `apps/api/src/modules/legal-source/domain/legal-library-version-policy.spec.ts`

**Interfaces:**
- Produces: `chooseDefaultBaseVersionId(versions: ReadonlyArray<{ id: string; status: LegalSourceLifecycleStatus; createdAt: Date }>): string | null` and `nextLibraryVersionLabel(startOrdinal: number, isTaken: (label: string) => boolean): string`. Status values come from the contract constants in `packages/contracts/src/legal-source/lifecycle.ts`.

- [ ] **Step 1: Write the failing tests** (names): `ACTIVE wins over a newer SUPERSEDED`; `without ACTIVE picks the newest SUPERSEDED`; `only DRAFT or INVALID returns null`; `empty returns null`; `result is independent of input order`; `label is legal-library.v<start> when free`; `label skips taken ordinals`.
- [ ] **Step 2: Run** `pnpm --filter @lcsp/api exec jest src/modules/legal-source/domain/legal-library-version-policy.spec.ts` — Expected: FAIL.
- [ ] **Step 3: Implement both functions** as pure functions with five-heading JSDoc; the label uses `LEGAL_LIBRARY_VERSION_LABEL_PREFIX`.
- [ ] **Step 4: Run** the same test — Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): LCSP-<n> add legal library version policy`.

### Task 3: API list and create-next-version (additive)

**Files:**
- Modify: `apps/api/src/modules/legal-source/application/services/legal-source-management.service.ts`; `apps/api/src/modules/legal-source/presentation/http/legal-source-admin.controller.ts`
- Test: `apps/api/src/modules/legal-source/application/services/legal-library-versions.integration.spec.ts` (Postgres, follow `legal-source-management.integration.spec.ts`); `apps/api/src/modules/legal-source/presentation/http/legal-source-admin.controller.spec.ts`

**Interfaces:**
- Consumes: Task 1 contracts, Task 2 policy.
- Produces: `listVersions(): Promise<LegalLibraryVersionList>` (all versions, newest first, summaries via the existing version summary mapper; `canCreateVersion` is false while a DRAFT exists); `createNextVersion(input: { actorId: string; correlationId: string; request: CreateLegalSourceVersionRequest }): Promise<LegalSourceVersionDetail>`. Controller: `GET admin/legal-source-versions` and `POST admin/legal-source-versions` (201), declared before the `:versionId` routes.

- [ ] **Step 1: Write the failing tests**: `first draft is legal-library.v1 and empty`; `second create returns the open draft and does not add a row`; `default base copies READY documents from the ACTIVE version`; `with no ACTIVE the newest SUPERSEDED is the base`; `explicit base is honored`; `unknown explicit base rejects with LEGAL_SOURCE_NOT_FOUND (404)`; `open draft is returned even when a different base is requested`; `two concurrent creates yield one draft id`; `an empty draft cannot be activated (LEGAL_SOURCE_VERSION_NOT_READY)`; controller spec: both routes use `resultEnvelope` and the admin role guard.
- [ ] **Step 2: Run** `pnpm --filter @lcsp/api exec jest <the two spec paths>` — Expected: FAIL.
- [ ] **Step 3: Implement `createNextVersion`**: lock via the draft advisory key, return the open draft, resolve base (explicit, else `chooseDefaultBaseVersionId`), label via `nextLibraryVersionLabel`, create DRAFT with `basedOnVersionId`, then copy READY documents and chunks and ensure the structural index when a base exists, and write the same version-created audit event as `createVersion`. Extract that copy and audit code into a private method shared with `createVersion` (which is deleted in Task 7). Leave `legalSourceId` unset: until Task 8 the existing `assign_parent` trigger creates a throwaway parent row; that is expected and disappears with the migration.
- [ ] **Step 4: Implement `listVersions` and the two controller routes.**
- [ ] **Step 5: Run** the same specs plus `pnpm --filter @lcsp/api exec jest src/modules/legal-source` — Expected: PASS.
- [ ] **Step 6: Commit** `feat(api): LCSP-<n> add parent-free legal source version list and draft creation`.

### Task 4: Assessment source label

**Files:**
- Modify: `apps/api/src/modules/assessment/application/queries/get-assessment-pinned-legal-source-chunks/get-assessment-pinned-legal-source-chunks.handler.ts` (lines ~80 and ~145)
- Test: `get-assessment-pinned-legal-source-chunks.handler.spec.ts` (new, same folder)

- [ ] **Step 1: Search consumers** of `sourceName` (`rg sourceName apps packages`); if any shows it as a library-level heading, note it and use the version label there in Step 3.
- [ ] **Step 2: Write the failing test** `sourceName is the document title` (mock Prisma as the handler's dependencies require); run it — Expected: FAIL.
- [ ] **Step 3: Remove the `legalSource: { select: { name } }` read** and return `resolved.doc.title` as `sourceName`.
- [ ] **Step 4: Run** the spec — Expected: PASS.
- [ ] **Step 5: Commit** `fix(api): LCSP-<n> stop reading the legal source parent name in assessment chunks`.

### Task 5: Web version list page (additive)

**Files:**
- Create: `apps/web/src/app/api/admin/legal-source-versions/route.ts` (GET, POST through `lib/server/legal-source-proxy.ts`, modelled on `app/api/admin/legal-sources/route.ts`); `apps/web/src/lib/api/legal-library-version-queries.ts`; `apps/web/src/features/admin/components/organisms/legal-library-versions-page.tsx`; `apps/web/src/app/(admin)/admin/legal-source-versions/page.tsx`
- Modify: `legal-source-versions-table.tsx`, `legal-source-start-version-dialog.tsx` (no `sourceId` prop; uses the new mutation), `legal-source-version-page.tsx` (back-link to the list, stop reading `source`), `features/admin/config/admin-sidebar.config.ts` (item `href: "/admin/legal-source-versions"`, section resolver matches it and its nested routes), `lib/server/fixtures/mock-upstream.ts`, `public/assets/mocks/legal-source-management.json`, `packages/i18n/src/locales/{en,vi}/pages.ts`
- Test: `apps/web/tests/legal-library-versions-page.test.tsx`

**Interfaces:**
- Produces: `useLegalLibraryVersionsQuery(): UseQueryResult<LegalLibraryVersionList>`, `useCreateLegalLibraryVersionMutation()` (body `CreateLegalSourceVersionRequest`, invalidates the list key), `LEGAL_LIBRARY_VERSION_QUERY_KEYS`. Envelope parsing stays in `apiRequest`.

- [ ] **Step 1: Write the failing UI test**: `lists versions newest first with status and counts`; `Start version is disabled and links to the open draft when one exists`; `empty state offers to start the first draft`; `no source name or slug is rendered`; `version page links back to the version list`.
- [ ] **Step 2: Run** `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/legal-library-versions-page.test.tsx` — Expected: FAIL.
- [ ] **Step 3: Implement** the route, hooks, organism and page by reusing existing atoms and molecules; add en and vi keys; update mocks and the sidebar. The old `/admin/legal-sources` page still exists until Task 6.
- [ ] **Step 4: Run** the test, then `pnpm --filter @lcsp/web exec tsc --noEmit` and `rg -- '-\[' ` over the changed TSX for built-in equivalents — Expected: PASS and no arbitrary-value matches.
- [ ] **Step 5: Commit** `feat(web): LCSP-<n> add the legal source version list page`.

### Task 6: Remove source-level web surfaces

**Files:**
- Modify to redirect: `apps/web/src/app/(admin)/admin/legal-sources/page.tsx` and `.../[sourceId]/page.tsx` become `redirect("/admin/legal-source-versions")`
- Delete: `app/api/admin/legal-sources/**` (list, `[sourceId]`, `versions`, `deletion-impact`); organisms `legal-sources-page.tsx`, `legal-source-detail-page.tsx`; molecules `legal-source-list-card`, `legal-source-create-dialog`, `legal-source-edit-form`, `legal-source-delete-dialog`, `legal-source-deletion-impact-panel`, `legal-source-deletion-result`; `schemas/legal-source-deletion-form-schema.ts`; create and edit parts of `schemas/legal-source-form-schemas.ts` and `types/legal-source-form-values.ts`
- Modify: `lib/api/legal-source-queries.ts` (remove `useLegalSourceListQuery`, `useLegalSourceQuery`, `useLegalSourceDeletionImpactQuery`, `useDeleteLegalSourceMutation`, `useCreateLegalSourceMutation`, `useUpdateLegalSourceMutation`, `useCreateLegalSourceVersionMutation` and their keys and types), `lib/server/legal-source-proxy.ts`, mocks, unused i18n keys in en and vi, `admin-overview` pieces that read the source list
- Test: `apps/web/tests/admin-legal-sources-ui.test.tsx` and `legal-source-management.test.tsx` (rewrite around versions); `tests/e2e/admin/legal-source-lifecycle.spec.ts` (update the flow to start from the version list)

- [ ] **Step 1: Write the failing tests**: `/admin/legal-sources redirects to /admin/legal-source-versions`; `/admin/legal-sources/<uuid> redirects to the same list`; `no admin source key remains in en and vi`. Run — Expected: FAIL.
- [ ] **Step 2: Delete and edit** the files above; let `tsc` and the i18n key-parity test find leftovers. Do not touch `app/api/assessments/[id]/legal-sources/**`.
- [ ] **Step 3: Run** `pnpm --filter @lcsp/web exec tsc --noEmit`, the web tests in `apps/web/tests`, and `rg -n "legal-sources" apps/web/src` — Expected: PASS; matches only the two redirect pages and the assessment route.
- [ ] **Step 4: Commit** `refactor(web): LCSP-<n> remove source-level admin surfaces`.

### Task 7: Remove the source-level API and contracts

**Files:**
- Modify: `legal-source-admin.controller.ts` (remove `GET/POST legal-sources`, `GET/PATCH legal-sources/:sourceId`, `GET .../deletion-impact`, `DELETE legal-sources/:sourceId`, `POST legal-sources/:sourceId/versions`); `legal-source-management.service.ts` (remove `listSources`, `getSource`, `createSource`, `updateSource`, `createVersion`, slug helpers); `legal-source-views.ts` (remove `toSourceSummary`, `toSourceDetail`); `legal-source.module.ts` (drop the deletion provider); `packages/contracts/src/legal-source/management.ts` and `lifecycle.ts` (remove create/update source requests, `legalSourceSummarySchema`, `legalSourceListSchema`, `legalSourceDetailSchema`, the `source` field of `legalSourceVersionDetailSchema`, the `slugTaken` error code, the deletion request, impact and response schemas); `tests/fixtures/retired-routes.json`
- Delete: `legal-source-deletion.service.ts`, `legal-source-deletion.integration.spec.ts`, `apps/api/test/legal-source-deletion.e2e-spec.ts`, deletion-related audit and event constants if unused
- Test: `legal-source-admin.controller.spec.ts`; `tests/legacy-api-retirement.test.mjs`

- [ ] **Step 1: Write the failing tests**: controller spec `source routes no longer exist` and `legalSourceVersionDetailSchema has no source key`; add the removed routes to `retired-routes.json` so the retirement test fails until the routes are gone. Run — Expected: FAIL.
- [ ] **Step 2: Remove** the code above; use `tsc -b` errors to find remaining references.
- [ ] **Step 3: Run** `pnpm run typecheck`, `pnpm --filter @lcsp/api exec jest src/modules/legal-source`, `node --test tests/legacy-api-retirement.test.mjs`, `pnpm run check:contracts` — Expected: PASS.
- [ ] **Step 4: Commit** `refactor(api): LCSP-<n> remove source-level legal source API and contracts`.

### Task 8: Drop the parent in the database and fix fixtures

**Files:**
- Modify: `apps/api/prisma/schema.prisma` (remove `model LegalSource`, `LegalSourceVersion.legalSourceId`, its relation and `@@index([legalSourceId, createdAt])`, `model LegalSourceDeletionReceipt`)
- Create: `apps/api/prisma/migrations/20261203090000_single_legal_library/migration.sql` (drop triggers `LegalSourceVersion_assign_parent` and `LegalSourceVersion_archived_guard` with their functions `lcsp_assign_legal_source_parent` and `lcsp_guard_archived_source_version`, drop the column and index, drop `LegalSource` and `LegalSourceDeletionReceipt`, create the partial unique index `LegalSourceVersion_single_draft_key` on `LegalSourceVersion((true)) WHERE "status" = 'DRAFT'`, destructive-migration comment)
- Modify (fixtures and seeds that insert versions or touch the parent; at most one DRAFT per database, history rows SUPERSEDED or ACTIVE with `activatedAt`): `apps/api/scripts/phase0-corpus-version.ts`, `apps/api/scripts/seed-overview-rich-data.ts` and `seed-reference-dependencies.ts` if present, `apps/api/test/support/compliance-rule-set-fixtures.ts` and `discovery-files-eval-bridge.ts`, `apps/api/test/{assessment-multi-repository-setup.integration,assessment-tracking-sql-parity.integration}.spec.ts`, `apps/api/test/legal-rule-catalog.e2e-spec.ts`, `compliance-rule-set.service.integration.spec.ts`, `submit-assessment-final-report.handler.spec.ts`, `legal-source-management*.integration.spec.ts`, `legal-source-race.postgres.integration.spec.ts`, `tests/{assessment-domain-vertical,compliance-rule-set-live-run,compliance-rule-set-persistence,compliance-rule-set-vertical}.mjs`, `tests/{native-mini-preparation,retired-authority-migration-check,staging-rule-set-preparation}.py`, `tests/support/compliance-rule-set-stack.mjs`
- Test: `apps/api/src/modules/legal-source/application/services/legal-library-single-draft.postgres.integration.spec.ts`

- [ ] **Step 1: Write the failing test**: `a second DRAFT version is rejected with unique violation 23505`; `a version row inserts without any parent`; `to_regclass('"LegalSource"') and to_regclass('"LegalSourceDeletionReceipt"') are null`. Run it — Expected: FAIL.
- [ ] **Step 2: Edit the schema and write the migration**, regenerate with `pnpm run prisma:generate`, and apply to a disposable database with `pnpm --filter @lcsp/api exec prisma migrate reset --force`.
- [ ] **Step 3: Fix the fixtures** listed above until `pnpm run typecheck` passes; remaining references to the parent model or `legalSourceId` in `legal-rule-catalog.service.ts`, `compliance-rule-set-activation.service.ts` and `legal-source.service.ts` are almost certainly variable names for version ids, so only change what the compiler flags.
- [ ] **Step 4: Run** `pnpm --filter @lcsp/api test:unit`, `pnpm --filter @lcsp/api test:db` and the Python and `.mjs` tests under `tests/` that were edited — Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): LCSP-<n> drop the legal source parent and allow one draft version`.

### Task 9: Whole-change verification

- [ ] **Step 1: Run** `pnpm run lint`, `pnpm run check:business-logic-docs`, `pnpm run test:business-logic-docs`, `pnpm run check:architecture`, `pnpm run check:dead-code`, `pnpm run test`.
- [ ] **Step 2: Search** changed code with `rg 'type [A-Za-z0-9_]+\s*=\s*"[^"]+"\s*\||^\s*\|\s*"[^"]+"|\benum\b'`, `rg -- '-\[' ` over changed TSX, and `rg -n "legalSource\b|LegalSource\b" apps packages` — Expected: no new enums, unions or arbitrary values; no parent-model references.
- [ ] **Step 3: Run** `graphify update .`, then commit any follow-up fixes `chore: LCSP-<n> verify single legal library`.
