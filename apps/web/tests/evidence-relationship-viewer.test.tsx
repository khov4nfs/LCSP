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
