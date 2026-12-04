# Admin Rule Set Groups Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A read-only admin page `/admin/compliance-rule-sets/<ruleSetVersionId>/groups` that lists a Rule Set's Assessment Rules under their declared main group, reachable from the Rule Set detail page and the active Rule Set card.

**Architecture:** No API, BFF or database change. The existing result query already returns each rule's optional `mainGroup`; a pure function groups the rules in the browser, a molecule renders one group, an organism renders chips plus sections, and a container page owns fetching and states. Each rule row reuses the existing `ComplianceRuleSetResultAssessmentRule` molecule.

**Tech Stack:** Next.js (App Router) + React, TanStack Query, `@lcsp/contracts`, `@lcsp/i18n`, node:test with the shared JSDOM harness in `apps/web/tests/support/dom.ts`.

**Spec:** `docs/superpowers/specs/2026-12-03-admin-rule-set-groups-page-design.md`

## Global Constraints

- `rtk` is not installed on this machine; run commands without the prefix.
- Branch `fix/LCSP-428-build-rule-group`. Commit messages are `type: LCSP-428 <summary>` and end with the line `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Stage only the files each task names (never a directory: `apps/api/src/modules/legal-rule-catalog/presentation/http/LCSP.code-workspace` is an unrelated untracked file).
- Frontend Atomic Design: feature components live in `features/admin/components/{molecules,organisms}`; types in `features/admin/types/`; pure helpers in `features/admin/utils/`. No schemas or static config inline in components.
- All UI copy resolves from `@lcsp/i18n` keys (`vi` and `en`). Group names and descriptions come from `RULE_CATALOG_GROUP_DEFINITIONS` in `@lcsp/contracts/assessment-domain` (the same labels customers see), not from i18n.
- Tailwind v4.3 policy: use built-in utilities; no arbitrary `-[` values where a built-in exists.
- Value sets are `as const` objects; no TS `enum`, no inline string-literal unions.
- Every new exported function carries a JSDoc block with exactly these headings: **Business purpose:**, **Business rules:**, **Execution flow:**, **Failure cases:**, **Side effects:**.
- `@lcsp/i18n` is consumed from `dist`: after editing `packages/i18n/src/**` run `pnpm --filter @lcsp/i18n build` before any web test.
- Web test commands (run from the repo root):
  - `.test.ts` / `.test.tsx` file: `pnpm --dir apps/api exec cross-env TSX_TSCONFIG_PATH=../web/tsconfig.test.json pnpm --dir ../web exec node --experimental-test-module-mocks --import tsx --test tests/<file>`
  - i18n key resolution: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test tests/i18n-web-keys.web.test.ts`
- Known unrelated failures on this machine (do not chase): `tests/live-evaluation-controls.web.test.ts` "supervised worker kills its owned process group" (no Python) and `admin-pricing-bff.test.ts` "model pricing BFF supports MOCK_MODE" (Windows `D:\D:\` path).

## File Structure

| File | Responsibility |
|---|---|
| `packages/i18n/src/types.ts`, `locales/en/pages.ts`, `locales/vi/pages.ts` | Keys `pages.complianceRuleSets.groups.*` and `pages.complianceRuleSets.viewByGroup` |
| `apps/web/src/features/admin/types/compliance-rule-set-groups.types.ts` (new) | Bucket and component prop types |
| `apps/web/src/features/admin/utils/rule-set-group-view.ts` (new) | Pure grouping, anchor id and label lookup |
| `apps/web/src/features/admin/components/molecules/rule-set-group-section.tsx` (new) | One group card |
| `apps/web/src/features/admin/components/organisms/compliance-rule-set-groups-view.tsx` (new) | Chips + sections + empty state (no fetching) |
| `apps/web/src/features/admin/components/organisms/compliance-rule-set-groups-page.tsx` (new) | Fetch, header, loading/error states |
| `apps/web/src/app/(admin)/admin/compliance-rule-sets/[ruleSetVersionId]/groups/page.tsx` (new) | Route |
| `apps/web/src/features/admin/components/organisms/compliance-rule-set-result-page.tsx` | "View by group" button |
| `apps/web/src/features/admin/components/molecules/compliance-rule-set-active-card.tsx` | "View by group" link |

---

### Task 1: i18n keys

**Files:**
- Modify: `packages/i18n/src/types.ts` (inside `pages.complianceRuleSets`: after `viewResult: string;` at ~line 506, and a new `groups` block directly before `result: {` at ~line 638)
- Modify: `packages/i18n/src/locales/en/pages.ts` (same two places, ~lines 509 and 667)
- Modify: `packages/i18n/src/locales/vi/pages.ts` (same two places, ~lines 507 and 672)

**Interfaces:**
- Produces keys: `pages.complianceRuleSets.viewByGroup`, `pages.complianceRuleSets.groups.{title,description,backToResult,summary,ruleCount,ungrouped,ungroupedHelp,empty}`. `ruleCount` contains the placeholder `{count}`.

- [ ] **Step 1: Add the keys with a CRLF-safe script**

```bash
node -e '
const fs = require("node:fs");
function edit(file, pairs) {
  let s = fs.readFileSync(file, "utf8");
  const crlf = s.includes("\r\n");
  if (crlf) s = s.replace(/\r\n/g, "\n");
  for (const [from, to] of pairs) {
    if (s.split(from).length !== 2) throw new Error("anchor not unique in " + file + ": " + from.slice(0, 60));
    s = s.replace(from, to);
  }
  if (crlf) s = s.replace(/\n/g, "\r\n");
  fs.writeFileSync(file, s);
  console.log("edited", file);
}
edit("packages/i18n/src/types.ts", [
  ["    viewResult: string;\n    confirmReplaceTitle: string;",
   "    viewResult: string;\n    viewByGroup: string;\n    confirmReplaceTitle: string;"],
  ["    result: {\n      title: string;\n      backToHistory: string;",
   "    groups: {\n      title: string;\n      description: string;\n      backToResult: string;\n      summary: string;\n      ruleCount: string;\n      ungrouped: string;\n      ungroupedHelp: string;\n      empty: string;\n    };\n    result: {\n      title: string;\n      backToHistory: string;"],
]);
edit("packages/i18n/src/locales/en/pages.ts", [
  ["    viewResult: \"View result\",\n    confirmReplaceTitle: \"Prepare a new rule set version?\",",
   "    viewResult: \"View result\",\n    viewByGroup: \"View by group\",\n    confirmReplaceTitle: \"Prepare a new rule set version?\","],
  ["    result: {\n      title: \"Rule set result\",\n      backToHistory: \"Back to rule sets\",",
   "    groups: {\n      title: \"Rules by group\",\n      description:\n        \"Assessment rules of this rule set, arranged by the main group declared when they were imported.\",\n      backToResult: \"Back to rule set result\",\n      summary: \"Rules per group\",\n      ruleCount: \"Rules: {count}\",\n      ungrouped: \"Ungrouped\",\n      ungroupedHelp:\n        \"These rules declare no main group, for example because the rule set was activated before groups were supported. Import the rules again with a grouped file and activate them to assign groups.\",\n      empty: \"This rule set has no assessment rules.\",\n    },\n    result: {\n      title: \"Rule set result\",\n      backToHistory: \"Back to rule sets\","],
]);
edit("packages/i18n/src/locales/vi/pages.ts", [
  ["    viewResult: \"Xem kết quả\",\n    confirmReplaceTitle: \"Chuẩn bị phiên bản bộ quy tắc mới?\",",
   "    viewResult: \"Xem kết quả\",\n    viewByGroup: \"Xem theo nhóm\",\n    confirmReplaceTitle: \"Chuẩn bị phiên bản bộ quy tắc mới?\","],
  ["    result: {\n      title: \"Kết quả bộ quy tắc\",\n      backToHistory: \"Quay lại danh sách bộ quy tắc\",",
   "    groups: {\n      title: \"Quy tắc theo nhóm\",\n      description:\n        \"Các quy tắc đánh giá của bộ quy tắc này, xếp theo nhóm chính được khai báo khi import.\",\n      backToResult: \"Quay lại kết quả bộ quy tắc\",\n      summary: \"Số quy tắc theo nhóm\",\n      ruleCount: \"Số quy tắc: {count}\",\n      ungrouped: \"Chưa gán nhóm\",\n      ungroupedHelp:\n        \"Các quy tắc này không khai báo nhóm chính, ví dụ do bộ quy tắc được kích hoạt trước khi hỗ trợ nhóm. Hãy import lại bằng file có nhóm rồi kích hoạt để gán nhóm.\",\n      empty: \"Bộ quy tắc này chưa có quy tắc đánh giá nào.\",\n    },\n    result: {\n      title: \"Kết quả bộ quy tắc\",\n      backToHistory: \"Quay lại danh sách bộ quy tắc\","],
]);
'
```
Expected: three `edited ...` lines and no exception (a thrown "anchor not unique" means a context moved; fix the anchor, do not loosen it).

- [ ] **Step 2: Build i18n and run the resolution test**

Run: `pnpm --filter @lcsp/i18n build`
Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test tests/i18n-web-keys.web.test.ts`
Expected: build exits 0 (en and vi both satisfy the new type) and the test passes.

- [ ] **Step 3: Commit**

```bash
git add packages/i18n/src/types.ts packages/i18n/src/locales/en/pages.ts packages/i18n/src/locales/vi/pages.ts
git commit -m "feat: LCSP-428 add i18n keys for the rule set groups page

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Pure grouping helper and types

**Files:**
- Create: `apps/web/src/features/admin/types/compliance-rule-set-groups.types.ts`
- Create: `apps/web/src/features/admin/utils/rule-set-group-view.ts`
- Test: `apps/web/tests/rule-set-group-view.test.ts`

**Interfaces:**
- Produces (types file):
  - `type RuleSetGroupBucket = { groupId: RuleCatalogGroupId | null; rules: ComplianceRuleSetResultAssessmentRule[] }`
  - `type ComplianceRuleSetGroupsPageProps = { ruleSetVersionId: string }`
  - `type RuleSetGroupSectionProps = RuleSetGroupBucket & { locale: Locale }`
  - `type ComplianceRuleSetGroupsViewProps = { rules: ComplianceRuleSetResultAssessmentRule[]; locale: Locale }`
- Produces (util):
  - `groupRulesByMainGroup(rules: readonly ComplianceRuleSetResultAssessmentRule[]): RuleSetGroupBucket[]`
  - `ruleSetGroupAnchorId(groupId: RuleCatalogGroupId | null): string`
  - `ruleSetGroupText(groupId: RuleCatalogGroupId | null, locale: Locale): { name: string; description: string } | null`

- [ ] **Step 1: Write the failing test**

```ts
// apps/web/tests/rule-set-group-view.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
} from "@lcsp/contracts/assessment-domain";
import {
  groupRulesByMainGroup,
  ruleSetGroupAnchorId,
  ruleSetGroupText,
} from "../src/features/admin/utils/rule-set-group-view.ts";

const rule = (assessmentRuleId: string, mainGroup?: string) =>
  ({ assessmentRuleId, ...(mainGroup ? { mainGroup } : {}) }) as never;

test("groups follow taxonomy order, not the order rules arrive in", () => {
  const buckets = groupRulesByMainGroup([
    rule("r1", RULE_CATALOG_GROUP_IDS.HUMAN_OVERSIGHT_INTERVENTION),
    rule("r2", RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE),
    rule("r3", RULE_CATALOG_GROUP_IDS.HUMAN_OVERSIGHT_INTERVENTION),
  ]);
  assert.deepEqual(
    buckets.map((bucket) => bucket.groupId),
    [
      RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE,
      RULE_CATALOG_GROUP_IDS.HUMAN_OVERSIGHT_INTERVENTION,
    ],
  );
});

test("rules keep their order inside a group", () => {
  const [bucket] = groupRulesByMainGroup([
    rule("r1", RULE_CATALOG_GROUP_IDS.DATA_SUBJECT_RIGHTS),
    rule("r2", RULE_CATALOG_GROUP_IDS.DATA_SUBJECT_RIGHTS),
    rule("r3", RULE_CATALOG_GROUP_IDS.DATA_SUBJECT_RIGHTS),
  ]);
  assert.deepEqual(
    bucket.rules.map((r) => r.assessmentRuleId),
    ["r1", "r2", "r3"],
  );
});

test("rules without a valid group go last in one ungrouped bucket", () => {
  const buckets = groupRulesByMainGroup([
    rule("r1"),
    rule("r2", RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE),
    rule("r3", "ARCHITECTURE_SAFETY_BY_DESIGN"),
  ]);
  assert.equal(buckets.length, 2);
  assert.equal(buckets[0].groupId, RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE);
  assert.equal(buckets[1].groupId, null);
  assert.deepEqual(
    buckets[1].rules.map((r) => r.assessmentRuleId),
    ["r1", "r3"],
  );
});

test("empty groups are omitted and no rules give no buckets", () => {
  assert.deepEqual(groupRulesByMainGroup([]), []);
  const buckets = groupRulesByMainGroup([
    rule("r1", RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE),
  ]);
  assert.equal(buckets.length, 1);
});

test("anchor ids and labels are stable and locale-aware", () => {
  assert.equal(
    ruleSetGroupAnchorId(RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE),
    "rule-group-CONSENT_AND_NOTICE",
  );
  assert.equal(ruleSetGroupAnchorId(null), "rule-group-UNGROUPED");
  assert.equal(ruleSetGroupText(null, "en"), null);
  const definition =
    RULE_CATALOG_GROUP_DEFINITIONS[RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE];
  assert.deepEqual(
    ruleSetGroupText(RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE, "en"),
    { name: definition.nameEn, description: definition.descriptionEn },
  );
  assert.deepEqual(
    ruleSetGroupText(RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE, "vi"),
    { name: definition.nameVi, description: definition.descriptionVi },
  );
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --dir apps/api exec cross-env TSX_TSCONFIG_PATH=../web/tsconfig.test.json pnpm --dir ../web exec node --experimental-test-module-mocks --import tsx --test tests/rule-set-group-view.test.ts`
Expected: FAIL — cannot find `rule-set-group-view.ts`.

- [ ] **Step 3: Create the types file**

```ts
// apps/web/src/features/admin/types/compliance-rule-set-groups.types.ts
import type { RuleCatalogGroupId } from "@lcsp/contracts/assessment-domain";
import type { Locale } from "@lcsp/contracts/shared";
import type { ComplianceRuleSetResultAssessmentRule } from "./compliance-rule-set-result.types";

/** The rules of one main group; `groupId` is null for rules that declare no valid group. */
export type RuleSetGroupBucket = {
  groupId: RuleCatalogGroupId | null;
  rules: ComplianceRuleSetResultAssessmentRule[];
};
export type ComplianceRuleSetGroupsPageProps = {
  ruleSetVersionId: string;
};
export type RuleSetGroupSectionProps = RuleSetGroupBucket & {
  locale: Locale;
};
export type ComplianceRuleSetGroupsViewProps = {
  rules: ComplianceRuleSetResultAssessmentRule[];
  locale: Locale;
};
```

- [ ] **Step 4: Implement the helper**

```ts
// apps/web/src/features/admin/utils/rule-set-group-view.ts
import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
  type RuleCatalogGroupId,
} from "@lcsp/contracts/assessment-domain";
import type { Locale } from "@lcsp/contracts/shared";
import type { ComplianceRuleSetResultAssessmentRule } from "../types/compliance-rule-set-result.types";
import type { RuleSetGroupBucket } from "../types/compliance-rule-set-groups.types";

