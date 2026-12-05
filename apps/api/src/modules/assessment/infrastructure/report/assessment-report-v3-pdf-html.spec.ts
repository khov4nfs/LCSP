import { describe, expect, it } from "@jest/globals";
import { RESPONSE_LANGUAGES } from "@lcsp/contracts/shared/locale";
import { assessmentReportV3Html } from "./assessment-report-v3-pdf-html.js";

describe("Assessment report V3 HTML characterization", () => {
  it("escapes scope narrative and renders scope limitations with the existing list markup", () => {
    const model = {
      header: {
        sourceScope: {
          mode: "FULL",
          visibility: "KNOWN_FULL",
          limitationReasons: [],
        },
        sourcePathPrefix: null,
        ruleSetVersion: "rules",
        legalSourceVersion: "law",
      },
      summary: {
        priorityIssues: [],
        totalRules: 0,
        applicableCompliant: 0,
        applicableNonCompliant: 0,
        notApplicable: 0,
      },
      applicabilityFacts: [],
      obligationCatalog: [],
      obligationDetails: [],
      actionPlan: [],
      scopeTraceability: {
        assessmentId: "assessment-1",
        artifactId: "artifact-1",
        schemaVersion: "v3",
        caseRevision: 1,
        legalSourceVersion: "law",
        legalSourceVersionId: "law-1",
        ruleSetVersion: "rules",
        ruleSetVersionId: "rules-1",
        repositorySnapshotId: "snapshot-1",
        repositoryCommit: "commit-1",
        sourcePathPrefix: null,
        sourceScope: { mode: "FULL", visibility: "KNOWN_FULL" },
        scopeLimitations: ["<script>alert('x')</script>\nnext"],
      },
    };

    // Why: Shared HTML helpers must retain V3's escaped list content after extraction.
    // How: Render a minimal V3 projection containing untrusted markup and a newline.
    // Invariant: Neither script tags nor quote characters become active HTML.
    const html = assessmentReportV3Html(model as never);
    // A historical report must not imply low risk from zero recorded findings.
    expect(html).toContain("Rủi ro tuân thủ của các phát hiện: Chưa đánh giá");
    expect(html).toContain(
      "<ul><li>&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;<br>next</li></ul>",
    );
    expect(html).not.toContain("<script>alert('x')</script>");
  });

  it("renders English headings, badges, table headers, and metadata labels when locale is en", () => {
    const model = {
      header: {
        sourceScope: {
          mode: "PARTIAL_PREFIX",
          visibility: "LIMITED_SCOPE",
          limitationReasons: ["Subdirectory scope only"],
        },
        sourcePathPrefix: "apps/api",
        ruleSetVersion: "rules-v1",
        legalSourceVersion: "law-v1",
        repositories: [
          {
            repositoryKey: "core-api",
            repositoryFullName: "org/core-api",
            repositorySnapshotId: "snap-1",
            repositoryCommit: "a".repeat(40),
            sourcePathPrefix: null,
            sourceScope: {
              mode: "FULL",
              visibility: "KNOWN_FULL",
              limitationReasons: [],
            },
          },
        ],
      },
      summary: {
        priorityIssues: [
          {
            obligation: "Encrypt personal data",
            issue: "Missing encryption",
            action: "Add AES-256 encryption",
          },
        ],
        totalRules: 1,
        applicableCompliant: 0,
        applicableNonCompliant: 1,
        notApplicable: 0,
      },
      applicabilityFacts: [
        {
          assessmentRuleId: "rule-1",
          facts: [{ factId: "fact-1", statement: "Stores personal data." }],
          evidence: [],
        },
      ],
      obligationCatalog: [
        {
          assessmentRuleId: "rule-1",
          legalRequirements: [{ id: "req-1", title: "Encrypt personal data" }],
          relatedLegalContexts: [],
          applicability: "APPLICABLE",
          compliance: "NON_COMPLIANT",
        },
      ],
      obligationDetails: [
        {
          assessmentRuleId: "rule-1",
          applicability: "APPLICABLE",
          compliance: "NON_COMPLIANT",
          legalRequirements: [
            {
              id: "req-1",
              title: "Encrypt personal data",
              proposition: "Encrypt personal data at rest.",
            },
          ],
          legalReferences: [
            {
              documentId: "doc-1",
              documentTitle: "Law on Cybersecurity",
              locator: "art-1::cl-1",
              contentSha256: "sha256:" + "b".repeat(64),
            },
          ],
          rationale: "No encryption helper found.",
          recommendations: ["Enable encryption at rest."],
        },
      ],
      actionPlan: [
        {
          priority: "HIGH",
          obligation: "Encrypt personal data",
          action: "Add AES-256 encryption",
        },
      ],
      scopeTraceability: {
        assessmentId: "assessment-1",
        artifactId: "artifact-1",
        schemaVersion: "ASSESSMENT_FINAL_REPORT_V4",
        caseRevision: 1,
        legalSourceVersion: "law-v1",
        legalSourceVersionId: "law-1",
        ruleSetVersion: "rules-v1",
        ruleSetVersionId: "rules-1",
        repositorySetDigest: "digest-1",
        sourcePathPrefix: "apps/api",
        sourceScope: {
          mode: "PARTIAL_PREFIX",
          visibility: "LIMITED_SCOPE",
          limitationReasons: [],
        },
        scopeLimitations: [],
      },
    };

    const html = assessmentReportV3Html(model as never, {
      locale: RESPONSE_LANGUAGES.en,
    });
    expect(html).toContain('<html lang="en">');
    expect(html).toContain("01 — EVALUATION RESULTS");
    expect(html).toContain("02 — APPLICABILITY FACTS");
    expect(html).toContain("03 — EVALUATED OBLIGATIONS");
    expect(html).toContain("04 — OBLIGATION DETAILS");
    expect(html).toContain("05 — ACTION PLAN");
    expect(html).toContain("06 — SCOPE, LIMITATIONS &amp; TRACEABILITY");
    expect(html).toContain("Applicable");
    expect(html).toContain("Non-compliant");
    expect(html).toContain("High priority");
    expect(html).toContain("Legal source version");
    expect(html).toContain("Rule set version");
    expect(html).toContain("Entire repository");
    expect(html).toContain("Full visibility");
    expect(html).toContain("Article 1, Clause 1");
    expect(html).not.toContain("Assessment ID");
    expect(html).not.toContain("artifact-1");
    expect(html).not.toContain("rule-1");
    expect(html).not.toContain("req-1");
    expect(html).not.toContain("doc-1");
    expect(html).not.toContain("b".repeat(64));
    expect(html).not.toContain("KẾT QUẢ ĐÁNH GIÁ");
    expect(html).not.toContain("Áp dụng");
    expect(html).not.toContain("Chưa đáp ứng");
    expect(html).not.toContain("Ưu tiên cao");
  });

  it("renders pure Vietnamese business content without mixed English labels or internal technical identifiers", () => {
    const model = {
      header: {
        sourceScope: {
          mode: "SUBTREE",
          visibility: "KNOWN_LIMITED",
          limitationReasons: ["EXCLUDED_PATHS"],
        },
        sourcePathPrefix: "apps/api",
        ruleSetVersion: "rules-v1",
        legalSourceVersion: "law-v1",
        repositories: [
          {
            repositoryKey: "web",
            repositoryFullName: "acme/web-portal",
            repositorySnapshotId: "snap-web-1",
            repositoryCommit: "a".repeat(40),
            sourcePathPrefix: null,
            sourceScope: {
              mode: "WHOLE_REPOSITORY",
              visibility: "KNOWN_FULL",
              limitationReasons: [],
            },
          },
          {
            repositoryKey: "api",
            repositoryFullName: "acme/payment-api",
            repositorySnapshotId: "snap-api-2",
            repositoryCommit: "b".repeat(40),
            sourcePathPrefix: "services/consent",
            sourceScope: {
              mode: "SUBTREE",
              visibility: "KNOWN_LIMITED",
              limitationReasons: ["EXCLUDED_PATHS"],
            },
          },
        ],
      },
      summary: {
        priorityIssues: [
          {
            obligation: "Thu thập sự đồng ý trước khi xử lý",
            issue: "Thiếu kiểm tra đồng ý tại API",
            action: "Bổ sung xác thực sự đồng ý",
          },
        ],
        totalRules: 1,
        applicableCompliant: 0,
        applicableNonCompliant: 1,
        notApplicable: 0,
      },
      applicabilityFacts: [
        {
          assessmentRuleId: "RULE-CONSENT-01",
          facts: [
            {
              factId: "fact-uuid-1",
              statement: "Hệ thống thu thập dữ liệu định danh khách hàng.",
            },
          ],
          evidence: [
            {
              evidenceId: "evidence-uuid-1",
              type: "REPOSITORY_SOURCE",
              repositoryKey: "api",
              safeLocator: "services/consent/router.ts:10-25",
            },
          ],
        },
      ],
      obligationCatalog: [
        {
          assessmentRuleId: "RULE-CONSENT-01",
          legalRequirements: [
            {
              id: "REQ-CONSENT-01",
              title: "Thu thập sự đồng ý trước khi xử lý",
            },
          ],
          relatedLegalContexts: [
            {
              relationId: "rel-1",
              kind: "EXCEPTION",
              fromLegalRequirementId: "REQ-CONSENT-01",
              toLegalRequirementId: "REQ-EX-01",
              sourceRefs: [
                {
                  documentId: "LAW-DATA-2025",
                  documentTitle: "Luật Dữ liệu số 60/2024/QH15",
                  locator: "art-11::cl-2",
                  contentSha256: "sha256:" + "c".repeat(64),
                },
              ],
            },
          ],
          applicability: "APPLICABLE",
          compliance: "NON_COMPLIANT",
        },
      ],
      obligationDetails: [
        {
          assessmentRuleId: "RULE-CONSENT-01",
          applicability: "APPLICABLE",
          compliance: "NON_COMPLIANT",
          legalRequirements: [
            {
              id: "REQ-CONSENT-01",
              title: "Thu thập sự đồng ý trước khi xử lý",
              proposition: "Phải có sự đồng ý rõ ràng trước khi thu thập.",
            },
          ],
          legalReferences: [
            {
              documentId: "LAW-DATA-2025",
              documentTitle: "Luật Dữ liệu số 60/2024/QH15",
              locator: "art-11::cl-1",
              contentSha256: "sha256:" + "d".repeat(64),
            },
          ],
          rationale: "Không thấy kiểm tra đồng ý trước khi lưu.",
          recommendations: ["Bổ sung bước xác nhận sự đồng ý."],
        },
      ],
      actionPlan: [
        {
          priority: "HIGH",
          obligation: "Thu thập sự đồng ý trước khi xử lý",
          action: "Bổ sung xác thực sự đồng ý",
        },
      ],
      scopeTraceability: {
        assessmentId: "550e8400-e29b-41d4-a716-446655440002",
        artifactId: "660e8400-e29b-41d4-a716-446655440002",
        schemaVersion: "ASSESSMENT_FINAL_REPORT_V4",
        caseRevision: 1,
        legalSourceVersion: "v1.0",
        legalSourceVersionId: "880e8400-e29b-41d4-a716-446655440002",
        ruleSetVersion: "v1.0",
        ruleSetVersionId: "990e8400-e29b-41d4-a716-446655440002",
        repositorySetDigest: "sha256:" + "e".repeat(64),
        sourcePathPrefix: null,
        sourceScope: {
          mode: "WHOLE_REPOSITORY",
          visibility: "KNOWN_FULL",
          limitationReasons: [],
        },
        scopeLimitations: [],
      },
    };

    const html = assessmentReportV3Html(model as never, {
      locale: RESPONSE_LANGUAGES.vi,
    });

    // Business-readable Vietnamese content must be present
    expect(html).toContain("Toàn bộ kho mã");
    expect(html).toContain("Hiển thị đầy đủ");
    expect(html).toContain("Thư mục được chọn");
    expect(html).toContain("Phạm vi bị giới hạn");
    expect(html).toContain("Một số đường dẫn đã bị loại trừ khỏi phân tích");
    expect(html).toContain("Ngoại lệ");
    expect(html).toContain("Điều 11, khoản 1");
    expect(html).toContain("Điều 11, khoản 2");
    expect(html).toContain("acme/web-portal");
    expect(html).toContain("acme/payment-api");

    // Mixed English labels and raw technical identifiers/hashes must not appear
    for (const forbidden of [
      "Mode · Visibility",
      "sourcePathPrefix",
      "(null)",
      "Mã artifact",
      "Commit kho mã",
      "WHOLE_REPOSITORY",
      "KNOWN_FULL",
      "SUBTREE",
      "KNOWN_LIMITED",
      "EXCLUDED_PATHS",
      "EXCEPTION",
      "RULE-CONSENT-01",
      "REQ-CONSENT-01",
      "REQ-EX-01",
      "LAW-DATA-2025",
      "art-11::cl-1",
      "art-11::cl-2",
      "550e8400-e29b-41d4-a716-446655440002",
      "660e8400-e29b-41d4-a716-446655440002",
      "880e8400-e29b-41d4-a716-446655440002",
      "990e8400-e29b-41d4-a716-446655440002",
      "ASSESSMENT_FINAL_REPORT_V4",
      "snap-web-1",
      "snap-api-2",
      "a".repeat(40),
      "b".repeat(40),
      "c".repeat(64),
      "d".repeat(64),
      "e".repeat(64),
      "QT-01",
      "DK-01",
      "BC-01",
    ]) {
      expect(html).not.toContain(forbidden);
    }
  });
});
