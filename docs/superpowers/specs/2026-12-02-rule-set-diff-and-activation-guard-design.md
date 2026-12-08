# Rule Set Diff and Activation Guard — Design

Date: 2026-12-02
Status: Draft for review

## Problem

Publishing a Rule Set from a Legal Rule catalog (`activate`) always creates a **full snapshot** of
only the results the Admin selected. The previous ACTIVE Rule Set is superseded wholesale.

Consequences observed in code:

- Forgetting to re-select unchanged rules silently drops them from the new ACTIVE version. Nothing
  warns the Admin (`activate-prepared-rules.handler.ts`, `commitSelected`).
- The confirmation step shows only the active version's name, not its content
  (`assessment-rule-import-panel.tsx`).
- There is no way to see how Rule Set N differs from N-1. The only link between versions is
  `ComplianceRuleSetActivationRecord.previousActiveRuleSetVersionId`.

Older versions are already preserved (SUPERSEDED rows, immutable by trigger; assessments pin
`AssessmentCase.ruleSetVersionId`). This design does not change retention, schema, or lifecycle.

## Goals

1. Compare any Rule Set with the version before it (rules added, removed, changed, unchanged).
2. Before activation, preview the same diff against the current ACTIVE version, and require an
   explicit acknowledgement when rules would be removed.
3. Let an Admin start a new selection from the current ACTIVE version's results.

## Non-goals

- No Prisma schema change or migration.
- No cross-catalog stable rule identity (a separate, later piece of work).
- No STAGED lifecycle state or second concurrently usable Rule Set.
- No field-level diff. A rule is reported as changed when its `contentDigest` differs.

## Design

### Diff engine

A pure function `diffRuleSets(base, candidate)`. Each side is a list of
`{ assessmentRuleId, contentDigest }`. It returns `added[]`, `removed[]`, `changed[]` and
`unchangedCount`. It reads no database and is independent of input order.

Key choice: rules are matched by `assessmentRuleId`, changed by `contentDigest`. Stored rule sets
supply these from `AssessmentRule` rows. A candidate packet supplies them by computing
`sha256Hex(canonicalJson(rule))`, the same function `writeChildren` uses, so preview digests equal
the digests that activation will store.

Known limitation: when two versions come from different catalogs and the identifiers carry a
catalog row-id prefix, every rule appears as removed and added. The preview and history UI show a
note when the overlap is zero.

### Endpoints (all under existing Admin authorization)

1. `GET /compliance-rule-sets/:ruleSetVersionId/diff?against=<ruleSetVersionId>` — diff between two
   stored Rule Sets. `against` defaults to the version recorded as the previous active one.
2. `POST /legal-rule-catalogs/:catalogId/assessment-rules/activation-preview` — takes the exact
   `activate` request body, runs the same validation and packet assembly, writes nothing, and
   returns the diff against the current ACTIVE version plus `removedCount` and
   `requiresAcknowledgement`.
3. `GET /legal-rule-catalogs/:catalogId/assessment-rules/active-baseline` — for each result in the
   ACTIVE version's `selectedPreparationResults` manifest, resolves
   `manifest.ruleId → LegalRule.legalRuleId → rule with the same legalRuleId in this catalog` and
   returns `{ activeRuleSetVersionId, items: [{ ruleId, resultId, revision, status }] }` with status
   `CURRENT`, `STALE`, or `MISSING`. Returns no items when there is no ACTIVE version or it has no
   manifest.

All responses use the shared `{ ok, data }` / `{ ok: false, problem }` envelope. Failures use the
existing problem factory.

### Shared validation

The validation and packet assembly in `ActivatePreparedRulesHandler.execute` is extracted into one
function used by both `activate` and `activation-preview`, so the preview cannot drift from what
activation does. No behaviour of `activate` changes other than the guard below.

### Activation guard

`legalRuleActivationRequestSchema` gains optional `acknowledgeRemovals: boolean`.
Inside the activation transaction, after the packet is assembled, the handler diffs it against the
current ACTIVE version. If any rule would be removed and `acknowledgeRemovals` is not `true`, the
request fails with a new catalog error code (HTTP 422) and the ACTIVE version is unchanged. When
nothing would be removed, or there is no ACTIVE version, behaviour is identical to today. The guard
is enforced on the server; the UI only presents it.

Idempotent replays of an already-committed request are returned before the guard is evaluated.

