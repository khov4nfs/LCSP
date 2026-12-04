# Main group carried by Assessment Rule import (retire manual grouping review)

Date: 2026-12-03 · Branch: `fix/LCSP-428-build-rule-group` · Path: architectural

## Problem

- The "Duyệt phân nhóm quy tắc" page makes an Admin pick a main group for every
  Assessment Rule by hand, submit the draft, then a second Admin approves the digest.
- The import document has no group field. `materializeGroupingProposal`
  (`rule-catalog-groups.service.ts`) starts with an always-empty `approvedDecisions`
  map, so every proposal has `proposedGroupId = null`.
- The V1 taxonomy (6 groups) fits only ~41% of the 363 rules in
  `LCSP-import-work/output-web-v5-portable`. Personal-data consent, data-subject rights,
  sharing/transfer, incident response, AI risk management, prohibited functions and
  audit/accountability have no natural group.

## Decision summary

1. Replace the taxonomy with 11 groups (`LCSP_RULE_THEMES_V2`).
2. Every imported `assessmentRules[]` entry declares its own `mainGroup` (required).
3. Activation creates **APPROVED** memberships directly from `mainGroup`
   (self-approval; no second reviewer).
4. Remove the manual review UI and the submit/approve/pending/proposal API surface.

## 1. Taxonomy V2

`RULE_CATALOG_TAXONOMY_VERSION = "LCSP_RULE_THEMES_V2"`.

| Group id | Status vs V1 | Approx. rules in current data |
|---|---|---|
| `CONSENT_AND_NOTICE` | new | 57 |
| `DATA_SUBJECT_RIGHTS` | new | 24 |
| `DATA_SHARING_AND_TRANSFER` | new | 19 |
| `DATA_MODEL_LIFECYCLE` | kept, wider description | 36 |
| `CYBERSECURITY_TECHNICAL_CONTROLS` | kept, absorbs `ARCHITECTURE_SAFETY_BY_DESIGN` | 55 |
| `INCIDENT_AND_BREACH_RESPONSE` | new | 26 |
| `AI_RISK_MANAGEMENT_ASSURANCE` | new, absorbs `TESTING_CHANGE_ASSURANCE` | ~42 |
| `USER_FACING_TRANSPARENCY` | kept, narrowed to AI disclosure and labeling | 30 |
| `HUMAN_OVERSIGHT_INTERVENTION` | kept | 14 |
| `PROHIBITED_FUNCTIONS_CONTENT_SAFETY` | new (includes fairness, vulnerable groups) | 39 |
| `AUDIT_TRACEABILITY_ACCOUNTABILITY` | new | 17 |

Counts are a keyword estimate over rule concepts, not a classification of record.

Group metadata (`nameEn`, `nameVi`, `descriptionEn`, `descriptionVi`) lives in one
config module in `packages/contracts` next to `rule-groups.ts`. Nothing is typed by a
user. Admin-facing group names in `@lcsp/i18n` are removed together with the page.

## 2. Import contract

- `assessmentRuleImportRuleSchema` gains `mainGroup: z.enum(RULE_CATALOG_GROUP_IDS)`,
  required. A document missing it is rejected before any write, with the usual safe
  field path (`items.N.assessmentRules.M.mainGroup`).
- The value is persisted with the rule (`AssessmentRule.contract.mainGroup`) and is
  compared separately in `isIdenticalCurrentResult` (the scope key is unchanged so stored
  scope authorizations stay valid): an output declaring a different group records a new
  revision instead of being swallowed as a replay, while an output declaring none keeps
  the stored group.
- The shared authoring schema (`assessmentRuleSchema`, also used by Preparation agent
  output) carries `mainGroup` as **optional**; only the import schema makes it
  required. Agent-produced and legacy rules without it stay ungrouped and render as the
  existing flat list (`groupingComplete = false`).
- `ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION` stays 1. Documents without `mainGroup` are
  now rejected, so existing files must be regenerated through the script in section 6.

## 3. Activation creates approved memberships

- Replace `materializeGroupingProposal` (both call sites in
  `compliance-rule-set-activation.service.ts`) with a function that, inside the
  activation transaction, writes one `RuleCatalogGroupMembership` per rule that has
  `mainGroup`, with `state = APPROVED`.
