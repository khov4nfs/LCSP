import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
// The DOM globals must exist before the UI primitives are loaded, so this import stays first.
import { installFetch, render, settle } from "./support/dom.ts";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const { setAppLocale } = await import("../src/lib/locale.ts");
const { LocaleProvider } =
  await import("../src/components/providers/locale-provider.tsx");
const { ReassessmentOriginBanner } =
  await import("../src/features/assessment-reassessment/components/molecules/reassessment-origin-banner.tsx");
const { ReassessmentHistoryList } =
  await import("../src/features/assessment-reassessment/components/molecules/reassessment-history-list.tsx");
const { AssessmentReportActions } =
  await import("../src/features/assessment-runtime/components/molecules/assessment-report-actions.tsx");

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ASSESSMENT = uuid(1);
const BASE = uuid(2);

function entry(overrides: Record<string, unknown> = {}) {
  return {
    reassessmentId: uuid(10),
    baseAssessmentId: BASE,
    targetAssessmentId: ASSESSMENT,
    status: "AUDIT_SUBMITTED",
    triggerType: "MANUAL_CODE_AND_LEGAL_REASSESSMENT",
    baseRuleSetVersionId: uuid(3),
    targetRuleSetVersionId: uuid(4),
    historicalLegalBasis: false,
    legalEvaluationDate: "2026-12-13",
    createdAt: "2026-12-13T08:00:00.000Z",
    repositories: [
      {
        repositoryKey: "backend",
        selectorType: "BRANCH",
        previousCommit: "a".repeat(40),
        targetCommit: "b".repeat(40),
        changed: true,
      },
      {
        repositoryKey: "web",
        selectorType: "SAME_COMMIT",
        previousCommit: "c".repeat(40),
        targetCommit: "c".repeat(40),
        changed: false,
      },
    ],
    ...overrides,
  };
}

const clients: QueryClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
});
setAppLocale("en");

function mount(node: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <LocaleProvider initialLocale="en">{node}</LocaleProvider>
    </QueryClientProvider>,
  );
}

test("a reassessment's report says where it came from, what changed, and links to the original", async () => {
  const { restore } = installFetch({
    [`GET /api/assessments/${ASSESSMENT}/reassessment-origin`]: entry(),
  });
  try {
    const container = mount(
      React.createElement(ReassessmentOriginBanner, {
        assessmentId: ASSESSMENT,
      }),
    );
    await settle();
    const text = container.textContent ?? "";
    assert(text.includes("Created from an earlier assessment"));
    assert(text.includes("New code and new legal version"));
    // Only changed repositories are listed, by short commit.
    assert(text.includes("backend: aaaaaaa to bbbbbbb"));
    assert(!text.includes("web: ccccccc"));
    assert(!text.includes("Earlier legal version"));
    assert.equal(
      container.querySelector("a")?.getAttribute("href"),
      `/assessments/${BASE}/report`,
    );
  } finally {
    restore();
  }
});

test("a report built on an earlier legal version carries the warning that it is not today's position", async () => {
  const { restore } = installFetch({
    [`GET /api/assessments/${ASSESSMENT}/reassessment-origin`]: entry({
      historicalLegalBasis: true,
    }),
  });
  try {
    const container = mount(
      React.createElement(ReassessmentOriginBanner, {
        assessmentId: ASSESSMENT,
      }),
    );
    await settle();
    assert(container.textContent?.includes("Earlier legal version"));
    assert(
      container.textContent?.includes(
        "does not represent today's legal position",
      ),
    );
  } finally {
    restore();
  }
});

test("an assessment that is not a reassessment, or a failed lookup, shows no banner", async () => {
  for (const routes of [
    { [`GET /api/assessments/${ASSESSMENT}/reassessment-origin`]: null },
    {},
  ]) {
    const { restore } = installFetch(routes);
    try {
      const container = mount(
        React.createElement(ReassessmentOriginBanner, {
          assessmentId: ASSESSMENT,
        }),
      );
      await settle();
      assert.equal(container.textContent, "");
    } finally {
      restore();
    }
  }
});

test("the original report lists every reassessment made from it and opens each one", async () => {
  const { restore } = installFetch({
    [`GET /api/assessments/${BASE}/reassessments`]: [
      entry({
        reassessmentId: uuid(11),
        targetAssessmentId: uuid(21),
        triggerType: "MANUAL_RERUN",
      }),
      entry({
        reassessmentId: uuid(12),
        targetAssessmentId: uuid(22),
        triggerType: "MANUAL_LEGAL_REASSESSMENT",
      }),
      // A reassessment whose assessment no longer exists is not offered as a link.
      entry({ reassessmentId: uuid(13), targetAssessmentId: null }),
    ],
  });
  try {
    const container = mount(
      React.createElement(ReassessmentHistoryList, { assessmentId: BASE }),
    );
    await settle();
    const text = container.textContent ?? "";
    assert(text.includes("Reassessments made from this assessment"));
    assert(text.includes("Run again with the same code and legal version"));
    assert(text.includes("Same code, new legal version"));
    assert.deepEqual(
      [...container.querySelectorAll("a")].map((link) =>
        link.getAttribute("href"),
      ),
      [
        `/assessments/${BASE}/compare/${uuid(21)}`,
        `/assessments/${uuid(21)}`,
        `/assessments/${BASE}/compare/${uuid(22)}`,
        `/assessments/${uuid(22)}`,
      ],
    );
  } finally {
    restore();
  }
});

test("an assessment with no reassessments shows no history", async () => {
  const { restore } = installFetch({
    [`GET /api/assessments/${BASE}/reassessments`]: [],
  });
  try {
    const container = mount(
      React.createElement(ReassessmentHistoryList, { assessmentId: BASE }),
    );
    await settle();
    assert.equal(container.textContent, "");
  } finally {
    restore();
  }
});

test("the reassess button appears beside the report actions only where it is supported", () => {
  const withButton = mount(
    React.createElement(AssessmentReportActions, {
      assessmentId: ASSESSMENT,
      artifactId: uuid(30),
      reassessSupported: true,
    }),
  );
  const link = withButton.querySelector<HTMLAnchorElement>(
    '[data-report-action="reassess"]',
  );
  assert.equal(
    link?.getAttribute("href"),
    `/assessments/${ASSESSMENT}/reassess`,
  );
  assert.equal(link?.textContent?.trim(), "Reassess");

  const without = mount(
    React.createElement(AssessmentReportActions, {
      assessmentId: ASSESSMENT,
      artifactId: uuid(30),
    }),
  );
  assert.equal(without.querySelector('[data-report-action="reassess"]'), null);
});
