# Legal Document Relations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Classify cross-document references of a legal-library version into typed relations and let confirmed repeals stop the repealed provisions from being eligible rule sources.

**Architecture:** A pure classifier reads the existing syntactic `LegalDocumentGraph` and emits typed relations; a derived table stores them per materialization and a durable decision table (keyed by match key, not by materialization) stores reviewer decisions so they survive graph rebuilds and carry into the next draft. A pure effect planner turns confirmed `REPEALS`/`REPLACES` into chunk status writes applied inside DRAFT-only transactions.

**Tech Stack:** NestJS + Prisma/PostgreSQL (`apps/api`), Zod contracts (`packages/contracts`), Next.js admin UI + `@lcsp/i18n` (`apps/web`), Jest.

**Spec:** `docs/superpowers/specs/2026-12-04-legal-document-relations-design.md` (read it first; its "Calls made by the author" and "Owner decision" sections are binding).

## Global Constraints

- Contract value sets are `as const` objects in `packages/contracts`, values in `SCREAMING_SNAKE_CASE`; no TS `enum`, no literal unions. Closed DB sets are Prisma enums with SCREAMING_SNAKE members. Run `rg 'type [A-Za-z0-9_]+\s*=\s*"[^"]+"\s*\||^\s*\|\s*"[^"]+"|\benum\b'` on changed files before finishing.
- API envelope `{ ok: true, data }` / `{ ok: false, problem }` via `resultEnvelope` and `problemException`; no ad hoc shapes.
- Every new or changed business function carries the five-heading JSDoc (Business purpose / Business rules / Execution flow / Failure cases / Side effects). `pnpm run check:business-logic-docs` and `pnpm run test:business-logic-docs` must pass.
- New forward migration only; never edit an applied migration. `LegalDocumentReference` stays purely syntactic (no kind column).
- Relations never rewrite chunk text and never change statuses of sealed (non-DRAFT) versions.
- Web: all copy via `@lcsp/i18n` keys in both `en` and `vi`; schemas/types/config in sibling `schemas/`, `types/`, `config/`; shadcn in `components/ui`; Atomic Design placement (feature composition in `features/admin/components/{molecules,organisms}`); Tailwind v4.3 built-in utilities, no `-[` arbitrary values with built-in equivalents; client calls through `apiRequest`; BFF routes through `@/lib/server/legal-source-proxy`; mock data only under `apps/web/src/public/assets/mocks`.
- Admin endpoints use `@UseGuards(RbacGuard)` + `@RequireRoles(AUTH_USER_ROLES.admin)` and write an audit event in the same transaction.
- No commit unless the user asks; the "Commit" step below means "stage and show the commit message", executors ask first.

## Review Focus

1. **Heading self-label.** In Law 134 the heading "Điều 33. Bãi bỏ … Luật Công nghiệp công nghệ số số 71/2025/QH15" currently yields a bogus resolved reference "Điều 33" → Law 71 Điều 33 (a real, unrelated article). It must never become a `REPEALS` relation. (Task 3)
2. **"Bãi bỏ cụm từ" is not a repeal.** Law 116 Điều 43 khoản 4 point b ("Bãi bỏ cụm từ … tại Điều 10") is `AMENDS`/`PHRASE`; Điều 10 of Law 71 must keep its status. (Task 2)
3. **Status writers overwrite each other.** `setDocumentEffect` rewrites every chunk status of a document; relation effects must be recomputed after it, and a manual provision status must beat a relation. (Task 7)
4. **Reject/removal restores.** Rejecting a confirmed repeal or removing its evidence restores `recordedLegalEffectStatus` for the node and all descendants, and recomputation twice is a no-op. (Task 7)
5. **Graph is discarded on every draft change.** Decisions must survive that, carry into the next draft only on an exact match key, and a partial match returns to `SUGGESTED`. (Tasks 5-6)
6. A relation whose acting document has no `effectiveDate`, or a future one, must not change any status. (Task 4)

---

## Stage 1 — Pure domain (no schema change)

### Task 1: Relation contracts

**Files:**