const TAXONOMY_ORDER = Object.values(RULE_CATALOG_GROUP_IDS);

/**
 * Business purpose: Arrange a Rule Set's Assessment Rules under the main group their import declared, so an admin can see how customers will find them.
 *
 * Business rules:
 * - Groups appear in taxonomy order, not arrival order; rules keep their own order inside a group.
 * - A rule with no main group, or one outside the current taxonomy, is never guessed into a group: it goes to a single trailing ungrouped bucket.
 * - Groups with no rules are omitted.
 *
 * Execution flow:
 * 1. Bucket each rule by its declared main group, or set it aside as ungrouped.
 * 2. Emit non-empty groups in taxonomy order, then the ungrouped bucket if it has rules.
 *
 * Failure cases:
 * - None: unrecognised values fall into the ungrouped bucket and an empty input gives no buckets.
 *
 * Side effects:
 * - Pure; nothing is read from or written to any service.
 */
export function groupRulesByMainGroup(
  rules: readonly ComplianceRuleSetResultAssessmentRule[],
): RuleSetGroupBucket[] {
  const byGroup = new Map<
    RuleCatalogGroupId,
    ComplianceRuleSetResultAssessmentRule[]
  >();
  const ungrouped: ComplianceRuleSetResultAssessmentRule[] = [];
  for (const rule of rules) {
    const groupId = rule.mainGroup;
    if (groupId && TAXONOMY_ORDER.includes(groupId)) {
      byGroup.set(groupId, [...(byGroup.get(groupId) ?? []), rule]);
    } else {
      ungrouped.push(rule);
    }
  }
  return [
    ...TAXONOMY_ORDER.flatMap((groupId) => {
      const members = byGroup.get(groupId);
      return members?.length ? [{ groupId, rules: members }] : [];
    }),
    ...(ungrouped.length ? [{ groupId: null, rules: ungrouped }] : []),
  ];
}

