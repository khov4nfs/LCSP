# Admin page: Rule Set rules by main group

Date: 2026-12-03 · Branch: `fix/LCSP-428-build-rule-group` · Path: architectural (new page, no existing flow)

## Problem

The manual grouping review page was removed
(`2026-12-03-rule-main-group-in-import-design.md`), so no admin screen shows how a Rule
Set's Assessment Rules are grouped. The only place groups appear is the customer rule
picker. An admin importing grouped files cannot see the result without creating a
customer assessment or querying the database.

## Decision summary

Add a read-only admin page `/admin/compliance-rule-sets/<ruleSetVersionId>/groups` that
lists the rules of one Rule Set version under their declared main group. No API, BFF or
database change.

## Data source

`GET /admin/compliance-rule-sets/:id` (existing, via `useComplianceRuleSetResultQuery`)
already returns every Assessment Rule with its optional `mainGroup`: the read model spreads
the stored rule contract (`compliance-rule-set-read-model.service.ts`) and
`assessmentRuleSchema` carries `mainGroup`. The page groups `ruleSet.assessmentRules` in the
browser.

The page therefore shows the group **declared in the import**, not rows of
`RuleCatalogGroupMembership`. Both are written in the same activation transaction, so they
normally agree, but this page does not prove the membership rows exist.

## Page content

- Header: Rule Set version, lifecycle state, a link back to the Rule Set detail page.
- Summary chips, one per non-empty group with its rule count; activating a chip scrolls
  to that group's section.
- One section per non-empty group, in taxonomy order (`RULE_CATALOG_GROUP_IDS` order):
  name and description in the current locale (from `RULE_CATALOG_GROUP_DEFINITIONS`, the same
  labels customers see), rule count, and the rules.
- Each rule is rendered with the existing `ComplianceRuleSetResultAssessmentRule`
  (concept, rule id, expandable legal intent, criteria, evidence and sources). No new rule
  row component.
- A last section "Chưa gán nhóm" for rules without a valid `mainGroup` (for example Rule
  Sets activated before the main-group change). Empty groups are not rendered.
- States: loading skeleton, problem/error alert, and a Rule Set with no rules.

## Entry points

1. Button "Xem theo nhóm" on the Rule Set detail page
   (`compliance-rule-set-result-page.tsx`), where `RuleGroupingReview` used to be.
2. Link "Xem theo nhóm" on `ComplianceRuleSetActiveCard`, next to "Xem kết quả".

Admins reach it from `/admin/compliance-rule-sets` (tab "Bộ quy tắc") → the active card, or
the detail page.

## Structure (Atomic Design, feature-local)

| File | Role |
|---|---|
| `features/admin/utils/rule-set-group-view.ts` | Pure `groupRulesByMainGroup(rules)`: ordered groups + ungrouped; documented per AGENTS.md |
| `features/admin/types/compliance-rule-set-groups.types.ts` | Props and view types |
| `features/admin/components/molecules/rule-set-group-section.tsx` | One group card: label, count, rule list |
| `features/admin/components/organisms/compliance-rule-set-groups-page.tsx` | Fetch, loading/error states, chips, sections |
| `app/(admin)/admin/compliance-rule-sets/[ruleSetVersionId]/groups/page.tsx` | Route |
| `packages/i18n` (`vi`, `en`, `types.ts`) | Keys under `pages.complianceRuleSets.groups.*` and the two button labels |

UI copy (title, empty and ungrouped labels, chip and button text) goes through
`@lcsp/i18n`. Group names and descriptions come from the contracts config, the same
data-driven source as the customer picker, so they are not duplicated in i18n. No new
arbitrary Tailwind values.

## Testing

- Unit: `groupRulesByMainGroup` orders groups by taxonomy, puts rules without a valid
  group last, omits empty groups, keeps rule order inside a group.
- Render: the page shows group sections, counts and the ungrouped section for a mixed
  fixture, a loading state and an error state (existing `apps/web/tests` style).
- Gates: `apps/web` typecheck, `test:web`, the i18n key resolution test, and a search of
  changed TSX for built-in-equivalent `-[` utilities.

## Out of scope

Editing groups, a global "all Rule Sets" view, a sidebar menu entry, showing membership
rows or localization status, and any API or database change.
