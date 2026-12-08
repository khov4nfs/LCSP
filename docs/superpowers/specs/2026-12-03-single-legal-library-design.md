# Single Legal Library — Design

Date: 2026-12-03
Status: Draft for review
Ticket: separate from LCSP-999 (own branch and ticket)

## Intent and why

Today an Admin can create many `LegalSource` rows, each with its own family of `LegalSourceVersion`s.
In practice only one corpus is ever usable: activating a Legal Source Version supersedes the active
corpus, and only one Compliance Rule Set can be ACTIVE. The product therefore already behaves as
"one library of legal documents that grows by versions". The parent `LegalSource` entity adds
nothing except risk: an Admin can build and activate a Rule Set from a different source and silently
replace everything that was live, and the early migration even backfilled one parent per version, so
the "many sources" in a database are mostly artifacts, not intent.

Decision (made by the product owner): a single legal library. New or amended laws are added as new
documents in a new version created from the previous one. The database may be reset, so no existing
sources, versions, rule sets or assessments need to be migrated.

## Goals

1. Remove the `LegalSource` parent. `LegalSourceVersion` becomes the root of the legal library; a
   new version is created from the previous one (`basedOnVersionId`).
2. Exactly one open draft version at a time, enforced by the database, not only by a lock.
3. Remove the source-level create, rename and delete flows (API, web, contracts, i18n) and the
   source deletion receipt, which has no writer once whole-source deletion is gone.
4. Keep everything downstream unchanged: catalogs, Legal Rules, preparation, Rule Sets and
   assessments still pin a `LegalSourceVersion`.

## Non-goals and anti-goals

- Not changing why prepared rules become STALE when a version changes (fingerprint scope). Separate ticket.
- Not introducing stable cross-version rule identity. Separate ticket.
- Not changing Rule Set lifecycle, activation guard or the LCSP-999 diff work.
- Not building multi-corpus or per-jurisdiction support. Anti-goal: a design that needs the parent
  table back the moment a second corpus is wanted should still be easy to reintroduce (a new
  migration adding a parent), but nothing is built for it now.
- Not migrating data. A migration that tries to preserve old multi-source data is out of scope.

## Constraints

- A new forward migration only; never edit applied migrations (CI and other environments replay history).
  The migration is destructive (drops the parent, its triggers and the deletion receipts) and is only
  acceptable because all environments are being reset.
- Repo rules apply: contract value sets as `as const` objects (no enums or literal unions), API
  `{ ok, data }` / `{ ok: false, problem }` envelope, five-heading JSDoc on every new or changed
  business function (`pnpm run check:business-logic-docs`), customer-facing copy via `@lcsp/i18n`
  keys in en and vi, Atomic Design placement, Tailwind v4.3 built-ins, BFF routes through the shared
  `lib/server` helpers, mock data only under `apps/web/src/public/assets/mocks`.
- Retired routes are tracked by fixtures (`tests/fixtures/retired-routes.json`,
  `tests/legacy-api-retirement.test.mjs`); removed routes must be registered there.

## Approaches considered

1. **Remove `LegalSource`; version is the root (chosen).** Smallest steady-state model and removes the
   wrong-source activation risk entirely. Cost: one coordinated change across schema, API, contracts,
   web.
2. Keep `LegalSource` as a one-row table enforced by a unique index. Far fewer edits, but leaves a
   permanent vestigial entity, its slug, two triggers and the deletion flow. Rejected.
3. Keep many sources and only block cross-source activation (policy). Does not simplify anything and
   keeps the identity and cost problems. Rejected earlier.

## Current state that matters

- `LegalSource` is referenced by `LegalSourceVersion.legalSourceId`, two triggers
  (`LegalSourceVersion_assign_parent`, `LegalSourceVersion_archived_guard`) and
  `LegalSourceDeletionReceipt` (no FK).
- Backend use of the parent is narrow: `legal-source-management.service.ts` (list, get, create,
  update source; `createVersion`), `legal-source-deletion.service.ts`, the source routes in
  `legal-source-admin.controller.ts`, and one `legalSource.name` lookup in
  `get-assessment-pinned-legal-source-chunks.handler.ts`. Rule Set activation and catalogs use
  `LegalSourceVersion` ids, not the parent.
- `createVersion` today: locks the source row, returns the existing DRAFT if one is open, requires the
  base to be in the same source, copies READY documents and chunks, labels the version
  `<slug>.v<N>`.
- Web: only the `legal-sources/...` routes and pages change (source list, `[sourceId]` page, source
  versions route, deletion-impact route, deletion form schema). Version routes and pages keep their
  paths.

## Design

### Schema (new migration)

- Drop `LegalSourceVersion.legalSourceId`, its index, the `LegalSource` table, the two triggers and
  their functions, and `LegalSourceDeletionReceipt`.
- Add a partial unique index so at most one `LegalSourceVersion` has status DRAFT. This replaces the
  per-source lock and makes "one open draft" a database invariant.
- `basedOnVersionId` stays a plain nullable column (no new FK) — my call, to keep the migration small.

### Version creation

- `POST /admin/legal-source-versions` creates the next draft (and returns the existing open draft
  when there is one, as today). `GET /admin/legal-source-versions` lists versions with summaries,
  replacing the source list and source detail.
- Serialization: with no parent row to lock, use the existing transaction-scoped advisory lock
  pattern already used by the legal-source lifecycle; the partial unique index is the backstop.
