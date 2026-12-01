# Customer-Readable Rule Result Card Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove leaked internal values (message key, requirement ID, criterion slug, raw tool name) from the rule result card and the rule picker, summarise search evidence, and drop the duplicated navigation row and outcome statement.

**Architecture:** The tool-name → category table moves into `packages/contracts` so the API and web share it. The API projects a clean rule `summary` (known requirement-ID prefixes removed) while stored `legalIntent` and digests stay untouched. The web renders search evidence through a pure summarising helper and a small molecule, builds evidence roles from criterion rationales, and simplifies `LegalRuleOutput`.

**Tech Stack:** zod + TS (packages/contracts), NestJS + Jest (apps/api), Next.js/React + node:test + jsdom (apps/web), `@lcsp/i18n` (vi + en).

**Spec:** `docs/superpowers/specs/2026-12-01-rule-result-presentation-design.md`

## Spec deviations decided while planning (ledger-level rulings)

- Catalog-level API test is replaced by unit tests of `legalIntentForDisplay` plus the type-checked call site: the catalog method is only exercised by Postgres integration tests (`apps/api/test/rule-grouping-workflow.integration.spec.ts`), which this plan does not run.
- The "rule picker renders the cleaned summary" test is dropped: the picker only prints `rule.summary`; the cleaning is API-side.
- `decision.verdict.*` messages are **kept**: `finding-detail-panel.tsx:83-86` still uses them.
- Count wording is plural-free ("Results: {count}", "Searches with no results: {count}") because `copy()` has no plural support.

## Global Constraints

- **No commits.** The user has not asked for commits. Leave every change in the working tree; skip any "commit" step. Do not run `git add`/`git commit`/`git stash`/`git checkout`/`git reset`. The tree already holds unrelated uncommitted work from earlier sub-projects (e.g. `packages/contracts/src/assessment/agentic-runtime.ts`, `packages/i18n/src/types.ts`, both `pages.ts` locale files, `assessment-activity-detail` files): edit in place with targeted edits, never overwrite a whole pre-existing file and never revert changes you did not write.
- **Shell:** `rtk` is not installed; run commands directly. Python is not touched by this plan.
- **Contract value sets:** no TS `enum`, no direct string-literal unions; `as const` objects with derived types; canonical values `SCREAMING_SNAKE_CASE`; contract values come from `packages/contracts`, not raw strings in `apps/web`/`apps/api`.
- **Business-logic docs:** every new or changed production business function carries a JSDoc with exactly the five headings **Business purpose:**, **Business rules:**, **Execution flow:**, **Failure cases:**, **Side effects:**, each with real content. Never edit or regenerate the baseline. Run `pnpm run check:business-logic-docs`; give any function it flags a real doc.
- **Copy:** all customer-facing text resolves from `@lcsp/i18n` (vi + en, same shape in `types.ts`); no hardcoded display strings in `apps/web`.
- **Tailwind v4.3:** canonical utilities over arbitrary values (`text-xs`, not `text-[11px]`). Before finishing, search changed TSX for `-[` and replace built-in equivalents.
- **Atomic Design:** feature molecules in `apps/web/src/features/assessment-runtime/components/molecules`; pure helpers in `utils/`; types in `types/`.
- **Privacy / customer audience:** no raw message key, requirement ID, criterion slug or tool name in visible text. Stored `legalIntent` and rule-set digests must not change.
- **Test commands:**
  - Contracts: `pnpm --dir packages/contracts test -- <spec-name>`
  - API: `cd apps/api && NODE_OPTIONS=--experimental-vm-modules pnpm exec jest --config ./jest.config.ts <path>`; after changing `packages/contracts` run `pnpm run build:runtime-packages` once from the repo root before API typecheck/tests.
  - Web (repo root): `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test <path>`; after changing `packages/i18n` run `pnpm --dir packages/i18n build` first (web reads built i18n output).

---

### Task 1: Contracts — shared tool category lookup

**Files:**
- Modify: `packages/contracts/src/assessment/agentic-runtime.ts` (after `ASSESSMENT_ACTIVITY_TOOL_CATEGORIES` / `AssessmentActivityToolCategory`)
- Modify: `apps/api/src/modules/assessment/application/commands/publish-agent-stream-event/activity-detail.ts`
- Delete: `apps/api/src/modules/assessment/application/commands/publish-agent-stream-event/config/activity-tool-category.ts` (and the now-empty `config/` directory)
- Test: `packages/contracts/test/activity-detail.spec.ts` (append)

**Interfaces:**
- Consumes: `ASSESSMENT_ACTIVITY_TOOL_CATEGORIES`, `AssessmentActivityToolCategory` (already in `agentic-runtime.ts`).
- Produces (exported from `@lcsp/contracts/assessment`): `ASSESSMENT_ACTIVITY_TOOL_CATEGORY_BY_TOOL_NAME: Readonly<Record<string, AssessmentActivityToolCategory>>` and `assessmentActivityToolCategoryOf(toolName: string | null | undefined): AssessmentActivityToolCategory` (own-property lookup; anything unlisted, null or undefined → `OTHER`).

- [ ] **Step 1: Write the failing test**

Append to `packages/contracts/test/activity-detail.spec.ts` (add `assessmentActivityToolCategoryOf` to the existing import from `../src/assessment/agentic-runtime.ts`):