/**
 * Business purpose: Give a group's summary chip and its section the same in-page anchor.
 *
 * Business rules:
 * - The ungrouped bucket has its own fixed anchor so it can be linked like any group.
 *
 * Execution flow:
 * 1. Prefix the group id, or the fixed ungrouped token.
 *
 * Failure cases:
 * - None.
 *
 * Side effects:
 * - Pure.
 */
export function ruleSetGroupAnchorId(groupId: RuleCatalogGroupId | null) {
  return `rule-group-${groupId ?? "UNGROUPED"}`;
}

/**
 * Business purpose: Show a group's name and description in the admin's language, using the same labels customers see.
 *
 * Business rules:
 * - Labels come only from the shared taxonomy definitions, never from the import document.
 * - The ungrouped bucket has no definition; the caller supplies its translated copy.
 *
 * Execution flow:
 * 1. Return null for the ungrouped bucket.
 * 2. Otherwise pick the Vietnamese or English label pair of the group.
 *
 * Failure cases:
 * - None: every taxonomy id has a definition.
 *
 * Side effects:
 * - Pure.
 */
export function ruleSetGroupText(
  groupId: RuleCatalogGroupId | null,
  locale: Locale,
): { name: string; description: string } | null {
  if (!groupId) return null;
  const definition = RULE_CATALOG_GROUP_DEFINITIONS[groupId];
  return locale === "vi"
    ? { name: definition.nameVi, description: definition.descriptionVi }
    : { name: definition.nameEn, description: definition.descriptionEn };
}
```

- [ ] **Step 5: Run to verify it passes**

Run: `pnpm --dir apps/api exec cross-env TSX_TSCONFIG_PATH=../web/tsconfig.test.json pnpm --dir ../web exec node --experimental-test-module-mocks --import tsx --test tests/rule-set-group-view.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/features/admin/types/compliance-rule-set-groups.types.ts apps/web/src/features/admin/utils/rule-set-group-view.ts apps/web/tests/rule-set-group-view.test.ts
git commit -m "feat: LCSP-428 group rule set rules by declared main group

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Group section molecule and groups view organism

