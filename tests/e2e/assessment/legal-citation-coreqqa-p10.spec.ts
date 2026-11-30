import { expect, test } from "@playwright/test";

const ASSESSMENT_ID = "11111111-1111-4111-8111-111111111111";
const V1_DOC_ROW_ID = "22222222-2222-4222-8222-222222222222";
const V1_VERSION_ID = "33333333-3333-4333-8333-333333333333";
const REQ_1_ID = "66666666-6666-4666-8666-666666666661";
const REQ_2_ID = "66666666-6666-4666-8666-666666666662";

const CHUNKS = [
  {
    id: "55555555-5555-4555-8555-555555555551",
    locator: "art-1::cl-1",
    content: "Điều 1. Phạm vi điều chỉnh về bảo vệ dữ liệu cá nhân.",
    contentSha256: `sha256:${"b".repeat(64)}`,
    hierarchy: { article: "Điều 1", clause: "Khoản 1" },
    legalEffectStatus: "EFFECTIVE",
    legalStatusSourceRef:
      "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
    pageStart: 1,
    pageEnd: 1,
  },
  ...Array.from({ length: 24 }, (_, idx) => ({
    id: `55555555-5555-4555-8555-${String(555555555600 + idx).padStart(12, "0")}`,
    locator: `art-${idx + 2}::cl-1`,
    content: `Điều ${idx + 2}. Quy định chung về xử lý dữ liệu cá nhân (${idx + 2}).`,
    contentSha256: `sha256:${"d".repeat(64)}`,
    hierarchy: { article: `Điều ${idx + 2}`, clause: "Khoản 1" },
    legalEffectStatus: "EFFECTIVE",
    legalStatusSourceRef:
      "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
    pageStart: idx + 2,
    pageEnd: idx + 2,
  })),
  {
    id: "55555555-5555-4555-8555-555555555552",
    locator: "art-20::cl-2",
    content:
      "2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới phải lập hồ sơ đánh giá tác động, trừ trường hợp quy định tại khoản 6 Điều này.",
    contentSha256: `sha256:${"a".repeat(64)}`,
    hierarchy: { article: "Điều 20", clause: "Khoản 2" },
    legalEffectStatus: "EFFECTIVE",
    legalStatusSourceRef:
      "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
    pageStart: 25,
    pageEnd: 25,
  },
  {
    id: "55555555-5555-4555-8555-555555555553",
    locator: "art-20::cl-6",
    content:
      "6. Các trường hợp không phải thực hiện quy định về đánh giá tác động chuyển dữ liệu cá nhân xuyên biên giới bao gồm cơ quan nhà nước có thẩm quyền.",
    contentSha256: `sha256:${"c".repeat(64)}`,
    hierarchy: { article: "Điều 20", clause: "Khoản 6" },
    legalEffectStatus: "EFFECTIVE",
    legalStatusSourceRef:
      "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
    pageStart: 25,
    pageEnd: 25,
  },
];

