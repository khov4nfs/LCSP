import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ASSESSMENT_ID = "11111111-1111-4111-8111-111111111111";
const V1_DOC_ROW_ID = "22222222-2222-4222-8222-222222222222";
const V1_VERSION_ID = "33333333-3333-4333-8333-333333333333";
const REQ_1_ID = "66666666-6666-4666-8666-666666666661";
const REQ_2_ID = "66666666-6666-4666-8666-666666666662";

const sha256Ref = (value: string | Buffer) =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;

function loadOfficialCorpusFixture() {
  const corpusDir = resolve(
    process.cwd(),
    "deepagents/evals/corpora/vn-cong-bao-v1",
  );
  const manifest = JSON.parse(
    readFileSync(resolve(corpusDir, "manifest.json"), "utf8"),
  ) as {
    documents: Array<{
      number: string;
      sourcePage: string;
      downloadUrl: string;
      file: string;
      bytes: number;
      sha256: string;
    }>;
  };
  const entry = manifest.documents.find((d) => d.number === "91-2025-QH15");
  if (!entry) throw new Error("91-2025-QH15 missing from manifest.json");

  const pdfPath = resolve(corpusDir, entry.file);
  const pdfBytes = readFileSync(pdfPath);
  const actualPdfSha = createHash("sha256").update(pdfBytes).digest("hex");
  if (actualPdfSha !== entry.sha256 || pdfBytes.byteLength !== entry.bytes) {
    throw new Error(
      `Corpus PDF mismatch: expected ${entry.sha256} (${entry.bytes} bytes), got ${actualPdfSha} (${pdfBytes.byteLength} bytes)`,
    );
  }
  const pdfText = execFileSync("pdftotext", [pdfPath, "-"], {
    encoding: "utf8",
  });

  const slice = (startMarker: string, endMarker: string) => {
    const start = pdfText.indexOf(startMarker);
    if (start < 0) throw new Error(`Missing marker: ${startMarker}`);
    const end = pdfText.indexOf(endMarker, start);
    if (end < start) throw new Error(`Missing end marker: ${endMarker}`);
    return pdfText.slice(start, end + endMarker.length);
  };

  const art1Text = slice(
    "Điều 1. Phạm vi điều chỉnh",
    "cơ quan, tổ chức, cá nhân có liên quan.",
  );
  const art20Cl2Text = slice(
    "2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới thực hiện",
    "trừ trường hợp quy định tại khoản 6 Điều này.",
  );
  const art20Cl6Text = slice(
    "6. Các trường hợp không phải thực hiện quy định về đánh giá tác động chuyển",
    "d) Các trường hợp khác theo quy định của Chính phủ.",
  );
  const art21Cl1Text = slice(
    "Điều 21. Đánh giá tác động xử lý dữ liệu cá nhân",
    "trừ trường hợp quy định tại khoản 6 Điều này.",
  );

  const pageNumberAt = (offset: number) =>
    pdfText.slice(0, offset).split("\f").length;

  const structuredArticles: Array<{
    id: string;
    locator: string;
    content: string;
    contentSha256: string;
    hierarchy: Record<string, string>;
    legalEffectStatus: string;
    legalStatusSourceRef: string;
    pageStart: number;
    pageEnd: number;
  }> = [];

  for (let articleNum = 2; articleNum <= 19; articleNum += 1) {
    const startMarker = `\nĐiều ${articleNum}.`;
    const nextMarker = `\nĐiều ${articleNum + 1}.`;
    const start = pdfText.indexOf(startMarker);
    const next = pdfText.indexOf(nextMarker, start + 1);
    if (start < 0 || next < 0) {
      throw new Error(`Missing real structured article Điều ${articleNum}`);
    }
    const content = pdfText.slice(start + 1, next).trim();
    structuredArticles.push({
      id: `55555555-5555-4555-8555-${String(555555555600 + articleNum).padStart(12, "0")}`,
      locator: `art-${articleNum}`,
      content,
      contentSha256: sha256Ref(content),
      hierarchy: { article: `Điều ${articleNum}` },
      legalEffectStatus: "EFFECTIVE",
      legalStatusSourceRef: entry.sourcePage,
      pageStart: pageNumberAt(start),
      pageEnd: pageNumberAt(next),
    });
  }

  const extraClauses = [
    {
      locator: "art-20::cl-1",
      article: "Điều 20",
      clause: "Khoản 1",
      text: slice(
        "Điều 20. Chuyển dữ liệu cá nhân xuyên biên giới",
        "được thu thập tại Việt Nam.",
      ),
    },
    {
      locator: "art-20::cl-3",
      article: "Điều 20",
      clause: "Khoản 3",
      text: slice(
        "3. Đánh giá tác động chuyển dữ liệu cá nhân xuyên biên giới được thực hiện",
        "quy định tại Điều 22 của Luật này.",
      ),
    },
    {
      locator: "art-20::cl-4",
      article: "Điều 20",
      clause: "Khoản 4",
      text: slice(
        "4. Cơ quan chuyên trách bảo vệ dữ liệu cá nhân quyết định việc kiểm tra",
        "sự cố lộ, mất dữ liệu cá nhân.",
      ),
    },
    {
      locator: "art-20::cl-5",
      article: "Điều 20",
      clause: "Khoản 5",
      text: slice(
        "5. Cơ quan chuyên trách bảo vệ dữ liệu cá nhân quyết định yêu cầu ngừng",
        "an ninh quốc gia.",
      ),
    },
    {
      locator: "art-20::cl-7",
      article: "Điều 20",
      clause: "Khoản 7",
      text: slice(
        "7. Chính phủ quy định chi tiết các khoản 1, 5 và 6 Điều này;",
        "chuyển dữ liệu cá nhân xuyên biên giới.",
      ),
    },
    {
      locator: "art-21::cl-1",
      article: "Điều 21",
      clause: "Khoản 1",
      text: art21Cl1Text,
    },
  ];

  const chunks = [
    {
      id: "55555555-5555-4555-8555-555555555551",
      locator: "art-1::cl-1",
      content: art1Text,
      contentSha256: sha256Ref(art1Text),
      hierarchy: { article: "Điều 1", clause: "Khoản 1" },
      legalEffectStatus: "EFFECTIVE",
      legalStatusSourceRef: entry.sourcePage,
      pageStart: 1,
      pageEnd: 1,
    },
    ...structuredArticles,
    ...extraClauses.map((item, idx) => ({
      id: `55555555-5555-4555-8555-${String(555555555700 + idx).padStart(12, "0")}`,
      locator: item.locator,
      content: item.text,
      contentSha256: sha256Ref(item.text),
      hierarchy: { article: item.article, clause: item.clause },
      legalEffectStatus: "EFFECTIVE",
      legalStatusSourceRef: entry.sourcePage,
      pageStart: 25,
      pageEnd: 25,
    })),
    {
      id: "55555555-5555-4555-8555-555555555552",
      locator: "art-20::cl-2",
      content: art20Cl2Text,
      contentSha256: sha256Ref(art20Cl2Text),
      hierarchy: { article: "Điều 20", clause: "Khoản 2" },
      legalEffectStatus: "EFFECTIVE",
      legalStatusSourceRef: entry.sourcePage,
      pageStart: 25,
      pageEnd: 25,
    },
    {
      id: "55555555-5555-4555-8555-555555555553",
      locator: "art-20::cl-6",
      content: art20Cl6Text,
      contentSha256: sha256Ref(art20Cl6Text),
      hierarchy: { article: "Điều 20", clause: "Khoản 6" },
      legalEffectStatus: "EFFECTIVE",
      legalStatusSourceRef: entry.sourcePage,
      pageStart: 25,
      pageEnd: 25,
    },
  ];

  return {
    entry,
    pdfBytes,
    art1Text,
    art20Cl2Text,
    art20Cl6Text,
    art21Cl1Text,
    chunks,
  };
}