**Files:**
- Create: `apps/web/src/features/admin/components/molecules/rule-set-group-section.tsx`
- Create: `apps/web/src/features/admin/components/organisms/compliance-rule-set-groups-view.tsx`
- Test: `apps/web/tests/compliance-rule-set-groups-view.test.tsx`

**Interfaces:**
- Consumes: `groupRulesByMainGroup`, `ruleSetGroupAnchorId`, `ruleSetGroupText` and the prop types from Task 2; the i18n keys from Task 1; existing `ComplianceRuleSetResultAssessmentRule` molecule.
- Produces: `RuleSetGroupSection(props: RuleSetGroupSectionProps)` rendering a `Card` with `id={ruleSetGroupAnchorId(groupId)}` and `data-rule-group={groupId ?? "UNGROUPED"}`; `ComplianceRuleSetGroupsView(props: ComplianceRuleSetGroupsViewProps)` rendering a chip `<nav>` whose links are `#<anchor>` plus one section per bucket, or an empty alert.

- [ ] **Step 1: Write the failing test**

```tsx
// apps/web/tests/compliance-rule-set-groups-view.test.tsx
// The DOM globals must exist before the UI primitives are loaded, so this import stays first.
import { render } from "./support/dom.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React from "react";
import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
  type RuleCatalogGroupId,
} from "@lcsp/contracts/assessment-domain";
import { complianceRuleSetResultSchema } from "@lcsp/contracts/compliance-rule-set";
import { setAppLocale } from "../src/lib/locale.ts";
import { ComplianceRuleSetGroupsView } from "../src/features/admin/components/organisms/compliance-rule-set-groups-view.tsx";

setAppLocale("en");

const result = complianceRuleSetResultSchema.parse(
  JSON.parse(
    readFileSync(
      new URL(
        "../src/public/assets/mocks/admin-compliance-rule-set-result.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);
const base = result.ruleSet.assessmentRules[0];
const rule = (
  assessmentRuleId: string,
  concept: string,
  mainGroup?: RuleCatalogGroupId,
) => ({ ...structuredClone(base), assessmentRuleId, concept, mainGroup });

const rules = [
  rule("R-OVS", "Oversight rule", RULE_CATALOG_GROUP_IDS.HUMAN_OVERSIGHT_INTERVENTION),
  rule("R-CON-1", "Consent rule one", RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE),
  rule("R-CON-2", "Consent rule two", RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE),
  rule("R-OLD", "Legacy rule"),
];

test("rules are shown under their groups in taxonomy order with counts and an ungrouped section last", () => {
  const rendered = render(<ComplianceRuleSetGroupsView rules={rules} locale="en" />);
  const sections = [...rendered.querySelectorAll("[data-rule-group]")];
  assert.deepEqual(
    sections.map((section) => section.getAttribute("data-rule-group")),
    ["CONSENT_AND_NOTICE", "HUMAN_OVERSIGHT_INTERVENTION", "UNGROUPED"],
  );
  const text = rendered.textContent ?? "";
  assert.ok(text.includes(RULE_CATALOG_GROUP_DEFINITIONS.CONSENT_AND_NOTICE.nameEn));
  assert.ok(text.includes("Rules: 2"));
  assert.ok(text.includes("Ungrouped"));
  for (const concept of ["Oversight rule", "Consent rule one", "Consent rule two", "Legacy rule"])
    assert.ok(text.includes(concept), concept);
});

test("summary chips link to the matching group sections", () => {
  const rendered = render(<ComplianceRuleSetGroupsView rules={rules} locale="en" />);
  const hrefs = [...rendered.querySelectorAll("nav a")].map((link) =>
    link.getAttribute("href"),
  );
  assert.deepEqual(hrefs, [
    "#rule-group-CONSENT_AND_NOTICE",
    "#rule-group-HUMAN_OVERSIGHT_INTERVENTION",
    "#rule-group-UNGROUPED",
  ]);
  for (const href of hrefs)
    assert.ok(rendered.querySelector(href as string), `${href} target exists`);
});

test("group names follow the locale of the view", () => {
  const rendered = render(<ComplianceRuleSetGroupsView rules={rules} locale="vi" />);
  assert.ok(
    (rendered.textContent ?? "").includes(
      RULE_CATALOG_GROUP_DEFINITIONS.CONSENT_AND_NOTICE.nameVi,
    ),
  );
});

test("a rule set whose rules declare no group shows only the ungrouped section with guidance", () => {
  const rendered = render(
    <ComplianceRuleSetGroupsView rules={[rule("R-OLD", "Legacy rule")]} locale="en" />,
  );
  const sections = [...rendered.querySelectorAll("[data-rule-group]")];
  assert.deepEqual(
    sections.map((section) => section.getAttribute("data-rule-group")),
    ["UNGROUPED"],
  );
  assert.match(rendered.textContent ?? "", /Import the rules again with a grouped file/);
});

test("a rule set with no rules says so instead of rendering blank", () => {
  const rendered = render(<ComplianceRuleSetGroupsView rules={[]} locale="en" />);
  assert.match(rendered.textContent ?? "", /no assessment rules/);
  assert.equal(rendered.querySelector("[data-rule-group]"), null);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --dir apps/api exec cross-env TSX_TSCONFIG_PATH=../web/tsconfig.test.json pnpm --dir ../web exec node --experimental-test-module-mocks --import tsx --test tests/compliance-rule-set-groups-view.test.tsx`
Expected: FAIL — cannot find `compliance-rule-set-groups-view.tsx`.

- [ ] **Step 3: Create the molecule**