test("P10 COREQQA E2E: Assessment HITL multiple citations + missing source + keyboard + answer/resume + historical /laws pagination + mobile", async ({
  page,
}) => {
  const baseURL = test.info().project.use.baseURL;
  if (!baseURL) throw new Error("Playwright baseURL is required");

  await page.setViewportSize({ width: 1280, height: 800 });

  await page.context().addCookies([
    {
      name: "lcsp_session",
      value: "billing-e2e-customer",
      url: baseURL,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);

  let answeredReq1 = false;
  let answerPayload: unknown = null;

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

  await page.route(`**/api/assessments/${ASSESSMENT_ID}**`, async (route) => {
    const url = new URL(route.request().url());
    const suffix = url.pathname.slice(
      `/api/assessments/${ASSESSMENT_ID}`.length,
    );

    if (suffix === `/legal-sources/${V1_DOC_ROW_ID}/original`) {
      return route.fulfill({
        status: 200,
        contentType: "application/pdf",
        body: Buffer.from("%PDF-1.4\n%Official 91-2025-QH15\n"),
      });
    }

    if (suffix === `/legal-sources/${V1_DOC_ROW_ID}/chunks`) {
      const locator = url.searchParams.get("locator");
      const reqPage = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? "25");

      let resolvedPage = reqPage;
      let matchedLocator: string | null = null;
      if (locator === "art-20::cl-2") {
        resolvedPage = pageSize >= 27 ? 1 : 2;
        matchedLocator = "art-20::cl-2";
      } else if (locator === "art-20::cl-6") {
        resolvedPage = pageSize >= 27 ? 1 : 2;
        matchedLocator = "art-20::cl-6";
      }

      const start = (resolvedPage - 1) * pageSize;
      const items = CHUNKS.slice(start, start + pageSize);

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
              chunkCount: CHUNKS.length,
              hasOriginal: true,
            },
            chunks: {
              items,
              total: CHUNKS.length,
              page: resolvedPage,
              pageSize,
            },
            matchedLocator,
          },
        }),
      });
    }

    if (
      suffix === `/human-requests/${REQ_1_ID}/answers` &&
      route.request().method() === "POST"
    ) {
      answerPayload = route.request().postDataJSON();
      answeredReq1 = true;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            requestId: REQ_1_ID,
            status: "ANSWERED",
            resumed: true,
          },
        }),
      });
    }

    let data: unknown;
    if (suffix === "" || suffix === "/") {
      data = {
        assessment_id: ASSESSMENT_ID,
        name: "VN Privacy 91/2025/QH15 Assessment",
        owner_id: "owner-1",
        lifecycle: { state: "ACTIVE", assessmentRevision: 3 },
        runtime: {
          threadId: "22222222-2222-4222-8222-222222222222",
          rootAgentVersion: "root-1",
          checkpointNamespace: "88888888-8888-4888-8888-888888888889",
          checkpointId: "ckpt-1",
          currentExecutionId: "33333333-3333-4333-8333-333333333333",
          executionState: answeredReq1 ? "RUNNING" : "INTERRUPTED",
          eventSequence: 12,
          startedAt: "2026-10-11T10:00:00.000Z",
          lastResumedAt: answeredReq1 ? "2026-10-11T10:02:00.000Z" : null,
          updatedAt: "2026-10-11T10:02:00.000Z",
        },
        case: {
          caseRevision: 1,
          auditRequestRevision: 0,
          auditMode: "CUSTOMER_SELECTED",
          ruleSetVersionId: "44444444-4444-4444-8444-444444444444",
          ruleSet: {
            ruleSetVersionId: "44444444-4444-4444-8444-444444444444",
            version: "2026.10.p1",
            legalSourceVersion: "v1-2025",
            legalRequirementCount: 2,
            assessmentRuleCount: 2,
          },
          repositorySnapshotId: "55555555-5555-4555-8555-555555555555",
          repositoryScanJobId: "job-1",
          repositoryCommit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          coverage: [],
          decisions: [],
          facts: [],
          artifacts: [],
        },
        created_at: "2026-10-11T10:00:00.000Z",
        updated_at: "2026-10-11T10:02:00.000Z",
        correlationId: "corr-p10-e2e",
      };
    } else if (suffix === "/events") {
      data = {
        assessmentId: ASSESSMENT_ID,
        events: [],
        hasMore: false,
        nextAfterSequence: null,
      };
    } else if (suffix === "/repository-setup") {
      data = {
        assessmentId: ASSESSMENT_ID,
        lifecycle: { state: "ACTIVE", assessmentRevision: 3 },
        connection: null,
        snapshot: null,
        scanJob: null,
      };
    } else if (suffix === "/human-requests") {
      data = {
        caseRevision: 1,
        requests: [
          {
            requestId: REQ_1_ID,
            requestRevision: 0,
            openedCaseRevision: 1,
            status: answeredReq1 ? "ANSWERED" : "OPEN",
            checkpointId: null,
            resolvedFactId: null,
            answers: [],
            dependencies: [
              {
                assessmentRuleId: "RULE-CROSS-BORDER",
                criterionIds: ["CRIT-TIA-1"],
              },
            ],
            factNeed: null,
            assessmentRuleId: "RULE-CROSS-BORDER",
            criterionIds: ["CRIT-TIA-1"],
            question:
              "Hệ thống có chuyển dữ liệu cá nhân xuyên biên giới hoặc thuộc trường hợp miễn trừ khoản 6 Điều 20 không?",
            unresolvedFact:
              "Chưa xác định luồng chuyển dữ liệu cá nhân xuyên biên giới.",
            decisionImpact: [
              "Xác định nghĩa vụ lập hồ sơ đánh giá tác động theo Khoản 2 Điều 20 Luật 91/2025/QH15.",
            ],
            resolutionAttempts: ["Đã kiểm tra cấu hình dịch vụ API."],
            controlType: "BOOLEAN",
            choices: [],
            legalCitations: [
              {
                documentId: "91-2025-QH15",
                documentRowId: V1_DOC_ROW_ID,
                documentTitle: "Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15",
                legalSourceVersionId: V1_VERSION_ID,
                locator: "art-20::cl-2",
                contentSha256: CHUNKS[25].contentSha256,
                rawContent: CHUNKS[25].content,
                sourceUrl:
                  "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
                provenanceVerified: true,
                citationRole: "RULE_CONTEXT",
                criterionIds: [],
                legalRequirementTitles: [
                  "Lập hồ sơ đánh giá tác động chuyển dữ liệu xuyên biên giới",
                ],
              },
              {
                documentId: "91-2025-QH15",
                documentRowId: V1_DOC_ROW_ID,
                documentTitle: "Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15",
                legalSourceVersionId: V1_VERSION_ID,
                locator: "art-20::cl-6",
                contentSha256: CHUNKS[26].contentSha256,
                rawContent: CHUNKS[26].content,
                sourceUrl:
                  "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
                provenanceVerified: true,
                citationRole: "RULE_CONTEXT",
                criterionIds: [],
                legalRequirementTitles: [
                  "Miễn trừ đánh giá tác động chuyển dữ liệu xuyên biên giới",
                ],
              },
            ],
          },
          {
            requestId: REQ_2_ID,
            requestRevision: 0,
            openedCaseRevision: 1,
            status: "OPEN",
            checkpointId: null,
            resolvedFactId: null,
            answers: [],
            dependencies: [
              {
                assessmentRuleId: "RULE-MISSING-SOURCE",
                criterionIds: [],
              },
            ],
            factNeed: null,
            assessmentRuleId: "RULE-MISSING-SOURCE",
            criterionIds: [],
            question: "Hệ thống có lưu trữ nhật ký truy cập dữ liệu không?",
            unresolvedFact: "Chưa có bằng chứng nhật ký truy cập.",
            decisionImpact: ["Cập nhật trạng thái đánh giá."],
            resolutionAttempts: ["Đã rà soát cấu hình logging."],
            controlType: "BOOLEAN",
            choices: [],
            legalCitations: [
              {
                documentId: "91-2025-QH15",
                documentRowId: null,
                documentTitle: "Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15",
                legalSourceVersionId: V1_VERSION_ID,
                locator: "art-99::cl-1",
                contentSha256: null,
                rawContent: null,
                sourceUrl: null,
                provenanceVerified: false,
                citationRole: "RULE_CONTEXT",
                criterionIds: [],
                legalRequirementTitles: ["Quy định chưa được xác minh"],
              },
            ],
          },
        ],
      };
    } else if (suffix === "/rules") {
      data = {
        assessmentId: ASSESSMENT_ID,
        auditMode: "CUSTOMER_SELECTED",
        auditRevision: 1,
        ruleSetVersionId: "44444444-4444-4444-8444-444444444444",
        ruleSetDigest: `sha256:${"d".repeat(64)}`,
        repositorySnapshotId: "55555555-5555-4555-8555-555555555555",
        repositoryCommit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        latestRequestId: null,
        latestRequestStatus: null,
        total: 0,
        offset: 0,
        nextOffset: null,
        groups: [],
        groupingState: "APPROVED",
        localizationState: "READY",
        excludedRuleCount: 0,
        rules: [],
      };
    } else {
      data = {};
    }

    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, data }),
    });
  });

  // 1. Open real Assessment workspace -> click Information requests tab -> verify multiple verified citations + missing-source state
  await page.goto(`/assessments/${ASSESSMENT_ID}`);
  await page.getByRole("tab", { name: /Information requests/i }).click();
  await expect(
    page
      .getByText(
        /Hệ thống có lưu trữ nhật ký truy cập dữ liệu không\?|chuyển dữ liệu cá nhân xuyên biên giới/i,
      )
      .first(),
  ).toBeVisible();
  await expect(page.getByText(/art-20::cl-2|Điều 20/i).first()).toBeVisible();
  await expect(page.getByText(/art-20::cl-6|Khoản 6/i).first()).toBeVisible();
  await expect(
    page.getByText(/Hệ thống có lưu trữ nhật ký truy cập dữ liệu không\?/i),
  ).toBeVisible();

  await page.screenshot({
    path: "test-results/p10-workspace-desktop.png",
    fullPage: true,
  });

  // 2. Keyboard-activate pinned citation link from Assessment HITL -> /laws/[lawId]?locator=art-20::cl-2&assessmentId=...
  const deepLink = page
    .locator(
      `a[href*="/laws/${V1_DOC_ROW_ID}"][href*="locator=art-20%3A%3Acl-2"], a[href*="/laws/${V1_DOC_ROW_ID}"][href*="locator=art-20::cl-2"]`,
    )
    .first();
  await expect(deepLink).toBeVisible();
  await deepLink.focus();
  await page.keyboard.press("Enter");

  // 3. Historical reader: highlight art-20::cl-2, coherent Previous -> page 1, Next -> page 2, pageSize -> 50
  const highlighted = page.locator('[data-highlighted-locator="true"]');
  await expect(highlighted).toBeVisible();
  await highlighted.scrollIntoViewIfNeeded();
  await expect(page.locator('[data-locator-status="MISSING"]')).toHaveCount(0);
  await page.screenshot({
    path: "test-results/p10-reader-desktop.png",
  });

  // Coherent Previous -> page 1 (art-1::cl-1) without false missing-locator warning
  await page
    .getByRole("button", { name: /Previous page|Trang trước/i })
    .click();
  await expect(
    page.getByText("Điều 1. Phạm vi điều chỉnh về bảo vệ dữ liệu cá nhân."),
  ).toBeVisible();
  await expect(page.locator('[data-locator-status="MISSING"]')).toHaveCount(0);

  // Coherent Next -> page 2 (art-20::cl-2 & art-20::cl-6) without false missing-locator warning
  await page.getByRole("button", { name: /Next page|Trang sau/i }).click();
  await expect(
    page.getByText(/phải lập hồ sơ đánh giá tác động/i),
  ).toBeVisible();
  await expect(page.getByText(/không phải thực hiện quy định/i)).toBeVisible();
  await expect(page.locator('[data-locator-status="MISSING"]')).toHaveCount(0);

  // Change pageSize -> 50 shows all chunks cleanly on page 1
  await page.locator("#library-page-size").selectOption("50");
  await expect(
    page.getByText("Điều 1. Phạm vi điều chỉnh về bảo vệ dữ liệu cá nhân."),
  ).toBeVisible();
  await expect(page.locator('[data-locator-status="MISSING"]')).toHaveCount(0);

  // Verify original PDF link points to assessment-scoped original route
  await expect(
    page.locator(
      `a[href*="/api/assessments/${ASSESSMENT_ID}/legal-sources/${V1_DOC_ROW_ID}/original"]`,
    ),
  ).toBeVisible();

  // 4. Truly missing locator renders explicit MISSING state, and Browse anyway clears it
  await page.goto(
    `/laws/${V1_DOC_ROW_ID}?locator=art-999::cl-1&assessmentId=${ASSESSMENT_ID}`,
  );
  const missingAlert = page.locator('[data-locator-status="MISSING"]');
  await expect(missingAlert).toBeVisible();
  await missingAlert.getByRole("button").click();
  await expect(page.locator('[data-locator-status="MISSING"]')).toHaveCount(0);
  await expect(
    page.getByText("Điều 1. Phạm vi điều chỉnh về bảo vệ dữ liệu cá nhân."),
  ).toBeVisible();

  // 5. Mobile viewport checks (390x844, zero horizontal overflow on BOTH HITL workspace and reader)
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/assessments/${ASSESSMENT_ID}`);
  await page.getByRole("tab", { name: /Information requests/i }).click();
  await expect(
    page.getByText(/chuyển dữ liệu cá nhân xuyên biên giới/i).first(),
  ).toBeVisible();
  await page.screenshot({
    path: "test-results/p10-workspace-mobile.png",
    fullPage: true,
  });
  const workspaceOverflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth,
  );
  expect(workspaceOverflow).toBe(false);

  await page.goto(
    `/laws/${V1_DOC_ROW_ID}?locator=art-20::cl-2&assessmentId=${ASSESSMENT_ID}`,
  );
  await expect(page.locator('[data-highlighted-locator="true"]')).toBeVisible();
  await page.screenshot({
    path: "test-results/p10-reader-mobile.png",
    fullPage: true,
  });
  const readerOverflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth,
  );
  expect(readerOverflow).toBe(false);

  // 6. Return to Desktop Assessment workspace, submit answer via keyboard + click, verify POST & resume
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/assessments/${ASSESSMENT_ID}`);
  await page.getByRole("tab", { name: /Information requests/i }).click();
  const yesRadio = page.getByRole("radio").first();
  await expect(yesRadio).toBeVisible();
  await yesRadio.focus();
  await page.keyboard.press("Space");
  const submitAnswerBtn = page
    .getByRole("button", { name: /Gửi câu trả lời|Submit answer/i })
    .first();
  await expect(submitAnswerBtn).toBeVisible();
  await submitAnswerBtn.click();
  await expect.poll(() => answeredReq1).toBe(true);
  expect(answerPayload).toBeTruthy();
});
