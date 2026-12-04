import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import {
  LEGAL_RELATION_KINDS,
  LEGAL_SOURCE_LIFECYCLE_STATUSES,
  legalDocumentRelationListSchema,
  legalSourceVersionDetailSchema,
  type LegalDocumentRelationView,
} from "@lcsp/contracts/legal-source";

import { buttons, byText, click, installFetch, render, settle } from "./support/dom.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { LegalRelationList } from "../src/features/admin/components/molecules/legal-relation-list.tsx";
import { LegalRelationEffectSummaryNotice } from "../src/features/admin/components/molecules/legal-relation-effect-summary-notice.tsx";
import { LegalRelationsPanel } from "../src/features/admin/components/organisms/legal-relations-panel.tsx";
import { LegalSourceVersionPage } from "../src/features/admin/components/organisms/legal-source-version-page.tsx";

setAppLocale("en");

const fixture = JSON.parse(
  await readFile(new URL("../src/public/assets/mocks/legal-relations.json", import.meta.url), "utf8"),
) as { versionId: string; relations: unknown };
const versionId = fixture.versionId;
const relations = legalDocumentRelationListSchema.parse(fixture.relations);
const [suggestedRepeal, pendingRepeal, blockedAmend, legalBasis] = relations as [
  LegalDocumentRelationView,
  LegalDocumentRelationView,
  LegalDocumentRelationView,
  LegalDocumentRelationView,
];

const LIST_ROUTE = `GET /api/admin/legal-source-versions/${versionId}/relations`;
const REVIEW_ROUTE = `POST /api/admin/legal-source-versions/${versionId}/relations/${suggestedRepeal.id}/review`;

function renderWithClient(node: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } },
  });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

test("list shows kind, counterpart, evidence and review state", () => {
  const container = render(
    <LegalRelationList relations={relations} canReview={false} pendingRelationId={null} onReview={() => {}} />,
  );
  assert.ok(byText(container, "*", "Repeals"));
  assert.ok(byText(container, "*", "Legal basis"));
  assert.match(container.textContent ?? "", /law-134/);
  assert.match(container.textContent ?? "", /Bãi bỏ khoản 9 Điều 3 và Chương IV/);
  assert.ok(byText(container, "*", "Suggested"));
  assert.ok(byText(container, "*", "Confirmed"));
  assert.match(container.textContent ?? "", /Not in this library/);
});

test("confirm and reject are offered only for reviewable relations on a draft", () => {
  const draft = render(
    <LegalRelationList relations={relations} canReview pendingRelationId={null} onReview={() => {}} />,
  );
  // Three reviewable relations: confirm is hidden on the confirmed ones, reject on none that is rejected.
  assert.equal(buttons(draft).filter((b) => b.textContent === "Confirm").length, 1);
  assert.equal(buttons(draft).filter((b) => b.textContent === "Reject").length, 3);
  document.body.replaceChildren();
  const sealed = render(
    <LegalRelationList relations={relations} canReview={false} pendingRelationId={null} onReview={() => {}} />,
  );
  assert.equal(buttons(sealed).length, 0);
});

test("shows the changed-since-rejection badge only for a flagged relation", () => {
  // Auto-confirmed relations can still need attention after their evidence changes.
  const container = render(
    <LegalRelationList
      relations={[{ ...pendingRepeal, changedSinceRejection: true }, blockedAmend]}
      canReview={false}
      pendingRelationId={null}
      onReview={() => {}}
    />,
  );
  const [changed, unchanged] = container.querySelectorAll("li");
  assert.match(changed?.textContent ?? "", /Changed since you rejected it/);
  assert.doesNotMatch(unchanged?.textContent ?? "", /Changed since you rejected it/);
});

