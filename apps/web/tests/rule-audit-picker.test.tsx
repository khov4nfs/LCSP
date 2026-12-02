import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React from "react";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, settle, click, byText, installFetch } from "./support/dom.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { RULE_AUDIT_PICKER_MODES, RuleAuditPicker } from "../src/features/assessment-runtime/components/organisms/rule-audit-picker.tsx";
import { resolveAppMessage } from "../src/lib/i18n.ts";
import { copy } from "../src/features/assessment-runtime/utils/conversation-copy.ts";
import { ruleAuditKeys } from "../src/lib/api/rule-audit-queries.ts";
import {
  AUTHORED_LOCALIZATION_READINESS_STATES,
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
  test(`${locale}: fallback on a later catalog page permits canonical rule selection and audit`, async () => {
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
          localizationFallback: offset !== 0,
          localizationState:
            offset === 0
              ? AUTHORED_LOCALIZATION_READINESS_STATES.READY
              : AUTHORED_LOCALIZATION_READINESS_STATES.PENDING,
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
      const data = client.getQueryData<RuleAuditCatalog>([
        ...ruleAuditKeys.catalog(id),
        locale,
      ]);
      assert.deepEqual(offsets, [0, 10]);
      assert.equal(data?.rules.length, catalog.total);
      assert.equal(data?.localizationFallback, true);
      assert.equal(
        data?.localizationState,
        AUTHORED_LOCALIZATION_READINESS_STATES.PENDING,
      );
      // Both signals refer to the same missing approved translation, so render one status.
      const localizationAlerts = [
        ...view.querySelectorAll('[data-slot="alert"]'),
      ].filter((alert) =>
        [
          copy("localizationFallback"),
          copy("ruleAudit.localizationPendingFallback"),
        ].some((message) => alert.textContent?.includes(message)),
      );
      assert.equal(localizationAlerts.length, 1);
      // Display-only fallback must not prevent choosing or running canonical rules.
      const selectAll = view.querySelector<HTMLElement>(
        `[role="checkbox"][aria-label="${resolveAppMessage("pages.assessmentWorkspace.selectedAudit.selectAllMatching")}"]`,
      )!;
      assert.equal(selectAll.hasAttribute("data-disabled"), false);
      const start = byText<HTMLButtonElement>(
        view, "button", resolveAppMessage("pages.assessmentWorkspace.selectedAudit.runSelected"),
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
      act(() => view.querySelector<HTMLElement>('[data-rule-id="Rule-3"] [role="checkbox"]')!.click());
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
    assert.equal(view.querySelectorAll('[data-rule-id] [role="checkbox"]').length, 20);
    assert.match(view.textContent ?? "", /0 of 20 selected/);

    act(() => view.querySelector<HTMLElement>(
          `[role="checkbox"][aria-label="${resolveAppMessage("pages.assessmentWorkspace.selectedAudit.selectAllMatching")}"]`,
        )!.click());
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
    [`GET /api/assessments/${id}/rule-audits/${request.requestId}`]: trackedRequest,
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

test("SELECT mode (default) shows the selection page and never the progress panel, even with a run in flight", async () => {
  const { view, done } = mountTracked({});
  try {
    await settle();
    assert.ok(
      [...view.querySelectorAll("h2")].some(
        (node) => node.textContent === "Select rules to evaluate",
      ),
    );
    assert.ok(byText(view, "h3", "Legal requirements"));
    assert.match(view.textContent ?? "", /0 of 20 selected/);
    assert.ok(view.querySelector("tr[data-rule-id]"));
    assert.equal(view.querySelector('[data-component="AuditProgressPanel"]'), null);
    assert.equal(byText(view, "h2", "Selected-rule audit"), null);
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
      assert.equal(start?.disabled, !enabled);
    } finally {
      fetchStub.restore();
      queryClient.clear();
    }
  });
}

test("PROGRESS mode shows the run: tracking title, subtitle, header controls and progress panel, without table or banner", async () => {
  const opened: Array<string | undefined> = [];
  let previewed = 0;
  const { view, done } = mountTracked({
    mode: RULE_AUDIT_PICKER_MODES.PROGRESS,
    runtimeControls: <button type="button" data-testid="run-control">Pause</button>,
    onViewFindings: (ruleId) => opened.push(ruleId),
    onPreviewLiveOutput: () => (previewed += 1),
  });
  try {
    await settle();
    assert.ok(byText(view, "h2", "Selected-rule audit"));
    assert.match(
      view.textContent ?? "",
      /Track the 1 selected requirements without changing unrelated results\./,
    );
    // The run control is hosted in the header of the progress view.
    assert.ok(view.querySelector('[data-testid="run-control"]'));
    const panel = view.querySelector('[data-component="AuditProgressPanel"]');
    assert.ok(panel, "progress panel");
    assert.equal(view.querySelectorAll("li").length, 1);
    // Selection surface is absent.
    assert.equal(view.querySelector("tr[data-rule-id]"), null);
    assert.equal(byText(view, "h3", "Legal requirements"), null);
    assert.equal(byText(view, "h2", "Select rules to evaluate"), null);
    assert.doesNotMatch(view.textContent ?? "", /of 20 selected/);
    // The request view's previousCompliance feeds the card's Previous result badge.
    assert.match(view.querySelector("li")?.textContent ?? "", /Non-compliant.*Queued/);
    click(byText(view, "button", "Back to findings"));
    click(byText(view, "button", "Preview live output"));
    assert.deepEqual(opened, [undefined]);
    assert.equal(previewed, 1);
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
        <RuleAuditPicker assessmentId={id} mode={RULE_AUDIT_PICKER_MODES.PROGRESS} />
      </QueryClientProvider>,
    );
    await settle();
    assert.equal(view.querySelector('[data-component="AuditProgressPanel"]'), null);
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
        ? { ...rule, progress: "RESULT_READY", decisionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", previousCompliance: "COMPLIANT", evidenceCount: 2 }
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
        <RuleAuditPicker assessmentId={id} onRunStarted={() => (started += 1)} />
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
    assert.doesNotMatch(view.textContent ?? "", /Results ready: \d+\/\d+ selected/);
    assert.equal(byText(view, "button", "Retry this audit"), null);
    assert.equal(byText(view, "button", /Download partial/), null);
  } finally {
    done();
  }
});

test("PROGRESS mode hosts Retry for a failed request and the partial download beside the next-step buttons", async () => {
  const id = catalog.assessmentId as string;
  const failedRequest = {
    ...trackedRequest,
    status: "FAILED",
    ready: 1,
    rules: [
      { ...trackedRequest.rules[0], progress: "RESULT_READY", decisionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
    ],
  };
  const { view, fetchStub, done } = mountTracked(
    { mode: RULE_AUDIT_PICKER_MODES.PROGRESS },
    {
      [`GET /api/assessments/${id}/rule-audits/${request.requestId}`]: failedRequest,
      [`POST /api/assessments/${id}/rule-audits/${request.requestId}/retry`]: failedRequest,
    },
  );
  try {
    await settle();
    const retry = byText<HTMLButtonElement>(view, "button", "Retry this audit");
    const partial = byText(view, "button", "Download partial selected-rule result");
    assert.ok(retry && partial, "run-level actions are present");
    // Both sit in the "What happens next" card with Back to findings.
    const card = retry.parentElement!;
    assert.ok(byText(card, "button", "Back to findings"));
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