- Create: `packages/contracts/src/legal-source/relations.ts`
- Modify: `packages/contracts/src/legal-source/index.ts` (re-export), `packages/contracts/src/legal-source/event-types.ts`, `packages/contracts/src/legal-source/management.ts` (error codes object near line 140)
- Test: `packages/contracts/src/legal-source/relations.test.ts`

**Interfaces:**

- Produces (all exported from `@lcsp/contracts/legal-source`):
  - `LEGAL_RELATION_KINDS` = `{ LEGAL_BASIS, IMPLEMENTS, AMENDS, REPEALS, REPLACES, CITES }` and `type LegalRelationKind`.
  - `LEGAL_RELATION_GRANULARITIES` = `{ PROVISION, PHRASE }`; `LEGAL_RELATION_REVIEW_STATES` = `{ SUGGESTED, CONFIRMED, REJECTED }`; matching `type`s.
  - `legalDocumentRelationSchema` (id, kind, granularity | null, reviewState, fromDocumentId, fromNodeId, fromLocator | null, toDocumentId | null, toNodeId | null, toLocator | null, targetText, evidenceText, effectiveDate | null, effectEligibility, conflict: boolean) where `effectEligibility` ∈ `LEGAL_RELATION_EFFECT_STATES` = `{ NOT_APPLICABLE, PENDING_EFFECTIVE_DATE, ACTIVE, BLOCKED_BY_MANUAL_STATUS }`.
  - `LEGAL_RELATION_EFFECT_STATES` type `LegalRelationEffectState`; `type LegalDocumentRelationView = z.infer<typeof legalDocumentRelationSchema>`; `type LegalRelationReviewDecision` (the `decision` field of the review request); `type LegalRelationListQuery`.
  - `legalRelationListQuerySchema` (`documentId?`, `nodeId?`, `direction?: INCOMING | OUTGOING | BOTH` via `LEGAL_RELATION_DIRECTIONS`), `reviewLegalRelationRequestSchema` (`{ decision: CONFIRMED | REJECTED }` using the review-state constants).
  - Error code additions in `LEGAL_SOURCE_MANAGEMENT_ERROR_CODES`: `relationNotFound`, `relationNotReviewable` (non-DRAFT version or informational kind).
  - `LEGAL_SOURCE_EVENT_TYPES.relationReviewed = "LEGAL_SOURCE_RELATION_REVIEWED"`; add the same to `AUDIT_EVENT_TYPES` in `packages/contracts/src/audit/export.ts` following how `legalSourceVersionDiscarded` is declared.