```ts
describe("assessmentActivityToolCategoryOf", () => {
  it.each([
    ["ls", ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.LIST_FILES],
    ["glob", ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.FIND_FILES],
    ["grep", ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.SEARCH_TEXT],
    ["search_code_text", ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.SEARCH_TEXT],
    ["read_file", ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE],
    ["search_code_graph", ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.SEARCH_CODE_GRAPH],
    ["trace_call_path", ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.TRACE_CALL_PATH],
    [
      "get_repository_architecture",
      ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.REPOSITORY_ARCHITECTURE,
    ],
  ])("maps %p to %p", (toolName, category) => {
    expect(assessmentActivityToolCategoryOf(toolName)).toBe(category);
  });

  it.each(["something_new", "constructor", "__proto__", "toString", "", null, undefined])(
    "maps the unlisted or missing name %p to OTHER",
    (toolName) => {
      expect(assessmentActivityToolCategoryOf(toolName)).toBe(
        ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.OTHER,
      );
    },
  );
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --dir packages/contracts test -- activity-detail`
Expected: FAIL (`assessmentActivityToolCategoryOf` is not exported).

- [ ] **Step 3: Implement in contracts**

In `packages/contracts/src/assessment/agentic-runtime.ts`, directly after the `AssessmentActivityToolCategory` type, add:

```ts
/**
 * Runtime repository tool name -> customer-safe category. A name that is not listed maps to OTHER;
 * the tool name itself is never stored on the canonical event or shown to a customer.
 */
export const ASSESSMENT_ACTIVITY_TOOL_CATEGORY_BY_TOOL_NAME: Readonly<
  Record<string, AssessmentActivityToolCategory>
> = {
  ls: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.LIST_FILES,
  glob: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.FIND_FILES,
  grep: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.SEARCH_TEXT,
  search_code_text: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.SEARCH_TEXT,
  read_file: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE,
  search_code_graph: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.SEARCH_CODE_GRAPH,
  trace_call_path: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.TRACE_CALL_PATH,
  get_repository_architecture:
    ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.REPOSITORY_ARCHITECTURE,
};

/**
 * Business purpose: Describe which kind of repository inspection a tool performed without revealing the tool's own name.
 *
 * Business rules:
 * - Only tool names in the approved category table are classified; every other name, including inherited object keys, is OTHER.
 *
 * Execution flow:
 * 1. Look the tool name up in the own-property category table and fall back to OTHER.
 *
 * Failure cases:
 * - A null, undefined or unlisted tool name returns OTHER rather than failing.
 *
 * Side effects:
 * - Pure: no persistence or publishing.
 */
export function assessmentActivityToolCategoryOf(
  toolName: string | null | undefined,
): AssessmentActivityToolCategory {
  if (
    typeof toolName === "string" &&
    Object.hasOwn(ASSESSMENT_ACTIVITY_TOOL_CATEGORY_BY_TOOL_NAME, toolName)
  ) {
    return (
      ASSESSMENT_ACTIVITY_TOOL_CATEGORY_BY_TOOL_NAME[toolName] ??
      ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.OTHER
    );
  }
  return ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.OTHER;
}
```

- [ ] **Step 4: Point the API at the contracts lookup**

In `activity-detail.ts`: delete the import of `./config/activity-tool-category.js`; delete the private `toolCategoryOf` function together with its JSDoc; import `assessmentActivityToolCategoryOf` from `@lcsp/contracts/assessment` (add it to the existing import list; remove `ASSESSMENT_ACTIVITY_TOOL_CATEGORIES` and `type AssessmentActivityToolCategory` from that list only if they become unused); and replace the call `toolCategoryOf(input.toolName)` with `assessmentActivityToolCategoryOf(input.toolName)`. Then delete `config/activity-tool-category.ts` and the empty `config/` directory.

- [ ] **Step 5: Verify**

Run `pnpm --dir packages/contracts test -- activity-detail` → PASS. Then `pnpm run build:runtime-packages` (repo root), then `cd apps/api && NODE_OPTIONS=--experimental-vm-modules pnpm exec jest --config ./jest.config.ts src/modules/assessment/application/commands/publish-agent-stream-event` → PASS (the existing `activity-detail.spec.ts` and handler spec must stay green unchanged), `cd apps/api && pnpm exec tsc -p tsconfig.json --noEmit` → clean. From the repo root: `pnpm run check:business-logic-docs` and `pnpm run check:contracts` → pass. Run `pnpm exec prettier --check packages/contracts/test/activity-detail.spec.ts` and, if it fails only because of the lines you appended, fix just those lines.

---

### Task 2: API — clean the rule summary

**Files:**
- Create: `apps/api/src/modules/assessment/application/services/legal-intent-display.ts`
- Create: `apps/api/src/modules/assessment/application/services/legal-intent-display.spec.ts`
- Modify: `apps/api/src/modules/assessment/application/services/assessment-rule-audit.service.ts` (≈ line 475 and the import block)

**Interfaces:**
- Produces: `legalIntentForDisplay(legalIntent: string, legalRequirementIds: readonly string[]): string`.

- [ ] **Step 1: Write the failing spec**

Create `legal-intent-display.spec.ts`:

```ts
import { describe, expect, it } from "@jest/globals";
import { legalIntentForDisplay } from "./legal-intent-display.js";

const ID = "src-f2ef4647:no-fraud-gambling-prohibited-goods";

describe("legalIntentForDisplay", () => {
  it("removes a derived requirement-ID prefix", () => {
    expect(legalIntentForDisplay(`${ID}: Cấm lừa đảo`, [ID])).toBe("Cấm lừa đảo");
  });

  it("joins several derived propositions in order", () => {
    expect(
      legalIntentForDisplay("LR-1: Keep records\nLR-2: Notify users", [
        "LR-1",
        "LR-2",
      ]),
    ).toBe("Keep records; Notify users");
  });

  it("leaves authored text that merely contains a colon untouched", () => {
    expect(
      legalIntentForDisplay("Records: must be retained.", ["LR-1"]),
    ).toBe("Records: must be retained.");
  });

  it("keeps the line breaks of authored multi-line text when nothing is stripped", () => {
    expect(legalIntentForDisplay("First duty.\nSecond duty.", ["LR-1"])).toBe(
      "First duty.\nSecond duty.",
    );
  });

  it("strips only the lines that carry a known prefix and keeps the others", () => {
    expect(
      legalIntentForDisplay("LR-1: Keep records\nAlso retain logs", ["LR-1"]),
    ).toBe("Keep records; Also retain logs");
  });

  it("does not strip an unknown prefix", () => {
    expect(legalIntentForDisplay("LR-9: Keep records", ["LR-1"])).toBe(
      "LR-9: Keep records",
    );
  });

  it("prefers the longest matching identifier", () => {
    expect(legalIntentForDisplay("LR-1: x: Keep records", ["LR-1", "LR-1: x"])).toBe(
      "Keep records",
    );
  });

  it("drops empty propositions and handles empty input", () => {
    expect(legalIntentForDisplay("LR-1: \nLR-2: Notify", ["LR-1", "LR-2"])).toBe(
      "Notify",
    );
    expect(legalIntentForDisplay("", ["LR-1"])).toBe("");
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd apps/api && NODE_OPTIONS=--experimental-vm-modules pnpm exec jest --config ./jest.config.ts src/modules/assessment/application/services/legal-intent-display.spec.ts`
Expected: FAIL (module `./legal-intent-display.js` not found).

- [ ] **Step 3: Implement**

Create `legal-intent-display.ts`:

```ts
/**
 * Business purpose: Show a customer the legal duty of a rule without the internal requirement identifier that the platform prefixes to a derived legal intent.
 *
 * Business rules:
 * - Only a line that starts with `<id>: ` for one of the rule's own legal requirement IDs is stripped; matching is exact, never pattern-based, so authored text is never altered.
 * - When several IDs match a line the longest wins; stripped propositions are joined with "; ", and text with no stripped line is returned unchanged (trimmed) so authored line breaks survive.
 * - The stored legal intent and any digest built from it are never changed; this is a display projection only.
 *
 * Execution flow:
 * 1. Order the known requirement IDs longest first.
 * 2. For each line, strip the first matching `<id>: ` prefix and trim the rest.
 * 3. If at least one prefix was stripped, drop empty lines and join with "; "; otherwise return the trimmed original.
 *
 * Failure cases:
 * - Empty input returns an empty string; an unknown prefix leaves the line as written; nothing throws.
 *
 * Side effects:
 * - Pure: returns a new string and persists nothing.
 */
export function legalIntentForDisplay(
  legalIntent: string,
  legalRequirementIds: readonly string[],
): string {
  const ids = [...legalRequirementIds].sort((a, b) => b.length - a.length);
  let stripped = false;
  const lines = legalIntent.split("\n").map((line) => {
    const id = ids.find((candidate) => line.startsWith(`${candidate}: `));
    if (id === undefined) return line.trim();
    stripped = true;
    return line.slice(id.length + 2).trim();
  });
  return stripped
    ? lines.filter((line) => line.length > 0).join("; ")
    : legalIntent.trim();
}
```

- [ ] **Step 4: Wire it into the catalog**

In `assessment-rule-audit.service.ts` add `import { legalIntentForDisplay } from "./legal-intent-display.js";` with the other local imports, and replace `summary: rule.legalIntent,` (≈ line 475) with:

```ts
            summary: legalIntentForDisplay(
              rule.legalIntent,
              rule.legalRequirementLinks.map(
                (link) => link.legalRequirement.legalRequirementId,
              ),
            ),
```

- [ ] **Step 5: Verify**

Run the Step 2 command → PASS. Run `cd apps/api && pnpm exec tsc -p tsconfig.json --noEmit` → clean. Run `NODE_OPTIONS=--experimental-vm-modules pnpm exec jest --config ./jest.config.ts src/modules/assessment/application/services/assessment-rule-audit.service.spec.ts` → PASS. `pnpm exec eslint` the two new files and the service; `pnpm exec prettier --write` the two NEW files only. From the repo root: `pnpm run check:business-logic-docs` → 0 missing. Note in the report that the Postgres-backed catalog integration tests were not run.

---

### Task 3: Web — i18n and pure presentation helpers

**Files:**
- Modify: `packages/i18n/src/types.ts` (the `pages.assessmentConversation.decision` block ≈ lines 939-1040), `packages/i18n/src/locales/en/pages.ts` (≈ 1014-1120), `packages/i18n/src/locales/vi/pages.ts` (≈ 1021-1135)
- Create: `apps/web/src/features/assessment-runtime/utils/search-evidence-presentation.ts`
- Modify: `apps/web/src/features/assessment-runtime/utils/legal-rule-presentation.ts` (role building ≈ lines 273-345; add exported `evidenceRoleText`)
- Test: `apps/web/tests/rule-result-presentation.test.ts` (create)

**Interfaces:**
- Consumes (Task 1): `assessmentActivityToolCategoryOf` from `@lcsp/contracts/assessment`; existing `copy()` (`utils/conversation-copy.ts`) and the `work.technicalToolCategories.<CATEGORY>` messages (sub-project A).
- Produces:
  - `type SearchEvidenceSummary = { scopes: string[]; found: Array<{ label: string; resultCount: number }>; empty: string[] }`
  - `summarizeSearchEvidence(input: { scopes: readonly unknown[] | null; queries: readonly unknown[] | null }): SearchEvidenceSummary`
  - `evidenceRoleText(criterion: { rationale: string } | undefined): string` (exported from `legal-rule-presentation.ts`)
  - i18n keys under `decision`: changed `evidenceRoleSupported`, `searchResults`; added `searchScopeWholeRepository`, `searchQueryLabel` (`{tool}`, `{query}`), `searchEmptyQueries` (`{count}`).

- [ ] **Step 1: i18n — types, en, vi**

In `types.ts` `decision` block add (next to `searchScopes: string; searchResults: string;`):

```ts
      searchScopeWholeRepository: string;
      searchQueryLabel: string;
      searchEmptyQueries: string;
```

