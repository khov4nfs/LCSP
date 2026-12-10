import { expect, test } from "@playwright/test";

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
      chunkCount: 30,
      mediaType: "application/pdf",
      hasOriginal: false,
    },
  ],
};

function makeChunk(index: number) {
  if (index === 27) {
    return {
      id: "00000000-0000-4000-8000-000000000027",
      locator: "art-27::cl-1::pt-b",
      content:
        "b) Không sử dụng thông tin tín dụng của chủ thể dữ liệu cá nhân để chấm điểm, xếp hạng tín dụng khi chưa có sự đồng ý của chủ thể dữ liệu cá nhân;",
      contentSha256: `sha256:${"b".repeat(64)}`,
      hierarchy: {
        articleTitle:
          "Bảo vệ dữ liệu cá nhân trong hoạt động tài chính, ngân hàng, hoạt động thông tin tín dụng",
        clauseHeading:
          "1. Tổ chức, cá nhân hoạt động trong lĩnh vực tài chính, ngân hàng, hoạt động thông tin tín dụng có trách nhiệm sau đây:",
        clauseLeadIn:
          "Tổ chức, cá nhân hoạt động trong lĩnh vực tài chính, ngân hàng, hoạt động thông tin tín dụng có trách nhiệm sau đây:",
      },
      legalEffectStatus: "EFFECTIVE",
      legalStatusSourceRef: null,
      pageStart: 12,
      pageEnd: 12,
    };
  }
  if (index === 29) {
    return {
      id: "00000000-0000-4000-8000-000000000040",
      locator: "art-40::cl-2",
      content:
        "2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới phải lập hồ sơ đánh giá tác động.",
      contentSha256: `sha256:${"4".repeat(64)}`,
      hierarchy: {
        articleTitle: "Chuyển dữ liệu cá nhân xuyên biên giới",
        clauseHeading:
          "2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới phải lập hồ sơ đánh giá tác động.",
      },
      legalEffectStatus: "EFFECTIVE",
      legalStatusSourceRef: null,
      pageStart: 20,
      pageEnd: 20,
    };
  }
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    locator: `art-${index}::cl-1`,
    content: `${index}. Nội dung điều khoản thứ ${index}.`,
    contentSha256: `sha256:${"a".repeat(64)}`,
    hierarchy: {
      articleTitle: `Quy định chung ${index}`,
      clauseHeading: `${index}. Nội dung điều khoản thứ ${index}.`,
    },
    legalEffectStatus: "EFFECTIVE",
    legalStatusSourceRef: null,
    pageStart: index,
    pageEnd: index,
  };
}

const ALL_CHUNKS = Array.from({ length: 30 }, (_, idx) => makeChunk(idx + 1));

function filterChunks(search: string | null) {
  if (!search) return ALL_CHUNKS;
  const term = search.trim().toLowerCase();
  return ALL_CHUNKS.filter((chunk) => {
    const address = chunk.locator
      .replace(/art-(\d+)/gi, "Điều $1")
      .replace(/cl-(\d+)/gi, "Khoản $1")
      .replace(/pt-([a-zđ0-9]+)/gi, "Điểm $1")
      .replace(/::/g, ", ")
      .toLowerCase();
    return (
      chunk.locator.toLowerCase().includes(term) ||
      address.includes(term) ||
      chunk.content.toLowerCase().includes(term) ||
      JSON.stringify(chunk.hierarchy).toLowerCase().includes(term)
    );
  });
}

