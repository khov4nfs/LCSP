import { expect, test } from "@playwright/test";

const ASSESSMENT_ID = "11111111-1111-4111-8111-111111111111";
const V1_DOC_ROW_ID = "22222222-2222-4222-8222-222222222222";
const V1_VERSION_ID = "33333333-3333-4333-8333-333333333333";

test("P10 P1-02/P1-03: historical /laws deep link jumps beyond page 1, paginates cleanly without false missing warning, and handles missing locator + mobile", async ({
  page,
}) => {
  const baseURL = test.info().project.use.baseURL;
  if (!baseURL) throw new Error("Playwright baseURL is required");

  await page.context().addCookies([
    {
      name: "lcsp_session",
      value: "billing-e2e-customer",
      url: baseURL,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);

  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        data: {
          userId: "owner-1",
          email: "owner@example.com",
          role: "CUSTOMER",
        },
      }),
    }),
  );

  await page.route(
    `**/api/assessments/${ASSESSMENT_ID}/legal-sources/${V1_DOC_ROW_ID}/chunks**`,
    (route) => {
      const url = new URL(route.request().url());
      const locator = url.searchParams.get("locator");
      const reqPage = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? "25");

      const isTargetPage =
        locator === "art-20::cl-2" || (!locator && reqPage === 2);
      const resolvedPage = locator === "art-20::cl-2" ? 2 : reqPage;
      const matchedLocator = locator === "art-20::cl-2" ? "art-20::cl-2" : null;

      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            assessmentId: ASSESSMENT_ID,
            legalSourceVersionId: V1_VERSION_ID,
            sourceName: "Vietnamese Privacy Corpus",
            version: "v1-2025",
            document: {
              id: V1_DOC_ROW_ID,
              documentId: "91-2025-QH15",
              title: "Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15",
              sourceUrl:
                "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
              sourceEffectStatus: "EFFECTIVE",
              effectiveDate: "2026-01-01",
              chunkCount: 2,
              hasOriginal: true,
            },
            chunks: {
              items: isTargetPage
                ? [
                    {
                      id: "44444444-4444-4444-8444-444444444444",
                      locator: "art-20::cl-2",
                      content:
                        "2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới phải lập hồ sơ đánh giá tác động.",
                      contentSha256: `sha256:${"a".repeat(64)}`,
                      hierarchy: { article: "Điều 20", clause: "Khoản 2" },
                      legalEffectStatus: "EFFECTIVE",
                      legalStatusSourceRef: null,
                      pageStart: 25,
                      pageEnd: 25,
                    },
                  ]
                : [
                    {
                      id: "55555555-5555-4555-8555-555555555555",
                      locator: "art-1::cl-1",
                      content: "Điều 1. Phạm vi điều chỉnh.",
                      contentSha256: `sha256:${"b".repeat(64)}`,
                      hierarchy: { article: "Điều 1", clause: "Khoản 1" },
                      legalEffectStatus: "EFFECTIVE",
                      legalStatusSourceRef: null,
                      pageStart: 1,
                      pageEnd: 1,
                    },
                  ],
              total: 2,
              page: resolvedPage,
              pageSize,
            },
            matchedLocator,
          },
        }),
      });
    },
  );

  // 1. Valid deep link jumps to page 2 and highlights art-20::cl-2
  await page.goto(
    `/laws/${V1_DOC_ROW_ID}?locator=art-20::cl-2&assessmentId=${ASSESSMENT_ID}`,
  );
  const highlighted = page.locator('[data-highlighted-locator="true"]');
  await expect(highlighted).toBeVisible();
  await expect(highlighted).toContainText("art-20::cl-2");
  await expect(page.locator('[data-locator-status="MISSING"]')).toHaveCount(0);

  // 2. Clicking Previous page must NOT trigger a false missing-locator warning
  await page.getByRole("button", { name: /Previous|Trang trước/i }).click();
  await expect(page.getByText("Điều 1. Phạm vi điều chỉnh.")).toBeVisible();
  await expect(page.locator('[data-locator-status="MISSING"]')).toHaveCount(0);

  // 3. Changing page size must NOT trigger a false missing-locator warning
  await page.locator("#library-page-size").selectOption("50");
  await expect(page.locator('[data-locator-status="MISSING"]')).toHaveCount(0);

  // 4. Truly missing locator renders explicit MISSING state, and Browse full document reveals chunks
  await page.goto(
    `/laws/${V1_DOC_ROW_ID}?locator=art-999::cl-1&assessmentId=${ASSESSMENT_ID}`,
  );
  const missingAlert = page.locator('[data-locator-status="MISSING"]');
  await expect(missingAlert).toBeVisible();
  await missingAlert.getByRole("button").click();
  await expect(page.locator('[data-locator-status="MISSING"]')).toHaveCount(0);
  await expect(page.getByText("Điều 1. Phạm vi điều chỉnh.")).toBeVisible();

  // 5. Mobile viewport check (390x844, zero horizontal overflow)
  await page.setViewportSize({ width: 390, height: 844 });
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
});
