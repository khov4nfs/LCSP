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
) as { versionId: string; relations: unknown; articleDestination: unknown };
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

test("the destination card displays a complete article with one heading", () => {
  // The transport schema and the card must both retain the full article excerpt.
  const heading = "Điều 21. Cơ chế thử nghiệm có kiểm soát";
  const [relation] = legalDocumentRelationListSchema.parse([fixture.articleDestination]);
  assert.ok(relation);
  const container = render(
    <LegalRelationList relations={[relation]} canReview={false} pendingRelationId={null} onReview={() => {}} />,
  );
  const target = [...container.querySelectorAll("dd")].find((item) =>
    item.textContent?.includes("Luật Trí tuệ nhân tạo"),
  );
  assert.ok(target);
  assert.equal(target.textContent?.split(heading).length, 2);
  assert.match(target.textContent ?? "", /1\. Phạm vi thử nghiệm:[\s\S]*a\) Giới hạn thử nghiệm\.[\s\S]*2\. Trách nhiệm báo cáo\./);
});


test("links the identified form on either side and keeps only its cited source excerpt", () => {
  const form = {
    documentId: "2026-18-356-2025-nd-cp",
    locator: "/part/a",
    title: "A — HỒ SƠ ĐÁNH GIÁ TÁC ĐỘNG CHUYỂN DỮ LIỆU CÁ NHÂN XUYÊN",
    content: "PHẦN A. Nội dung dài của biểu mẫu. " + "Ô thông tin khác. ".repeat(90),
  };
  const citation = "Điều 17";
  const incoming = {
    ...legalBasis,
    id: "form-source",
    fromDocumentId: form.documentId,
    fromLocator: form.locator,
    fromTitle: form.title,
    fromHierarchy: null,
    fromContent: form.content,
    evidenceText: `${form.content} 6 Chuyển giao dữ liệu cá nhân (theo quy định tại ${citation}`,
    targetText: citation,
  };
  const outgoing = {
    ...legalBasis,
    id: "form-target",
    toDocumentId: form.documentId,
    toLocator: form.locator,
    toTitle: form.title,
    toHierarchy: null,
    toContent: form.content,
  };
  const unrelated = { ...incoming, id: "other-form", fromDocumentId: "other-nd-cp" };
  const container = render(
    <LegalRelationList
      relations={[incoming, outgoing, unrelated]}
      canReview={false}
      pendingRelationId={null}
      onReview={() => {}}
    />,
  );
  const [sourceCard, targetCard, unrelatedCard] = container.querySelectorAll("li");
  for (const card of [sourceCard, targetCard]) {
    const link = card?.querySelector("a");
    assert.equal(link?.textContent, "Form No. 09 · Part A — Transferor’s dossier");
    assert.match(link?.getAttribute("href") ?? "", /356signed-[0-9]+\.pdf#page=56$/u);
    assert.doesNotMatch(card?.textContent ?? "", /Nội dung dài của biểu mẫu/u);
  }
  assert.match(sourceCard?.textContent ?? "", /Chuyển giao dữ liệu cá nhân .*Điều 17/u);
  assert.equal(unrelatedCard?.querySelector("a"), null);
  assert.match(unrelatedCard?.textContent ?? "", /Nội dung dài của biểu mẫu/u);
});

test("formats split PDF syllables in sources, targets and evidence", () => {
  // Exercise the original glyph gaps from Điểm b Khoản 7 Điều 43.
  const point = "b) Bãi b ỏ cụm từ “, an toàn thông tin m ạng” tại tên Điều 5 và khoản 1 Điều 5, điểm c khoản 2 Điều 38;";
  const source = "2. Pháp luật thay mặt thực hiện các quyền của chủ thể dữ liệu cá n hân.";
  const target = "1. Bên kiểm soát và xử lý dữ liệ u cá nhân.";
  const evidence = "khoản 1 Điề u 19 của Luật n ày";
  const relation = {
    ...legalBasis,
    fromHierarchy: { article: "Điều 24. Quy đ ịnh", clause: source, point },
    toHierarchy: { article: "Điề u 19. Hạn chế", clause: target },
    evidenceText: evidence,
  };
  const container = render(
    <LegalRelationList
      relations={[relation]}
      canReview={false}
      pendingRelationId={null}
      onReview={() => {}}
    />,
  );
  assert.match(container.textContent ?? "", /Điều 24\. Quy định/u);
  assert.match(container.textContent ?? "", /dữ liệu cá nhân\./u);
  assert.match(container.textContent ?? "", /khoản 1 Điều 19 của Luật này/u);
  assert.match(container.textContent ?? "", /b\) Bãi bỏ cụm từ “, an toàn thông tin mạng” tại tên Điều 5/u);
  assert.doesNotMatch(container.textContent ?? "", /cá n hân|liệ u|Điề u|n ày/u);
  assert.equal(relation.evidenceText, evidence);
});