test("LCSP-449 browser smoke: pinned assessment reader shows no 'Source unavailable' and searches provisions across pages", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.context().addCookies([
    {
      name: "lcsp_session",
      value: "billing-e2e-customer",
      url: "http://127.0.0.1:3100",
      httpOnly: true,
      sameSite: "Lax",
    },
    {
      name: "lcsp_locale",
      value: "vi",
      url: "http://127.0.0.1:3100",
      sameSite: "Lax",
    },
  ]);

  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        data: { userId: "owner-1", email: "owner@example.com", role: "CUSTOMER" },
      }),
    }),
  );

  await page.route("**/api/workspace", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        data: {
          recentAssessments: [
            { id: ASSESSMENT_ID, name: "AI Support Customer", status: "COMPLETED" },
          ],
        },
      }),
    }),
  );

  await page.route("**/api/legal-library", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, data: LIBRARY_PAYLOAD }),
    }),
  );

  await page.route(
    `**/api/legal-library/documents/${DOCUMENT_ROW_ID}/chunks*`,
    (route) => {
      const url = new URL(route.request().url());
      const reqPage = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? "25");
      const search = url.searchParams.get("search");
      const matched = filterChunks(search);
      const start = (reqPage - 1) * pageSize;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            items: matched.slice(start, start + pageSize),
            total: matched.length,
            page: reqPage,
            pageSize,
          },
        }),
      });
    },
  );

  await page.route(
    `**/api/assessments/${ASSESSMENT_ID}/legal-sources/${DOCUMENT_ROW_ID}/chunks*`,
    (route) => {
      const url = new URL(route.request().url());
      const reqPage = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? "25");
      const locator = url.searchParams.get("locator");
      const search = url.searchParams.get("search");

      const matched = filterChunks(search);
      let resolvedPage = reqPage;
      let matchedLocator: string | null = null;
      if (locator && !search) {
        const idx = matched.findIndex((c) => c.locator === locator);
        if (idx >= 0) {
          resolvedPage = Math.floor(idx / pageSize) + 1;
          matchedLocator = locator;
        }
      }
      const start = (resolvedPage - 1) * pageSize;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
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
              chunkCount: ALL_CHUNKS.length,
              hasOriginal: false,
            },
            chunks: {
              items: matched.slice(start, start + pageSize),
              total: matched.length,
              page: resolvedPage,
              pageSize,
            },
            matchedLocator,
          },
        }),
      });
    },
  );

  // 1. Open from assessment workspace deep-link to page 2 leaf-only chunk (Điều 27, Khoản 1, Điểm b)
  await page.goto(
    `/laws/${DOCUMENT_ROW_ID}?locator=art-27::cl-1::pt-b&assessmentId=${ASSESSMENT_ID}`,
  );
  const highlighted = page.locator(
    '[data-locator="art-27::cl-1::pt-b"][data-highlighted-locator="true"]',
  );
  await expect(highlighted).toBeVisible();
  await expect(highlighted).toContainText(/Điều 27\./);
  await expect(highlighted).toContainText(/Khoản 1\./);
  await expect(highlighted).toContainText(/Điểm b\./);
  await expect(page.locator("body")).not.toContainText(/Không thể tải nguồn|Source unavailable/);

  // 2. Search in assessment mode for an out-of-page provision (Điều 1 on page 1 while on page 2, or Điều 40)
  const searchInput = page.locator('input[placeholder*="Lọc điều khoản"], input[placeholder*="Filter provisions"]');
  await expect(searchInput).toBeVisible();
  await searchInput.fill("Điều 1");
  await expect(page.locator('[data-locator="art-1::cl-1"]').first()).toBeVisible();
  await expect(page.locator('[data-locator-status="MISSING"]')).toHaveCount(0);

  // 3. Direct /laws/[lawId] mode: search from page 1 for Điều 40 (which lives on page 2)
  await page.goto(`/laws/${DOCUMENT_ROW_ID}`);
  await expect(page.locator('[data-locator="art-1::cl-1"]').first()).toBeVisible();
  await searchInput.fill("Điều 40");
  await expect(page.locator('[data-locator="art-40::cl-2"]').first()).toBeVisible();
  await expect(page.getByText(/Chuyển dữ liệu cá nhân xuyên biên giới/)).toBeVisible();

  expect(pageErrors).toEqual([]);
});
