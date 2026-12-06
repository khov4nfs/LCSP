import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React from "react";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, settle, click, byText, installFetch } from "./support/dom.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import {
  RULE_AUDIT_PICKER_MODES,
  RuleAuditPicker,
} from "../src/features/assessment-runtime/components/organisms/rule-audit-picker.tsx";
import { resolveAppMessage } from "../src/lib/i18n.ts";
import { ruleAuditKeys } from "../src/lib/api/rule-audit-queries.ts";
import {
  RULE_AUDIT_STATUSES,
  type RuleAuditCatalog,
} from "@lcsp/contracts/assessment-domain";

const catalog = JSON.parse(
  readFileSync(
    new URL(
      "../src/public/assets/mocks/selected-rule-audit-catalog.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const request = JSON.parse(
  readFileSync(
    new URL(
      "../src/public/assets/mocks/selected-rule-audit-request.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
setAppLocale("en");

for (const locale of ["en", "vi"] as const) {
  test(`${locale}: paginates original rules and submits canonical IDs without translation data`, async () => {
    const id = catalog.assessmentId as string;
    const originalFetch = globalThis.fetch;
    const offsets: number[] = [];
    const submissions: unknown[] = [];
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.endsWith("/rule-audits") && init?.method === "POST") {
        submissions.push(JSON.parse(String(init.body)));
        return Response.json({ ok: true, data: request });
      }
      if (url.pathname.endsWith("/discovery-runs/latest")) {
        return Response.json({
          ok: true,
          data: { available: false, run: null, runs: [] },
        });
      }
      const offset = Number(url.searchParams.get("offset"));
      offsets.push(offset);
      return Response.json({
        ok: true,
        data: {
          ...catalog,
          offset,
          nextOffset: offset === 0 ? 10 : null,
          rules: catalog.rules.slice(offset, offset + 10),
        },
      });
    };
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    try {
      setAppLocale(locale);
      const view = render(
        <QueryClientProvider client={client}>
          <RuleAuditPicker assessmentId={id} />
        </QueryClientProvider>,
      );
      await settle();
      const data = client.getQueryData<RuleAuditCatalog>(
        ruleAuditKeys.catalog(id),
      );
      assert.deepEqual(offsets, [0, 10]);
      assert.equal(data?.rules.length, catalog.total);
      const selectAll = view.querySelector<HTMLElement>(
        `[role="checkbox"][aria-label="${resolveAppMessage("pages.assessmentWorkspace.selectedAudit.selectAllMatching")}"]`,
      )!;
      assert.equal(selectAll.hasAttribute("data-disabled"), false);
      const start = byText<HTMLButtonElement>(
        view,
        "button",
        resolveAppMessage(
          "pages.assessmentWorkspace.selectedAudit.runSelected",
        ),
      );
      assert.equal(start?.disabled, true);
      act(() => selectAll.click());
      await settle();
      assert.equal(selectAll.getAttribute("aria-checked"), "true");
      assert.equal(start?.disabled, false);
      act(() => selectAll.click());
      await settle();
      assert.equal(start?.disabled, true);
      // A selected canonical rule must actually reach the API, not just enable the button.
      act(() =>
        view
          .querySelector<HTMLElement>(
            '[data-rule-id="Rule-3"] [role="checkbox"]',
          )!
          .click(),
      );
      await settle();
      click(start);
      await settle();
      assert.equal(submissions.length, 1);
      assert.deepEqual((submissions[0] as { rules: unknown[] }).rules, [
        { assessmentRuleId: "Rule-3", assessmentRuleVersion: "v1" },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
      client.clear();
      act(() => setAppLocale("en"));
    }
  });
}

test("explicit selection starts only Rule 3 from twenty pinned rules", async () => {
  const id = catalog.assessmentId as string;
  const fetchStub = installFetch({
    [`GET /api/assessments/${id}/rules`]: catalog,
    [`POST /api/assessments/${id}/rule-audits`]: request,
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
  try {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <RuleAuditPicker assessmentId={id} />
      </QueryClientProvider>,
    );
    await settle();
    const start = byText<HTMLButtonElement>(
      view,
      "button",
      "Run selected rules",
    );
    assert.ok(start?.disabled, "zero selection must never launch Root");
    assert.equal(
      view.querySelectorAll('[data-rule-id] [role="checkbox"]').length,
      20,
    );
    assert.match(view.textContent ?? "", /0 of 20 selected/);

    act(() =>
      view
        .querySelector<HTMLElement>(
          `[role="checkbox"][aria-label="${resolveAppMessage("pages.assessmentWorkspace.selectedAudit.selectAllMatching")}"]`,
        )!
        .click(),
    );
    await settle();
    assert.match(view.textContent ?? "", /20 of 20 selected/);
    click(byText(view, "button", "Clear selection"));
    await settle();
    assert.match(view.textContent ?? "", /0 of 20 selected/);

    const ruleThree = view.querySelector<HTMLElement>(
      '[data-rule-id="Rule-3"] [role="checkbox"]',
    );
    assert.ok(ruleThree);
    act(() => ruleThree.click());
    await settle();
    assert.equal(start?.disabled, false);
    click(start);
    await settle();

    const sent = fetchStub.calls.filter((call) => call.method === "POST");
    assert.equal(sent.length, 1);
    const body = JSON.parse(sent[0]!.body ?? "{}");
    assert.deepEqual(body.rules, [
      { assessmentRuleId: "Rule-3", assessmentRuleVersion: "v1" },
    ]);
    assert.equal(body.scopeMode, "SELECTED_RULES");
  } finally {
    fetchStub.restore();
    queryClient.clear();
  }
});

/** A catalog whose latest request is the in-flight one from the request mock, so both picker modes have something to show. */
const trackedCatalog = {
  ...catalog,
  latestRequestId: request.requestId,
  latestRequestStatus: "QUEUED",
  rules: catalog.rules.map((rule: { assessmentRuleId: string }) => ({
    previousCompliance: null,
    evidenceCount: null,
    ...rule,
  })),
};
const trackedRequest = {
  ...request,
  rules: request.rules.map((rule: object) => ({
    ...rule,
    previousCompliance: "NON_COMPLIANT",
  })),
};

function mountTracked(
  props: Partial<React.ComponentProps<typeof RuleAuditPicker>>,
  extra: Record<string, unknown> = {},
) {
  const id = catalog.assessmentId as string;
  setAppLocale("en");
  const fetchStub = installFetch({
    [`GET /api/assessments/${id}/rules`]: trackedCatalog,
    [`GET /api/assessments/${id}/rule-audits/${request.requestId}`]:
      trackedRequest,
    ...extra,
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RuleAuditPicker assessmentId={id} {...props} />
    </QueryClientProvider>,
  );
  return {
    view,
    fetchStub,
    done: () => {
      fetchStub.restore();
      queryClient.clear();
    },
  };
}

// An in-flight request has a persisted scope instead of an editable empty draft.
test("SELECT mode shows the in-flight scope read-only and links to progress", async () => {
  let viewed = 0;
  const { view, done } = mountTracked({
    onViewProgress: () => {
      viewed++;
    },
  });
  try {
    await settle();
    assert.ok(byText(view, "h2", "Current run"));
    assert.match(view.textContent ?? "", /1 of 20 selected/);
    const checkbox = view.querySelector(
      '[data-rule-id="Rule-3"] [role="checkbox"]',
    );
    assert.equal(checkbox?.getAttribute("aria-checked"), "true");
    assert.equal(checkbox?.getAttribute("aria-disabled"), "true");
    assert.equal(byText(view, "button", "Run selected rules"), null);
    assert.equal(
      view.querySelector('[data-component="AuditProgressPanel"]'),
      null,
    );
    click(byText(view, "button", "View progress"));
    assert.equal(viewed, 1);
  } finally {
    done();
  }
});

for (const [status, enabled] of [
  [RULE_AUDIT_STATUSES.FAILED, true],
  [RULE_AUDIT_STATUSES.CANCELLED, true],
  [RULE_AUDIT_STATUSES.RUNNING, false],
  [RULE_AUDIT_STATUSES.WAITING_FOR_CUSTOMER, false],
] as const) {
  test(`a latest ${status} request ${enabled ? "lets" : "does not let"} the customer run a new selection`, async () => {
    const id = catalog.assessmentId as string;
    setAppLocale("en");
    const fetchStub = installFetch({
      [`GET /api/assessments/${id}/rules`]: {
        ...trackedCatalog,
        latestRequestStatus: status,
      },
      [`GET /api/assessments/${id}/rule-audits/${request.requestId}`]: {
        ...trackedRequest,
        status,
      },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    try {
      const view = render(
        <QueryClientProvider client={queryClient}>
          <RuleAuditPicker assessmentId={id} />
        </QueryClientProvider>,
      );
      await settle();
      const ruleThree = view.querySelector<HTMLElement>(
        '[data-rule-id="Rule-3"] [role="checkbox"]',
      );
      assert.ok(ruleThree);
      act(() => ruleThree.click());
      await settle();
      const start = byText<HTMLButtonElement>(
        view,
        "button",
        "Run selected rules",
      );
      if (enabled) assert.equal(start?.disabled, false);
      else assert.equal(start, null);
    } finally {
      fetchStub.restore();
      queryClient.clear();
    }
  });
}

test("PROGRESS mode shows only the current run and its controls", async () => {
  const { view, done } = mountTracked({
    mode: RULE_AUDIT_PICKER_MODES.PROGRESS,
    runtimeControls: (
      <button type="button" data-testid="run-control">
        Pause
      </button>
    ),
  });
  try {
    await settle();
    assert.ok(byText(view, "h3", "Current run"));
    assert.equal(view.querySelector('[role="progressbar"]'), null);
    assert.equal(byText(view, "h2", "Selected-rule audit"), null);
    const panel = view.querySelector('[data-component="AuditProgressPanel"]');
    assert.ok(panel, "progress panel");
    assert.ok(panel.querySelector('[data-testid="run-control"]'));
    assert.equal(view.querySelectorAll("li").length, 1);
    // Selection surface is absent.
    assert.equal(view.querySelector("tr[data-rule-id]"), null);
    assert.equal(byText(view, "h3", "Legal requirements"), null);
    assert.equal(byText(view, "h2", "Select rules to evaluate"), null);
    assert.doesNotMatch(view.textContent ?? "", /of 20 selected/);
    // The request view's previousCompliance feeds the card's Previous result badge.
    assert.match(
      view.querySelector("li")?.textContent ?? "",
      /Non-compliant.*Queued/,
    );
    assert.equal(byText(view, "button", "Back to findings"), null);
    assert.equal(view.querySelector('[role="tablist"]'), null);
    assert.ok(panel.querySelector("li"));
  } finally {
    done();
  }
});

test("PROGRESS mode without a run falls back to the selection page", async () => {
  const id = catalog.assessmentId as string;
  const fetchStub = installFetch({
    [`GET /api/assessments/${id}/rules`]: catalog,
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  try {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <RuleAuditPicker
          assessmentId={id}
          mode={RULE_AUDIT_PICKER_MODES.PROGRESS}
        />
      </QueryClientProvider>,
    );
    await settle();
    assert.equal(
      view.querySelector('[data-component="AuditProgressPanel"]'),
      null,
    );
    assert.ok(byText(view, "h2", "Select rules to evaluate"));
  } finally {
    fetchStub.restore();
    queryClient.clear();
  }
});

test("a rule that already holds a result is selectable and a successful run notifies onRunStarted once", async () => {
  const id = catalog.assessmentId as string;
  const readyCatalog = {
    ...catalog,
    rules: catalog.rules.map((rule: { assessmentRuleId: string }) =>
      rule.assessmentRuleId === "Rule-2"
        ? {
            ...rule,
            progress: "RESULT_READY",
            decisionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            previousCompliance: "COMPLIANT",
            evidenceCount: 2,
          }
        : rule,
    ),
  };
  let started = 0;
  const fetchStub = installFetch({
    [`GET /api/assessments/${id}/rules`]: readyCatalog,
    [`POST /api/assessments/${id}/rule-audits`]: request,
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
  try {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <RuleAuditPicker
          assessmentId={id}
          onRunStarted={() => (started += 1)}
        />
      </QueryClientProvider>,
    );
    await settle();
    const row = view.querySelector('[data-rule-id="Rule-2"]')!;
    assert.match(row.textContent ?? "", /Compliant/);
    const box = row.querySelector<HTMLElement>('[role="checkbox"]')!;
    assert.equal(box.hasAttribute("data-disabled"), false);
    act(() => box.click());
    await settle();
    assert.match(view.textContent ?? "", /1 of 20 selected/);
    click(byText(view, "button", "Run selected rules"));
    await settle();
    const sent = fetchStub.calls.filter((call) => call.method === "POST");
    assert.equal(sent.length, 1);
    assert.deepEqual(JSON.parse(sent[0]!.body ?? "{}").rules, [
      { assessmentRuleId: "Rule-2", assessmentRuleVersion: "v1" },
    ]);
    assert.equal(started, 1);
  } finally {
    fetchStub.restore();
    queryClient.clear();
  }
});

test("SELECT mode keeps the results status row and run buttons out of the selection page", async () => {
  const { view, done } = mountTracked({});
  try {
    await settle();
    assert.doesNotMatch(
      view.textContent ?? "",
      /Results ready: \d+\/\d+ selected/,
    );
    assert.equal(byText(view, "button", "Retry this audit"), null);
    assert.equal(byText(view, "button", /Download partial/), null);
  } finally {
    done();
  }
});

test("PROGRESS mode hosts retry and partial download in the current-run header", async () => {
  const id = catalog.assessmentId as string;
  const failedRequest = {
    ...trackedRequest,
    status: "FAILED",
    ready: 1,
    rules: [
      {
        ...trackedRequest.rules[0],
        progress: "RESULT_READY",
        decisionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      },
    ],
  };
  const { view, fetchStub, done } = mountTracked(
    { mode: RULE_AUDIT_PICKER_MODES.PROGRESS },
    {
      [`GET /api/assessments/${id}/rule-audits/${request.requestId}`]:
        failedRequest,
      [`POST /api/assessments/${id}/rule-audits/${request.requestId}/retry`]:
        failedRequest,
    },
  );
  try {
    await settle();
    const retry = byText<HTMLButtonElement>(view, "button", "Retry this audit");
    const partial = byText(
      view,
      "button",
      "Download partial selected-rule result",
    );
    assert.ok(retry && partial, "run-level actions are present");
    // Keep run-level actions next to the current-run heading.
    const card = retry.parentElement!;
    assert.ok(byText(view, "h3", "Current run"));
    assert.ok(card.contains(partial));
    click(retry);
    await settle();
    assert.equal(
      fetchStub.calls.filter((call) => call.method === "POST").length,
      1,
    );
  } finally {
    done();
  }
});

test("multi-group catalog shows group selector first, preselects Discovery suggestions, and drills into a group's rules", async () => {
  setAppLocale("en");
  const id = catalog.assessmentId as string;
  const runId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const r1 = catalog.rules[0];
  const r2 = catalog.rules[1];
  const groupedCatalog = {
    ...catalog,
    latestRequestId: null,
    latestRequestStatus: null,
    excludedRuleCount: 0,
    total: 2,
    rules: [r1, r2],
    groups: [
      {
        groupId: "AI_RISK_MANAGEMENT_ASSURANCE",
        taxonomyVersion: "v1",
        nameEn: "AI risk management and assurance",
        nameVi: "Quản lý rủi ro và bảo đảm AI",
        descriptionEn: "Risk controls",
        descriptionVi: "Kiểm soát rủi ro",
        count: 1,
        ruleIds: [r1.assessmentRuleId],
      },
      {
        groupId: "USER_FACING_TRANSPARENCY",
        taxonomyVersion: "v1",
        nameEn: "AI transparency and labeling",
        nameVi: "Minh bạch và gắn nhãn AI",
        descriptionEn: "Disclosure controls",
        descriptionVi: "Công bố thông tin",
        count: 1,
        ruleIds: [r2.assessmentRuleId],
      },
    ],
  };
  const digest = `sha256:${"d".repeat(64)}`;
  const completedRun = {
    runId,
    assessmentId: id,
    status: "COMPLETED",
    attempt: 1,
    repositorySnapshotId: catalog.repositorySnapshotId,
    repositoryCommit: "d".repeat(40),
    sourcePathPrefix: null,
    requestedAt: "2026-11-28T10:00:00.000Z",
    startedAt: "2026-11-28T10:00:01.000Z",
    completedAt: "2026-11-28T10:00:05.000Z",
    failedAt: null,
    errorCode: null,
    discovery: {
      available: true,
      discovery: {
        recordId: "55555555-5555-4555-8555-555555555555",
        repositorySnapshotId: catalog.repositorySnapshotId,
        repositoryId: "acme/checkout-service",
        repositoryCommit: "d".repeat(40),
        sourcePathPrefix: null,
        scannerVersion: "LCSP_PRE_SCAN_V1",
        discoveryVersion: "LCSP_DISCOVERY_V1",
        scannerSignature: digest,
        graphIndexVersion: "1",
        cacheIdentity: digest,
        contentDigest: digest,
        sourceRangeCount: 1,
        aiUseCaseCount: 1,
        ruleCandidateCount: 1,
        knownGapCount: 0,
        unsupportedLanguageCount: 0,
        unresolvedCallCount: 0,
        resourceBudget: { maxFiles: 100, maxBytes: 100000, maxRanges: 100 },
        resourceUsage: {
          filesScanned: 10,
          bytesInspected: 2048,
          rangesProduced: 1,
        },
        remainingBudget: { files: 90, bytes: 97952, ranges: 99 },
        coverageImpact: {
          knownGapCount: 0,
          unresolvedCallCount: 0,
          unsupportedLanguageCount: 0,
          truncated: false,
        },
        expansionCount: 0,
        preview: {
          ranges: [],
          aiUseCases: [],
          ruleCandidates: [],
          knownGaps: [],
          unsupportedLanguages: [],
          unresolvedCalls: [],
        },
        createdAt: "2026-11-28T10:00:05.000Z",
      },
    },
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === `/api/assessments/${id}/rules`) {
      return Response.json({ ok: true, data: groupedCatalog });
    }
    if (url.pathname === `/api/assessments/${id}/discovery-runs/latest`) {
      return Response.json({
        ok: true,
        data: { available: true, run: completedRun, runs: [completedRun] },
      });
    }
    if (
      url.pathname === `/api/assessments/${id}/discovery-runs/${runId}/details`
    ) {
      return Response.json({
        ok: true,
        data: {
          recordId: "55555555-5555-4555-8555-555555555555",
          contentDigest: digest,
          collection: "RULE_CANDIDATES",
          total: 1,
          offset: 0,
          limit: 100,
          nextOffset: null,
          items: [
            {
              assessmentRuleId: r1.assessmentRuleId,
              assessmentRuleVersion: "v1",
              state: "CANDIDATE",
              supportingUseCaseIds: [],
              supportingRangeIds: [],
              supportingFactIds: [],
              matchedTerms: [],
              applicabilityElements: [],
              unresolvedConditions: [],
              rationale: "Matched AI risk control",
              limitations: [],
              authorizesAssessment: false,
            },
          ],
        },
      });
    }
    throw new Error(`Unexpected fetch: ${url.pathname}${url.search}`);
  };
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
  try {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <RuleAuditPicker assessmentId={id} />
      </QueryClientProvider>,
    );
    await settle();
    await settle();
    const selector = view.querySelector('[data-slot="rule-group-selector"]');
    assert.ok(selector, "group selector is rendered");
    assert.equal(view.querySelectorAll("tr[data-rule-id]").length, 0);
    const riskCard = view.querySelector(
      '[data-group-card="AI_RISK_MANAGEMENT_ASSURANCE"]',
    )!;
    assert.match(riskCard.textContent ?? "", /1 suggested/);
    assert.match(riskCard.textContent ?? "", /1\/1 selected/);

    // Click to open Risk management group -> shows only its rules, with Suggested badge & checked state.
    click(byText(riskCard as HTMLElement, "button", "View rules"));
    await settle();
    const visibleRows = view.querySelectorAll("tr[data-rule-id]");
    assert.equal(visibleRows.length, 1);
    assert.equal(
      visibleRows[0]?.getAttribute("data-rule-id"),
      r1.assessmentRuleId,
    );
    assert.equal(visibleRows[0]?.getAttribute("data-selected"), "true");
    assert.match(visibleRows[0]?.textContent ?? "", /Suggested/);

    // Back button returns to the group selector.
    click(byText(view, "button", "All groups"));
    await settle();
    assert.ok(view.querySelector('[data-slot="rule-group-selector"]'));
  } finally {
    globalThis.fetch = originalFetch;
    queryClient.clear();
  }
});

test("PROGRESS mode restores failed rules individually or as a failed-only batch without re-running completed rules", async () => {
  const id = catalog.assessmentId as string;
  const partialFailedRequest = {
    ...trackedRequest,
    status: RULE_AUDIT_STATUSES.FAILED,
    ready: 1,
    requested: 3,
    rules: [
      {
        assessmentRuleId: "Rule-1",
        assessmentRuleVersion: "v1",
        ordinal: 0,
        progress: "RESULT_READY",
        decisionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        previousCompliance: "COMPLIANT",
      },
      {
        assessmentRuleId: "Rule-2",
        assessmentRuleVersion: "v1",
        ordinal: 1,
        progress: "FAILED",
        decisionId: null,
        previousCompliance: null,
      },
      {
        assessmentRuleId: "Rule-3",
        assessmentRuleVersion: "v1",
        ordinal: 2,
        progress: "FAILED",
        decisionId: null,
        previousCompliance: null,
      },
    ],
  };
  const partialFailedCatalog = {
    ...trackedCatalog,
    latestRequestStatus: RULE_AUDIT_STATUSES.FAILED,
    rules: trackedCatalog.rules.map((rule: { assessmentRuleId: string }) =>
      rule.assessmentRuleId === "Rule-1"
        ? {
            ...rule,
            progress: "RESULT_READY",
            decisionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            previousCompliance: "COMPLIANT",
          }
        : rule.assessmentRuleId === "Rule-2" || rule.assessmentRuleId === "Rule-3"
          ? { ...rule, progress: "FAILED", decisionId: null }
          : rule,
    ),
  };
  const { view, fetchStub, done } = mountTracked(
    { mode: RULE_AUDIT_PICKER_MODES.PROGRESS },
    {
      [`GET /api/assessments/${id}/rules`]: partialFailedCatalog,
      [`GET /api/assessments/${id}/rule-audits/${request.requestId}`]:
        partialFailedRequest,
      [`POST /api/assessments/${id}/rule-audits`]: {
        ...trackedRequest,
        requestId: "99999999-9999-4999-8999-999999999999",
      },
    },
  );
  try {
    await settle();
    const retryButtons = [...view.querySelectorAll("li")].map((li) => ({
      text: li.textContent ?? "",
      button: byText<HTMLButtonElement>(li, "button", /Retry/),
    }));
    // Ready rule keeps Review result (no Retry button); each failed rule gets a per-rule Retry button.
    assert.equal(retryButtons[0]?.button, null);
    assert.ok(retryButtons[1]?.button, "Rule-2 exposes per-rule Retry");
    assert.ok(retryButtons[2]?.button, "Rule-3 exposes per-rule Retry");

    click(retryButtons[1]!.button);
    await settle();
    const postsAfterSingle = fetchStub.calls.filter(
      (call) => call.method === "POST" && call.url.endsWith("/rule-audits"),
    );
    assert.equal(postsAfterSingle.length, 1);
    assert.deepEqual(JSON.parse(postsAfterSingle[0]!.body ?? "{}").rules, [
      { assessmentRuleId: "Rule-2", assessmentRuleVersion: "v1" },
    ]);

    const retryAllFailed = byText<HTMLButtonElement>(
      view,
      "button",
      resolveAppMessage("pages.assessmentConversation.ruleAudit.retryFailedRules"),
    );
    assert.ok(retryAllFailed, "header exposes Retry failed rules action");
    click(retryAllFailed);
    await settle();
    const postsAfterBatch = fetchStub.calls.filter(
      (call) => call.method === "POST" && call.url.endsWith("/rule-audits"),
    );
    assert.equal(postsAfterBatch.length, 2);
    const batchBody = JSON.parse(postsAfterBatch[1]!.body ?? "{}");
    assert.equal(batchBody.scopeMode, "SELECTED_RULES");
    assert.deepEqual(batchBody.rules, [
      { assessmentRuleId: "Rule-2", assessmentRuleVersion: "v1" },
      { assessmentRuleId: "Rule-3", assessmentRuleVersion: "v1" },
    ]);
  } finally {
    done();
  }
});

test("SELECT mode exposes Retry failed rules and submits only failed rules", async () => {
  const id = catalog.assessmentId as string;
  const partialFailedCatalog = {
    ...trackedCatalog,
    latestRequestStatus: RULE_AUDIT_STATUSES.FAILED,
    rules: trackedCatalog.rules.map((rule: { assessmentRuleId: string }) =>
      rule.assessmentRuleId === "Rule-1"
        ? {
            ...rule,
            progress: "RESULT_READY",
            decisionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            previousCompliance: "COMPLIANT",
          }
        : rule.assessmentRuleId === "Rule-2" || rule.assessmentRuleId === "Rule-3"
          ? { ...rule, progress: "FAILED", decisionId: null }
          : rule,
    ),
  };
  const partialFailedRequest = {
    ...trackedRequest,
    status: RULE_AUDIT_STATUSES.FAILED,
    ready: 1,
    requested: 3,
    rules: [
      {
        assessmentRuleId: "Rule-1",
        assessmentRuleVersion: "v1",
        ordinal: 0,
        progress: "RESULT_READY",
        decisionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        previousCompliance: "COMPLIANT",
      },
      {
        assessmentRuleId: "Rule-2",
        assessmentRuleVersion: "v1",
        ordinal: 1,
        progress: "FAILED",
        decisionId: null,
        previousCompliance: null,
      },
      {
        assessmentRuleId: "Rule-3",
        assessmentRuleVersion: "v1",
        ordinal: 2,
        progress: "FAILED",
        decisionId: null,
        previousCompliance: null,
      },
    ],
  };
  const { view, fetchStub, done } = mountTracked(
    { mode: RULE_AUDIT_PICKER_MODES.SELECT },
    {
      [`GET /api/assessments/${id}/rules`]: partialFailedCatalog,
      [`GET /api/assessments/${id}/rule-audits/${request.requestId}`]:
        partialFailedRequest,
      [`POST /api/assessments/${id}/rule-audits`]: {
        ...trackedRequest,
        requestId: "99999999-9999-4999-8999-999999999999",
      },
    },
  );
  try {
    await settle();
    const retryFailed = byText<HTMLButtonElement>(
      view,
      "button",
      resolveAppMessage("pages.assessmentConversation.ruleAudit.retryFailedRules"),
    );
    assert.ok(retryFailed, "SELECT toolbar exposes Retry failed rules");
    click(retryFailed);
    await settle();
    const posts = fetchStub.calls.filter(
      (call) => call.method === "POST" && call.url.endsWith("/rule-audits"),
    );
    assert.equal(posts.length, 1);
    const body = JSON.parse(posts[0]!.body ?? "{}");
    assert.equal(body.scopeMode, "SELECTED_RULES");
    assert.deepEqual(body.rules, [
      { assessmentRuleId: "Rule-2", assessmentRuleVersion: "v1" },
      { assessmentRuleId: "Rule-3", assessmentRuleVersion: "v1" },
    ]);
  } finally {
    done();
  }
});