- [ ] **Step 1: Write failing test** `relations.test.ts`: `"exposes the six kinds in SCREAMING_SNAKE_CASE"` (values equal keys), `"review request accepts CONFIRMED and REJECTED only"` (`SUGGESTED` fails parse), `"list query defaults direction to BOTH"`.
- [ ] **Step 2: Run** `pnpm --filter @lcsp/contracts exec vitest run src/legal-source/relations.test.ts` (use the package's own runner; check its `package.json`). Expected: FAIL, module missing.
- [ ] **Step 3: Implement** the file and re-exports as listed above.
- [ ] **Step 4: Run** the same command plus `pnpm --filter @lcsp/contracts run build`. Expected: PASS, build succeeds.
- [ ] **Step 5: Commit** `feat(contracts): LCSP-428 legal relation contracts`.

### Task 2: Classifier

**Files:**

- Create: `apps/api/src/modules/legal-source/domain/legal-relation-rules.config.ts`, `apps/api/src/modules/legal-source/domain/legal-relation-classifier.ts`
- Test: `apps/api/src/modules/legal-source/domain/legal-relation-classifier.spec.ts`

**Interfaces:**

- Consumes: `buildLegalDocumentGraph(versionId, docs)` and `LegalDocumentGraph` (`nodes`, `references`) from `domain/document-graph.ts`; Task 1 constants.
- Produces:
  ```ts
  export interface ClassifiedRelation {
    referenceId: string;
    kind: LegalRelationKind;
    granularity: LegalRelationGranularity | null;
    fromNodeId: string;
    fromDocumentId: string;
    toNodeId: string | null;
    toDocumentId: string | null;
    targetText: string;
    evidenceText: string;
    evidenceSha256: string;
  }
  export function classifyLegalRelations(
    graph: LegalDocumentGraph,
  ): ClassifiedRelation[];
  ```
  Only references whose target document differs from the source document are classified (resolved, ambiguous, unresolved all kept). Output sorted by `(fromDocumentId, fromNodeId, charStart)` and deterministic. `evidenceText` = the node content from the governing lead-in through the reference (whitespace-collapsed, max 500 chars); `evidenceSha256` hashes it.
- Rule data (`legal-relation-rules.config.ts`, exported `LEGAL_RELATION_RULES`): preamble marker `Căn cứ`, scope-article scope phrase `quy định chi tiết`, ordered lead-in patterns for `REPEALS` (`^Bãi bỏ` not followed by `cụm từ`), `REPLACES` (whole instrument: `thay thế` / `hết hiệu lực` followed by an instrument name), `AMENDS` + `PHRASE` (`cụm từ`), `AMENDS` + `PROVISION` (`Sửa đổi`, `bổ sung`), default `CITES`.
- Classification order: (1) reference lies in the preamble (document node content before the first ARTICLE/CHAPTER, or text introduced by `Căn cứ`) → `LEGAL_BASIS`; (2) reference's nearest ancestor ARTICLE is the first article of a document whose title matches the scope phrase → `IMPLEMENTS`; (3) nearest governing lead-in found by walking from the reference's node up through parents (node own text first, then each ancestor's heading/lead-in text before its first child) matched against the ordered patterns; (4) otherwise `CITES`. A reference whose text equals the originating node's own heading label (e.g. "Điều 33" inside the heading of Điều 33) is skipped entirely.

- [ ] **Step 1: Write failing tests** in `legal-relation-classifier.spec.ts` using inline Vietnamese text built into `StructuralSourceDocument`s with `extraction.pages` (see how `document-graph.spec.ts` constructs documents). Tests and assertions:
  - `"Law 134 Điều 33 yields five REPEALS into Law 71 and none for its own heading"`: excerpt "Điều 33. Bãi bỏ một số chương, điều, khoản, điểm của Luật Công nghiệp công nghệ số số 71/2025/QH15 / Bãi bỏ khoản 9 Điều 3, khoản 7 Điều 4, khoản 6 Điều 12, điểm đ khoản 2 Điều 34 và Chương IV của Luật Công nghiệp công nghệ số." against a Law 71 fixture containing Điều 3 khoản 9, Điều 4 khoản 7, Điều 12 khoản 6, Điều 34 khoản 2 điểm đ, Chương IV with Điều 41, and an unrelated Điều 33. Assert exactly five relations of kind `REPEALS`, each `toNodeId` resolved to the node whose `structuralPath` ends in the cited provision, and that no relation targets Law 71's Điều 33.
  - `"phrase deletion under a point is AMENDS/PHRASE not REPEALS"`: Law 116 Điều 43 khoản 4 with points a (`Thay thế cụm từ … tại điểm a khoản 1 Điều 25`) and b (`Bãi bỏ cụm từ “an toàn thông tin mạng,” tại Điều 10`) → both `AMENDS` with granularity `PHRASE`.
  - `"preamble citations are LEGAL_BASIS"`: Decree 142 preamble `Căn cứ Luật Trí tuệ nhân tạo số 134/2025/QH15;` → `LEGAL_BASIS` to Law 134.
  - `"enumerated provisions of Điều 1 of an implementing decree are IMPLEMENTS"`: Decree 142 Điều 1 khoản 1 points `a) Khoản 4 Điều 8 về …`, `b) Điều 9 về …` → `IMPLEMENTS`, resolved to Law 134 CLAUSE 4 / ARTICLE 9.
  - `"unclassifiable cross-document mention is CITES and unresolved target stays null"`.
  - `"output is deterministic across input order"`.
- [ ] **Step 2: Run** `pnpm --filter api exec jest src/modules/legal-source/domain/legal-relation-classifier.spec.ts`. Expected: FAIL, module missing. (Run jest through the app's script style: `cd apps/api && NODE_OPTIONS=--experimental-vm-modules pnpm exec jest --config ./jest.config.ts <path>`.)
- [ ] **Step 3: Implement** `classifyLegalRelations` and the rules config; the self-heading guard compares the reference text (whitespace-collapsed, lower-cased) to the originating node's own label text.
- [ ] **Step 4: Run** the spec. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): LCSP-428 classify legal document relations`.

### Task 3: Graph resolution gaps

**Files:**

- Modify: `apps/api/src/modules/legal-source/domain/document-graph.ts` (heading-self-reference exclusion in the references builder around line 1091-1120; identifier matching in `legalDocumentIdentifiers` line 535 and the instrument-scope helper around line 850-1040)
- Modify: `packages/contracts/src/legal-source/document-graph.ts` (`LEGAL_DOCUMENT_GRAPH.materializationRevision` — bump, the repo pins graphs by this constant)
- Test: extend `apps/api/src/modules/legal-source/domain/document-graph.spec.ts`

**Interfaces:** no signature change; changes which references are emitted/resolved.

- [ ] **Step 1: Write failing tests** `"does not emit a reference for an article heading's own label"` (Law 134 Điều 33 heading fixture from Task 2; assert no reference with `text` "Điều 33" from that node) and `"resolves an instrument number split across a line break"` (QĐ 33 style: `khoản 1 Điều 8 của Nghị định số 142/2026/\nNĐ-CP` with Decree 142 in the document set → RESOLVED to Decree 142 ARTICLE 8 CLAUSE 1). Root-cause first: reproduce with the probe idea (extract text of `deepagents/evals/corpora/vn-cong-bao-v1/04-33-2026-QD-TTg.pdf` with `pdftotext -layout`, build the graph, print the four unresolved references); if the cause is not the line break, write the test for the cause you find and record it in the commit message.
- [ ] **Step 2: Run** `document-graph.spec.ts`. Expected: the two new tests FAIL.
- [ ] **Step 3: Implement** the two fixes with minimal changes; bump `materializationRevision`.
- [ ] **Step 4: Run** the whole `document-graph.spec.ts` and `legal-document-graph.integration.spec.ts`. Expected: PASS (update any snapshot/digest expectations that change only because of the revision bump).
- [ ] **Step 5: Commit** `fix(api): LCSP-428 legal graph heading self-reference and split identifiers`.

### Task 4: Effect planner

**Files:**

- Create: `apps/api/src/modules/legal-source/domain/legal-relation-effects.ts`
- Test: `apps/api/src/modules/legal-source/domain/legal-relation-effects.spec.ts`

**Interfaces:**

- Consumes: Task 1 constants; `LegalEffectStatus` from `@prisma/client` (use the repo's existing mapper conventions in `infrastructure/prisma/prisma-enum-mappers.ts`).
- Produces:

  ```ts
  export interface RelationEffectInput {
    relationId: string;
    kind: LegalRelationKind;
    reviewState: LegalRelationReviewState;
    targetNodeId: string | null;
    targetDocumentId: string | null;
    actingEffectiveDate: Date | null;
  }
  export interface NodeEffectState {
    nodeId: string;
    documentId: string;
    parentNodeId: string | null;
    chunkIds: string[];
    status: LegalEffectStatus;
    recordedStatus: LegalEffectStatus | null;
    relationId: string | null;
    manuallySet: boolean;
  }
  export interface RelationEffectPlan {
    writes: Array<{
      chunkId: string;
      status: LegalEffectStatus;
      recordedStatus: LegalEffectStatus | null;
      relationId: string | null;
    }>;
    states: Map<string, LegalRelationEffectState>; // by relationId
  }
  export function planRelationEffects(
    relations: RelationEffectInput[],
    nodes: NodeEffectState[],
    evaluatedAt: Date,
  ): RelationEffectPlan;
  ```

  Rules: only `CONFIRMED` `REPEALS`/`REPLACES` with a resolved target act; `REPLACES` with `targetNodeId = null` acts on every node of `targetDocumentId`; acting date null → `PENDING_EFFECTIVE_DATE`, date after `evaluatedAt` → `PENDING_EFFECTIVE_DATE`; target and all descendants become `REPEALED` with `relationId`; a node with `manuallySet = true` is untouched and its relation state is `BLOCKED_BY_MANUAL_STATUS`; nodes previously set by a relation that no longer acts are restored to `recordedStatus` and `relationId = null`; planning twice from its own output yields `writes: []`.

- [ ] **Step 1: Write failing tests** named `"confirmed repeal marks target and all descendants REPEALED"`, `"suggested or rejected repeal changes nothing"`, `"missing or future acting date changes nothing and reports PENDING_EFFECTIVE_DATE"`, `"manual status beats the relation and reports BLOCKED_BY_MANUAL_STATUS"`, `"un-confirming restores the recorded status"`, `"whole-document REPLACES repeals every node of the target document"`, `"planning is idempotent"`, `"PHRASE amendments never change status"`.
- [ ] **Step 2: Run** the spec. Expected: FAIL, module missing.
- [ ] **Step 3: Implement** `planRelationEffects` as a pure function (walk descendants via `parentNodeId` index).
- [ ] **Step 4: Run** the spec. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): LCSP-428 plan legal relation effects`.

---

## Stage 2 — Persistence, effects, API

### Task 5: Schema and migration

**Files:**

- Modify: `apps/api/prisma/schema.prisma` (near `LegalDocumentReference` ~line 1236 and `LegalDocumentChunk` ~line 1122)
- Create: `apps/api/prisma/migrations/20261204090000_legal_document_relations/migration.sql` (generate with `pnpm --dir apps/api exec prisma migrate dev --create-only --name legal_document_relations`, then review)
- Modify: `apps/api/src/modules/legal-source/application/services/discard-draft-document-graph.ts`, `apps/api/src/infrastructure/prisma/prisma-enum-mappers.ts`

**Interfaces (Prisma):**

- Enums `LegalRelationKind`, `LegalRelationGranularity`, `LegalRelationReviewState` with the Task 1 members.
- `model LegalDocumentRelation` (derived, per materialization): `id String @id` (= `structuralHash([referenceId, kind, evidenceSha256])`), `materializationId`, `legalSourceVersionId`, `referenceId`, `kind`, `granularity?`, `fromNodeId`, `toNodeId?`, `fromDocumentId`, `toDocumentId?`, `targetText`, `evidenceText`, `evidenceSha256`, `matchKey String`, `createdAt`; FK `(referenceId, materializationId)` → `LegalDocumentReference` `onDelete: Restrict`; index `[legalSourceVersionId, matchKey]`.
- `model LegalDocumentRelationDecision` (durable): `legalSourceVersionId`, `matchKey`, `decision LegalRelationReviewState` (CONFIRMED or REJECTED only), `decidedBy`, `decidedAt`; `@@id([legalSourceVersionId, matchKey])`; FK to `LegalSourceVersion` `onDelete: Cascade`.
- `LegalDocumentChunk`: add `recordedLegalEffectStatus LegalEffectStatus?` and `legalEffectRelationId String?`.
- `matchKey` = sha256 of `[fromDocumentNumberOrId, fromLocator, evidenceSha256, toDocumentNumberOrId, toLocator]` joined (defined in Task 6's helper).
- `discardDraftDocumentGraphs` deletes `legalDocumentRelation` rows **before** `legalDocumentReference` rows; decisions are never deleted there.

- [ ] **Step 1: Write failing test** `apps/api/src/modules/legal-source/application/services/legal-relation-persistence.postgres.integration.spec.ts` `"discarding a draft graph removes relations but keeps decisions"` using the helpers of `legal-source-management.postgres.integration.spec.ts` (copy its setup style).
- [ ] **Step 2: Run** `pnpm --dir apps/api run test:db -- legal-relation-persistence`. Expected: FAIL (models missing).
- [ ] **Step 3: Implement** schema, migration, mappers and the discard ordering; `pnpm --dir apps/api exec prisma generate`.
- [ ] **Step 4: Run** the spec and `legal-library-single-draft.postgres.integration.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): LCSP-428 legal relation persistence schema`.

### Task 6: Relation service (synchronise, carry-over, review)

**Files:**

- Create: `apps/api/src/modules/legal-source/application/services/legal-relation.service.ts`, `apps/api/src/modules/legal-source/domain/legal-relation-match-key.ts`
- Modify: `legal-document-graph.service.ts` (call after graph rows are inserted in `materialize`, also when an identical materialization is reused and has no relations yet), `legal-source-management.service.ts` (`seedDraftFromBase` ~line 639: copy decisions from the base version), `legal-source.module.ts` (provider)
- Test: `legal-relation.postgres.integration.spec.ts` in the same folder; `legal-relation-match-key.spec.ts` in `domain/`

**Interfaces:**

- Produces:

  ```ts
  export function relationMatchKey(r: { fromDocumentNumber: string; fromLocator: string | null; evidenceSha256: string; toDocumentNumber: string | null; toLocator: string | null }): string;
  // LegalRelationService
  synchronize(tx: Prisma.TransactionClient, versionId: string, graph: LegalDocumentGraph): Promise<void>;
  list(versionId: string, query: LegalRelationListQuery, correlationId: string): Promise<LegalDocumentRelationView[]>;
  review(input: { versionId: string; relationId: string; decision: LegalRelationReviewDecision; actorId: string; correlationId: string }): Promise<LegalDocumentRelationView>;
  ```

  `synchronize` classifies (Task 2), writes `LegalDocumentRelation` rows, and sets the in-memory review state from `LegalDocumentRelationDecision` by `matchKey`; kinds `REPEALS`/`REPLACES`/`AMENDS` default `SUGGESTED`, informational kinds are treated as not reviewable. A decision matches only on an identical `matchKey`; anything else is `SUGGESTED`. `review` rejects non-DRAFT versions (`versionImmutable`) and informational kinds (`relationNotReviewable`), upserts the decision, writes audit `LEGAL_SOURCE_RELATION_REVIEWED` in the same transaction, then calls the effect service (Task 7). `list` returns `effectEligibility` and `conflict` from the effect state, obtained by calling `LegalRelationEffectsService.apply` (Task 7) inside a read-only path (non-writing when the version is not DRAFT; for a DRAFT, `list` uses the planner output without writing).
  The document number used in `matchKey` is the instrument number parsed by `legalDocumentIdentifiers` from the document title; fall back to `documentId` when none.

- [ ] **Step 1: Write failing tests**: `relationMatchKey` — `"is stable under whitespace and case of the evidence only through its hash input"`, `"differs when the target locator differs"`. Integration — `"synchronize stores relations for a two-document version"`, `"a confirmed decision survives a graph rebuild"` (change a document effect to force `discardDraftDocumentGraphs`, re-materialize, assert still CONFIRMED), `"decisions carry into the next draft only on exact match key"` (create next version, change the evidence text of one repeal → that relation returns to SUGGESTED, the other stays CONFIRMED), `"review on an ACTIVE version fails with versionImmutable"`, `"review of a LEGAL_BASIS relation fails with relationNotReviewable"`.
- [ ] **Step 2: Run** `pnpm --dir apps/api run test:db -- legal-relation`. Expected: FAIL.
- [ ] **Step 3: Implement** the helper and service; five-heading JSDoc on every method; wire `synchronize` into `materialize`'s transaction and decision copying into `seedDraftFromBase`.
- [ ] **Step 4: Run** the new specs plus `legal-document-graph.integration.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): LCSP-428 legal relation service with carried-over decisions`.

### Task 7: Apply effects to chunks

**Files:**

- Create: `apps/api/src/modules/legal-source/application/services/legal-relation-effects.service.ts`
- Modify: `legal-source-document.service.ts` (`setDocumentEffect` flow near line 619-700: after chunk updates and before `discardDraftDocumentGraphs`, mark manual writes), `legal-source-management.service.ts` (`activate`, line 389), `legal-relation.service.ts` (`review`), `legal-source.module.ts`
- Test: `legal-relation-effects.postgres.integration.spec.ts` in the same folder

**Interfaces:**

- Produces: `LegalRelationEffectsService.apply(tx, versionId, evaluatedAt: Date): Promise<Map<string, LegalRelationEffectState>>` — loads confirmed relations, nodes with chunk mappings and current chunk statuses, calls `planRelationEffects`, writes `legalEffectStatus`, `recordedLegalEffectStatus`, `legalEffectRelationId` on chunks and `legalEffectStatus`/`legalStatusSourceRefs` on nodes; only for DRAFT versions (otherwise returns the computed states without writing).
- Manual writers (`setDocumentEffect`, provision overrides) set `recordedLegalEffectStatus = status` and `legalEffectRelationId = null` on the chunks they touch; those chunks count as `manuallySet`.
- `activate` first calls `graphs.materialize(versionId)` outside its transaction, then calls `apply` inside the transaction before `ensureStructuralIndex`.
- `legalStatusSourceRef` of relation-written chunks is the relation id.

- [ ] **Step 1: Write failing integration tests**: `"confirming Law 134 Điều 33 marks Law 71 Chương IV chunks REPEALED and they stop being eligible"` (assert `isEligibleLegalChunkStatus` false for Điều 41-45 chunks, true for the unrelated Điều 33), `"rejecting restores the recorded status of every descendant"`, `"setDocumentEffect after a confirmed repeal keeps the repealed provisions REPEALED"`, `"a manual provision status on a repealed provision wins and the relation reports BLOCKED_BY_MANUAL_STATUS"`, `"activate applies effects and never writes a sealed version"`, `"apply twice changes nothing"`.
- [ ] **Step 2: Run** `pnpm --dir apps/api run test:db -- legal-relation-effects`. Expected: FAIL.
- [ ] **Step 3: Implement** the service and the three hooks; five-heading JSDoc on new/changed business methods.
- [ ] **Step 4: Run** the new spec, `legal-source-management.integration.spec.ts`, `legal-source-race.postgres.integration.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): LCSP-428 apply confirmed repeals to chunk effect status`.

### Task 8: HTTP endpoints

**Files:**

- Create: `apps/api/src/modules/legal-source/presentation/http/legal-relation.controller.ts`, `legal-relation.controller.spec.ts`
- Modify: `legal-source.module.ts` (controller registration)

**Interfaces:**

- `GET admin/legal-source-versions/:versionId/relations` (query `legalRelationListQuerySchema`) → `resultEnvelope(LegalDocumentRelationView[])`.
- `POST admin/legal-source-versions/:versionId/relations/:relationId/review` (body `reviewLegalRelationRequestSchema`) → `resultEnvelope(LegalDocumentRelationView)`.
- Both under `@UseGuards(RbacGuard)` + `@RequireRoles(AUTH_USER_ROLES.admin)`; copy `validated(...)`/`uuid()` helpers from `legal-source-admin.controller.ts`.

- [ ] **Step 1: Write failing controller spec** `"returns the success envelope for list"`, `"rejects an invalid decision with the request-invalid problem (422)"`, `"is guarded for admin only"` following `legal-source-admin.controller.spec.ts`.
- [ ] **Step 2: Run** `pnpm --dir apps/api exec jest src/modules/legal-source/presentation/http/legal-relation.controller.spec.ts` (jest invocation as in Task 2). Expected: FAIL.
- [ ] **Step 3: Implement** the controller; transport only.
- [ ] **Step 4: Run** the spec and `pnpm --dir apps/api run lint`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): LCSP-428 legal relation endpoints`.

---

## Stage 3 — Admin visibility

### Task 9: BFF routes, schemas, query hook

**Files:**

- Create: `apps/web/src/app/api/admin/legal-source-versions/[versionId]/relations/route.ts`, `.../relations/[relationId]/review/route.ts`, `apps/web/src/features/admin/hooks/legal-relation-queries.ts`, `apps/web/src/features/admin/lib/legal-relation-client.ts`
- Test: `apps/web/src/features/admin/hooks/legal-relation-queries.test.ts`

**Interfaces:**

- Routes follow `.../activate/route.ts` (use `parseLegalSourceRouteId`, `invalidLegalSourceRouteId`, `proxyLegalSourceJson`; validate result with `legalDocumentRelationSchema` array / single).
- `useLegalRelations(versionId, query)` and `useReviewLegalRelation(versionId)` (TanStack Query; mutation invalidates the list). `legal-relation-client.ts` maps problem codes `relationNotFound`/`relationNotReviewable`/`versionImmutable` to outcome constants (no raw `kind` strings), calls `apiRequest`.

- [ ] **Step 1: Write failing test** `"review mutation invalidates the relations list and maps versionImmutable to the immutable outcome"` (mock `apiRequest` per the neighbouring `*-queries` tests).
- [ ] **Step 2: Run** `pnpm --filter web exec vitest run src/features/admin/hooks/legal-relation-queries.test.ts` (use the web package's actual test runner from its `package.json`). Expected: FAIL.
- [ ] **Step 3: Implement** routes, client and hooks.
- [ ] **Step 4: Run** the test and `pnpm --filter web run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): LCSP-428 legal relation data layer`.

### Task 10: Relation list UI and review actions

**Files:**

- Create: `apps/web/src/features/admin/components/molecules/legal-relation-list.tsx`, `.../molecules/legal-relation-review-actions.tsx`, `apps/web/src/features/admin/config/legal-relation-display.config.ts`
- Modify: `apps/web/src/features/admin/components/organisms/legal-source-chunk-inspector-page.tsx` (render list per provision beside `LegalRuleReferencePreview`, ~line 99-120), `packages/i18n/src/locales/en/pages.ts`, `packages/i18n/src/locales/vi/pages.ts`
- Test: `legal-relation-list.test.tsx` beside the component

**Interfaces:** `LegalRelationList({ relations, direction, canReview, onReview })` shows kind, counterpart document/locator, evidence text, review state, effect state (`PENDING_EFFECTIVE_DATE`, `BLOCKED_BY_MANUAL_STATUS` as visible warnings), and Confirm/Reject buttons only for reviewable kinds on a DRAFT version. All labels are i18n keys under a new `legalRelations` group; kind→key mapping lives in `legal-relation-display.config.ts`.

- [ ] **Step 1: Write failing test**: `"shows confirm and reject only for SUGGESTED REPEALS on a draft"`, `"shows the pending-effective-date warning"`, `"renders no hardcoded display strings"` (all text via keys; follow an existing molecule test for the i18n test helper).
- [ ] **Step 2: Run** the web test runner on the file. Expected: FAIL.
- [ ] **Step 3: Implement** components, config and both locales (en + vi).
- [ ] **Step 4: Run** the test, web typecheck, and `rg -n -- '-\[' apps/web/src/features/admin/components/molecules/legal-relation-*.tsx` (fix every built-in-equivalent arbitrary value). Expected: PASS, no matches that have a built-in equivalent.
- [ ] **Step 5: Commit** `feat(web): LCSP-428 legal relation admin view`.

### Task 11: Verification against the corpus and repo gates

**Files:** none created.

- [ ] **Step 1:** Run the full gates: `pnpm run check:business-logic-docs`, `pnpm run test:business-logic-docs`, `pnpm --dir apps/api run test:run`, `pnpm --filter web test`, `pnpm --filter @lcsp/contracts test`, lint and typecheck for the three packages. Expected: all PASS.
- [ ] **Step 2:** Run `rg 'type [A-Za-z0-9_]+\s*=\s*"[^"]+"\s*\||^\s*\|\s*"[^"]+"|\benum\b'` over the changed files; expected: no new TS enums or literal unions.
- [ ] **Step 3:** Manual corpus smoke: in a dev database upload the LCSP-402 PDFs except `06-1671-QD-TTg.pdf`, open the draft, and check the spec's acceptance list (five `REPEALS` from Law 134 Điều 33 into Law 71 with none to its Điều 33; `AMENDS`/`PHRASE` from Law 116 Điều 43 khoản 4; `IMPLEMENTS` from Decree 142 Điều 1; `LEGAL_BASIS` from the preambles; QĐ 33 → Decree 142 resolved). Confirm the repeals, activate, and verify Điều 41-45 of Law 71 are `REPEALED`. Report any count that differs from the spec rather than adjusting expectations.
- [ ] **Step 4:** `graphify update .` if the CLI is available in the environment (it was not on the planning machine); otherwise say so.