```tsx
// apps/web/src/features/admin/components/molecules/rule-set-group-section.tsx
import type { MessageKey } from "@lcsp/i18n";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import type { RuleSetGroupSectionProps } from "../../types/compliance-rule-set-groups.types";
import {
  ruleSetGroupAnchorId,
  ruleSetGroupText,
} from "../../utils/rule-set-group-view";
import { ComplianceRuleSetResultAssessmentRule } from "./compliance-rule-set-result-assessment-rule";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Show one main group of a Rule Set with its rules so an admin can check what customers will find under that group.
 *
 * Business rules:
 * - Group name and description come from the shared taxonomy in the admin's language; the ungrouped section explains why a rule has no group and how to fix it.
 * - Each rule is shown with the same read-only detail used on the Rule Set result page.
 *
 * Execution flow:
 * 1. Resolve the group's labels, or the ungrouped copy.
 * 2. Render the header with the rule count, then one expandable row per rule.
 *
 * Failure cases:
 * - None: the section only renders what it is given.
 *
 * Side effects:
 * - Pure rendering; nothing is read or changed.
 */
export function RuleSetGroupSection({
  groupId,
  rules,
  locale,
}: RuleSetGroupSectionProps) {
  const text = ruleSetGroupText(groupId, locale);
  return (
    <Card
      id={ruleSetGroupAnchorId(groupId)}
      data-rule-group={groupId ?? "UNGROUPED"}
    >
      <CardHeader>
        <CardTitle>
          {text?.name ?? t("pages.complianceRuleSets.groups.ungrouped")}
        </CardTitle>
        <CardDescription>
          {text?.description ??
            t("pages.complianceRuleSets.groups.ungroupedHelp")}
        </CardDescription>
        <div>
          <Badge variant="secondary">
            {formatAppMessage("pages.complianceRuleSets.groups.ruleCount", {
              count: rules.length,
            })}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {rules.map((rule) => (
          <ComplianceRuleSetResultAssessmentRule
            key={rule.assessmentRuleId}
            rule={rule}
          />
        ))}
      </CardContent>
    </Card>
  );
}
```

- [ ] **Step 4: Create the view organism**

```tsx
// apps/web/src/features/admin/components/organisms/compliance-rule-set-groups-view.tsx
import type { MessageKey } from "@lcsp/i18n";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import type { ComplianceRuleSetGroupsViewProps } from "../../types/compliance-rule-set-groups.types";
import {
  groupRulesByMainGroup,
  ruleSetGroupAnchorId,
  ruleSetGroupText,
} from "../../utils/rule-set-group-view";
import { RuleSetGroupSection } from "../molecules/rule-set-group-section";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Let an admin see a Rule Set's Assessment Rules arranged by main group, with a jump list of how many rules each group holds.
 *
 * Business rules:
 * - Only groups that hold rules are shown, in taxonomy order, plus an ungrouped section for rules that declare none.
 * - A Rule Set with no rules says so rather than rendering an empty page.
 *
 * Execution flow:
 * 1. Bucket the rules by declared main group.
 * 2. Render a chip per bucket linking to its section, then the sections.
 *
 * Failure cases:
 * - No rules renders the empty notice; nothing is fetched here.
 *
 * Side effects:
 * - Pure rendering; the in-page links only scroll.
 */
export function ComplianceRuleSetGroupsView({
  rules,
  locale,
}: ComplianceRuleSetGroupsViewProps) {
  const buckets = groupRulesByMainGroup(rules);
  if (!buckets.length)
    return (
      <Alert>
        <AlertDescription>
          {t("pages.complianceRuleSets.groups.empty")}
        </AlertDescription>
      </Alert>
    );
  return (
    <>
      <nav
        aria-label={t("pages.complianceRuleSets.groups.summary")}
        className="flex flex-wrap gap-2"
      >
        {buckets.map((bucket) => (
          <a
            key={bucket.groupId ?? "UNGROUPED"}
            href={`#${ruleSetGroupAnchorId(bucket.groupId)}`}
          >
            <Badge variant="outline">
              {ruleSetGroupText(bucket.groupId, locale)?.name ??
                t("pages.complianceRuleSets.groups.ungrouped")}
              {" · "}
              {formatAppMessage("pages.complianceRuleSets.groups.ruleCount", {
                count: bucket.rules.length,
              })}
            </Badge>
          </a>
        ))}
      </nav>
      {buckets.map((bucket) => (
        <RuleSetGroupSection
          key={bucket.groupId ?? "UNGROUPED"}
          groupId={bucket.groupId}
          rules={bucket.rules}
          locale={locale}
        />
      ))}
    </>
  );
}
```

- [ ] **Step 5: Run to verify it passes**

Run: `pnpm --dir apps/api exec cross-env TSX_TSCONFIG_PATH=../web/tsconfig.test.json pnpm --dir ../web exec node --experimental-test-module-mocks --import tsx --test tests/compliance-rule-set-groups-view.test.tsx`
Expected: PASS (5 tests). If `Alert`/`Badge` exports differ from the names above, open `apps/web/src/components/ui/alert.tsx` and `badge.tsx` and use their actual exports (the Rule Set result page imports the same two components from these paths).

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/features/admin/components/molecules/rule-set-group-section.tsx apps/web/src/features/admin/components/organisms/compliance-rule-set-groups-view.tsx apps/web/tests/compliance-rule-set-groups-view.test.tsx
git commit -m "feat: LCSP-428 render rule set rules grouped by main group

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Container page and route

**Files:**
- Create: `apps/web/src/features/admin/components/organisms/compliance-rule-set-groups-page.tsx`
- Create: `apps/web/src/app/(admin)/admin/compliance-rule-sets/[ruleSetVersionId]/groups/page.tsx`
- Test: `apps/web/tests/compliance-rule-set-groups-page.test.tsx`

**Interfaces:**
- Consumes: `ComplianceRuleSetGroupsView` (Task 3), `useComplianceRuleSetResultQuery(ruleSetVersionId)` from `@/lib/api/compliance-rule-set-queries`, `useAppLocale()` from `@/components/providers/locale-provider`, `LIFECYCLE_STATUS_TONES` from `../../config/rule-set-lifecycle.config`.
- Produces: `ComplianceRuleSetGroupsPage({ ruleSetVersionId }: ComplianceRuleSetGroupsPageProps)`; route `/admin/compliance-rule-sets/[ruleSetVersionId]/groups`.

- [ ] **Step 1: Write the failing test**

```tsx
// apps/web/tests/compliance-rule-set-groups-page.test.tsx
// The DOM globals must exist before the UI primitives are loaded, so this import stays first.
import { buttons, byText, click, installFetch, render, settle } from "./support/dom.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
} from "@lcsp/contracts/assessment-domain";
import {
  COMPLIANCE_RULE_SET_ERROR_CODES,
  complianceRuleSetResultSchema,
} from "@lcsp/contracts/compliance-rule-set";
import { LocaleProvider } from "../src/components/providers/locale-provider.tsx";
import { problemEnvelope } from "../src/lib/api/problem-envelope.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { ComplianceRuleSetGroupsPage } from "../src/features/admin/components/organisms/compliance-rule-set-groups-page.tsx";