test("reflows page gaps in relation text and keeps quoted provisions on separate lines", () => {
  // Khoản 3 Điều 49 spans two PDF pages. Repeat the text through the
  // hierarchy and fallback branches to exercise both relation endpoints.
  const clause =
    "3. Bổ sung khoản 17 vào sau khoản 16 Điều 4 của Luật Thuế thu nhập cá nhân";
  const continuation = "số 04/2007/QH12 đã được sửa đổi, bổ sung như sau:";
  const excerpt = `${clause}\r\n \r\n\r\n${continuation}\n“17. Các khoản thu nhập bao gồm tiền lương,\ntiền công:\n\na) Trường hợp thứ nhất.`;
  const expected = `${clause} ${continuation}\n“17. Các khoản thu nhập bao gồm tiền lương, tiền công:\na) Trường hợp thứ nhất.`;
  const container = render(
    <LegalRelationList
      relations={[
        {
          ...legalBasis,
          toDocumentId: "law-04-2007",
          fromHierarchy: { clause: excerpt },
          toHierarchy: null,
          toContent: excerpt,
        },
      ]}
      canReview={false}
      pendingRelationId={null}
      onReview={() => {}}
    />,
  );
  const cells = container.querySelectorAll("dd");
  assert.equal(cells.length, 2);
  for (const cell of cells) assert.ok(cell.textContent?.includes(expected));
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

test("panel separates citations, implementation, legal basis and forms", async () => {
  const stub = installFetch({
    [LIST_ROUTE]: [
      ...relations,
      { ...legalBasis, id: "implemented", kind: LEGAL_RELATION_KINDS.IMPLEMENTS },
      { ...legalBasis, id: "cited", kind: LEGAL_RELATION_KINDS.CITES },
      { ...pendingRepeal, id: "replaced", kind: LEGAL_RELATION_KINDS.REPLACES },
      {
        ...legalBasis,
        id: "form-10",
        kind: LEGAL_RELATION_KINDS.CITES,
        fromDocumentId: "2026-18-356-2025-nd-cp",
        fromLocator: "/part/a/occurrence/2",
        fromTitle: "A — HỒ SƠ ĐÁNH GIÁ TÁC ĐỘNG XỬ LÝ DỮ LIỆU CÁ NHÂN CỦA BÊN",
        fromHierarchy: null,
        fromContent: "Biểu mẫu dài. ".repeat(100),
        targetText: "Điều 3",
        evidenceText: "Biểu mẫu dài. ".repeat(100) + "Dữ liệu cá nhân cơ bản (căn cứ Điều 3",
      },
      {
        ...legalBasis,
        id: "annex-target",
        toLocator: "/annex/ii/section/1",
      },
    ],
  });
  try {
    const container = renderWithClient(<LegalRelationsPanel versionId={versionId} canReview />);
    await settle();
    const tabs = [...container.querySelectorAll('[role="tab"]')];
    assert.deepEqual(tabs.map((tab) => tab.textContent), ["References", "Implements", "Legal basis", "Amendments", "Repeals", "Forms and annexes"]);
    assert.equal(tabs[0]?.getAttribute("aria-selected"), "true");

    // Inspect the kind badge at the start of each relation card in the selected panel.
    for (const [index, expected] of [
      ["Cites"],
      ["Implements"],
      ["Legal basis"],
      ["Amends"],
      ["Repeals", "Repeals", "Replaces"],
      ["Cites", "Legal basis"],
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
    // The English UI labels the same pinned Vietnamese source page.
    const formLink = [...container.querySelectorAll("a")].find(
      (link) => link.textContent === "Form No. 10 · Part A — Applicant’s dossier",
    );
    assert.match(formLink?.getAttribute("href") ?? "", /\.pdf#page=64$/u);
    assert.match(formLink?.closest("li")?.textContent ?? "", /Dữ liệu cá nhân cơ bản \(căn cứ Điều 3/u);
    assert.doesNotMatch(formLink?.closest("li")?.textContent ?? "", /(?:Biểu mẫu dài\. ){20}/u);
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
