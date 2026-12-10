import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import React, { act, createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { render, settle } from "./support/dom.ts";
import { matchesLegalChunkSearch } from "@lcsp/contracts/legal-source";
import { LegalDocumentReaderPage } from "../src/features/legal-library/components/organisms/legal-document-reader-page.tsx";
import { setAppLocale } from "../src/lib/locale.ts";

function installFetchHandler(
  handler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) {
  const original = globalThis.fetch;
  globalThis.fetch = handler as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

function setInputValue(input: HTMLInputElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const ASSESSMENT_ID = "11111111-1111-4111-8111-111111111111";
const VERSION_ID = "22222222-2222-4222-8222-222222222222";
const DOCUMENT_ROW_ID = "33333333-3333-4333-8333-333333333333";

const LIBRARY_PAYLOAD = {
  versionId: VERSION_ID,
  version: "legal-library.v5",
  activatedAt: "2026-01-01T00:00:00.000Z",
  documents: [
    {
      id: DOCUMENT_ROW_ID,
      documentId: "luat-so-91-2025-qh15",
      title: "LUẬT BẢO VỆ DỮ LIỆU CÁ NHÂN",
      sourceUrl: "https://example.gov.vn/luat-91",
      sourceEffectStatus: "EFFECTIVE",
      effectiveDate: "2026-01-01",
      chunkCount: 50,
      mediaType: "application/pdf",
      hasOriginal: true,
    },
  ],
};

const CHUNK_ART_1 = {
  id: "chunk-art-1-cl-1",
  locator: "art-1::cl-1",
  content: "1. Phạm vi điều chỉnh của Luật này.",
  contentSha256: `sha256:${"1".repeat(64)}`,
  hierarchy: {
    articleTitle: "Phạm vi điều chỉnh",
    clauseHeading: "1. Phạm vi điều chỉnh của Luật này.",
  },
  legalEffectStatus: "EFFECTIVE" as const,
  legalStatusSourceRef: null,
  pageStart: 1,
  pageEnd: 1,
};

const CHUNK_ART_27_POINT_B = {
  id: "chunk-art-27-cl-1-pt-b",
  locator: "art-27::cl-1::pt-b",
  content:
    "b) Không sử dụng thông tin tín dụng của chủ thể dữ liệu cá nhân khi chưa có sự đồng ý.",
  contentSha256: `sha256:${"2".repeat(64)}`,
  hierarchy: {
    articleTitle:
      "Bảo vệ dữ liệu cá nhân trong hoạt động tài chính, ngân hàng, hoạt động thông tin tín dụng",
    clauseHeading:
      "1. Tổ chức, cá nhân hoạt động trong lĩnh vực tài chính, ngân hàng có trách nhiệm sau đây:",
    clauseLeadIn:
      "Tổ chức, cá nhân hoạt động trong lĩnh vực tài chính, ngân hàng có trách nhiệm sau đây:",
  },
  legalEffectStatus: "EFFECTIVE" as const,
  legalStatusSourceRef: null,
  pageStart: 12,
  pageEnd: 12,
};

const CHUNK_ART_40_OUTSIDE_PAGE_1 = {
  id: "chunk-art-40-cl-2",
  locator: "art-40::cl-2",
  content: "2. Quy định về chuyển dữ liệu cá nhân ra nước ngoài.",
  contentSha256: `sha256:${"4".repeat(64)}`,
  hierarchy: {
    articleTitle: "Chuyển dữ liệu cá nhân xuyên biên giới",
    clauseHeading: "2. Quy định về chuyển dữ liệu cá nhân ra nước ngoài.",
  },
  legalEffectStatus: "EFFECTIVE" as const,
  legalStatusSourceRef: null,
  pageStart: 20,
  pageEnd: 20,
};

function renderReader(element: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    createElement(QueryClientProvider, { client }, element),
  );
}

describe("LegalDocumentReaderPage regressions (LCSP-449)", () => {
  beforeEach(() => {
    setAppLocale("vi");
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = () => {};
    }
  });
  afterEach(() => setAppLocale("en"));

  it("does not display 'Không thể tải nguồn' when opened from an assessment workspace for a leaf-only chunk", async () => {
    const restore = installFetchHandler(async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/legal-library") {
        return Response.json({ ok: true, data: LIBRARY_PAYLOAD });
      }
      if (
        url.pathname ===
        `/api/assessments/${ASSESSMENT_ID}/legal-sources/${DOCUMENT_ROW_ID}/chunks`
      ) {
        const requestedLocator = url.searchParams.get("locator");
        // Leaf-only ingestion has no standalone art-27 or art-27::cl-1 chunk rows.
        const isExactLeaf = requestedLocator === CHUNK_ART_27_POINT_B.locator;
        return Response.json({
          ok: true,
          data: {
            assessmentId: ASSESSMENT_ID,
            legalSourceVersionId: VERSION_ID,
            sourceName: LIBRARY_PAYLOAD.documents[0].title,
            version: LIBRARY_PAYLOAD.version,
            document: {
              id: DOCUMENT_ROW_ID,
              documentId: LIBRARY_PAYLOAD.documents[0].documentId,
              title: LIBRARY_PAYLOAD.documents[0].title,
              sourceUrl: LIBRARY_PAYLOAD.documents[0].sourceUrl,
              sourceEffectStatus: "EFFECTIVE",
              effectiveDate: "2026-01-01",
              chunkCount: 50,
              hasOriginal: true,
            },
            chunks: {
              items: isExactLeaf ? [CHUNK_ART_27_POINT_B] : [CHUNK_ART_1],
              total: 50,
              page: isExactLeaf ? 3 : 1,
              pageSize: 25,
            },
            matchedLocator: isExactLeaf ? CHUNK_ART_27_POINT_B.locator : null,
          },
        });
      }
      return new Response(null, { status: 404 });
    });

    try {
      const container = renderReader(
        createElement(LegalDocumentReaderPage, {
          documentRowId: DOCUMENT_ROW_ID,
          initialLocator: CHUNK_ART_27_POINT_B.locator,
          assessmentId: ASSESSMENT_ID,
        }),
      );
      await settle();

      const text = container.textContent ?? "";
      assert.match(text, /Điều 27/);
      assert.match(text, /Khoản 1/);
      assert.match(text, /Điểm b/);
      assert.match(text, /Bảo vệ dữ liệu cá nhân trong hoạt động tài chính/);
      assert.doesNotMatch(text, /Không thể tải nguồn/);
      assert.doesNotMatch(text, /Source unavailable/);
    } finally {
      restore();
    }
  });

  it("searches across all document pages in both active library mode and assessment mode", async () => {
    setAppLocale("en");
    const calls: URL[] = [];
    const restore = installFetchHandler(async (input) => {
      const url = new URL(String(input), "http://localhost");
      calls.push(url);
      if (url.pathname === "/api/legal-library") {
        return Response.json({ ok: true, data: LIBRARY_PAYLOAD });
      }
      if (
        url.pathname === `/api/legal-library/documents/${DOCUMENT_ROW_ID}/chunks`
      ) {
        const search = url.searchParams.get("search");
        const matched = search
          ? [CHUNK_ART_1, CHUNK_ART_27_POINT_B, CHUNK_ART_40_OUTSIDE_PAGE_1].filter(
              (c) => matchesLegalChunkSearch(c, search),
            )
          : null;
        return Response.json({
          ok: true,
          data: matched
            ? {
                items: matched,
                total: matched.length,
                page: 1,
                pageSize: 25,
              }
            : {
                items: [CHUNK_ART_1],
                total: 50,
                page: 1,
                pageSize: 25,
              },
        });
      }
      if (
        url.pathname ===
        `/api/assessments/${ASSESSMENT_ID}/legal-sources/${DOCUMENT_ROW_ID}/chunks`
      ) {
        const search = url.searchParams.get("search");
        const matched = search
          ? [CHUNK_ART_1, CHUNK_ART_27_POINT_B, CHUNK_ART_40_OUTSIDE_PAGE_1].filter(
              (c) => matchesLegalChunkSearch(c, search),
            )
          : null;
        return Response.json({
          ok: true,
          data: {
            assessmentId: ASSESSMENT_ID,
            legalSourceVersionId: VERSION_ID,
            sourceName: LIBRARY_PAYLOAD.documents[0].title,
            version: LIBRARY_PAYLOAD.version,
            document: {
              id: DOCUMENT_ROW_ID,
              documentId: LIBRARY_PAYLOAD.documents[0].documentId,
              title: LIBRARY_PAYLOAD.documents[0].title,
              sourceUrl: LIBRARY_PAYLOAD.documents[0].sourceUrl,
              sourceEffectStatus: "EFFECTIVE",
              effectiveDate: "2026-01-01",
              chunkCount: 50,
              hasOriginal: true,
            },
            chunks: matched
              ? {
                  items: matched,
                  total: matched.length,
                  page: 1,
                  pageSize: 25,
                }
              : {
                  items: [CHUNK_ART_27_POINT_B],
                  total: 50,
                  page: 3,
                  pageSize: 25,
                },
            matchedLocator: search ? null : CHUNK_ART_27_POINT_B.locator,
          },
        });
      }
      return new Response(null, { status: 404 });
    });

    try {
      // 1. Direct /laws/[lawId] mode
      const directContainer = renderReader(
        createElement(LegalDocumentReaderPage, {
          documentRowId: DOCUMENT_ROW_ID,
        }),
      );
      await settle();
      const directSearchInput = directContainer.querySelector<HTMLInputElement>(
        'input[aria-label="Filter provisions…"]',
      );
      assert.ok(directSearchInput);
      setInputValue(directSearchInput, "Điều 40");
      await settle();

      assert.ok(
        calls.some(
          (url) =>
            url.pathname ===
              `/api/legal-library/documents/${DOCUMENT_ROW_ID}/chunks` &&
            url.searchParams.get("search") === "Điều 40",
        ),
        "Expected backend search query in direct library mode",
      );
      assert.match(
        directContainer.textContent ?? "",
        /Chuyển dữ liệu cá nhân xuyên biên giới/,
      );

      // 2. Pinned assessment mode
      const pinnedContainer = renderReader(
        createElement(LegalDocumentReaderPage, {
          documentRowId: DOCUMENT_ROW_ID,
          initialLocator: CHUNK_ART_27_POINT_B.locator,
          assessmentId: ASSESSMENT_ID,
        }),
      );
      await settle();
      const pinnedSearchInput = pinnedContainer.querySelector<HTMLInputElement>(
        'input[aria-label="Filter provisions…"]',
      );
      assert.ok(pinnedSearchInput);
      setInputValue(pinnedSearchInput, "Điều 40");
      await settle();

      const pinnedSearchCall = calls.find(
        (url) =>
          url.pathname ===
            `/api/assessments/${ASSESSMENT_ID}/legal-sources/${DOCUMENT_ROW_ID}/chunks` &&
          url.searchParams.get("search") === "Điều 40",
      );
      assert.ok(
        pinnedSearchCall,
        "Expected backend search query in pinned assessment mode",
      );
      assert.equal(
        pinnedSearchCall.searchParams.get("locator"),
        null,
        "Search must not be overridden by initialLocator jump",
      );
      assert.match(
        pinnedContainer.textContent ?? "",
        /Chuyển dữ liệu cá nhân xuyên biên giới/,
      );
      assert.equal(
        pinnedContainer.querySelector('[data-locator-status="MISSING"]'),
        null,
        "Active search must not trigger missing-locator alert",
      );

      // Searching with zero matches keeps ProvisionSearch mounted so user can clear the query.
      setInputValue(pinnedSearchInput, "nonexistent-clause-xyz");
      await settle();
      assert.ok(
        pinnedContainer.querySelector('input[aria-label="Filter provisions…"]'),
        "ProvisionSearch input must remain mounted when search matches zero chunks",
      );
      assert.match(
        pinnedContainer.textContent ?? "",
        /No provisions match your search\./,
      );

      // Clearing search restores the initial locator view cleanly.
      setInputValue(pinnedSearchInput, "");
      await settle();
      assert.match(
        pinnedContainer.textContent ?? "",
        /Điều 27/,
      );
    } finally {
      restore();
    }
  });
});