An acknowledgement is pinned to the ACTIVE version the Admin reviewed. The request also gains
optional `expectedActiveRuleSetVersionId` (a uuid), which is required whenever
`acknowledgeRemovals` is `true` (clients that send neither keep working). Under the activation
lock, if the request names an expected ACTIVE version and it differs from the current ACTIVE
version (changed, or none), the request fails with the same 422 code: a stale acknowledgement is
not an acknowledgement. The field is not part of the request digest, like the acknowledgement. The
web sends the preview's `activeRuleSetVersionId` and only together with the acknowledgement; a
re-read preview against a different ACTIVE version voids the tick.

### Contracts

New schemas and constants in `packages/contracts/src/legal-rule-catalog` and
`.../compliance-rule-set`: diff result, activation-preview result, active-baseline result, diff
status and baseline status constants (`as const`, `SCREAMING_SNAKE_CASE`), the new error code, and
the optional request field. No enums or string-literal unions.

### Frontend (`apps/web`)

| Layer | File | Role |
|---|---|---|
| Molecule | `features/admin/components/molecules/rule-set-diff-summary.tsx` | Added/removed/changed/unchanged counts |
| Molecule | `features/admin/components/molecules/rule-set-diff-rule-row.tsx` | One changed rule |
| Organism | `features/admin/components/organisms/rule-set-diff-panel.tsx` | Filterable diff list; used in history compare and activation confirm |
| Organism | `features/admin/components/organisms/activation-removal-warning.tsx` | Removed-rule list and acknowledgement checkbox |
| Config / types | `features/admin/config/rule-set-diff.ts`, `features/admin/types/rule-set-diff.ts` | Constants and types, not inline |
| Queries | `lib/api/rule-set-diff-queries.ts` | TanStack Query hooks; envelope parsing stays in `apiRequest` |
| BFF | `app/api/...` routes | Shared `lib/server` upstream helpers only |

Integration points:

1. **History compare.** `compliance-rule-set-history-table.tsx` and the result page get a "Compare
   with previous version" action that opens `RuleSetDiffPanel`.
2. **Activation confirm.** When the activation snapshot is captured in
   `assessment-rule-import-panel.tsx`, call `activation-preview`. Show `RuleSetDiffSummary`; if
   `requiresAcknowledgement`, show `ActivationRemovalWarning` and disable Confirm until the
   checkbox is ticked, then send `acknowledgeRemovals: true`. The preview is requested again when
   the existing snapshot-drift check fires.
3. **Start from ACTIVE.** A button in the selection step calls `active-baseline`, selects every
   `CURRENT` item, leaves `STALE`/`MISSING` items unselected with a note that they need
   preparation, and never activates by itself.

Project conventions: all copy via `@lcsp/i18n` keys (en and vi); utility classes use Tailwind v4.3
built-ins instead of arbitrary values; the baseline selection logic is a named function
(`resolveBaselineSelection`); every new business function carries the five-heading JSDoc. The
acknowledgement is a single checkbox, not a form, so `react-hook-form` is not introduced.

## Failure behaviour

- Preview fails validation: same typed `RESULT_INVALID` problem as `activate`; nothing is written.
- Guard rejects: new 422 code; ACTIVE version unchanged; no audit/outbox written.
- No ACTIVE version: diff is "everything added"; `requiresAcknowledgement` is false.
- Baseline results stale or missing: reported per item, never silently dropped or auto-refreshed.

## Testing

- Unit: `diffRuleSets` for added, removed, changed, identical, empty, and order independence.
- Contract: new schemas; `acknowledgeRemovals` optional and strict; existing requests still parse.
- Parity (most important): for the same input, the preview's candidate digests equal the
  `contentDigest` values stored by an actual `activate`.
- Handler: removal without acknowledgement returns 422 and leaves ACTIVE unchanged; with
  acknowledgement succeeds; an acknowledgement pinned to a version that is no longer ACTIVE returns
  422; no removal behaves as before; replay returns before the guard; a guard-rejected attempt
  leaves no record so the same key can be retried with an acknowledgement.
- Baseline: CURRENT, STALE (revision moved on), MISSING (rule no longer in catalog), no ACTIVE,
  ACTIVE without manifest.
- Components: Confirm disabled until acknowledged; baseline button selects only CURRENT items;
  history compare renders diff and the zero-overlap note.
- Run `pnpm run check:business-logic-docs` and `pnpm run test:business-logic-docs`, and search
  changed code for enums and literal unions per project policy.

## Risks

- Preview/activate drift: mitigated by the shared function and the parity test.
- Preview cost on large catalogs (hundreds of results): it re-runs validation. It reuses the
  activation limits (`LEGAL_RULE_LIMITS.catalogRules`) and runs only when the Admin reaches the
  confirm step, not on every selection change.
- Noisy diff across catalogs: documented limitation; resolved by a later stable-identity change.