setAppLocale("en");

const fixture = complianceRuleSetResultSchema.parse(
  JSON.parse(
    readFileSync(
      new URL(
        "../src/public/assets/mocks/admin-compliance-rule-set-result.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);
const grouped = structuredClone(fixture);
grouped.ruleSet.assessmentRules = [
  { ...structuredClone(fixture.ruleSet.assessmentRules[0]), assessmentRuleId: "R-A", concept: "Rule A", mainGroup: RULE_CATALOG_GROUP_IDS.DATA_SUBJECT_RIGHTS },
  { ...structuredClone(fixture.ruleSet.assessmentRules[0]), assessmentRuleId: "R-B", concept: "Rule B" },
];
const ID = grouped.ruleSet.ruleSetVersionId;
const ROUTE = `GET /api/admin/compliance-rule-sets/${ID}`;

function open() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  return render(
    <LocaleProvider initialLocale="en">
      <QueryClientProvider client={client}>
        <ComplianceRuleSetGroupsPage ruleSetVersionId={ID} />
      </QueryClientProvider>
    </LocaleProvider>,
  );
}

test("the page lists the rule set's rules under their groups and links back, read-only", async () => {
  const stub = installFetch({ [ROUTE]: grouped });
  try {
    const rendered = open();
    await settle();
    const text = rendered.textContent ?? "";
    assert.match(text, /Rules by group/);
    assert.ok(text.includes(grouped.ruleSet.version));
    assert.ok(text.includes(RULE_CATALOG_GROUP_DEFINITIONS.DATA_SUBJECT_RIGHTS.nameEn));
    assert.ok(text.includes("Rule A") && text.includes("Rule B"));
    assert.ok(text.includes("Ungrouped"));
    const hrefs = [...rendered.querySelectorAll("a")].map((link) => link.getAttribute("href"));
    assert.ok(hrefs.includes(`/admin/compliance-rule-sets/${ID}`), "back to the result page");
    assert.ok(hrefs.includes("/admin/compliance-rule-sets"), "back to the rule sets");
    assert.equal(stub.calls.filter((call) => call.method !== "GET").length, 0, "read-only");
  } finally {
    stub.restore();
  }
});

test("an unknown version shows a not-found state without a retry button", async () => {
  const stub = installFetch({
    [ROUTE]: Response.json(
      problemEnvelope(COMPLIANCE_RULE_SET_ERROR_CODES.ruleSetNotFound, 404),
      { status: 404 },
    ),
  });
  try {
    const rendered = open();
    await settle();
    assert.match(rendered.textContent ?? "", /not found/i);
    assert.equal(byText(rendered, "button", "Retry"), null);
  } finally {
    stub.restore();
  }
});

test("a failed load shows an error with a working retry", async () => {
  const routes: Record<string, unknown> = {
    [ROUTE]: Response.json(problemEnvelope("UPSTREAM_UNAVAILABLE", 503), { status: 503 }),
  };
  const stub = installFetch(routes);
  try {
    const rendered = open();
    await settle();
    assert.match(rendered.textContent ?? "", /Could not load rule set result/);
    routes[ROUTE] = grouped;
    click(buttons(rendered).find((button) => /Retry/.test(button.textContent ?? "")) ?? null);
    await settle(8);
    assert.match(rendered.textContent ?? "", /Rules by group/);
  } finally {
    stub.restore();
  }
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --dir apps/api exec cross-env TSX_TSCONFIG_PATH=../web/tsconfig.test.json pnpm --dir ../web exec node --experimental-test-module-mocks --import tsx --test tests/compliance-rule-set-groups-page.test.tsx`
Expected: FAIL — cannot find `compliance-rule-set-groups-page.tsx`.

- [ ] **Step 3: Create the page component**

```tsx
// apps/web/src/features/admin/components/organisms/compliance-rule-set-groups-page.tsx
"use client";

import Link from "next/link";
import type { MessageKey } from "@lcsp/i18n";
import { COMPLIANCE_RULE_SET_ERROR_CODES } from "@lcsp/contracts/compliance-rule-set";
import { StatusBadge } from "@/components/atoms/status-badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppLocale } from "@/components/providers/locale-provider";
import { useComplianceRuleSetResultQuery } from "@/lib/api/compliance-rule-set-queries";
import { resolveAppMessage } from "@/lib/i18n";
import { LIFECYCLE_STATUS_TONES } from "../../config/rule-set-lifecycle.config";
import type { ComplianceRuleSetGroupsPageProps } from "../../types/compliance-rule-set-groups.types";
import { ComplianceRuleSetGroupsView } from "./compliance-rule-set-groups-view";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Let an Admin check how one Rule Set's Assessment Rules are grouped, for example after importing files that declare main groups.
 *
 * Business rules:
 * - Read-only: it never changes a rule, a group or the Rule Set; the API stays authoritative for Admin access.
 * - The groups shown are the ones declared in the import and stored with each rule, in the Admin's language.
 * - A missing version or a load error shows a recoverable message, never an empty page.
 *
 * Execution flow:
 * 1. Load the stored Rule Set version through the existing result query.
 * 2. Show a skeleton while loading, or the not-found / error state with a retry for load errors.
 * 3. Otherwise show the header with navigation back, then the grouped rules.
 *
 * Failure cases:
 * - A not-found version shows a description without retry; any other failure offers a retry.
 *
 * Side effects:
 * - One read query; no mutations.
 */
export function ComplianceRuleSetGroupsPage({
  ruleSetVersionId,
}: ComplianceRuleSetGroupsPageProps) {
  const result = useComplianceRuleSetResultQuery(ruleSetVersionId);
  const locale = useAppLocale();

  if (result.isPending) {
    return (
      <div className="flex flex-col gap-6 pb-12">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (result.isError) {
    const notFound =
      result.error.message === COMPLIANCE_RULE_SET_ERROR_CODES.ruleSetNotFound;
    return (
      <div className="flex flex-col gap-4">
        <Link
          className="text-sm font-medium text-primary underline underline-offset-4"
          href="/admin/compliance-rule-sets"
        >
          {t("pages.complianceRuleSets.result.backToHistory")}
        </Link>
        <Alert variant={notFound ? "default" : "destructive"}>
          <AlertDescription className="flex flex-col items-start gap-3">
            <span>
              {t(
                notFound
                  ? "pages.complianceRuleSets.result.notFoundDescription"
                  : "pages.complianceRuleSets.result.loadErrorDescription",
              )}
            </span>
            {!notFound ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => void result.refetch()}
              >
                {t("pages.complianceRuleSets.result.retry")}
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
        <h1 className="text-xl font-semibold">
          {t(
            notFound
              ? "pages.complianceRuleSets.result.notFoundTitle"
              : "pages.complianceRuleSets.result.loadErrorTitle",
          )}
        </h1>
      </div>
    );
  }

  const { ruleSet } = result.data;
  return (
    <div
      className="flex min-w-0 max-w-full flex-col gap-6 pb-12"
      data-component="ComplianceRuleSetGroupsPage"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <header className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold">
              {t("pages.complianceRuleSets.groups.title")} · {ruleSet.version}
            </h1>
            <StatusBadge
              tone={LIFECYCLE_STATUS_TONES[ruleSet.lifecycleState]}
              label={t(
                `pages.complianceRuleSets.states.${ruleSet.lifecycleState}`,
              )}
            />
          </div>
          <p className="text-sm text-muted-foreground">
            {t("pages.complianceRuleSets.groups.description")}
          </p>
        </header>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            render={
              <Link
                href={`/admin/compliance-rule-sets/${ruleSet.ruleSetVersionId}`}
              />
            }
            nativeButton={false}
          >
            {t("pages.complianceRuleSets.groups.backToResult")}
          </Button>
          <Button
            variant="outline"
            render={<Link href="/admin/compliance-rule-sets" />}
            nativeButton={false}
          >
            {t("pages.complianceRuleSets.reactivation.backToRuleSets")}
          </Button>
        </div>
      </div>
      <ComplianceRuleSetGroupsView
        rules={ruleSet.assessmentRules}
        locale={locale}
      />
    </div>
  );
}
```

- [ ] **Step 4: Create the route**

```tsx
// apps/web/src/app/(admin)/admin/compliance-rule-sets/[ruleSetVersionId]/groups/page.tsx
import { ComplianceRuleSetGroupsPage } from "@/features/admin/components/organisms/compliance-rule-set-groups-page";

export default async function ComplianceRuleSetGroupsRoute({
  params,
}: {
  params: Promise<{ ruleSetVersionId: string }>;
}) {
  const { ruleSetVersionId } = await params;
  return <ComplianceRuleSetGroupsPage ruleSetVersionId={ruleSetVersionId} />;
}
```

- [ ] **Step 5: Run to verify it passes**

Run: `pnpm --dir apps/api exec cross-env TSX_TSCONFIG_PATH=../web/tsconfig.test.json pnpm --dir ../web exec node --experimental-test-module-mocks --import tsx --test tests/compliance-rule-set-groups-page.test.tsx`
Expected: PASS (3 tests). If `LocaleProvider` cannot take `initialLocale="en"` after `setAppLocale("en")`, keep `setAppLocale("en")` and read `components/providers/locale-provider.tsx` to match its props.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/features/admin/components/organisms/compliance-rule-set-groups-page.tsx "apps/web/src/app/(admin)/admin/compliance-rule-sets/[ruleSetVersionId]/groups/page.tsx" apps/web/tests/compliance-rule-set-groups-page.test.tsx
git commit -m "feat: LCSP-428 add the admin rule set groups page

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Entry points

**Files:**
- Modify: `apps/web/src/features/admin/components/organisms/compliance-rule-set-result-page.tsx` (header button row, next to the "Back to rule sets" button)
- Modify: `apps/web/src/features/admin/components/molecules/compliance-rule-set-active-card.tsx` (link row next to "View result")
- Test: `apps/web/tests/compliance-rule-set-result-page.test.tsx` (add one test), `apps/web/tests/compliance-rule-set-groups-entry.test.tsx` (new, active card)

**Interfaces:**
- Consumes: `pages.complianceRuleSets.viewByGroup` (Task 1) and the route from Task 4.

- [ ] **Step 1: Write the failing tests**

Append to `apps/web/tests/compliance-rule-set-result-page.test.tsx`:

```tsx
test("the result page links to the grouped view of the same version", async () => {
  const stub = installFetch({ [ROUTE]: result });
  try {
    const rendered = open();
    await settle();
    const link = [...rendered.querySelectorAll("a")].find(
      (anchor) => anchor.getAttribute("href") === `/admin/compliance-rule-sets/${ID}/groups`,
    );
    assert.ok(link, "links to the groups page");
    assert.match(link.textContent ?? "", /View by group/);
  } finally {
    stub.restore();
  }
});
```

Create `apps/web/tests/compliance-rule-set-groups-entry.test.tsx`:

```tsx
// The DOM globals must exist before the UI primitives are loaded, so this import stays first.
import { render } from "./support/dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { ARTIFACT_LIFECYCLE_STATES } from "@lcsp/contracts/assessment";
import { TooltipProvider } from "../src/components/ui/tooltip.tsx";
import { setAppLocale } from "../src/lib/locale.ts";
import type { ComplianceRuleSetRow } from "../src/features/admin/types/compliance-rule-sets.types.ts";
import { ComplianceRuleSetActiveCard } from "../src/features/admin/components/molecules/compliance-rule-set-active-card.tsx";

setAppLocale("en");

const ID = "00000000-0000-4000-8000-000000000001";
const active: ComplianceRuleSetRow = {
  ruleSetVersionId: ID,
  version: "v1",
  legalSourceVersionId: "00000000-0000-4000-8000-000000000002",
  ruleSetDigest: "a".repeat(64),
  lifecycleState: ARTIFACT_LIFECYCLE_STATES.ACTIVE,
  activatedAt: "2026-12-01T00:00:00.000Z",
  legalSourceVersion: "source-1",
  createdAt: "2026-12-01T00:00:00.000Z",
  supersededAt: null,
  legalRequirementCount: 3,
  assessmentRuleCount: 5,
};

test("the active rule set card links to the grouped view next to the result link", () => {
  const rendered = render(
    <TooltipProvider>
      <ComplianceRuleSetActiveCard ruleSet={active} />
    </TooltipProvider>,
  );
  const hrefs = [...rendered.querySelectorAll("a")].map((link) => link.getAttribute("href"));
  assert.ok(hrefs.includes(`/admin/compliance-rule-sets/${ID}`));
  assert.ok(hrefs.includes(`/admin/compliance-rule-sets/${ID}/groups`));
  assert.match(rendered.textContent ?? "", /View by group/);
});

test("without an active rule set the card offers no grouped view", () => {
  const rendered = render(
    <TooltipProvider>
      <ComplianceRuleSetActiveCard ruleSet={undefined} />
    </TooltipProvider>,
  );
  assert.equal(rendered.querySelectorAll("a").length, 0);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm --dir apps/api exec cross-env TSX_TSCONFIG_PATH=../web/tsconfig.test.json pnpm --dir ../web exec node --experimental-test-module-mocks --import tsx --test tests/compliance-rule-set-result-page.test.tsx tests/compliance-rule-set-groups-entry.test.tsx`
Expected: FAIL — the two "links to the groups page" assertions find no link.

- [ ] **Step 3: Add the button to the result page**

In `compliance-rule-set-result-page.tsx`, inside the header button row, directly before the existing `<Button variant="outline" render={<Link href="/admin/compliance-rule-sets" />} nativeButton={false}>` that renders `reactivation.backToRuleSets`, insert:

```tsx
          <Button
            variant="outline"
            render={
              <Link
                href={`/admin/compliance-rule-sets/${ruleSet.ruleSetVersionId}/groups`}
              />
            }
            nativeButton={false}
          >
            {t("pages.complianceRuleSets.viewByGroup")}
          </Button>
```

- [ ] **Step 4: Add the link to the active card**

In `compliance-rule-set-active-card.tsx`, directly after the closing `</Link>` of the "viewResult" link inside `<div className="mt-4 flex flex-wrap items-center gap-4">`, add:

```tsx
            <Link
              className="text-sm font-medium text-primary underline underline-offset-4"
              href={`/admin/compliance-rule-sets/${ruleSet.ruleSetVersionId}/groups`}
            >
              {t("pages.complianceRuleSets.viewByGroup")}
            </Link>
```

- [ ] **Step 5: Run to verify they pass**

Run: `pnpm --dir apps/api exec cross-env TSX_TSCONFIG_PATH=../web/tsconfig.test.json pnpm --dir ../web exec node --experimental-test-module-mocks --import tsx --test tests/compliance-rule-set-result-page.test.tsx tests/compliance-rule-set-groups-entry.test.tsx`
Expected: PASS (existing 7 + 1 new, plus 2 new).

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/features/admin/components/organisms/compliance-rule-set-result-page.tsx apps/web/src/features/admin/components/molecules/compliance-rule-set-active-card.tsx apps/web/tests/compliance-rule-set-result-page.test.tsx apps/web/tests/compliance-rule-set-groups-entry.test.tsx
git commit -m "feat: LCSP-428 link the rule set groups page from the result page and active card

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Gates and handoff

**Files:** none new.

- [ ] **Step 1: Typecheck and key resolution**

Run: `pnpm --dir apps/web exec tsc --noEmit`
Expected: only the known stale error in `.next/types/validator.ts` about a missing `(workspace)/artifacts/page.js`; no error in any file this plan touched.
Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test tests/i18n-web-keys.web.test.ts`
Expected: pass.

- [ ] **Step 2: Tailwind policy search**

Search the new TSX for arbitrary utilities: use the Grep tool with pattern `-\[` over `apps/web/src/features/admin/components/molecules/rule-set-group-section.tsx`, `apps/web/src/features/admin/components/organisms/compliance-rule-set-groups-view.tsx` and `apps/web/src/features/admin/components/organisms/compliance-rule-set-groups-page.tsx`.
Expected: no match (none of the plan's code uses one).

- [ ] **Step 3: Repository gates**

Run: `pnpm run check:business-logic-docs`
Expected: no entry for any file in this plan. The two `deepagents/orchestration/agent_stream.py` entries predate this work and are not part of it.
Run the admin web tests together: `pnpm --dir apps/api exec cross-env TSX_TSCONFIG_PATH=../web/tsconfig.test.json pnpm --dir ../web exec node --experimental-test-module-mocks --import tsx --test tests/rule-set-group-view.test.ts tests/compliance-rule-set-groups-view.test.tsx tests/compliance-rule-set-groups-page.test.tsx tests/compliance-rule-set-groups-entry.test.tsx tests/compliance-rule-set-result-page.test.tsx tests/admin-compliance-rule-sets-ui.test.tsx`
Expected: all pass.

- [ ] **Step 4: Full web suite**

Run: `pnpm run test:web`
Expected: only the two known unrelated failures listed in Global Constraints. Because the script stops after its first stage on a failure, also run stage two on its own: `pnpm --dir apps/api exec cross-env TSX_TSCONFIG_PATH=../web/tsconfig.test.json pnpm --dir ../web exec node --experimental-test-module-mocks --import tsx --test --test-concurrency=1 'tests/*.test.ts'`.

- [ ] **Step 5: Tell the user how to see it**

Report: restart the web app from this branch, open `/admin/compliance-rule-sets`, click "Xem theo nhóm" on the active card (or "Xem kết quả" then "Xem theo nhóm"). A Rule Set activated before the main-group change shows everything under "Chưa gán nhóm"; import the files from `output-web-v5-portable-grouped` and activate to see the 11 groups. State plainly that the page was not exercised in a browser in this session unless it was.

---

## Self-Review

**Spec coverage:** page route and read-only behavior → Tasks 3-4; data source is the existing result query, no API change → Task 4 (`useComplianceRuleSetResultQuery`); summary chips with anchors → Task 3; sections in taxonomy order with locale labels from the shared definitions, count, and rules rendered by the existing rule molecule → Tasks 2-3; ungrouped section with guidance and hidden empty groups → Tasks 2-3; loading, error and not-found states → Task 4; both entry points → Task 5; i18n for all UI copy → Task 1; unit and render tests plus gates → every task and Task 6. Out-of-scope items (editing, global view, menu entry, membership rows) have no task by design.

**Placeholder scan:** none; every code step contains the code, and the only conditional notes (export names, `LocaleProvider` props) name the exact file to read.

**Type consistency:** `RuleSetGroupBucket`, `RuleSetGroupSectionProps`, `ComplianceRuleSetGroupsViewProps`, `ComplianceRuleSetGroupsPageProps` are defined in Task 2 and used verbatim in Tasks 3-4; helper names `groupRulesByMainGroup`, `ruleSetGroupAnchorId`, `ruleSetGroupText` match across Tasks 2-3; i18n keys used in code (`groups.title|description|backToResult|summary|ruleCount|ungrouped|ungroupedHelp|empty`, `viewByGroup`) match the keys added in Task 1.
