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
    scopes: [undefined, null, 123, "", "src", "src"],
    queries: [
      { tool: "brand_new_tool", query: "x", resultCount: 1 },
      "draft.createdAt",
      null,
      { tool: "grep", query: "y" },
      { tool: "grep", query: "z", resultCount: -4 },
    ],
  });
  assert.deepEqual(summary.scopes, ["Whole repository", "src"]);
  assert.deepEqual(summary.found, [
    { label: 'Used a tool "x"', resultCount: 1 },
  ]);
  assert.deepEqual(summary.empty, ['Searched text "y"', 'Searched text "z"']);
  assert.doesNotMatch(
    JSON.stringify(summary),
    /brand_new_tool|draft\.createdAt/,
  );
});

test("a missing scope is dropped, never shown as the whole repository", () => {
  setAppLocale("en");
  assert.deepEqual(
    summarizeSearchEvidence({ scopes: [undefined], queries: null }).scopes,
    [],
  );
});

test("a query that only repeats the tool name is labelled by the category phrase alone", () => {
  setAppLocale("en");
  const summary = summarizeSearchEvidence({
    scopes: null,
    queries: [
      {
        tool: "get_repository_architecture",
        query: "get_repository_architecture",
        resultCount: 1,
      },
    ],
  });
  assert.deepEqual(summary.found, [
    { label: "Reviewed repository architecture", resultCount: 1 },
  ]);
  assert.doesNotMatch(JSON.stringify(summary), /get_repository_architecture/);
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
  assert.equal(
    evidenceRoleText({ rationale: "   " }),
    "Supporting overall assessment",
  );
});