- Base version: when versions exist and no base is named, default to the current ACTIVE version, or,
  when none is ACTIVE, to the newest SUPERSEDED version, so a new draft never silently starts empty.
  Only when no usable version exists (the first version, or only INVALID ones) does the draft start
  empty. An explicit base may be any existing version. (My call.)
- If a draft is already open, it is returned unchanged even when the request names a different base;
  the response already carries `basedOnVersionId`, so the UI can show the mismatch. This keeps today's
  behaviour. (My call.)
- An empty first draft cannot be activated: activation already requires the version to contain
  documents, all READY. The first draft is only a place to upload into, and the existing empty state of
  the version page is enough. No new guard.
- Label: `legal-library.v<N>` with a constant for the prefix in `packages/contracts`; keep the
  globally unique `version` guarantee and the next-free-ordinal loop. (My call.)

### Removed

- API: `GET/POST /legal-sources`, `GET/PATCH /legal-sources/:sourceId`,
  `GET /legal-sources/:sourceId/deletion-impact`, `DELETE /legal-sources/:sourceId`,
  `POST /legal-sources/:sourceId/versions`; the deletion service, its receipt types and tests.
  `DELETE /legal-source-versions/:versionId` (discard a draft) stays. A superseded version is already
  read-only, so it needs no separate archive action.
- Web: `/admin/legal-sources` and `/admin/legal-sources/[sourceId]` pages, the matching BFF routes,
  the deletion form schema and the unused i18n keys. The admin entry point becomes the version list.
  Remove or redirect the old paths and register them as retired.
- Contracts: source schemas and constants in `legal-source/management.ts` and `lifecycle.ts`; add the
  version-list and create-draft contracts.

### Decisions from the builder check (my calls unless stated)

- **Naming:** surfaces keep the existing "Legal Source Version" wording and the `legal-source-*` file,
  component and i18n names; only source-level surfaces are removed. No rename to "Legal Library" in
  this ticket. Vi copy for any new key is derived from the existing vi copy of the keys it replaces.
- **Fixtures and seeds:** the partial unique index on DRAFT stays. Test and seed fixtures that insert
  several `LegalSourceVersion` rows (`compliance-rule-set-fixtures.ts`, `seed-reference-dependencies.ts`,
  `scripts/seed-overview-rich-data.ts`, the staging stack, the e2e and integration specs) must seed at
  most one DRAFT per database; versions that represent history use SUPERSEDED or ACTIVE with
  `activatedAt` set. This is a large share of the work, so the plan fixes fixtures in the same step as
  the migration, before the API changes.
- **Retired web paths:** `/admin/legal-sources` and `/admin/legal-sources/[sourceId]` redirect to the
  version list so bookmarks keep working. The removed API routes are registered in the retired-routes
  fixture in the format that fixture already uses for API routes.
- **Test scope:** the "no `legal-sources` remains" check covers only the admin source routes, pages,
  their i18n keys and their mocks. The assessment-scoped route
  `/api/assessments/[id]/legal-sources/[documentRowId]` is unrelated and stays. Mocks that also serve
  the retained version pages stay.
- **List endpoint:** `GET /admin/legal-source-versions` reuses the PBAC read action of the source list,
  returns what the source list and detail cards showed (version summaries), and is not paginated
  because a single library has few versions.
- **Advisory lock:** create-draft takes its own blocking transaction-scoped advisory lock
  (`lcsp:legal-library-draft`). The existing lifecycle lock (`lcsp:legal-source-lifecycle`) is a
  non-blocking try-lock used by activation, so sharing it would make a concurrent activation fail
  instead of wait; a separate key serializes drafts only and the partial unique index is the backstop.

### Assessment source label

`get-assessment-pinned-legal-source-chunks.handler.ts` returns `sourceName` from the parent name,
falling back to the document title. Drop the parent lookup and use the document title. (My call.)
While planning, search the report and assessment UI consumers of `sourceName`; if one shows it as a
library-level heading, show the version label there instead rather than reintroducing a name.

## Failure behaviour

- A second concurrent create-draft returns the existing draft, never a second row; the unique index
  turns a lost race into a conflict that is resolved by re-reading.
- Creating a draft with a base that does not exist returns the existing not-found problem.
- Activation of a version is unchanged (DRAFT only, all documents READY, valid structural index).

## Testing

- Migration applies on a fresh database and on a migrated-then-reset one; the partial unique index
  rejects a second DRAFT.
- `createVersion`: first version empty; default base is the ACTIVE version; explicit base; concurrent
  creates yield one draft; label is unique.
- Removed routes return the retired-route response and are in the retired-routes fixture.
- Web: the version list replaces the source list; no `legal-sources` link, i18n key or mock remains.
- Pinned-chunk handler returns the document title as `sourceName`.
- Run the business-logic-docs check, the enum and literal-union search, and the
  `-[` Tailwind arbitrary-value search over changed TSX.

## Left to the builder

- Exact route and file names for the version list and its page; page layout reuses existing atoms,
  molecules and organisms.
- The advisory-lock key and helper reuse.
- Ordering of the work (schema, API, contracts, web) so each layer can be verified on its own.

## Risks

- Destructive migration: acceptable only because every environment is reset; the migration should say
  so in a comment.
- Hidden consumers of source ids in tests, fixtures and staging scripts (`tests/` has staging stack and
  fixture code): search before deleting.
- Re-adding multi-corpus later needs a new parent and a data decision; deliberately deferred.
