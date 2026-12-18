import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  ASSESSMENT_EVIDENCE_TYPES,
  HUMAN_RESOLUTION_CONTROL_TYPES,
} from "@lcsp/contracts/assessment-domain";
import { buttons, click, render, settle } from "./support/dom.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { EvidenceRelationshipViewer } from "../src/features/assessment-runtime/components/molecules/evidence-relationship-viewer.tsx";
import { humanExchangeOf } from "../src/features/assessment-runtime/utils/legal-rule-presentation.ts";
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

test("en: no raw message key, tool name or generic artifact label; source path links directly without separate buttons", () => {
  act(() => setAppLocale("en"));
  const view = viewer();
  const text = view.textContent ?? "";
  const pathLink = view.querySelector<HTMLAnchorElement>(
    'a[href="https://github.com/acme/video/blob/' +
      SOURCE_CONTEXT.commitSha +
      '/apps/web/components/video/video-create-form.tsx#L13-L57"]',
  );
  assert.ok(pathLink, "source path itself is clickable and points to the file");
  assert.match(
    pathLink.textContent ?? "",
    /apps\/web\/components\/video\/video-create-form\.tsx/,
  );
  assert.doesNotMatch(text, /View original file/);
  assert.doesNotMatch(text, /Jump to obligation/);
  assert.doesNotMatch(text, /Repository Code/);
  assert.doesNotMatch(text, /Location:/);
  assert.doesNotMatch(text, /Copy file path/);
  assert.equal(view.querySelector('[data-slot="evidence-repository"]'), null);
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

test("vi: copy is localized and removes View original file and Jump to obligation buttons", () => {
  act(() => setAppLocale("vi"));
  try {
    const view = viewer();
    const text = view.textContent ?? "";
    assert.doesNotMatch(text, /Xem tệp gốc/);
    assert.doesNotMatch(text, /Chuyển tới nghĩa vụ/);
    assert.doesNotMatch(text, /Mã nguồn/);
    assert.doesNotMatch(text, /Vị trí:/);
    assert.doesNotMatch(text, /Sao chép đường dẫn tệp/);
    assert.equal(view.querySelector('[data-slot="evidence-repository"]'), null);
    assert.ok(
      view.querySelector('a[href*="/apps/web/components/video/video-create-form.tsx"]'),
      "file path remains clickable in Vietnamese locale",
    );
    assert.match(text, /Toàn bộ kho mã/);
    assert.match(text, /Kết quả: 2/);
    assert.match(text, /Truy vấn không có kết quả: 2/);
    assert.doesNotMatch(text, /pages\.assessmentConversation/);
  } finally {
    act(() => setAppLocale("en"));
  }
});

const REQUEST_ID = "33333333-3333-4333-8333-333333333333";
const REQUESTS = [
  {
    requestId: REQUEST_ID,
    controlType: HUMAN_RESOLUTION_CONTROL_TYPES.SINGLE_SELECT,
    choices: [{ value: "yes_provider", label: "We ship it under our own brand" }],
    question: "Who places the system on the market?",
    unresolvedFact: "The code does not name a legal entity.",
    resolutionAttempts: ["Read the confirmed code paths."],
    decisionImpact: ["Decides whether the provider duty applies."],
  },
] as unknown as Parameters<typeof humanExchangeOf>[1];

test("a customer answer is traced back to its question and shown by the chosen label", () => {
  act(() => setAppLocale("en"));
  const exchange = humanExchangeOf(
    { requestId: REQUEST_ID, answer: "yes_provider" },
    REQUESTS,
  );
  assert.equal(exchange?.answer, "We ship it under our own brand");
  const answer: LegalRuleEvidenceItem = {
    ...COVERAGE,
    evidenceId: "44444444-4444-4444-8444-444444444444",
    type: ASSESSMENT_EVIDENCE_TYPES.HUMAN_ANSWER,
    queries: null,
    scopes: null,
    exchange,
  };
  const text =
    render(
      <EvidenceRelationshipViewer evidenceList={[answer]} hasEvidenceGap={false} />,
    ).textContent ?? "";
  for (const expected of [
    /Who places the system on the market\?/,
    /The code does not name a legal entity\./,
    /Read the confirmed code paths\./,
    /Decides whether the provider duty applies\./,
    /We ship it under our own brand/,
  ])
    assert.match(text, expected);
  assert.doesNotMatch(text, /Technical Evidence|decision\.exchange|yes_provider/);
});

test("a discovery-interview answer carries its own question; unlinked evidence has no exchange", () => {
  const own = humanExchangeOf(
    { question: "What is the product for?", rawAnswer: "Triage" },
    [],
  );
  assert.deepEqual(
    [own?.question, own?.answer, own?.checked],
    ["What is the product for?", "Triage", []],
  );
  assert.equal(humanExchangeOf({ requestId: REQUEST_ID }, []), undefined);
});

test("search coverage says plainly that no matched code was kept", () => {
  act(() => setAppLocale("en"));
  assert.match(viewer().textContent ?? "", /not the matched code/);
});

test("the evidence the customer opened is the one marked", () => {
  act(() => setAppLocale("en"));
  const marked = render(
    <EvidenceRelationshipViewer
      evidenceList={[SOURCE, COVERAGE]}
      hasEvidenceGap={false}
      focusedEvidenceId={COVERAGE.evidenceId}
    />,
  ).querySelectorAll("[data-focused]");
  assert.deepEqual(
    [...marked].map((node) => node.id),
    [`evidence-${COVERAGE.evidenceId}`],
  );
});

const RECORDED: LegalRuleEvidenceItem = {
  ...COVERAGE,
  assessmentId: "33333333-3333-4333-8333-333333333333",
  queries: [
    {
      tool: "grep",
      query: "gambl",
      resultCount: 2,
      matches: [
        { path: "src/a.ts", startLine: 4, endLine: 5 },
        { path: "src/b.ts" },
      ],
    },
  ],
};

async function withExcerptServer(run: (calls: string[]) => Promise<void>) {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return Response.json({
      ok: true,
      data: {
        path: "src/a.ts",
        repositoryKey: "video",
        repositoryCommit: "a".repeat(40),
        firstLine: 3,
        highlight: { startLine: 4, endLine: 5 },
        lines: ["before", "const odds = 1;", "gamble(odds);", "after"],
      },
    });
  }) as typeof fetch;
  try {
    await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

const withQueries = (node: React.ReactElement) => (
  <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>
);

test("a search record lists where it matched and reads code only when opened", async () => {
  act(() => setAppLocale("en"));
  await withExcerptServer(async (calls) => {
    const view = render(
      withQueries(
        <EvidenceRelationshipViewer
          evidenceList={[RECORDED]}
          hasEvidenceGap={false}
        />,
      ),
    );
    await settle();
    assert.equal(calls.length, 0);
    assert.match(view.textContent ?? "", /src\/a\.ts:4-5/);
    assert.doesNotMatch(view.textContent ?? "", /did not keep|only the terms/i);

    click(
      buttons(view).find((item) => item.textContent === "src/b.ts") ?? null,
    );
    await settle();
    assert.equal(
      calls[0],
      "/api/assessments/33333333-3333-4333-8333-333333333333/evidence/22222222-2222-4222-8222-222222222222/source?query=0&match=1",
    );
  });
});

test("the evidence the customer opened shows its first matched code without a click", async () => {
  act(() => setAppLocale("en"));
  await withExcerptServer(async (calls) => {
    const view = render(
      withQueries(
        <EvidenceRelationshipViewer
          evidenceList={[RECORDED]}
          hasEvidenceGap={false}
          focusedEvidenceId={RECORDED.evidenceId}
        />,
      ),
    );
    await settle();
    assert.equal(calls.length, 1);
    assert.match(calls[0]!, /query=0&match=0$/);
    const marked = [...view.querySelectorAll("[data-highlighted]")].map(
      (line) => line.textContent,
    );
    assert.deepEqual(marked, ["4const odds = 1;", "5gamble(odds);"]);
  });
});



test("document evidence uses original page locator and links only to its pinned snapshot", () => {
  act(() => setAppLocale("en"));
  const evidence: LegalRuleEvidenceItem = {
    ...SOURCE, type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT,
    path: "docs/policy.pdf", startLine: null, endLine: null,
    repositoryCommit: SOURCE_CONTEXT.commitSha,
    documentProvenance: {
      path: "docs/policy.pdf", snapshotId: "snapshot-1",
      locator: { kind: "PDF_PAGE", page: 2 },
      originalSha256: "sha256:" + "b".repeat(64),
      extractor: "pypdf/6.21.4/lcsp-document-evidence-v1",
    },
  };
  const view = render(<EvidenceRelationshipViewer evidenceList={[evidence]} hasEvidenceGap={false} sourceContext={{ ...SOURCE_CONTEXT, snapshotId: "snapshot-1" }} />);
  assert.match(view.textContent ?? "", /Original repository document/);
  assert.match(view.textContent ?? "", /pdf-page:2/);
  assert.equal(view.querySelector("a")?.getAttribute("href"), "https://github.com/acme/video/blob/" + SOURCE_CONTEXT.commitSha + "/docs/policy.pdf");
  assert.match(view.querySelector("a")?.textContent ?? "", /docs\/policy\.pdf/);
  assert.doesNotMatch(view.textContent ?? "", /View original file/);
  const wrong = render(<EvidenceRelationshipViewer evidenceList={[evidence]} hasEvidenceGap={false} sourceContext={{ ...SOURCE_CONTEXT, snapshotId: "wrong" }} />);
  assert.equal(wrong.querySelector("a"), null);
});

test("multi-repository evidence links each item to its matching repository snapshot", () => {
  act(() => setAppLocale("en"));
  const webItem: LegalRuleEvidenceItem = {
    ...SOURCE,
    evidenceId: "55555555-5555-4555-8555-555555555551",
    repositoryKey: "web",
    repositoryCommit: "b".repeat(40),
    path: "apps/web/src/app.tsx",
    startLine: 10,
    endLine: 20,
  };
  const apiItem: LegalRuleEvidenceItem = {
    ...SOURCE,
    evidenceId: "55555555-5555-4555-8555-555555555552",
    repositoryKey: "api",
    repositoryCommit: "c".repeat(40),
    path: "apps/api/src/main.ts",
    startLine: 5,
    endLine: 12,
  };
  const sourceContextsByKey = new Map([
    [
      "web",
      {
        provider: "GITHUB" as const,
        canonicalRepositoryUrl: "https://github.com/acme/web-app",
        commitSha: "b".repeat(40),
      },
    ],
    [
      "api",
      {
        provider: "GITHUB" as const,
        canonicalRepositoryUrl: "https://github.com/acme/api-srv",
        commitSha: "c".repeat(40),
      },
    ],
  ]);
  const view = render(
    <EvidenceRelationshipViewer
      evidenceList={[webItem, apiItem]}
      hasEvidenceGap={false}
      sourceContextsByKey={sourceContextsByKey}
    />,
  );
  const links = [...view.querySelectorAll("a")].map((a) => a.getAttribute("href"));
  assert.deepEqual(links, [
    `https://github.com/acme/web-app/blob/${"b".repeat(40)}/apps/web/src/app.tsx#L10-L20`,
    `https://github.com/acme/api-srv/blob/${"c".repeat(40)}/apps/api/src/main.ts#L5-L12`,
  ]);
});