test("pending date and manual-status conflict are shown as warnings", () => {
  const container = render(
    <LegalRelationList
      relations={[pendingRepeal, blockedAmend, legalBasis]}
      canReview
      pendingRelationId={null}
      onReview={() => {}}
    />,
  );
  assert.match(container.textContent ?? "", /Waiting for the citing document's effective date/);
  assert.match(container.textContent ?? "", /Blocked by a manual provision status/);
});

test("panel groups every relation kind under References, Amendments or Repeals", async () => {
  const stub = installFetch({
    [LIST_ROUTE]: [
      ...relations,
      { ...legalBasis, id: "implemented", kind: LEGAL_RELATION_KINDS.IMPLEMENTS },
      { ...legalBasis, id: "cited", kind: LEGAL_RELATION_KINDS.CITES },
      { ...pendingRepeal, id: "replaced", kind: LEGAL_RELATION_KINDS.REPLACES },
    ],
  });
  try {
    const container = renderWithClient(<LegalRelationsPanel versionId={versionId} canReview />);
    await settle();
    const tabs = [...container.querySelectorAll('[role="tab"]')];
    assert.deepEqual(tabs.map((tab) => tab.textContent), ["References", "Amendments", "Repeals"]);
    assert.equal(tabs[0]?.getAttribute("aria-selected"), "true");

    // Inspect the kind badge at the start of each relation card in the selected panel.
    for (const [index, expected] of [
      ["Legal basis", "Implements", "Cites"],
      ["Amends"],
      ["Repeals", "Repeals", "Replaces"],
    ].entries()) {
      click(tabs[index]!);
      const panel = document.getElementById(tabs[index]!.getAttribute("aria-controls")!);
      assert.equal(tabs[index]!.getAttribute("aria-selected"), "true");
      assert.deepEqual(
        [...(panel?.querySelectorAll("li") ?? [])].map(
          (card) => card.firstElementChild?.firstElementChild?.textContent,
        ),
        expected,
      );
    }
    assert.equal(stub.calls.length, 1);
  } finally {
    stub.restore();
  }
});

test("panel confirms a relation through the review route and refetches the list", async () => {
  const stub = installFetch({
    [LIST_ROUTE]: relations,
    [REVIEW_ROUTE]: { ...suggestedRepeal, reviewState: "CONFIRMED" },
  });
  try {
    const container = renderWithClient(<LegalRelationsPanel versionId={versionId} canReview />);
    await settle();
    const repealsTab = byText(container, '[role="tab"]', "Repeals");
    click(repealsTab);
    const panel = document.getElementById(repealsTab!.getAttribute("aria-controls")!);
    click(byText(panel!, "button", "Confirm"));
    await settle();
    const post = stub.calls.find((call) => call.method === "POST");
    assert.ok(post);
    assert.equal(post.body, JSON.stringify({ decision: "CONFIRMED" }));
    assert.equal(stub.calls.filter((call) => call.method === "GET").length >= 2, true);
    assert.equal(repealsTab!.getAttribute("aria-selected"), "true");
  } finally {
    stub.restore();
  }
});

test("panel shows an empty state and a load failure with retry", async () => {
  const empty = installFetch({ [LIST_ROUTE]: [] });
  try {
    const container = renderWithClient(<LegalRelationsPanel versionId={versionId} canReview />);
    await settle();
    assert.match(container.textContent ?? "", /No relations were found/);
  } finally {
    empty.restore();
  }
  document.body.replaceChildren();
  const failing = installFetch({});
  try {
    const container = renderWithClient(<LegalRelationsPanel versionId={versionId} canReview />);
    await settle();
    assert.match(container.textContent ?? "", /Relations could not be loaded/);
    assert.ok(byText(container, "button", "Try again"));
  } finally {
    failing.restore();
  }
});

const management = JSON.parse(
  await readFile(new URL("../src/public/assets/mocks/legal-source-management.json", import.meta.url), "utf8"),
) as Record<string, unknown>;
const draftVersion = legalSourceVersionDetailSchema.parse(management.versionDraft);

function renderVersionPage(id: string) {
  const router = { push() {}, replace() {}, back() {}, forward() {}, refresh() {}, prefetch() {} };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } },
  });
  return render(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={client}>
        <LegalSourceVersionPage versionId={id} />
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
}

test("version page shows the relations panel and offers decisions only on a draft", async () => {
  const draftRoutes = {
    [`GET /api/admin/legal-source-versions/${draftVersion.id}`]: draftVersion,
    [`GET /api/admin/legal-source-versions/${draftVersion.id}/relations`]: relations,
  };
  const draftStub = installFetch(draftRoutes);
  try {
    const container = renderVersionPage(draftVersion.id);
    await settle();
    assert.ok(byText(container, "h2", "Legal relations"));
    // Review controls belong to the active group on both draft and sealed pages.
    click(byText(container, '[role="tab"]', "Repeals"));
    assert.equal(buttons(container).filter((b) => b.textContent === "Confirm").length, 1);
  } finally {
    draftStub.restore();
  }
  document.body.replaceChildren();
  const sealed = { ...draftVersion, status: LEGAL_SOURCE_LIFECYCLE_STATUSES.superseded };
  const sealedStub = installFetch({
    [`GET /api/admin/legal-source-versions/${draftVersion.id}`]: sealed,
    [`GET /api/admin/legal-source-versions/${draftVersion.id}/relations`]: relations,
  });
  try {
    const container = renderVersionPage(draftVersion.id);
    await settle();
    assert.ok(byText(container, "h2", "Legal relations"));
    click(byText(container, '[role="tab"]', "Repeals"));
    assert.equal(buttons(container).filter((b) => b.textContent === "Confirm").length, 0);
  } finally {
    sealedStub.restore();
  }
});

test("activation summary lists only the effects that apply and renders nothing when none do", () => {
  const container = render(
    <LegalRelationEffectSummaryNotice summary={{ acting: 2, waitingForDate: 1, blocked: 0 }} />,
  );
  assert.match(container.textContent ?? "", /2 auto-confirmed repeal or replacement relation\(s\)/);
  assert.match(container.textContent ?? "", /1 relation\(s\) are waiting for the acting document's effective date/);
  assert.doesNotMatch(container.textContent ?? "", /blocked by a status/);
  document.body.replaceChildren();
  const empty = render(
    <LegalRelationEffectSummaryNotice summary={{ acting: 0, waitingForDate: 0, blocked: 0 }} />,
  );
  assert.equal(empty.textContent, "");
});
