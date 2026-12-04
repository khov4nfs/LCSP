# Legal Document Relations — Design

Date: 2026-12-04
Status: Approved by the owner (2026-12-04); not committed
Branch context: `fix/LCSP-428-semantic-evidence-closure` (design only; implementation gets its own ticket and branch)

## Intent and why

The legal library holds many documents that relate to each other: an implementing decree details articles of a
law, a later law repeals or amends parts of an earlier one, and every instrument cites its legal basis. Today the
system stores each document as an isolated set of chunks and only knows *that* one text mentions another, never
*what kind* of relationship it is. Consequences seen on the LCSP-402 corpus
(`deepagents/evals/corpora/lcsp-402-vn-cong-bao-v1`):

- Law 134/2025/QH15 (AI) Article 33 repeals Law 71/2025/QH15 khoản 9 Điều 3, khoản 7 Điều 4, khoản 6 Điều 12,
  điểm đ khoản 2 Điều 34 and the whole of Chương IV (Điều 41-45, the AI chapter). Both laws are ingested as `READY`
  and Chương IV of Law 71 still looks like current law. Two sources speak about AI and one of them is dead.
- Decree 142/2026/NĐ-CP details Law 134 (its Điều 1 lists the articles it details) and Law 134 Điều 9 has no link
  to the decree articles that elaborate it.
- Law 116/2025/QH15 Điều 43 khoản 4 substitutes wording inside Law 71; nothing records that the text of Law 71 is
  affected.

Goal of the owner: link the documents so the library can be understood and trusted as one body of law, instead of
re-uploading and de-duplicating files by hand.

## What already exists (verified)

- `buildLegalDocumentGraph` (`apps/api/src/modules/legal-source/domain/document-graph.ts`) already builds
  `LegalDocumentReference` records between nodes of different documents of one version, resolving targets through
  preamble declarations ("Căn cứ ... số ..."), instrument numbers and normalised titles, with states `RESOLVED`,
  `AMBIGUOUS`, `UNRESOLVED`. By design these are *syntactic*: "no legal relation type or legal meaning is inferred".
- Measured by running that builder on extracted text of 7 corpus documents (cross-document references only):
  142 → 134 resolved 40; 134 → 71 resolved 6 (the Article 33 repeal targets); 116 → 71 resolved 2;
  356 → 91 resolved 10; 33 → 134 resolved 2. Unresolved or ambiguous: 142 (21), 356 (27), 33 → Decree 142 (4),
  116 (60, mostly laws outside the library), 71 (28). Not run: 05/2026/TT-BKHCN and QĐ 1671 (see non-goals).
- `legalEffectStatus` (`EFFECTIVE | REPEALED | FUTURE | UNKNOWN`) exists on every chunk and
  `isEligibleLegalChunkStatus` already keeps anything but `EFFECTIVE`/`UNKNOWN` out of rule building.
- `deepagents/.../vbpl_effect_applier.py` already propagates `REPEALED` from a locator to its `locator::` descendants,
  but only from VBPL HTML markup observations.
- Admin screens already show references (chunk inspector, version page).

So the gap is not "no links". It is (1) no relation *type*, (2) no effect propagation from amend/repeal text onto
the amended text, (3) some references that should resolve do not.

## Goals

1. Classify cross-document references into typed relations by deterministic rules on document structure.
2. Let a confirmed repeal set the effect status of the repealed provisions (and their descendants) so they stop
   being eligible as rule sources.
3. Show relations, in both directions, where an admin inspects a document or provision.
4. Fix or explain the resolution gaps found on the corpus (notably QĐ 33 → Decree 142).

## Non-goals and anti-goals

- No revision chain, no re-upload/overwrite model, no stored consolidated ("merged") text. Anti-goal: any stored text
  that a user could cite as if it were an official consolidated version.
