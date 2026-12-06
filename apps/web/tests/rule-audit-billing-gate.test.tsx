import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BILLING_ERROR_CODES } from "@lcsp/contracts/billing";

import { render, settle, click, byText } from "./support/dom.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { resolveAppMessage } from "../src/lib/i18n.ts";
import { copy } from "../src/features/assessment-runtime/utils/conversation-copy.ts";
import { AssessmentDiscoveryOverview } from "../src/features/assessment-runtime/components/organisms/assessment-discovery-overview.tsx";
import { RuleAuditPicker } from "../src/features/assessment-runtime/components/organisms/rule-audit-picker.tsx";
import { SETTINGS_SECTION_IDS } from "../src/features/settings/types/settings.types.ts";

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

function emptyWallet() {
  return {
    walletId: "wallet-empty",
    availableCredits: "0",
    reservedCredits: "0",
    totalCredits: "0",
    version: 0,
    hasSpendableBalance: false,
  };
}

function fundedWallet() {
  return {
    walletId: "wallet-funded",
    availableCredits: "100000",
    reservedCredits: "0",
    totalCredits: "100000",
    version: 1,
    hasSpendableBalance: true,
  };
}

void test("discovery replaces actions with insufficient balance notice and billing modal CTA when wallet is empty", async () => {
  const id = catalog.assessmentId as string;
  const originalFetch = globalThis.fetch;
  let discoveryPosts = 0;
  const settingsEvents: unknown[] = [];
  const onOpenSettings = (event: Event) => {
    settingsEvents.push((event as CustomEvent).detail);
  };
  window.addEventListener("lcsp:open-settings", onOpenSettings);

  globalThis.fetch = (input, init) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/billing/wallet") {
      return Promise.resolve(Response.json({ ok: true, data: emptyWallet() }));
    }
    if (url.pathname.endsWith("/discovery-runs") && init?.method === "POST") {
      discoveryPosts += 1;
    }
    if (url.pathname.endsWith("/discovery-runs/latest")) {
      return Promise.resolve(
        Response.json({
          ok: true,
          data: {
            available: true,
            run: {
              runId: "11111111-1111-4111-8111-111111111111",
              assessmentId: id,
              status: "FAILED",
              attempt: 1,
              repositorySnapshotId: catalog.repositorySnapshotId,
              repositoryCommit: "d".repeat(40),
              sourcePathPrefix: null,
              requestedAt: "2026-12-06T10:00:00.000Z",
              startedAt: null,
              completedAt: null,
              failedAt: "2026-12-06T10:00:05.000Z",
              errorCode: "SCAN_FAILED",
              discovery: { available: false, discovery: null },
            },
            runs: [
              {
                runId: "11111111-1111-4111-8111-111111111111",
                assessmentId: id,
                status: "FAILED",
                attempt: 1,
                repositorySnapshotId: catalog.repositorySnapshotId,
                repositoryCommit: "d".repeat(40),
                sourcePathPrefix: null,
                requestedAt: "2026-12-06T10:00:00.000Z",
                startedAt: null,
                completedAt: null,
                failedAt: "2026-12-06T10:00:05.000Z",
                errorCode: "SCAN_FAILED",
                discovery: { available: false, discovery: null },
              },
            ],
          },
        }),
      );
    }
    return Promise.resolve(Response.json({ ok: false }));
  };

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });

  try {
    setAppLocale("vi");
    const view = render(
      <QueryClientProvider client={client}>
        <AssessmentDiscoveryOverview
          assessmentId={id}
          rules={[]}
          canDiscover
        />
      </QueryClientProvider>,
    );
    await settle();

    assert.ok(
      view.textContent?.includes(copy("ruleAudit.insufficientBalanceTitle")),
      "Expected replacement insufficient-balance title during discovery",
    );
    assert.ok(
      view.textContent?.includes(
        copy("ruleAudit.insufficientBalanceDiscoveryDescription"),
      ),
      "Expected replacement discovery billing description",
    );
    // Normal retry button must be replaced when balance is zero.
    assert.equal(
      byText(view, "button", copy("ruleAudit.discovery.retry")),
      null,
    );
    const cta = byText<HTMLButtonElement>(
      view,
      "button",
      copy("ruleAudit.topUpCta"),
    );
    assert.ok(cta, "Expected top-up CTA button");
    click(cta);
    await settle();

    assert.equal(discoveryPosts, 0);
    assert.deepEqual(settingsEvents, [
      { section: SETTINGS_SECTION_IDS.billing },
    ]);
  } finally {
    window.removeEventListener("lcsp:open-settings", onOpenSettings);
    globalThis.fetch = originalFetch;
    client.clear();
    act(() => setAppLocale("en"));
  }
});