In `en/pages.ts` `decision` block change and add:

```ts
      evidenceRoleSupported: "Supports criterion: {criterion}",
      searchResults: "Results: {count}",
      searchScopeWholeRepository: "Whole repository",
      searchQueryLabel: '{tool} "{query}"',
      searchEmptyQueries: "Searches with no results: {count}",
```

In `vi/pages.ts` `decision` block:

```ts
      evidenceRoleSupported: "Hỗ trợ tiêu chí: {criterion}",
      searchResults: "Kết quả: {count}",
      searchScopeWholeRepository: "Toàn bộ kho mã",
      searchQueryLabel: '{tool} "{query}"',
      searchEmptyQueries: "Truy vấn không có kết quả: {count}",
```

(Edit the two existing lines in place; add the three new lines beside them.) Then run `pnpm --dir packages/i18n build`.

- [ ] **Step 2: Write the failing tests**

Create `apps/web/tests/rule-result-presentation.test.ts`:

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { setAppLocale } from "../src/lib/locale.ts";
import { summarizeSearchEvidence } from "../src/features/assessment-runtime/utils/search-evidence-presentation.ts";
import { evidenceRoleText } from "../src/features/assessment-runtime/utils/legal-rule-presentation.ts";

test("en: queries with results are listed and empty queries are grouped, with no raw tool name", () => {
  setAppLocale("en");
  const summary = summarizeSearchEvidence({
    scopes: ["."],
    queries: [
      { tool: "grep", query: "gambl", resultCount: 2 },
      { tool: "grep", query: "payment", resultCount: 0 },
      { tool: "glob", query: "**/*.go", resultCount: 3 },
      { tool: "grep", query: "purchase", resultCount: 0 },
    ],
  });
  assert.deepEqual(summary.scopes, ["Whole repository"]);
  assert.deepEqual(summary.found, [
    { label: 'Searched text "gambl"', resultCount: 2 },
    { label: 'Found files by pattern "**/*.go"', resultCount: 3 },
  ]);
  assert.deepEqual(summary.empty, [
    'Searched text "payment"',
    'Searched text "purchase"',
  ]);
  assert.doesNotMatch(JSON.stringify(summary), /grep|glob/);
});

test("vi: scope and tool phrases are localized", () => {
  setAppLocale("vi");
  try {
    const summary = summarizeSearchEvidence({
      scopes: [".", "services/api"],
      queries: [{ tool: "read_file", query: "main.go", resultCount: 1 }],
    });
    assert.deepEqual(summary.scopes, ["Toàn bộ kho mã", "services/api"]);
    assert.deepEqual(summary.found, [
      { label: 'Đọc tệp "main.go"', resultCount: 1 },
    ]);
  } finally {
    setAppLocale("en");
  }
});

test("unknown tools use the generic phrase; malformed or missing entries never throw or leak", () => {
  setAppLocale("en");
  const summary = summarizeSearchEvidence({
    scopes: [undefined, "", "src", "src"],
    queries: [
      { tool: "brand_new_tool", query: "x", resultCount: 1 },
      "draft.createdAt",
      null,
      { tool: "grep", query: "y" },
      { tool: "grep", query: "z", resultCount: -4 },
    ],
  });
  assert.deepEqual(summary.scopes, ["Whole repository", "src"]);
  assert.deepEqual(summary.found, [{ label: 'Used a tool "x"', resultCount: 1 }]);
  assert.deepEqual(summary.empty, ['Searched text "y"', 'Searched text "z"']);
  assert.doesNotMatch(JSON.stringify(summary), /brand_new_tool|draft\.createdAt/);
});

test("no scopes and no queries yield an empty summary", () => {
  assert.deepEqual(summarizeSearchEvidence({ scopes: null, queries: null }), {
    scopes: [],
    found: [],
    empty: [],
  });
});

test("evidence role uses the criterion rationale, never its identifier", () => {
  setAppLocale("en");
  assert.equal(
    evidenceRoleText({ rationale: "  Only lawful features exist.  " }),
    "Supports criterion: Only lawful features exist.",
  );
  assert.equal(evidenceRoleText(undefined), "Supporting overall assessment");
  assert.equal(evidenceRoleText({ rationale: "   " }), "Supporting overall assessment");
});
```

- [ ] **Step 3: Run to verify it fails**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/rule-result-presentation.test.ts`
Expected: FAIL (module `search-evidence-presentation.ts` not found; `evidenceRoleText` not exported).

- [ ] **Step 4: Implement the search helper**

Create `apps/web/src/features/assessment-runtime/utils/search-evidence-presentation.ts`:

```ts
import { assessmentActivityToolCategoryOf } from "@lcsp/contracts/assessment";
import { copy } from "./conversation-copy";

export type SearchEvidenceSummary = {
  scopes: string[];
  found: Array<{ label: string; resultCount: number }>;
  empty: string[];
};

const WHOLE_REPOSITORY_SCOPES: ReadonlySet<string> = new Set([
  "",
  ".",
  "./",
  "/",
]);

type QueryEntry = { tool: string; query: string; resultCount?: unknown };

function isQueryEntry(value: unknown): value is QueryEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.tool === "string" && typeof entry.query === "string";
}

/**
 * Business purpose: Turn the raw search coverage recorded for a finding into a short, customer-readable summary of what was searched and what was found.
 *
 * Business rules:
 * - A repository-root scope ("." or empty) is shown as the whole repository; other scopes are shown as recorded and duplicates are removed.
 * - The raw tool name is never shown: each query is described by its customer-safe category phrase and its search text.
 * - Queries with results are listed with their counts; queries with no results are collected separately so they can be collapsed.
 *
 * Execution flow:
 * 1. Normalize and de-duplicate the scopes, keeping only text values.
 * 2. Keep only well-formed query entries, resolve each tool to its category phrase and build its label.
 * 3. Split the labels into queries that found something and queries that found nothing, preserving order.
 *
 * Failure cases:
 * - Missing input, malformed entries, unknown tools or missing/negative result counts never throw: a malformed entry is skipped, an unknown tool uses the generic phrase and an unusable count counts as no results.
 *
 * Side effects:
 * - Pure and read-only: it reads the active locale for copy and returns a new object; nothing is stored or sent.
 */
export function summarizeSearchEvidence(input: {
  scopes: readonly unknown[] | null;
  queries: readonly unknown[] | null;
}): SearchEvidenceSummary {
  const scopes: string[] = [];
  for (const scope of input.scopes ?? []) {
    if (typeof scope !== "string" && scope !== undefined) continue;
    const text =
      scope === undefined || WHOLE_REPOSITORY_SCOPES.has(scope.trim())
        ? copy("decision.searchScopeWholeRepository")
        : scope;
    if (!scopes.includes(text)) scopes.push(text);
  }
  const found: SearchEvidenceSummary["found"] = [];
  const empty: string[] = [];
  for (const entry of input.queries ?? []) {
    if (!isQueryEntry(entry)) continue;
    const label = copy("decision.searchQueryLabel", {
      tool: copy(
        `work.technicalToolCategories.${assessmentActivityToolCategoryOf(entry.tool)}`,
      ),
      query: entry.query,
    });
    const resultCount =
      typeof entry.resultCount === "number" && Number.isFinite(entry.resultCount)
        ? Math.max(0, Math.trunc(entry.resultCount))
        : 0;
    if (resultCount > 0) found.push({ label, resultCount });
    else empty.push(label);
  }
  return { scopes, found, empty };
}
```

Note: `scopes: [undefined, "", "src", "src"]` in the test comes from the presentation builder mapping `s.path` of malformed legacy scope entries; `undefined` is therefore treated like the whole-repository scope.

- [ ] **Step 5: Implement the role helper and use it**

In `legal-rule-presentation.ts` add, above `buildLegalRulePresentationModel`:

```ts
/**
 * Business purpose: Tell the customer what an evidence item contributes, in the words of the criterion it supports rather than an internal identifier.
 *
 * Business rules:
 * - A supported criterion is described by its own rationale text; the criterion identifier is never shown.
 * - An item with no supported criterion, or whose criterion has no readable rationale, is described as supporting the overall assessment.
 *
 * Execution flow:
 * 1. Trim the supported criterion's rationale.
 * 2. Return the localized "supports criterion" sentence with that text, or the generic role when there is none.
 *
 * Failure cases:
 * - A missing criterion or blank rationale falls back to the generic role text; nothing throws.
 *
 * Side effects:
 * - Pure: it reads the active locale for copy and returns a string; nothing is stored or sent.
 */
export function evidenceRoleText(
  criterion: { rationale: string } | undefined,
): string {
  const rationale = criterion?.rationale.trim() ?? "";
  return rationale
    ? copy("decision.evidenceRoleSupported", { criterion: rationale })
    : copy("decision.evidenceRoleGeneral");
}
```

Then in the evidence mapping (≈ lines 281-347): after `criterionToEvidenceMap` is built add `const criterionById = new Map(decision.criteria.map((criterion) => [criterion.criterionId, criterion]));` and replace **both** `role:` expressions (the `supportedCriterionId ? copy("decision.evidenceRoleSupported", { criterion: supportedCriterionId }) : copy("decision.evidenceRoleGeneral")` blocks) with:

```ts
          role: evidenceRoleText(
            supportedCriterionId
              ? criterionById.get(supportedCriterionId)
              : undefined,
          ),
```

`supportedCriterionId` stays on the item unchanged (the "jump to criterion" button uses it).

- [ ] **Step 6: Verify**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/rule-result-presentation.test.ts apps/web/tests/legal-rule-output.test.tsx` → PASS (the existing legal-rule-output tests must stay green). `cd apps/web && pnpm exec tsc -p tsconfig.json --noEmit` → clean. `pnpm --dir packages/i18n build` → clean. `pnpm run check:business-logic-docs` and `pnpm run check:contracts` → pass. `pnpm exec prettier --write` on the NEW web helper and the NEW test only.

---

### Task 4: Web — evidence viewer without leaks

**Files:**
- Create: `apps/web/src/features/assessment-runtime/components/molecules/search-evidence-summary.tsx`
- Modify: `apps/web/src/features/assessment-runtime/components/molecules/evidence-relationship-viewer.tsx`
- Test: `apps/web/tests/evidence-relationship-viewer.test.tsx` (create)

**Interfaces:**
- Consumes (Task 3): `summarizeSearchEvidence`, `SearchEvidenceSummary`; copy keys `decision.searchScopes`, `decision.searchResults`, `decision.searchEmptyQueries`.
- Produces: `SearchEvidenceSummaryView({ summary }: { summary: SearchEvidenceSummary })` (`data-slot="search-evidence"`, with a closed `<details data-slot="search-evidence-empty">` for empty queries).

- [ ] **Step 1: Write the failing test**

Create `apps/web/tests/evidence-relationship-viewer.test.tsx`:

```tsx
import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act } from "react";
import { ASSESSMENT_EVIDENCE_TYPES } from "@lcsp/contracts/assessment-domain";
import { render } from "./support/dom.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { EvidenceRelationshipViewer } from "../src/features/assessment-runtime/components/molecules/evidence-relationship-viewer.tsx";
import type { LegalRuleEvidenceItem } from "../src/features/assessment-runtime/types/legal-rule-output.types.ts";