test("P10 COREQQA E2E: Assessment HITL multiple citations + missing source + Findings + keyboard + answer/unknown/resume + real corpus /laws reader + mobile", async ({
  page,
}) => {
  const baseURL = test.info().project.use.baseURL;
  if (!baseURL) throw new Error("Playwright baseURL is required");

  const {
    entry,
    pdfBytes,
    art1Text,
    art20Cl2Text,
    art20Cl6Text,
    art21Cl1Text,
    chunks,
  } = loadOfficialCorpusFixture();

  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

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

  // Reuse the same finding with a deliberately unverified first citation on reload.
  let primaryFindingVerified = true;
  let answeredReq1 = false;
  let answeredReq2 = false;
  let answerPayload1: Record<string, unknown> | null = null;
  let answerPayload2: Record<string, unknown> | null = null;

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

  const assessmentSummaryItem = {
    assessment_id: ASSESSMENT_ID,
    name: "VN Privacy 91/2025/QH15 Assessment",
    lifecycle: null,
    runtime: null,
    created_at: "2026-10-11T09:55:00.000Z",
    updated_at: "2026-10-11T10:02:00.000Z",
  };

  await page.route("**/api/assessments?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        data: {
          assessments: [assessmentSummaryItem],
          total: 1,
          page: 1,
          page_size: 20,
          correlationId: "corr-p10-e2e",
        },
      }),
    }),
  );

  await page.route("**/api/assessments", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        data: {
          assessments: [assessmentSummaryItem],
          total: 1,
          page: 1,
          page_size: 20,
          correlationId: "corr-p10-e2e",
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
        body: pdfBytes,
      });
    }

    if (suffix === `/legal-sources/${V1_DOC_ROW_ID}/chunks`) {
      const locator = url.searchParams.get("locator");
      const reqPage = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? "25");

      let resolvedPage = reqPage;
      let matchedLocator: string | null = null;
      if (locator === "art-20::cl-2" || locator === "art-20::cl-6") {
        resolvedPage = pageSize >= 27 ? 1 : 2;
        matchedLocator = locator;
      } else if (locator === "art-21::cl-1") {
        resolvedPage = 1;
        matchedLocator = locator;
      }

      const start = (resolvedPage - 1) * pageSize;
      const items = chunks.slice(start, start + pageSize);

      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            assessmentId: ASSESSMENT_ID,
            legalSourceVersionId: V1_VERSION_ID,
            sourceName: "Công báo điện tử CHXHCN Việt Nam",
            version: "v1-2025",
            document: {
              id: V1_DOC_ROW_ID,
              documentId: "91-2025-QH15",
              title: "Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15",
              sourceUrl: entry.downloadUrl,
              sourceEffectStatus: "EFFECTIVE",
              effectiveDate: "2026-01-01",
              chunkCount: chunks.length,
              hasOriginal: true,
            },
            chunks: {
              items,
              total: chunks.length,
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
      answerPayload1 = route.request().postDataJSON() as Record<
        string,
        unknown
      >;
      answeredReq1 = true;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            requestId: REQ_1_ID,
            requestRevision: 1,
            caseRevision: 2,
            status: "RESOLVED",
            factId: null,
            resumed: false,
            replayed: false,
          },
        }),
      });
    }

    if (
      suffix === `/human-requests/${REQ_2_ID}/answers` &&
      route.request().method() === "POST"
    ) {
      answerPayload2 = route.request().postDataJSON() as Record<
        string,
        unknown
      >;
      answeredReq2 = true;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            requestId: REQ_2_ID,
            requestRevision: 1,
            caseRevision: 2,
            status: "OPEN",
            factId: null,
            resumed: true,
            replayed: false,
          },
        }),
      });
    }

    if (suffix === "" || suffix === "/") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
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
              caseRevision: answeredReq1 ? 2 : 1,
              auditRequestRevision: 1,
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
              coverage: [
                {
                  assessmentRuleId: "RULE-IMPACT-DOCS",
                  assessmentRuleVersion: "1.0.0",
                  resolutionState: "RESOLVED",
                  currentDecisionId: "99999999-9999-4999-8999-999999999991",
                  decisionRevision: 1,
                  concept:
                    "Đánh giá tác động chuyển dữ liệu cá nhân xuyên biên giới",
                },
              ],
              decisions: [
                {
                  decisionId: "99999999-9999-4999-8999-999999999991",
                  assessmentId: ASSESSMENT_ID,
                  assessmentRuleId: "RULE-IMPACT-DOCS",
                  scopeId: "ASSESSMENT",
                  decisionRevision: 1,
                  state: "ACCEPTED",
                  decision: {
                    assessmentRuleId: "RULE-IMPACT-DOCS",
                    assessmentRuleVersion: "1.0.0",
                    scopeId: "ASSESSMENT",
                    ruleSetVersionId: "44444444-4444-4444-8444-444444444444",
                    repositorySnapshotId:
                      "55555555-5555-4555-8555-555555555555",
                    repositoryCommit:
                      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    caseRevision: 1,
                    legalContextRefs: [{ legalContextId: "LC-1" }],
                    applicability: "APPLICABLE",
                    rationale:
                      "Hệ thống chuyển dữ liệu cá nhân xuyên biên giới nhưng chưa hoàn tất hồ sơ đánh giá tác động theo Khoản 2 Điều 20.",
                    references: [
                      {
                        type: "ASSESSMENT_EVIDENCE",
                        evidenceId: "88888888-8888-4888-8888-888888888888",
                      },
                    ],
                    criteria: [
                      {
                        criterionId: "CRIT-TIA-1",
                        outcome: "NOT_MET",
                        rationale:
                          "Chưa lập hồ sơ đánh giá tác động chuyển dữ liệu xuyên biên giới.",
                        references: [
                          {
                            type: "ASSESSMENT_EVIDENCE",
                            evidenceId: "88888888-8888-4888-8888-888888888888",
                          },
                        ],
                      },
                    ],
                    compliance: "NON_COMPLIANT",
                  },
                  createdAt: "2026-10-11T10:00:40.000Z",
                },
              ],
              facts: [],
              artifacts: [],
            },
            created_at: "2026-10-11T10:00:00.000Z",
            updated_at: "2026-10-11T10:02:00.000Z",
            correlationId: "corr-p10-e2e",
          },
        }),
      });
    }

    if (suffix === "/events") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            assessmentId: ASSESSMENT_ID,
            events: [
              {
                eventId: "00000000-0000-4000-8000-000000000001",
                assessmentId: ASSESSMENT_ID,
                threadId: "22222222-2222-4222-8222-222222222222",
                sequence: 1,
                timestamp: "2026-10-11T10:00:14.000Z",
                actorType: "API",
                eventType: "DECISION_ACCEPTED",
                payload: {
                  decisionId: "99999999-9999-4999-8999-999999999991",
                  assessmentRuleId: "RULE-IMPACT-DOCS",
                  decisionRevision: 1,
                },
              },
            ],
            hasMore: false,
            nextAfterSequence: null,
          },
        }),
      });
    }

    if (suffix === "/repository-setup") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            assessmentId: ASSESSMENT_ID,
            lifecycle: { state: "ACTIVE", assessmentRevision: 3 },
            connection: null,
            snapshot: null,
            scanJob: null,
          },
        }),
      });
    }

    if (suffix === "/human-requests") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            caseRevision: answeredReq1 ? 2 : 1,
            requests: [
              {
                requestId: REQ_1_ID,
                requestRevision: 0,
                openedCaseRevision: 1,
                status: answeredReq1 ? "RESOLVED" : "OPEN",
                checkpointId: null,
                resolvedFactId: null,
                answers: answeredReq1
                  ? [
                      {
                        idempotencyKey: "ans-key-1",
                        requestDigest: "a".repeat(64),
                        actorId: "owner-1",
                        answeredAt: "2026-10-11T10:02:00.000Z",
                        caseRevision: 1,
                        requestRevision: 0,
                        doesNotKnow: false,
                        answer: "true",
                      },
                    ]
                  : [],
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
                  "Hệ thống có thực hiện chuyển dữ liệu cá nhân xuyên biên giới không?",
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
                    documentTitle:
                      "Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15",
                    legalSourceVersionId: V1_VERSION_ID,
                    locator: "art-20::cl-2",
                    // Pin the digest to this exact passage even when fixture pagination changes.
                    contentSha256: sha256Ref(art20Cl2Text),
                    rawContent: art20Cl2Text,
                    sourceUrl: entry.downloadUrl,
                    provenanceVerified: true,
                    citationRole: "PRIMARY_FACT_BASIS",
                    criterionIds: ["CRIT-TIA-1"],
                    legalRequirementTitles: [
                      "Lập hồ sơ đánh giá tác động chuyển dữ liệu xuyên biên giới",
                    ],
                  },
                  {
                    documentId: "91-2025-QH15",
                    documentRowId: V1_DOC_ROW_ID,
                    documentTitle:
                      "Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15",
                    legalSourceVersionId: V1_VERSION_ID,
                    locator: "art-20::cl-6",
                    contentSha256: sha256Ref(art20Cl6Text),
                    rawContent: art20Cl6Text,
                    sourceUrl: entry.downloadUrl,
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
                answers: answeredReq2
                  ? [
                      {
                        idempotencyKey: "ans-key-2",
                        requestDigest: "b".repeat(64),
                        actorId: "owner-1",
                        answeredAt: "2026-10-11T10:02:10.000Z",
                        caseRevision: 2,
                        requestRevision: 0,
                        doesNotKnow: true,
                        answer: null,
                      },
                    ]
                  : [],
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
                    documentTitle:
                      "Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15",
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
          },
        }),
      });
    }

    if (suffix === "/rules") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            assessmentId: ASSESSMENT_ID,
            auditMode: "CUSTOMER_SELECTED",
            auditRevision: 1,
            ruleSetVersionId: "44444444-4444-4444-8444-444444444444",
            ruleSetDigest: sha256Ref("vn-91-2025-ruleset"),
            repositorySnapshotId: "55555555-5555-4555-8555-555555555555",
            repositoryCommit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            latestRequestId: null,
            latestRequestStatus: null,
            total: 1,
            offset: 0,
            nextOffset: null,
            groups: [],
            groupingState: "APPROVED",
            localizationState: "READY",
            excludedRuleCount: 0,
            rules: [
              {
                assessmentRuleId: "RULE-IMPACT-DOCS",
                assessmentRuleVersion: "1.0.0",
                membership: null,
                concept:
                  "Đánh giá tác động chuyển dữ liệu cá nhân xuyên biên giới",
                summary:
                  "Kiểm tra nghĩa vụ theo Khoản 2 và trường hợp miễn trừ theo Khoản 6 Điều 20.",
                legalRequirements: [
                  {
                    legalRequirementId: "REQ-DPIA-1",
                    title:
                      "Hồ sơ đánh giá tác động chuyển dữ liệu và trường hợp miễn trừ",
                    sources: [
                      {
                        documentId: "91-2025-QH15",
                        locator: "art-20::cl-2",
                        documentRowId: V1_DOC_ROW_ID,
                        documentTitle:
                          "Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15",
                        legalSourceVersionId: V1_VERSION_ID,
                        sourceUrl: entry.downloadUrl,
                        effectiveStatus: "EFFECTIVE",
                        effectiveDate: "2026-01-01",
                        hasOriginal: true,
                        rawContent: art20Cl2Text,
                        contentSha256: sha256Ref(art20Cl2Text),
                        provenanceVerified: primaryFindingVerified,
                      },
                      {
                        documentId: "91-2025-QH15",
                        locator: "art-20::cl-6",
                        documentRowId: V1_DOC_ROW_ID,
                        documentTitle:
                          "Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15",
                        legalSourceVersionId: V1_VERSION_ID,
                        sourceUrl: entry.downloadUrl,
                        effectiveStatus: "EFFECTIVE",
                        effectiveDate: "2026-01-01",
                        hasOriginal: true,
                        rawContent: art20Cl6Text,
                        contentSha256: sha256Ref(art20Cl6Text),
                        provenanceVerified: true,
                      },
                    ],
                  },
                ],
                progress: "RESULT_READY",
                decisionId: "99999999-9999-4999-8999-999999999991",
              },
            ],
          },
        }),
      });
    }

    if (suffix === "/discovery-runs/latest") {
      return route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({
          ok: false,
          problem: {
            type: "problem/not-found",
            status: 404,
            code: "ASSESSMENT_DISCOVERY_RUN_NOT_FOUND",
            titleKey: "auth.errors.notFound.title",
            detailKey: "auth.errors.notFound.detail",
            requiredAction: "none",
            correlationId: "corr-p10-e2e",
          },
        }),
      });
    }

    if (suffix === "/runtime/control") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            assessmentId: ASSESSMENT_ID,
            executionState: answeredReq1 ? "RUNNING" : "INTERRUPTED",
            canPause: false,
            canResume: false,
            canCancel: false,
            activeStopIntent: null,
          },
        }),
      });
    }

    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, data: {} }),
    });
  });

  // 1. Open Assessment workspace -> Information requests tab -> scroll HITL question card into view
  await page.goto(`/assessments/${ASSESSMENT_ID}`);
  await page.getByRole("tab", { name: /Information requests/i }).click();

  const questionHeading = page.getByText(
    "Hệ thống có thực hiện chuyển dữ liệu cá nhân xuyên biên giới không?",
  );
  await expect(questionHeading).toBeVisible();
  await questionHeading.scrollIntoViewIfNeeded();

  // Verify BOTH verified pinned citations' verbatim text & PINNED badge + missing-source state
  // and assert NO internal rule IDs, raw locators, or SHA-256 digests are visible to customers.
  await expect(
    page.getByText(/phải lập hồ sơ đánh giá tác động/i).first(),
  ).toBeVisible();
  await expect(
    page
      .getByText(/không phải thực hiện quy định về đánh giá tác động/i)
      .first(),
  ).toBeVisible();
  await expect(
    page
      .getByText(/Pinned source|Nguồn đã ghim/i)
      .locator("visible=true")
      .first(),
  ).toBeVisible();
  await page.screenshot({
    path: "test-results/p10-workspace-desktop.png",
  });

  // The Information requests tab is a master-detail view. Select the other request to inspect its citation state.
  await page
    .getByRole("region", { name: "Information requests" })
    .getByRole("listitem")
    .nth(1)
    .getByRole("button")
    .click();
  await expect(
    page.getByText("Hệ thống có lưu trữ nhật ký truy cập dữ liệu không?"),
  ).toBeVisible();
  await expect(
    page
      .getByText(/Verification failed|Chưa xác minh/i)
      .locator("visible=true")
      .first(),
  ).toBeVisible();
  await expect(page.locator('[role="tabpanel"]')).not.toContainText(
    /RULE-CROSS-BORDER|RULE-IMPACT-DOCS|art-20::cl-2|art-20::cl-6|sha256:/,
  );

  // 2. Findings tab verification: select by data-rule-id, verify business title & human-readable provision,
  //    verify no internal IDs/hashes, and click citation from Findings into /laws reader.
  await page.getByRole("tab", { name: /Findings/i }).click();
  const findingBtn = page.locator('button[data-rule-id="RULE-IMPACT-DOCS"]');
  await expect(findingBtn).toBeVisible();
  await findingBtn.click();
  await expect(
    page
      .getByText("Đánh giá tác động chuyển dữ liệu cá nhân xuyên biên giới")
      .first(),
  ).toBeVisible();
  await expect(
    page.getByText(/(Article 20|Điều 20).*(Clause 2|Khoản 2)/i).first(),
  ).toBeVisible();
  await expect(page.locator('[role="tabpanel"]')).not.toContainText(
    /RULE-IMPACT-DOCS|art-20::cl-2|sha256:/,
  );
  await page.screenshot({
    path: "test-results/p10-findings-desktop.png",
  });

  const findingArticle = page.locator(
    'article[data-rule-id="RULE-IMPACT-DOCS"]',
  );
  // Findings expose the verified passage and source link directly in the selected detail.
  await expect(findingArticle.locator("blockquote")).toContainText(
    art20Cl2Text.slice(0, 40),
  );
  const findingsDeepLink = findingArticle.getByRole("link", {
    name: "Open legal source",
  });
  await expect(findingsDeepLink).toBeVisible();
  await expect(findingsDeepLink).toHaveAttribute(
    "href",
    new RegExp(`assessmentId=${ASSESSMENT_ID}`),
  );
  // The duty stays primary and the exact exception remains available on demand.
  const additionalSources = findingArticle.getByText(
    /Additional legal sources/i,
    { exact: true },
  );
  await additionalSources.click();
  const exception = findingArticle
    .locator('[data-slot="raw-legal-rule-viewer"]')
    .filter({
      hasText: /Khoản 6|Clause 6/i,
    });
  await expect(exception).toContainText(
    /không phải thực hiện quy định về đánh giá tác động/i,
  );
  const exceptionHref = `/laws/${V1_DOC_ROW_ID}?locator=art-20%3A%3Acl-6&assessmentId=${ASSESSMENT_ID}`;
  await expect(exception.locator(`a[href="${exceptionHref}"]`)).toBeVisible();
  await expect(findingArticle).not.toContainText(
    /RULE-IMPACT-DOCS|art-20::cl-2|art-20::cl-6|sha256:/,
  );
  // Keyboard activation also verifies the link independently of scrolling the expanded passage.
  await findingsDeepLink.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/laws/${V1_DOC_ROW_ID}\\?`));
  await expect(
    page.locator(
      '[data-locator="art-20::cl-2"][data-highlighted-locator="true"]',
    ),
  ).toBeVisible();

  // Reload with an unverified duty. The verified exception still links to its own historical locator.
  primaryFindingVerified = false;
  await page.goto(`/assessments/${ASSESSMENT_ID}`);
  await page.getByRole("tab", { name: /Findings/i }).click();
  await findingBtn.click();
  await expect(
    findingArticle.locator('[data-citation-status="UNVERIFIED"]'),
  ).toBeVisible();
  await expect(
    findingArticle.locator('a[href*="locator=art-20%3A%3Acl-2"]'),
  ).toHaveCount(0);
  await additionalSources.click();
  await exception.locator(`a[href="${exceptionHref}"]`).click();
  await expect(
    page.locator(
      '[data-locator="art-20::cl-6"][data-highlighted-locator="true"]',
    ),
  ).toBeVisible();
  primaryFindingVerified = true;

  // Return to Information requests and keyboard-activate pinned citation deep link (art-20::cl-2)
  await page.goto(`/assessments/${ASSESSMENT_ID}`);
  await page.getByRole("tab", { name: /Information requests/i }).click();
  const deepLink = page
    .locator(
      `a[href*="/laws/${V1_DOC_ROW_ID}"][href*="locator=art-20%3A%3Acl-2"], a[href*="/laws/${V1_DOC_ROW_ID}"][href*="locator=art-20::cl-2"]`,
    )
    .first();
  await expect(deepLink).toBeVisible();
  await deepLink.focus();
  await page.keyboard.press("Enter");

  // 3. Historical reader: highlight via data-locator, verify human-readable label, no raw locator/hash/Cong Bao header,
  //    coherent Previous -> page 1, Next -> page 2, pageSize -> 50, and actual PDF /original response.
  const originalResponsePromise = page.waitForResponse(
    (res) =>
      res
        .url()
        .includes(
          `/api/assessments/${ASSESSMENT_ID}/legal-sources/${V1_DOC_ROW_ID}/original`,
        ) && res.status() === 200,
  );
  const highlighted = page.locator(
    '[data-locator="art-20::cl-2"][data-highlighted-locator="true"]',
  );
  await expect(highlighted).toBeVisible();
  await highlighted.scrollIntoViewIfNeeded();
  await expect(highlighted).toContainText(
    /(Article 20|Điều 20).*(Clause 2|Khoản 2)/i,
  );
  await expect(highlighted).not.toContainText(
    /art-20::cl-2|sha256:|CÔNG BÁO\/Số/,
  );
  await expect(page.locator('[data-locator-status="MISSING"]')).toHaveCount(0);
  await page.screenshot({
    path: "test-results/p10-reader-desktop.png",
  });

  const originalResp = await originalResponsePromise;
  expect(originalResp.status()).toBe(200);
  expect(originalResp.headers()["content-type"]).toContain("application/pdf");
  const fetchedByteLength = await page.evaluate(async (url) => {
    const res = await fetch(url);
    return (await res.arrayBuffer()).byteLength;
  }, originalResp.url());
  expect(fetchedByteLength).toBe(pdfBytes.byteLength);

  await page
    .getByRole("button", { name: /Previous page|Trang trước/i })
    .click();
  await expect(page.getByText(art1Text.slice(0, 40))).toBeVisible();
  await expect(page.locator('[data-locator-status="MISSING"]')).toHaveCount(0);

  await page.getByRole("button", { name: /Next page|Trang sau/i }).click();
  await expect(page.getByText(art20Cl2Text.slice(0, 40))).toBeVisible();
  await expect(page.getByText(art20Cl6Text.slice(0, 40))).toBeVisible();
  await expect(page.locator('[data-locator-status="MISSING"]')).toHaveCount(0);

  await page.locator("#library-page-size").selectOption("50");
  await expect(page.getByText(art1Text.slice(0, 40))).toBeVisible();
  await expect(page.locator('[data-locator-status="MISSING"]')).toHaveCount(0);

  // Verify original PDF link
  const originalLink = page.locator(
    `a[href*="/api/assessments/${ASSESSMENT_ID}/legal-sources/${V1_DOC_ROW_ID}/original"]`,
  );
  await expect(originalLink).toBeVisible();

  // 4. Truly missing locator renders explicit MISSING state, and Browse anyway clears it
  await page.goto(
    `/laws/${V1_DOC_ROW_ID}?locator=art-999::cl-1&assessmentId=${ASSESSMENT_ID}`,
  );
  const missingAlert = page.locator('[data-locator-status="MISSING"]');
  await expect(missingAlert).toBeVisible();
  await missingAlert.getByRole("button").click();
  await expect(page.locator('[data-locator-status="MISSING"]')).toHaveCount(0);
  await expect(page.getByText(art1Text.slice(0, 40))).toBeVisible();

  // 5. Mobile viewport checks (390x844, zero horizontal overflow on BOTH visible HITL card and reader)
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/assessments/${ASSESSMENT_ID}`);
  await page.getByRole("tab", { name: /Information requests/i }).click();
  const mobileQuestion = page.getByText(
    "Hệ thống có thực hiện chuyển dữ liệu cá nhân xuyên biên giới không?",
  );
  await expect(mobileQuestion).toBeVisible();
  await mobileQuestion.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: "test-results/p10-workspace-mobile.png",
  });
  const workspaceOverflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth,
  );
  expect(workspaceOverflow).toBe(false);

  // Expanded citations must remain inside the same narrow Findings viewport.
  await page.getByRole("tab", { name: /Findings/i }).click();
  await findingBtn.click();
  await additionalSources.click();
  await expect(exception.locator(`a[href="${exceptionHref}"]`)).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    ),
  ).toBe(false);

  await page.goto(
    `/laws/${V1_DOC_ROW_ID}?locator=art-20::cl-2&assessmentId=${ASSESSMENT_ID}`,
  );
  const mobileHighlighted = page.locator('[data-highlighted-locator="true"]');
  await expect(mobileHighlighted).toBeVisible();
  await mobileHighlighted.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: "test-results/p10-reader-mobile.png",
  });
  const readerOverflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth,
  );
  expect(readerOverflow).toBe(false);

  // 6. Desktop: Submit concrete answer AND Unknown (doesNotKnow) path, verifying exact payloads & UI update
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
  expect(answerPayload1).toMatchObject({
    doesNotKnow: false,
    answer: "true",
  });
  // After the server resolves the first request, the master-detail view advances to the remaining open question.
  await expect(
    page.locator(
      `[data-human-request="${REQ_1_ID}"][data-request-state="OPEN"]`,
    ),
  ).toHaveCount(0);

  // Unknown (doesNotKnow) path on remaining OPEN request (REQ_2_ID)
  const req2Region = page.locator(`[aria-labelledby="question-${REQ_2_ID}"]`);
  const unknownBtn = req2Region
    .getByRole("button", { name: /Không rõ|Unknown|I don't know/i })
    .first();
  await expect(unknownBtn).toBeVisible();
  await unknownBtn.click();
  await expect.poll(() => answeredReq2).toBe(true);
  expect(answerPayload2).toMatchObject({ doesNotKnow: true });

  expect(pageErrors).toEqual([]);
});