- Labels come from the config; `rationaleEn/Vi` is a fixed statement that the group was
  declared in the import; `actor` and `sourceReferences` are derived from the rule's
  requirements exactly as today; `ordinal` follows rule order.
- `submittedBy` and `approvedBy` record the activating actor; the membership row itself
  (with its fixed import rationale) is the record that grouping was self-approved from
  import. No separate audit event is written.
- Retries are idempotent (insert that skips an existing `ruleSetVersionId + assessmentRuleId`
  pair) and never overwrite an existing row.
- The customer assessment read path (`assessment-rule-audit.service.ts`) is unchanged: it
  already shows group bands once memberships cover every rule.

## 4. Removals

Web (`apps/web`): `rule-grouping-review.tsx`, `pending-rule-groupings.tsx`,
`rule-grouping-assignment.tsx`, `rule-grouping.schema.ts`, `rule-grouping-queries.ts`,
`rule-grouping-proxy.ts`, the BFF routes under
`app/api/admin/compliance-rule-sets/groups/pending` and
`[ruleSetVersionId]/groups`, navigation entries in `compliance-rule-sets-page.tsx` and
`compliance-rule-set-result-page.tsx`, related i18n keys (`vi`, `en`, `types.ts`), mocks
(`rule-grouping-review.json`, mock-upstream entries) and tests.

API (`apps/api`): remove `pending`, `proposal`, `submit`, `approve` and their controller
routes. The read-only membership ledger endpoint is kept; the web no longer calls it, and
the localization counts the removed page showed remain on `LocalizationScopeReview`.

Contracts: remove proposal/submit/approve/pending schemas from `rule-groups.ts`;
`preparationClaimStageDecisionSchema.grouping` in `scope-review.ts` is left as is: it only
references `RULE_CATALOG_GROUP_IDS`, so it follows the V2 ids without fixture churn.

## 5. Database

One Prisma migration:

1. Replace the `RuleCatalogGroupId` enum with the 11 V2 members.
2. Map existing rows: `ARCHITECTURE_SAFETY_BY_DESIGN` → `CYBERSECURITY_TECHNICAL_CONTROLS`,
   `TESTING_CHANGE_ASSURANCE` → `AI_RISK_MANAGEMENT_ASSURANCE`; other ids keep their value.
   Update the stored `taxonomyVersion` and label columns of every row.
3. Relax the membership CHECK so `approvedBy` may equal `submittedBy` (an APPROVED row still
   needs an approver and a timestamp).
4. Drop `RuleCatalogGroupingProposal`. It only holds derived proposals, all with
   `proposedGroupId = null`.

Rule sets activated before this change keep a coarse mapped group. Exact V2 groups require
re-importing with the new files and re-activating.

## 6. Import data

A one-off script assigns `mainGroup` to the 363 rules in
`output-web-v5-portable`: keyword pass first, then a manual review of every rule. Output
goes to a new sibling directory `output-web-v5-portable-grouped`; originals are untouched.

## 7. Testing

- Contract: import rejects a missing or unknown `mainGroup`; accepts all 11 ids.
- Handler: `mainGroup` survives normalization and validation; a group-only change records
  a new revision; an unchanged re-import is still a replay.
- Activation: rules with `mainGroup` get APPROVED memberships with config labels; rules
  without it stay ungrouped; retry is idempotent; no overwrite of a different approved group.
- Migration: old rows map to the right V2 ids and labels.
- Web: grouping page and routes are gone; the localization admin view still works.
- Gates: `pnpm run check:business-logic-docs`, `pnpm run test:business-logic-docs`,
  typecheck, and the literal-union/enum search from AGENTS.md.

## Risks

- `mainGroup` inside `AssessmentRule.contract` changes `contentDigest` and
  `ruleSetDigest` for newly built rule sets. Confirm in planning that nothing pins old
  digests for rule sets built after this change.
- Removing two-person approval for grouping is deliberate. Grouping is presentation only
  and does not alter legal scope.
- The group is authored in the import file, so a wrong group is fixed by re-import, not
  in the UI.
