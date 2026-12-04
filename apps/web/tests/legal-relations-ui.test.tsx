import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import {
  LEGAL_SOURCE_LIFECYCLE_STATUSES,
  legalDocumentRelationListSchema,
  legalSourceVersionDetailSchema,
  type LegalDocumentRelationView,
} from "@lcsp/contracts/legal-source";

import { buttons, byText, click, installFetch, render, settle } from "./support/dom.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { LegalRelationList } from "../src/features/admin/components/molecules/legal-relation-list.tsx";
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

test("panel confirms a relation through the review route and refetches the list", async () => {
  const stub = installFetch({
    [LIST_ROUTE]: relations,
    [REVIEW_ROUTE]: { ...suggestedRepeal, reviewState: "CONFIRMED" },
  });
  try {
    const container = renderWithClient(<LegalRelationsPanel versionId={versionId} canReview />);
    await settle();
    const confirmButtons = buttons(container).filter((b) => b.textContent === "Confirm");
    assert.equal(confirmButtons.length, 1);
    click(confirmButtons[0]!);
    await settle();
    const post = stub.calls.find((call) => call.method === "POST");
    assert.ok(post);
    assert.equal(post.body, JSON.stringify({ decision: "CONFIRMED" }));
    assert.equal(stub.calls.filter((call) => call.method === "GET").length >= 2, true);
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
    assert.equal(buttons(container).filter((b) => b.textContent === "Confirm").length, 0);
  } finally {
    sealedStub.restore();
  }
});