- No rewriting of amended text. Phrase substitutions are annotations only.
- No LLM extraction in this change.
- Not feeding relations into rule preparation context (the owner chose "admin visibility and stop dead sources
  first"; preparation context is a later change).
- QĐ 1671 is outside the scope (the owner will not include it in the rule set); no design decision depends on it.
- No placeholder nodes for instruments missing from the library; such targets stay `UNRESOLVED` with the cited
  number as text.
- No change to chunk locators or the chunker (including `::dup-N`).
- `LegalDocumentReference` stays purely syntactic; typing lives in a separate layer.

## Constraints

- Repo rules in `AGENTS.md`/`CLAUDE.md` apply: contract value sets as `as const` objects in `packages/contracts`
  in `SCREAMING_SNAKE_CASE` (no enums or literal unions in TS), Prisma enums for closed DB sets, API
  `{ ok, data }` / `{ ok: false, problem }` envelope, five-heading JSDoc on every new or changed business function
  (`pnpm run check:business-logic-docs`), all customer copy via `@lcsp/i18n` keys (en and vi), Atomic Design
  placement, forms with react-hook-form and zod, Tailwind v4.3 built-ins, forward-only migrations.
- Relations are derived data of one `LegalSourceVersion` and must be reproducible from the pinned documents.
- A change of effect status is a legal-significance change: it must never happen silently from heuristics alone. **Superseded by the auto-confirm amendment below.**

## Approaches considered

1. **Typed layer on top of the existing syntactic graph (chosen).** New derived relation records point at existing
   `LegalDocumentReference` rows; the graph's "syntactic only" contract stays true. Smallest change, reuses
   resolution already measured on the corpus. Cost: one more derived table and a classifier.
2. Add a `relationKind` column to `LegalDocumentReference`. Fewer tables, but breaks the documented syntactic-only
   rule of the graph and its digest. Rejected.
3. New standalone relation table with its own extraction (the first proposal in the discussion). Duplicates
   reference extraction that already exists and would disagree with it. Rejected.
4. Revision chains plus a computed or stored consolidated view. Needed only when the same instrument is re-issued;
   the corpus has no such case. Deferred; not blocked by this design.

## Design

### Relation kinds (contract constants)

`LEGAL_BASIS`, `IMPLEMENTS`, `AMENDS`, `REPEALS`, `REPLACES`, `CITES`. `AMENDS` carries a granularity:
`PROVISION` (adds or rewrites a provision) or `PHRASE` (substitutes or deletes wording). Default kind is `CITES`.

### Classifier (deterministic, ordered, no model)

For each cross-document reference, using the originating node's position:

1. In the preamble ("Căn cứ ...") → `LEGAL_BASIS`.
2. In Điều 1 (scope) of a document whose title contains "quy định chi tiết" and the reference is one of the
   enumerated provisions → `IMPLEMENTS`.
3. Under an article or lead-in that says "Bãi bỏ ..." → `REPEALS`; "Thay thế" or "hết hiệu lực" of a whole
   instrument → `REPLACES`; "Sửa đổi, bổ sung ..." → `AMENDS`; wording like "Thay thế cụm từ ... bằng ..." or
   "Bãi bỏ cụm từ ..." → `AMENDS` with `PHRASE`.
4. Otherwise `CITES`.

Rules are data in a sibling `config/` file, not inline in the component or service code.

### Persistence

A derived table for relations of a version, keyed to the materialization like the existing reference table: source
document and node, target document and node (nullable), kind, granularity, the exact evidence text and offsets, the
originating reference id, `reviewState` (`SUGGESTED`, `CONFIRMED`, `REJECTED`), classifier revision. Recomputed
whenever the materialization is rebuilt; reviewer decisions survive recomputation when the evidence is unchanged.

### Effect propagation

- Only `CONFIRMED` `REPEALS`/`REPLACES` relations with a `RESOLVED` target act on effect status. `AMENDS` with
  `PHRASE`, `LEGAL_BASIS`, `IMPLEMENTS`, `CITES` never change effect status.
- The acting document must have an effective date; if it has none the relation is flagged and does not propagate.
  A date later than the evaluation moment yields no change yet (the existing `FUTURE` meaning is not reused for
  this).
- Target node and all descendants take `REPEALED`, with `legalStatusSourceRef` pointing at the relation, and the
  chunks mapped to those nodes are updated so the existing eligibility check keeps working unchanged.
- Precedence follows the existing applier (`REPEALED` over amended over active over unknown). Removing or rejecting
  a relation recomputes and restores the recorded base status.
- Evaluation moment: when the draft version is finalised for activation. (Builder to confirm the exact hook.)

### Admin visibility

Where an admin inspects a document or a provision (chunk inspector, version page), list incoming and outgoing
relations with kind, counterpart, evidence text and review state, and let an authorised admin confirm or reject
`REPEALS`/`REPLACES`/`AMENDS` suggestions. Informational kinds need no review.

### Corpus acceptance (LCSP-402 documents, excluding 1671)

- Law 134 Điều 33 yields five `REPEALS` relations into Law 71 (khoản 9 Điều 3, khoản 7 Điều 4, khoản 6 Điều 12,
  điểm đ khoản 2 Điều 34, Chương IV); once confirmed, Điều 41-45 of Law 71 are `REPEALED` and no longer eligible.
- Law 116 Điều 43 khoản 4 yields `AMENDS`/`PHRASE` into Law 71 and does not change effect status.
- Decree 142 Điều 1 yields `IMPLEMENTS` relations into Law 134; Decree 356 into Law 91.
- "Căn cứ" lines of 142, 33, 05, 356 yield `LEGAL_BASIS`.
- Targets absent from the library (e.g. Decree 13/2023) stay `UNRESOLVED`.
- The four unresolved QĐ 33 → Decree 142 references are either resolved or explained.

## Staging (builder may re-cut)

1. Classifier and resolution fixes as pure domain code with tests on corpus text; no schema change.
2. Persistence, recomputation, effect propagation.
3. Admin visibility and confirm/reject.

## Calls made by the author (not yet agreed by the owner; change freely)

1. **Storage of propagated status.** Keep writing `legalEffectStatus` on chunks and nodes in the DRAFT version so
   existing eligibility checks and raw SQL keep working. Add nullable `recordedLegalEffectStatus` (the status before
   any relation acted) and `legalEffectRelationId` (the relation that set it) to chunks. Manual edits and VBPL
   observations clear `legalEffectRelationId` and write `recordedLegalEffectStatus`; recomputation only touches
   rows whose `legalEffectRelationId` is set or that a confirmed relation now targets. Rejecting or removing a
   relation restores `recordedLegalEffectStatus`. Sealed (non-DRAFT) versions are never written.
2. **Manual status beats relations.** If an admin has manually set a status, a relation never overrides it; the
   relation is shown as a conflict for the admin to resolve.
3. **Who and when.** Confirm/reject sit behind the same `RequireRoles(admin)` guard as every other legal-library
   admin endpoint (the module uses no per-action PBAC; corrected during planning); every decision writes an audit
   event like other legal-source mutations; allowed only on a DRAFT version, so live rule sets never change under
   an active version.
4. **Evaluation moment.** Propagation is a stored write computed at draft rebuild and at finalisation. A repeal
   whose acting document is dated after finalisation does not act yet and nothing re-runs by itself; the relation
   shows "pending effective date" and takes effect in the next version created after that date. Confirmation is
   allowed without a date, but it has no effect until the acting document has one (admins use the existing
   `effectiveDate` edit).
5. **`AMENDS` with `PROVISION` granularity** records no status change in this change (no new status value); it is
   shown as a relation only.
6. **Classifier edges.** A reference takes the nearest governing lead-in above it (a point under a "Bãi bỏ" article
   is a repeal). Mixed-action lists are classified per reference. Anything the rules cannot classify becomes `CITES`.
   `REPEALS`, `REPLACES`, `AMENDS` are auto-confirmed unless an administrator rejected them (see amendment below).
7. **`REPLACES` of a whole instrument** targets the document (no node) and propagates to every node and chunk of
   that document, only when the target document is in the library.
8. **API and UI surface.** One list endpoint filtered by document or node, plus confirm and reject; relations are
   recomputed automatically with the materialization (no manual recompute trigger); copy in both en and vi.

## Owner decision (agreed 2026-12-04, together with the calls above)

**Confirmations carry over to the next version.** A relation keeps its `CONFIRMED` or `REJECTED`
state in a new draft when its match key is unchanged (acting document number and locator, evidence hash, target
document number and locator); a partial match returns to the default (auto-confirmed for `REPEALS`, `REPLACES`, `AMENDS`). Without this, every new version forces
re-confirming the same repeals while copied chunk statuses point at relations that no longer exist.

When there is no exact decision, a previous rejection with the same loose key sets
`changedSinceRejection` and shows a badge alongside the default review state. The loose
key includes the relation kind and both document numbers and locators. It excludes the
evidence hash and granularity. Rechunking that changes either locator cannot be detected
by this key. Older decisions without a loose key also cannot trigger the badge.

## Left to the builder

Exact table and index shape, how reviewer decisions are matched after recomputation, the finalisation hook that
fixes the evaluation moment, lists such as "khoản 2, khoản 3 Điều 2", and root-causing the ambiguous and
unresolved counts above.

## Open risks

- Resolution gaps (142: 21, 356: 27, 33 → 142: 4) have unknown causes; classification quality depends on them.
- Chương IV and similar container targets must map to chunks reliably; not yet verified.
- Documents may lack an effective date; how admins supply it is not covered here.
- The measurement used extracted PDF text, not the full ingest-and-materialise path; counts may differ in the app.

## Amendment: auto-confirm, reject to opt out (2026-12-04, owner request)

The owner no longer wants to click "Confirm" on every suggested relation. The default is now inverted:

- With no stored decision, `AMENDS`, `REPEALS` and `REPLACES` count as `CONFIRMED` (`resolveRelationReviewState`
  in `domain/legal-relation-effects.ts`). Informational kinds stay `SUGGESTED`.
- An administrator who wants to change the outcome presses **Reject**. A `REJECTED` decision is stored by match key
  exactly as before, survives rebuilds, carries into the next draft on an exact match key, and can be undone with
  **Confirm**.
- All existing guards in the effect planner still apply: resolved target, acting document effective date, manual
  status wins, DRAFT-only writes.
- Effects are applied by the existing hooks (document ingest, effect update, removal, finalisation). Because no
  decision is needed any more, `apply` is skipped only for a draft with fewer than two documents and no
  relation-set chunk, instead of "no `CONFIRMED` decision".
- Only a rejection is audited. Auto-confirmation writes no audit event because no actor acted.

**Accepted risk:** the classifier is rule-based, so a mis-classified "Bãi bỏ" now repeals a provision in the draft
(and, once activated, removes it from rule sources) until an administrator rejects it. This supersedes the earlier
constraint that a status change must never happen silently from heuristics alone.
