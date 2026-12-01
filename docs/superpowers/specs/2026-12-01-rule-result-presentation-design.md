# Customer-Readable Rule Result Card — Design

**Date:** 2026-12-01
**Scope:** Sub-project B of the runtime-output improvements (C run-status timeline → A technical event log → **B rule result output**). Audience: the customer.
**Status:** Approach approved (fix leaks and tidy the layout; FE plus a small BE projection). Awaiting spec review.

## Problem

On `/assessments/:id?tab=findings&view=progress`, an accepted rule decision renders as one card
(`LegalRuleOutput`, `apps/web/src/features/assessment-runtime/components/organisms/legal-rule-output.tsx`). The
output observed on assessment `3710e33c…` leaks internal values and repeats itself:

1. **A raw message key is printed.** The "view original file" link renders
   `pages.assessmentConversation.report.viewOriginalFile`. `EvidenceRelationshipViewer`
   (`components/molecules/evidence-relationship-viewer.tsx:144`) calls `copy("viewOriginalFile")`, but the message
   lives at `decision.viewOriginalFile`.
2. **A machine requirement ID is printed in the rule chip.** The chip under the verdict reads
   `src-f2ef…:no-fraud-gambling-prohibited-goods: Cấm lừa đảo…`. The chip shows `catalogRule.summary`, which the API
   fills with `rule.legalIntent` (`assessment-rule-audit.service.ts:475`). An unauthored `legalIntent` is derived as
   `<legalRequirementId>: <proposition>` per requirement (`packages/contracts/src/compliance-rule-set/applicability.ts:83`).
   The same `summary` is shown in the rule picker (`selectable-rule-list.tsx:153,177`) and searched by
   `rule-selection.ts:116`, so the ID leaks on the rule selection screen too.
3. **A criterion slug is printed.** The evidence role reads "Hỗ trợ tiêu chí `no-prohibited-functionality`"
   (`utils/legal-rule-presentation.ts:318-322,336-340`). The criterion's own explanation (`criterion.rationale`) is
   available.
4. **Search evidence reads like debug output.** It prints the generic label "Bằng chứng kỹ thuật", the raw tool name
   (`grep:`), the pattern in quotes, a raw scope (`.`), and one `(0 kết quả)` line per query that found nothing (eight
   lines in the observed card) (`evidence-relationship-viewer.tsx:193-211`).
5. **Two navigation rows drive the same four drawers.** Four buttons (evidence, original text, reasoning,
   applicability) and a six-step stepper (`ComplianceStepFlow`) both open the same sections. The six steps map to
   four sections: `obligation` and `applicability` open the same drawer, and `assessment` and `conclusion` open the same
   drawer (`legal-rule-output.tsx:118-128`).
6. **The outcome is stated three times.** The outcome badge ("Tuân thủ"), the banner headline ("Đáp ứng quy định này")
   and the rationale below it.

## Goals

- No raw message key, requirement ID, criterion slug or tool name is visible to a customer.
- Search evidence reads as a short summary; empty searches collapse into one line.
- One navigation control and one outcome statement per card.
- The rule selection screen benefits from the same clean `summary`.

## Non-goals

- Restructuring the card around a conclusion-first layout or adding new structured criterion/evidence data from the BE.
- The PDF/final report content (`assessment-report-v2/v3` builders).
- Changing stored `legalIntent` values or any digest. Only the projection shown to customers changes.

## Design

### 1. API — clean the rule summary

New pure function `legalIntentForDisplay(legalIntent: string, legalRequirementIds: readonly string[]): string`:

- Split `legalIntent` into lines. For each line, remove a leading `<id>: ` when `<id>` is exactly one of the supplied
  requirement IDs. Matching is by exact known ID, never by pattern, so authored text that merely contains a colon is
  left alone.
- Drop empty lines, join the remaining lines with `; `, and return the result. When no line had a prefix the text is
  returned unchanged (trimmed).

It lives beside the catalog projection in `apps/api` and is applied at `assessment-rule-audit.service.ts:475` after
localization: `summary: legalIntentForDisplay(rule.legalIntent, rule.legalRequirementLinks.map(link => link.legalRequirement.legalRequirementId))`.
The stored `legalIntent` and the rule-set digest are untouched.

### 2. Contracts — shared tool category table

Move `ACTIVITY_TOOL_CATEGORY_BY_TOOL_NAME` and a lookup `toolCategoryOf(toolName)` (own-property check, unknown name →
`OTHER`) from `apps/api/.../publish-agent-stream-event/config/activity-tool-category.ts` into `packages/contracts`
beside `ASSESSMENT_ACTIVITY_TOOL_CATEGORIES`. The API's `buildActivityDetail` imports it from contracts; its behaviour
and tests are unchanged. The web uses it to describe search queries.