const SOURCE: LegalRuleEvidenceItem = {
  evidenceId: "11111111-1111-4111-8111-111111111111",
  type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
  repositoryKey: "video",
  path: "apps/web/components/video/video-create-form.tsx",
  startLine: 13,
  endLine: 57,
  excerpt: null,
  role: "Supports criterion: Only lawful features exist.",
  supportedCriterionId: "no-prohibited-functionality",
  queries: null,
  scopes: null,
};

const COVERAGE: LegalRuleEvidenceItem = {
  evidenceId: "22222222-2222-4222-8222-222222222222",
  type: ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE,
  repositoryKey: "video",
  path: null,
  startLine: null,
  endLine: null,
  excerpt: null,
  role: "Supporting overall assessment",
  supportedCriterionId: null,
  queries: [
    { tool: "grep", query: "gambl", resultCount: 2 },
    { tool: "grep", query: "payment", resultCount: 0 },
    { tool: "grep", query: "purchase", resultCount: 0 },
  ],
  scopes: ["."],
};

const SOURCE_CONTEXT = {
  provider: "GITHUB",
  canonicalRepositoryUrl: "https://github.com/acme/video",
  commitSha: "a".repeat(40),
} as const;

function viewer() {
  return render(
    <EvidenceRelationshipViewer
      evidenceList={[SOURCE, COVERAGE]}
      hasEvidenceGap={false}
      sourceContext={SOURCE_CONTEXT}
    />,
  );
}

test("en: no raw message key, tool name or generic artifact label; search evidence is summarised", () => {
  act(() => setAppLocale("en"));
  const text = viewer().textContent ?? "";
  assert.match(text, /View original file/);
  assert.doesNotMatch(text, /pages\.assessmentConversation/);
  assert.doesNotMatch(text, /grep/);
  assert.doesNotMatch(text, /Technical Evidence/);
  assert.match(text, /Whole repository/);
  assert.match(text, /Searched text "gambl"/);
  assert.match(text, /Results: 2/);
  assert.match(text, /Searches with no results: 2/);
});

test("empty searches are one collapsed line that lists them when opened", () => {
  act(() => setAppLocale("en"));
  const view = viewer();
  const empty = view.querySelector<HTMLDetailsElement>(
    '[data-slot="search-evidence-empty"]',
  );
  assert.ok(empty);
  assert.equal(empty.open, false);
  assert.match(empty.textContent ?? "", /Searched text "payment"/);
  assert.match(empty.textContent ?? "", /Searched text "purchase"/);
  const visible = view.querySelector('[data-slot="search-evidence"]');
  assert.ok(visible);
  assert.equal(
    (visible.textContent ?? "").match(/Results: 0/g)?.length ?? 0,
    0,
    "zero-result lines are not printed one by one",
  );
});

test("the role line shows the criterion text, not its identifier", () => {
  act(() => setAppLocale("en"));
  const text = viewer().textContent ?? "";
  assert.match(text, /Supports criterion: Only lawful features exist\./);
  assert.doesNotMatch(text, /no-prohibited-functionality/);
});

test("vi: copy is localized", () => {
  act(() => setAppLocale("vi"));
  try {
    const text = viewer().textContent ?? "";
    assert.match(text, /Xem tệp gốc/);
    assert.match(text, /Toàn bộ kho mã/);
    assert.match(text, /Kết quả: 2/);
    assert.match(text, /Truy vấn không có kết quả: 2/);
    assert.doesNotMatch(text, /pages\.assessmentConversation/);
  } finally {
    act(() => setAppLocale("en"));
  }
});
```

If `buildRepositorySourceLink` rejects `SOURCE_CONTEXT` (so the link text is absent), read `@lcsp/contracts/github-integration` `buildRepositorySourceLink`/`CredentialProvider` and adjust only the `SOURCE_CONTEXT` literal to a value it accepts; do not weaken the assertions.

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/evidence-relationship-viewer.test.tsx`
Expected: FAIL (raw key printed; `grep` and "Technical Evidence" present; no summary).

- [ ] **Step 3: Create the summary molecule**

`search-evidence-summary.tsx`:

```tsx
import { copy } from "../../utils/conversation-copy";
import type { SearchEvidenceSummary } from "../../utils/search-evidence-presentation";

/**
 * Customer-readable search evidence: the scope searched, each search that found something with
 * its result count, and one collapsed line for the searches that found nothing.
 */
export function SearchEvidenceSummaryView({
  summary,
}: {
  summary: SearchEvidenceSummary;
}) {
  return (
    <div
      data-slot="search-evidence"
      className="flex flex-col gap-1.5 text-xs text-muted-foreground"
    >
      {summary.scopes.length > 0 ? (
        <p>
          <span className="font-medium">{copy("decision.searchScopes")} </span>
          <span>{summary.scopes.join(", ")}</span>
        </p>
      ) : null}
      {summary.found.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {summary.found.map((query, index) => (
            <li key={`${query.label}:${index}`}>
              {query.label} ·{" "}
              {copy("decision.searchResults", { count: query.resultCount })}
            </li>
          ))}
        </ul>
      ) : null}
      {summary.empty.length > 0 ? (
        <details data-slot="search-evidence-empty">
          <summary className="cursor-pointer rounded-md select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
            {copy("decision.searchEmptyQueries", {
              count: summary.empty.length,
            })}
          </summary>
          <ul className="mt-1 flex flex-col gap-0.5">
            {summary.empty.map((label, index) => (
              <li key={`${label}:${index}`}>{label}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
```

- [ ] **Step 4: Update the viewer**

In `evidence-relationship-viewer.tsx`:

1. Add imports: `import { SearchEvidenceSummaryView } from "./search-evidence-summary";` and `import { summarizeSearchEvidence } from "../../utils/search-evidence-presentation";`.
2. Line ≈144: replace `copy("viewOriginalFile")` with `copy("decision.viewOriginalFile")`.
3. In the header (≈ lines 118-126), render the generic artifact label only for non-coverage evidence. Replace the `{item.path ? (...) : (<span ...>{copy("decision.evidenceArtifact")}</span>)}` expression with:

```tsx
                  {item.path ? (
                    <span className="font-mono text-xs font-semibold text-foreground break-all">
                      {item.path}
                    </span>
                  ) : item.type ===
                    ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE ? null : (
                    <span className="text-xs font-medium text-foreground">
                      {copy("decision.evidenceArtifact")}
                    </span>
                  )}
```

4. Role line (≈ lines 181-184): let long criterion text wrap in two lines:

```tsx
              <div className="flex items-start gap-2 text-xs text-muted-foreground">
                <span className="shrink-0 font-medium text-foreground">
                  {copy("decision.evidenceRole")}:
                </span>
                <span className="line-clamp-2">{item.role}</span>
              </div>
```

5. Replace the two blocks "Search coverage scopes and queries" (≈ lines 193-211, the `item.scopes` div and the `item.queries` list) with:

```tsx
              {(item.scopes?.length ?? 0) > 0 ||
              (item.queries?.length ?? 0) > 0 ? (
                <SearchEvidenceSummaryView
                  summary={summarizeSearchEvidence({
                    scopes: item.scopes,
                    queries: item.queries,
                  })}
                />
              ) : null}
```

Keep the excerpt block unchanged. Add a one-line comment above the new block: `// Customer-readable search summary: no raw tool names, empty searches collapsed.`

- [ ] **Step 5: Verify**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/evidence-relationship-viewer.test.tsx apps/web/tests/rule-result-presentation.test.ts apps/web/tests/legal-rule-output.test.tsx apps/web/tests/legal-rule-result-ui.test.tsx apps/web/tests/finding-result-detail-light.test.tsx` → PASS. `cd apps/web && pnpm exec tsc -p tsconfig.json --noEmit` → clean. `rg -n '\-\[' apps/web/src/features/assessment-runtime/components/molecules/search-evidence-summary.tsx apps/web/src/features/assessment-runtime/components/molecules/evidence-relationship-viewer.tsx` → report anything arbitrary and replace built-in equivalents only on lines you changed. `pnpm run check:business-logic-docs` → 0 missing (the viewer already has a five-heading doc; add one to `SearchEvidenceSummaryView` only if the checker flags it). `pnpm exec prettier --write` on the NEW molecule and NEW test only.

---

### Task 5: Web — one navigation row and one outcome statement

**Files:**
- Modify: `apps/web/src/features/assessment-runtime/components/organisms/legal-rule-output.tsx`
- Delete: `apps/web/src/features/assessment-runtime/components/molecules/compliance-step-flow.tsx`, `apps/web/tests/compliance-step-flow.test.tsx`
- Modify: `packages/i18n/src/types.ts`, `packages/i18n/src/locales/en/pages.ts`, `packages/i18n/src/locales/vi/pages.ts` (remove the `decision.stepFlow` group)
- Modify (test): `apps/web/tests/legal-rule-output.test.tsx` (UI-14 "ConversationDecisionTurn renders the enterprise LegalTech compliance workflow", ≈ lines 573-842; add `click` to the `./support/dom.ts` import)

**Interfaces:**
- Consumes: Task 3's role text (visible through the evidence viewer inside the card).
- Produces: `LegalRuleOutput` without `ComplianceStepFlow`; the four detail buttons live in `<div role="group" aria-label={copy("decision.details")}>` and each carries `aria-expanded`.

- [ ] **Step 1: Update the existing test first (it must fail)**

In `legal-rule-output.test.tsx`: change `import { render, settle, installFetch } from "./support/dom.ts";` to also import `click`. In UI-14 replace the block labelled `// 2. Step flow rendered` (≈ lines 780-788) with:

```ts
    // 2. One navigation row: the redundant six-step flow is gone; the four detail toggles are a labelled group
    assert.equal(
      view.querySelector('[data-slot="compliance-step-flow"]'),
      null,
      "the six-step flow duplicated the four detail buttons",
    );
    assert.equal(view.querySelector('[role="tablist"]'), null);
    const detailGroup = view.querySelector('[role="group"]');
    assert.ok(detailGroup, "the four detail buttons form a labelled group");
    const toggles = detailGroup.querySelectorAll("button[aria-expanded]");
    assert.equal(toggles.length, 4);
    assert.ok(
      [...toggles].every(
        (button) => button.getAttribute("aria-expanded") === "false",
      ),
    );
    const evidenceToggle = toggles[0];
    assert.ok(evidenceToggle);
    click(evidenceToggle);
    assert.equal(evidenceToggle.getAttribute("aria-expanded"), "true");
    click(evidenceToggle);
```

and, right after the existing "5. Compliance Assessment" badge assertions (`assert.match(complianceBadge.textContent ?? "", /Non-compliant/);`), add:

```ts
    // The verdict is stated once: the badge. The banner keeps only the rationale.
    assert.doesNotMatch(
      output.textContent ?? "",
      /This requirement needs attention/,
    );
```

and after the evidence-viewer assertions (`assert.match(evidenceViewer.textContent ?? "", /const retentionDays = 30;/);`) add:

```ts
    // No internal identifiers leak into the card's visible text
    assert.match(
      evidenceViewer.textContent ?? "",
      /Supports criterion: Retention period configured as 30 days instead of required 90 days\./,
    );
    assert.doesNotMatch(output.textContent ?? "", /\bC-1\b/);
    assert.doesNotMatch(output.textContent ?? "", /pages\.assessmentConversation/);
```

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/legal-rule-output.test.tsx`
Expected: UI-14 FAILS (the step flow is still rendered; the headline sentence is still shown).

- [ ] **Step 2: Edit `legal-rule-output.tsx`**

1. Remove the `ComplianceStepFlow` import, the `handleSelectStep` function (≈ lines 118-128) and the `{/* 3. 6-STEP VISUAL PIPELINE ... */}` block with its `<ComplianceStepFlow ... />` element (≈ lines 420-435). Renumber nothing else.
2. Change `role="tablist"` on the toggle container (≈ line 324) to `role="group"` (keep the `aria-label={copy("decision.details")}`).
3. Add `aria-expanded` to the four toggle buttons: `aria-expanded={activeSection === "evidence"}`, `"rawRule"`, `"synthesis"`, `"applicability"` respectively (each on its `<Button ...>`).
4. In the verdict banner (≈ lines 278-289), delete the headline `<div className="font-semibold text-sm text-foreground">…verdict copy…</div>` so the block reads:

```tsx
            <div className="flex-1 space-y-1">
              <p className="text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap">
                {model.compliance.rationale}
              </p>
            </div>
```

   Do **not** remove the `decision.verdict.*` i18n messages (still used by `finding-detail-panel.tsx`).
5. Replace the arbitrary `text-[11px]` with `text-xs` on the three chip/badge classNames in this file (the file-path chip, the obligation-summary chip, and the criterion outcome `Badge`).
6. Replace `criterion.outcome === "MET" || criterion.outcome === "SATISFIED"` (≈ lines 604-606) with `criterion.outcome === RULE_DECISION_CRITERION_OUTCOMES.MET`, importing `RULE_DECISION_CRITERION_OUTCOMES` from `@lcsp/contracts/assessment` (extend the existing import of `RULE_DECISION_COMPLIANCE_OUTCOMES`).

- [ ] **Step 3: Delete the step flow and its copy**

Delete `components/molecules/compliance-step-flow.tsx` and `apps/web/tests/compliance-step-flow.test.tsx`. Remove the `stepFlow: { ... }` group from `decision` in `packages/i18n/src/types.ts`, `en/pages.ts` and `vi/pages.ts` (edit just those blocks). Confirm nothing else references it: `rg -n "stepFlow|ComplianceStepFlow|compliance-step-flow" apps packages --glob '!**/node_modules/**' --glob '!**/dist/**' --glob '!**/.next/**'` must return nothing. Run `pnpm --dir packages/i18n build`.

- [ ] **Step 4: Verify**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/legal-rule-output.test.tsx apps/web/tests/evidence-relationship-viewer.test.tsx apps/web/tests/rule-result-presentation.test.ts apps/web/tests/legal-rule-result-ui.test.tsx apps/web/tests/finding-result-detail-light.test.tsx apps/web/tests/assessment-conversation-ui.test.tsx` → PASS. `cd apps/web && pnpm exec tsc -p tsconfig.json --noEmit` → clean. `rg -n '\-\[' apps/web/src/features/assessment-runtime/components/organisms/legal-rule-output.tsx` → no arbitrary utility left that has a built-in equivalent on the lines this task changed. `pnpm run check:business-logic-docs` and `pnpm run check:contracts` → pass.

---

### Task 6: Gates and cleanup

**Files:** none new; fix whatever the gates flag in files touched by Tasks 1-5.

- [ ] **Step 1: Repository gates** (repo root)
  - `pnpm run check:business-logic-docs` → 0 missing/invalid (give any flagged function a real five-heading doc; never touch the baseline).
  - `pnpm run check:contracts` → pass.
  - `pnpm run build:runtime-packages`, then `cd apps/api && pnpm exec tsc -p tsconfig.json --noEmit` and `cd apps/web && pnpm exec tsc -p tsconfig.json --noEmit` → clean.
  - `pnpm exec prettier --check` on every NEW file from Tasks 2-4 and the two new test files; run `--write` on NEW files only.
  - `pnpm exec eslint` on the new/changed API files and `cd apps/web && pnpm exec eslint` on the new/changed web files.

- [ ] **Step 2: Policy searches on changed code**
  - `rg 'type [A-Za-z0-9_]+\s*=\s*"[^"]+"\s*\||^\s*\|\s*"[^"]+"|\benum\b'` over the new/changed TS files → no new literal unions or enums.
  - `rg -n '\-\[' ` over the changed TSX (`legal-rule-output.tsx`, `evidence-relationship-viewer.tsx`, `search-evidence-summary.tsx`) → only variants with no built-in equivalent (e.g. `[&::-webkit-details-marker]`); `text-[11px]` must be gone from `legal-rule-output.tsx`.
  - `rg -n "viewOriginalFile" apps/web/src` → every call uses `decision.viewOriginalFile`.

- [ ] **Step 3: Full affected test runs**
  - Contracts: `pnpm --dir packages/contracts test -- activity-detail runtime-failure-reasons`
  - API: `cd apps/api && NODE_OPTIONS=--experimental-vm-modules pnpm exec jest --config ./jest.config.ts src/modules/assessment/application/commands/publish-agent-stream-event src/modules/assessment/application/services/legal-intent-display.spec.ts src/modules/assessment/application/services/assessment-rule-audit.service.spec.ts`
  - Web: `pnpm --dir packages/i18n build` then `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/legal-rule-output.test.tsx apps/web/tests/evidence-relationship-viewer.test.tsx apps/web/tests/rule-result-presentation.test.ts apps/web/tests/legal-rule-result-ui.test.tsx apps/web/tests/finding-result-detail-light.test.tsx apps/web/tests/assessment-conversation-ui.test.tsx apps/web/tests/assessment-conversation-projection.test.ts apps/web/tests/conversation-technical-details.test.tsx apps/web/tests/technical-event-presentation.test.ts apps/web/tests/rule-audit-picker.test.tsx`

- [ ] **Step 4: Report**

Report what changed, the verification output, that nothing is committed, and the rollout note: the API change only alters the projection returned to customers (stored data and digests unchanged); deploy web and API together, and the Postgres-backed catalog integration tests were not run.