void test("clicking Run selected rules checks billing wallet, replaces view when empty, opens top-up modal CTA, and submits once funded", async () => {
  const id = catalog.assessmentId as string;
  const originalFetch = globalThis.fetch;
  let wallet = emptyWallet();
  const auditSubmissions: unknown[] = [];
  const settingsEvents: unknown[] = [];
  const onOpenSettings = (event: Event) => {
    settingsEvents.push((event as CustomEvent).detail);
  };
  window.addEventListener("lcsp:open-settings", onOpenSettings);

  globalThis.fetch = (input, init) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/billing/wallet") {
      return Promise.resolve(Response.json({ ok: true, data: wallet }));
    }
    if (url.pathname.endsWith("/discovery-runs/latest")) {
      return Promise.resolve(
        Response.json({
          ok: true,
          data: { available: false, run: null, runs: [] },
        }),
      );
    }
    if (url.pathname.endsWith("/rule-audits") && init?.method === "POST") {
      auditSubmissions.push(JSON.parse(String(init.body)));
      return Promise.resolve(Response.json({ ok: true, data: request }));
    }
    if (url.pathname.endsWith("/rules")) {
      return Promise.resolve(Response.json({ ok: true, data: catalog }));
    }
    return Promise.resolve(Response.json({ ok: false }));
  };

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });

  try {
    setAppLocale("en");
    const view = render(
      <QueryClientProvider client={client}>
        <RuleAuditPicker assessmentId={id} />
      </QueryClientProvider>,
    );
    await settle();

    act(() =>
      view
        .querySelector<HTMLElement>(
          '[data-rule-id="Rule-3"] [role="checkbox"]',
        )!
        .click(),
    );
    await settle();

    const startButton = byText<HTMLButtonElement>(
      view,
      "button",
      resolveAppMessage(
        "pages.assessmentWorkspace.selectedAudit.runSelected",
      ),
    );
    assert.equal(startButton?.disabled, false);
    click(startButton);
    await settle();

    assert.equal(auditSubmissions.length, 0);
    assert.ok(
      view.textContent?.includes(copy("ruleAudit.insufficientBalanceTitle")),
      "Expected insufficient balance replacement title after clicking run selected",
    );
    assert.ok(
      view.textContent?.includes(
        copy("ruleAudit.insufficientBalanceAuditDescription"),
      ),
      "Expected insufficient balance audit description",
    );

    const cta = byText<HTMLButtonElement>(
      view,
      "button",
      copy("ruleAudit.topUpCta"),
    );
    assert.ok(cta, "Expected top-up CTA button");
    click(cta);
    await settle();

    assert.deepEqual(settingsEvents, [
      { section: SETTINGS_SECTION_IDS.billing },
    ]);

    // Simulate top-up completing and wallet query refetching with spendable credits.
    wallet = fundedWallet();
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["billing", "wallet"] });
    });
    await settle();

    const startAfterTopUp = byText<HTMLButtonElement>(
      view,
      "button",
      resolveAppMessage(
        "pages.assessmentWorkspace.selectedAudit.runSelected",
      ),
    );
    assert.equal(startAfterTopUp?.disabled, false);
    click(startAfterTopUp);
    await settle();
    assert.equal(auditSubmissions.length, 1);
  } finally {
    window.removeEventListener("lcsp:open-settings", onOpenSettings);
    globalThis.fetch = originalFetch;
    client.clear();
  }
});

void test("renders insufficient-balance replacement notice and top-up CTA if backend returns 402 PAYMENT_REQUIRED on rule audit submit", async () => {
  const id = catalog.assessmentId as string;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/billing/wallet") {
      return Promise.resolve(Response.json({ ok: true, data: fundedWallet() }));
    }
    if (url.pathname.endsWith("/discovery-runs/latest")) {
      return Promise.resolve(
        Response.json({
          ok: true,
          data: { available: false, run: null, runs: [] },
        }),
      );
    }
    if (url.pathname.endsWith("/rule-audits") && init?.method === "POST") {
      return Promise.resolve(
        Response.json(
          {
            ok: false,
            problem: {
              type: "about:blank",
              status: 402,
              code: BILLING_ERROR_CODES.paymentRequired,
              titleKey: "errors.paymentRequired.title",
              detailKey: "errors.paymentRequired.detail",
              requiredAction: "NONE",
              correlationId: "test-402",
            },
          },
          { status: 402 },
        ),
      );
    }
    if (url.pathname.endsWith("/rules")) {
      return Promise.resolve(Response.json({ ok: true, data: catalog }));
    }
    return Promise.resolve(Response.json({ ok: false }));
  };

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  try {
    setAppLocale("vi");
    const view = render(
      <QueryClientProvider client={client}>
        <RuleAuditPicker assessmentId={id} />
      </QueryClientProvider>,
    );
    await settle();

    act(() =>
      view
        .querySelector<HTMLElement>(
          '[data-rule-id="Rule-3"] [role="checkbox"]',
        )!
        .click(),
    );
    await settle();

    click(
      byText<HTMLButtonElement>(
        view,
        "button",
        resolveAppMessage(
          "pages.assessmentWorkspace.selectedAudit.runSelected",
        ),
      ),
    );
    await settle();

    assert.ok(
      view.textContent?.includes(copy("ruleAudit.insufficientBalanceTitle")),
    );
    assert.ok(byText<HTMLButtonElement>(view, "button", copy("ruleAudit.topUpCta")));
  } finally {
    globalThis.fetch = originalFetch;
    client.clear();
    act(() => setAppLocale("en"));
  }
});