### 3. Web — remove leaks from the evidence view

- `evidence-relationship-viewer.tsx:144` uses `copy("decision.viewOriginalFile")`.
- **Evidence role.** `buildLegalRulePresentationModel` builds the role from the supported criterion's rationale
  instead of its ID: `decision.evidenceRoleSupported` becomes `"Hỗ trợ tiêu chí: {criterion}"` /
  `"Supports criterion: {criterion}"` and receives the rationale text (visually clamped to two lines). With no
  matching criterion the existing generic role text is used. `supportedCriterionId` stays on the item so the "jump to
  criterion" button keeps working.
- **Search coverage evidence** (`type === SEARCH_COVERAGE`) renders a summary instead of raw lines:
  - the heading is the existing `decision.evidenceTypeInspection`; the generic `decision.evidenceArtifact` label is not
    used for it;
  - a scope of `.` or the empty string reads "Toàn bộ kho mã" / "Whole repository"; any other scope is printed as given;
  - each query that found something renders as `<tool phrase> "<query>" · Kết quả: <n>`, where the tool phrase is the
    existing `work.technicalToolCategories.<category>` text from sub-project A (resolved with `toolCategoryOf`);
  - all queries with zero results collapse into one line "Truy vấn không có kết quả: N" / "Searches with no results: N"
    (plural-free wording, because `copy()` has no plural support) inside a closed disclosure that lists them
    (`<tool phrase> "<query>"`). With no zero-result queries the line is absent. The result count reads
    "Kết quả: N" / "Results: N".
  - Only the existing evidence payload is used; no new fields are requested from the API.

The grouping logic is a pure helper in `utils/` with its own five-heading doc and tests; the molecule only renders it.

### 4. Web — one navigation row, one outcome statement

- Delete `ComplianceStepFlow` (`components/molecules/compliance-step-flow.tsx`) and `compliance-step-flow.test.tsx`,
  remove its use and the `handleSelectStep` mapping in `legal-rule-output.tsx`, and remove the `decision.stepFlow` i18n
  group if nothing else uses it.
- The four buttons stay (they carry the evidence count and the "ask" action). The container changes from
  `role="tablist"` to `role="group"` with the existing `aria-label`, and each button gets `aria-expanded` for its
  drawer, because the buttons toggle sections and are not tabs.
- The verdict banner keeps its icon, tone and rationale and drops the headline sentence that restates the badge.
  `data-slot="compliance-outcome-badge"` and the badge copy are unchanged. The `decision.verdict.*` messages are kept
  because `finding-detail-panel.tsx` still uses them.
- Touched lines are cleaned: `text-[11px]` becomes `text-xs`, and the `"MET"`/`"SATISFIED"` comparison uses the
  contract constant `RULE_DECISION_CRITERION_OUTCOMES.MET`.

### 5. i18n (`packages/i18n`, vi + en)

- Changed: `decision.evidenceRoleSupported`, `decision.searchResults`.
- Added under `decision`: `searchScopeWholeRepository`, `searchQueryLabel` (`{tool}`, `{query}`), `searchEmptyQueries`
  (`{count}`). `searchResults` is reworded to "Results: {count}" / "Kết quả: {count}".
- Removed with their consumer: `decision.stepFlow.*`. `decision.verdict.*` stays (used by the finding detail panel).

## Error handling

- A rule with no known requirement IDs, or authored text with no matching prefix, keeps its `summary` unchanged.
- An unknown tool name renders the generic `OTHER` phrase; a query with a missing result count is treated as zero
  results. Nothing throws and no raw tool name is shown.
- A criterion without a rationale falls back to the existing generic role text.

## Testing

- **API:** unit tests for `legalIntentForDisplay` (one prefixed line; several prefixed lines joined; authored text with
  an internal colon left alone; unknown prefix left alone; longest ID wins; empty input). The catalog method itself is
  only covered by Postgres integration tests, so its call site is verified by the type check. The contracts move keeps the existing `activity-detail` specs green.
- **Web:** a render test for the card that, for the observed shape (a source evidence with a criterion, a search
  coverage evidence with zero-result queries), asserts that the visible text contains no `pages.assessmentConversation`
  key, no `src-` ID, no criterion slug, and no raw `grep` tool name, shows the original-file link text, and shows one
  collapsed line for the zero-result queries with the list inside a closed disclosure. Unit tests for the query grouping
  helper. The existing `legal-rule-output.test.tsx` step-flow assertions are replaced by assertions that the stepper is
  absent and the four toggle buttons expose `aria-expanded`.
- **Gates:** `check:business-logic-docs`, `check:contracts`, `tsc` for web and API.

## Rollout notes

No migration and no stored data changes. Assessments already completed render with the new presentation as soon as the
web and API are deployed; the API change only affects the projection returned to customers.
