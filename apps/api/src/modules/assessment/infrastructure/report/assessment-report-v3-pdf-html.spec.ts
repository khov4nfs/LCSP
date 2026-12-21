import { describe, expect, it } from "@jest/globals";
import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
} from "@lcsp/contracts/assessment";
import { ASSESSMENT_REPORT_SUMMARY_STATEMENTS } from "@lcsp/contracts/assessment-report";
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
        insufficientEvidence: 0,
        statement:
          ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NO_NON_COMPLIANT_FINDINGS,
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
        insufficientEvidence: 0,
        statement:
          ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NON_COMPLIANT_FINDINGS_PRESENT,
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
    expect(html).toContain("Table of Contents");
    expect(html).toContain("I. Executive Summary &amp; Conclusion");
    expect(html).toContain("II. Subject, Scope &amp; Methodology");
    expect(html).toContain("III. Legal Basis &amp; Applicability");
    expect(html).toContain("IV. Statutory AI Risk Classification");
    expect(html).toContain("V. Finding Risk Assessment Methodology");
    expect(html).toContain("VI. Obligations Catalog &amp; Legal Findings");
    expect(html).toContain("VII. Recommendations &amp; Remediation Plan");
    expect(html).toContain(
      "VIII. Overall Conclusion &amp; Assessment Limitations",
    );
    expect(html).toContain(
      "Appendix. Evidence Directory &amp; Traceability Matrix",
    );
    expect(html).toContain("1. Legal Issue &amp; Obligation");
    expect(html).toContain("8. Recommendations &amp; Limitations");
    expect(html).toContain("PL-01");
    expect(html).toContain("NV-01");
    expect(html).toContain("KN-01");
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
    expect(html).not.toContain("Tóm tắt điều hành");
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
        insufficientEvidence: 0,
        statement:
          ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NON_COMPLIANT_FINDINGS_PRESENT,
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

    // Business-readable Vietnamese content and template cross-reference codes must be present
    expect(html).toContain('<html lang="vi">');
    expect(html).toContain("Thông tin phát hành");
    expect(html).toContain("Mục lục");
    expect(html).toContain("I. Kết luận và tóm tắt điều hành");
    expect(html).toContain("II. Đối tượng, phạm vi và phương pháp");
    expect(html).toContain("III. Căn cứ pháp lý và khả năng áp dụng");
    expect(html).toContain("IV. Phân loại rủi ro pháp lý của hệ thống AI");
    expect(html).toContain("V. Phương pháp đánh giá rủi ro của nhận định");
    expect(html).toContain("VI. Danh mục và nhận định theo nghĩa vụ pháp lý");
    expect(html).toContain("VII. Kiến nghị và kế hoạch khắc phục");
    expect(html).toContain("VIII. Kết luận và giới hạn đánh giá");
    expect(html).toContain("Phụ lục. Danh mục chứng cứ và truy xuất");
    expect(html).toContain("PL-01");
    expect(html).toContain("NV-01");
    expect(html).toContain("BC-01");
    expect(html).toContain("KN-01");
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
      "Executive Summary",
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
    ]) {
      expect(html).not.toContain(forbidden);
    }
  });

  it("renders rich LCSP Dynamic Legal Report sections including statutory AI risk, 3x3 rubric matrix, obligation cards, and traceability matrix cleanly in EN and VI", () => {
    const richModel = {
      header: {
        sourceScope: {
          mode: "FULL",
          visibility: "KNOWN_FULL",
          limitationReasons: [],
        },
        sourcePathPrefix: null,
        ruleSetVersion: "VN_AI_RULES_2026_08",
        legalSourceVersion: "VN_AI_SOURCES_2026_08",
        publishedAt: "2026-12-05T10:00:00.000Z",
      },
      summary: {
        narrativeSummary:
          "The credit-scoring AI workflow lacks explicit transparency notices.",
        priorityIssues: [
          {
            obligation: "Disclose AI interaction to end users",
            issue: "No automated notification banner on chat endpoint",
            action: "Render disclosure notice on every AI session",
          },
        ],
        totalRules: 1,
        applicableCompliant: 0,
        applicableNonCompliant: 1,
        notApplicable: 0,
        insufficientEvidence: 0,
        statement:
          ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NON_COMPLIANT_FINDINGS_PRESENT,
      },
      applicabilityFacts: [
        {
          assessmentRuleId: "rule-ai-transparency",
          facts: [
            {
              factId: "fact-1",
              statement:
                "Customer chat endpoint serves automated LLM responses.",
            },
          ],
          evidence: [
            {
              evidenceId: "ev-1",
              type: "REPOSITORY_SOURCE",
              safeLocator: "apps/web/src/components/AiChat.tsx:12-40",
            },
          ],
        },
      ],
      obligationCatalog: [
        {
          assessmentRuleId: "rule-ai-transparency",
          legalRequirements: [
            {
              id: "req-1",
              title: "Disclose AI interaction to end users",
            },
          ],
          relatedLegalContexts: [],
          applicability: "APPLICABLE",
          compliance: "NON_COMPLIANT",
        },
      ],
      obligationDetails: [
        {
          assessmentRuleId: "rule-ai-transparency",
          applicability: "APPLICABLE",
          compliance: "NON_COMPLIANT",
          legalRequirements: [
            {
              id: "req-1",
              title: "Disclose AI interaction to end users",
              proposition:
                "Users must be notified clearly when interacting with an AI system.",
            },
          ],
          legalReferences: [
            {
              documentId: "vn-law-134-2025-qh15",
              documentTitle: "Luật Trí tuệ nhân tạo số 134/2025/QH15",
              locator: "art-11::cl-1",
              contentSha256: "sha256:" + "f".repeat(64),
            },
          ],
          rationale: "No notification component or response metadata exists.",
          recommendations: ["Render disclosure notice on every AI session"],
        },
      ],
      actionPlan: [
        {
          priority: "HIGH",
          obligation: "Disclose AI interaction to end users",
          action: "Render disclosure notice on every AI session",
        },
      ],
      scopeTraceability: {
        assessmentId: "550e8400-e29b-41d4-a716-446655440099",
        artifactId: "660e8400-e29b-41d4-a716-446655440099",
        schemaVersion: "ASSESSMENT_FINAL_REPORT_V3",
        caseRevision: 2,
        legalSourceVersion: "VN_AI_SOURCES_2026_08",
        legalSourceVersionId: "880e8400-e29b-41d4-a716-446655440099",
        ruleSetVersion: "VN_AI_RULES_2026_08",
        ruleSetVersionId: "990e8400-e29b-41d4-a716-446655440099",
        repositorySnapshotId: "770e8400-e29b-41d4-a716-446655440099",
        repositoryCommit: "f".repeat(40),
        sourcePathPrefix: null,
        sourceScope: {
          mode: "FULL",
          visibility: "KNOWN_FULL",
          limitationReasons: [],
        },
        scopeLimitations: [],
      },
      statutoryRiskClassification: {
        status: "CLASSIFIED",
        riskLevel: "HIGH",
        policyVersion: "VN_AI_RISK_2026_08_15",
        asOfDate: "2026-12-05",
        legalSourceVersionId: "880e8400-e29b-41d4-a716-446655440099",
        effectiveSourcesVerified: true,
        sources: [
          {
            role: "LAW",
            documentId: "vn-law-134-2025-qh15",
            originalSha256: "a".repeat(64),
            effectiveDate: "2026-08-15",
          },
        ],
        predicates: {
          isAiSystem: {
            finding: "ESTABLISHED",
            rationale:
              "Automated LLM customer response generation confirmed in repository.",
            evidenceIds: ["11111111-1111-4111-8111-111111111111"],
            legalRefs: [
              {
                documentId: "vn-law-134-2025-qh15",
                locator: "art-3::cl-1",
                contentSha256: "sha256:" + "a".repeat(64),
              },
            ],
          },
          mediumRiskCondition: {
            finding: "REFUTED",
            rationale:
              "System performs automated customer scoring outside benign utility scope.",
            evidenceIds: ["11111111-1111-4111-8111-111111111111"],
            legalRefs: [],
          },
          mediumRiskExclusion: {
            finding: "UNKNOWN",
            rationale:
              "Exemption thresholds require annual volume verification.",
            evidenceIds: [],
            legalRefs: [],
          },
          catalogueRows: [
            {
              rowId: "IV.2",
              predicate: {
                finding: "ESTABLISHED",
                rationale: "Used for consumer creditworthiness scoring.",
                evidenceIds: ["11111111-1111-4111-8111-111111111111"],
                legalRefs: [],
              },
            },
          ],
        },
      },
      riskAssessment: {
        rubricVersion: "LCSP_COMPLIANCE_RISK_V1",
        statutoryAiRisk: "HIGH",
        aggregateFindingRisk: {
          status: "ASSESSED",
          riskLevel: "CRITICAL",
          highestKnownRiskLevel: "CRITICAL",
          limitations: [],
        },
        findings: [
          {
            assessmentRuleId: "rule-ai-transparency",
            status: "ASSESSED",
            riskLevel: "CRITICAL",
            limitation: null,
            reviewedBasis: {
              impact: {
                level: "HIGH",
                rationale:
                  "Mandatory transparency duty before end-user rollout.",
                factIds: ["fact-1"],
                evidenceIds: ["ev-1"],
              },
              exposure: {
                level: "HIGH",
                rationale:
                  "Directly exposed on every public customer chat request.",
                factIds: ["fact-1"],
                evidenceIds: ["ev-1"],
              },
              legalBasis: [
                {
                  legalSourceVersionId: "880e8400-e29b-41d4-a716-446655440099",
                  legalSourceVersion: "VN_AI_SOURCES_2026_08",
                  documentId: "vn-law-134-2025-qh15",
                  locator: "art-11::cl-1",
                  contentSha256: "sha256:" + "f".repeat(64),
                },
              ],
            },
          },
        ],
      },
    };

    const enHtml = assessmentReportV3Html(richModel as never, {
      locale: RESPONSE_LANGUAGES.en,
      reportMeta: { systemName: "LCSP Credit Scoring Engine" },
    });
    expect(enHtml).toContain("LCSP Credit Scoring Engine");
    expect(enHtml).toContain('class="cover"');
    expect(enHtml).toContain("'Noto Serif'");
    expect(enHtml).toContain("I. Executive Summary &amp; Conclusion");
    expect(enHtml).toContain("IV. Statutory AI Risk Classification");
    expect(enHtml).toContain("V. Finding Risk Assessment Methodology");
    expect(enHtml).toContain("VI. Obligations Catalog &amp; Legal Findings");
    expect(enHtml).toContain("B. Traceability Matrix");
    expect(enHtml).toContain("Established");
    expect(enHtml).toContain("Critical");
    expect(enHtml).not.toContain("ESTABLISHED");
    expect(enHtml).not.toContain("CRITICAL");
    expect(enHtml).not.toContain("REFUTED");
    expect(enHtml).not.toContain("rule-ai-transparency");

    const viHtml = assessmentReportV3Html(richModel as never, {
      locale: RESPONSE_LANGUAGES.vi,
      reportMeta: { systemName: "Hệ thống Chấm điểm Tín dụng LCSP" },
    });
    expect(viHtml).toContain("Hệ thống Chấm điểm Tín dụng LCSP");
    expect(viHtml).toContain("IV. Phân loại rủi ro pháp lý của hệ thống AI");
    expect(viHtml).toContain("Đối chiếu điều kiện phân loại");
    expect(viHtml).toContain("Đã xác lập");
    expect(viHtml).toContain("Đã bác bỏ");
    expect(viHtml).toContain("Chưa xác định");
    expect(viHtml).toContain("Nghiêm trọng");
    expect(viHtml).not.toContain("ESTABLISHED");
    expect(viHtml).not.toContain("CRITICAL");
    expect(viHtml).not.toContain("REFUTED");
    expect(viHtml).not.toContain("Executive Summary");

    const pagedHtml = assessmentReportV3Html(richModel as never, {
      locale: RESPONSE_LANGUAGES.vi,
      tocPageNumbers: {
        summary: 3,
        scope: 4,
        legal: 5,
        "ai-risk": 6,
        rubric: 7,
        obligations: 8,
        actions: 13,
        conclusion: 14,
        appendix: 15,
      },
      fontFaceCss:
        "@font-face{font-family:'Noto Serif';src:url('data:font/ttf;base64,AAE=');}",
    });
    expect(pagedHtml).toContain('<span class="toc-sec">3</span>');
    expect(pagedHtml).toContain('<span class="toc-sec">15</span>');
    expect(pagedHtml).not.toContain('<span class="toc-sec">Phụ lục</span>');
    expect(pagedHtml).toContain("@font-face{font-family:'Noto Serif'");
  });

  describe("an obligation the auditor could not settle", () => {
    const gap = {
      kind: "NOT_FOUND",
      missingInformation: "How long uploaded records are retained",
      attempts: [
        "Searched the source tree for retention jobs",
        "Read the storage configuration",
      ],
    };
    const abstentionModel = {
      header: {
        sourceScope: {
          mode: "FULL",
          visibility: "KNOWN_FULL",
          limitationReasons: [],
        },
        sourcePathPrefix: null,
        ruleSetVersion: "rules-v1",
        legalSourceVersion: "law-v1",
      },
      summary: {
        priorityIssues: [],
        totalRules: 2,
        applicableCompliant: 1,
        applicableNonCompliant: 0,
        notApplicable: 0,
        insufficientEvidence: 1,
        statement:
          ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NO_NON_COMPLIANT_FINDINGS_WITH_UNDETERMINED_RULES,
      },
      applicabilityFacts: [],
      obligationCatalog: [],
      obligationDetails: [
        {
          assessmentRuleId: "rule-retention",
          applicability: "APPLICABLE",
          compliance: "INSUFFICIENT_EVIDENCE",
          legalRequirements: [
            { id: "req-1", title: "Retain records only as long as needed" },
          ],
          legalReferences: [],
          // Historical rationale can contain a copied evidence array in its trailing prose.
          rationale:
            'Retention could not be established from the repository.", "references": [{"id":"internal-evidence-id","type":"ASSESSMENT_EVIDENCE"}]',
          // The saved guidance contains machine provenance alongside the report's structured conditions.
          applicabilityGuidance:
            'LegalRequirement: internal-req\nProposition: Retain records\nApplicability mode: CONDITIONAL\nSource binding: ["internal-doc"]',
          conditions: ["The service retains uploaded records."],
          exceptions: ["Temporary records are excluded."],
          recommendations: ["Document the retention period."],
          criterionDecisions: [
            {
              criterionId: "crit-1",
              statement: "Records are deleted after the retention period.",
              outcome: "NOT_DETERMINED",
              rationale: "No retention job or setting was found.",
              gap,
            },
          ],
        },
      ],
      actionPlan: [],
      scopeTraceability: {
        assessmentId: "assessment-1",
        artifactId: "artifact-1",
        schemaVersion: "v3",
        caseRevision: 1,
        legalSourceVersion: "law-v1",
        legalSourceVersionId: "law-1",
        ruleSetVersion: "rules-v1",
        ruleSetVersionId: "rules-1",
        repositorySnapshotId: "snapshot-1",
        repositoryCommit: "commit-1",
        sourcePathPrefix: null,
        sourceScope: { mode: "FULL", visibility: "KNOWN_FULL" },
        scopeLimitations: [],
      },
    };

    it("reports no non-compliance risk when all assessed rules passed or were inapplicable", () => {
      // An interim report can have settled outcomes before the risk phase runs.
      const html = assessmentReportV3Html(
        {
          ...abstentionModel,
          summary: {
            ...abstentionModel.summary,
            insufficientEvidence: 0,
            notApplicable: 1,
            statement:
              ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NO_NON_COMPLIANT_FINDINGS,
          },
          obligationDetails: [],
        } as never,
        { locale: RESPONSE_LANGUAGES.en },
      );

      expect(html).toContain(
        "Finding compliance risk: No non-compliant applicable obligations were recorded within inspected scope.",
      );
    });

    it("labels settled obligations in the catalog when no risk score exists", () => {
      // The catalog has outcomes even when the risk phase has not populated scores.
      const html = assessmentReportV3Html(
        {
          ...abstentionModel,
          obligationCatalog: [
            {
              assessmentRuleId: "rule-compliant",
              applicability: RULE_DECISION_APPLICABILITIES.APPLICABLE,
              compliance: RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT,
              legalRequirements: [{ title: "Compliant catalog entry" }],
              relatedLegalContexts: [],
            },
            {
              assessmentRuleId: "rule-inapplicable",
              applicability: RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE,
              compliance: null,
              legalRequirements: [{ title: "Inapplicable catalog entry" }],
              relatedLegalContexts: [],
            },
          ],
          obligationDetails: [],
        } as never,
        { locale: RESPONSE_LANGUAGES.en },
      );

      expect(html).toMatch(
        /Compliant catalog entry<\/td>[^\n]*?No non-compliance found<\/span><\/td><\/tr>/,
      );
      expect(html).toMatch(
        /Inapplicable catalog entry<\/td>[^\n]*?Not applicable<\/span><\/td><\/tr>/,
      );
    });

    it("counts it on its own, headlines the report honestly, and shows what was missing and tried (EN)", () => {
      const html = assessmentReportV3Html(abstentionModel as never, {
        locale: RESPONSE_LANGUAGES.en,
      });

      expect(html).toContain("Insufficient evidence");
      expect(html).toContain(
        "Retention could not be established from the repository.",
      );
      expect(html).not.toContain("internal-evidence-id");
      expect(html).toContain("The service retains uploaded records.");
      expect(html).toContain("Temporary records are excluded.");
      expect(html).not.toMatch(
        /LegalRequirement:|Applicability mode:|Source binding:/,
      );
      expect(html).toMatch(/Insufficient evidence<\/[a-z]+><td class="num">1</);
      expect(html).toContain("some obligations could not be determined");
      // The clean "nothing found" headline must not appear while a rule is unsettled.
      expect(html).not.toContain(
        "No non-compliant applicable obligations were recorded within inspected scope.<",
      );
      expect(html).toContain("Not determined");
      expect(html).toContain("Missing information:");
      expect(html).toContain("How long uploaded records are retained");
      expect(html).toContain("Not found within the inspected scope");
      expect(html).toContain("Searched the source tree for retention jobs");
      expect(html).toContain("Read the storage configuration");
      expect(html).not.toContain("undefined");
    });

    it("renders the same facts in Vietnamese without leaking English labels", () => {
      const html = assessmentReportV3Html(abstentionModel as never, {
        locale: RESPONSE_LANGUAGES.vi,
      });

      expect(html).toContain("Chưa đủ chứng cứ");
      expect(html).toContain("Chưa xác định");
      expect(html).toContain("Thông tin còn thiếu:");
      expect(html).toContain("Không tìm thấy trong phạm vi đã khảo sát");
      expect(html).toContain("How long uploaded records are retained");
      expect(html).toContain("chưa đủ chứng cứ để kết luận");
      expect(html).not.toContain("Not determined");
      expect(html).not.toContain("undefined");
    });

    it("formats raw LegalRequirement DSL criterion statements into readable text without leaking technical IDs or JSON", () => {
      const rawDslModel = {
        ...abstentionModel,
        obligationDetails: [
          {
            ...abstentionModel.obligationDetails[0],
            criterionDecisions: [
              {
                criterionId: "crit-dsl",
                statement: [
                  "LegalRequirement: src680f4670b6d71ae6ff7d752905f957c65c0ce6261d7329be35dc2c04d9fc8602:ai-interaction-disclosure",
                  "Proposition: Nhà cung cấp phải bảo đảm hệ thống AI tương tác trực tiếp với con người được thiết kế và vận hành để người sử dụng nhận biết khi đang tương tác với hệ thống AI.",
                  "Applicability mode: CONDITIONAL",
                  'Applicability logic: {"version":1,"conditionLogic":"ALL","materialConditionIndices":[0,1]}',
                  "Operative proposition 1:",
                  "Actor: Nhà cung cấp hệ thống AI",
                  "Modality: DUTY",
                  "Action: Thiết kế và vận hành hệ thống AI tương tác trực tiếp với con người để người sử dụng nhận biết đang tương tác với hệ thống AI",
                  'Operative source: ["luat-tri-tue-nhan-tao-134-2025-qh15","art-11::cl1","sha256:633ad409a7078dd712a3eca157aadd1baeaca931b8396c3e631b7b97ee267516"]',
                  "Applicability condition 1: Chủ thể là nhà cung cấp hệ thống AI",
                  "Applicability condition 2: Hệ thống AI tương tác trực tiếp với con người",
                  "Exception 1: Pháp luật có quy định khác",
                  'Source binding: ["luat-tri-tue-nhan-tao-134-2025-qh15","art-11::cl1","sha256:633ad409a7078dd712a3eca157aadd1baeaca931b8396c3e631b7b97ee267516"]',
                ].join("\n"),
                outcome: "MET",
                rationale: "Đã kiểm tra giao diện thông báo.",
              },
            ],
          },
        ],
      };

      const html = assessmentReportV3Html(rawDslModel as never, {
        locale: RESPONSE_LANGUAGES.vi,
      });

      expect(html).toContain(
        "Nhà cung cấp phải bảo đảm hệ thống AI tương tác trực tiếp với con người được thiết kế và vận hành để người sử dụng nhận biết khi đang tương tác với hệ thống AI.",
      );
      expect(html).not.toMatch(
        /LegalRequirement:|Applicability mode:|Applicability logic:|Operative proposition|Operative source:|Source binding:|Modality:\s*DUTY|sha256:|src680f4670/,
      );
    });

    it("strips internal src-<sha256>:<slug>: identifiers from titles, rationales, and summaries", () => {
      const idToken =
        "src-7d7edfa2069d409aa2035aff0ba82f81e26b181f0c98ccd5a3b86dbc3eb81263:retain-system-logs:";
      const leakyModel = {
        ...abstentionModel,
        obligationDetails: [
          {
            ...abstentionModel.obligationDetails[0],
            legalRequirements: [
              {
                ...abstentionModel.obligationDetails[0].legalRequirements[0],
                title: `${idToken} Lưu nhật ký hệ thống`,
              },
            ],
            rationale: `${idToken} Chưa ghi nhận log theo quy định.`,
          },
        ],
      };

      const html = assessmentReportV3Html(leakyModel as never, {
        locale: RESPONSE_LANGUAGES.vi,
      });

      expect(html).not.toContain(
        "src-7d7edfa2069d409aa2035aff0ba82f81e26b181f0c98ccd5a3b86dbc3eb81263",
      );
      expect(html).not.toContain("retain-system-logs");
      expect(html).toContain("Lưu nhật ký hệ thống");
      expect(html).toContain("Chưa ghi nhận log theo quy định.");
    });

    it("formats Customer answer / Agent-authored question in Vietnamese and populates HUMAN_ANSWER evidence instead of em-dash", () => {
      const humanEvId = "ev-human-1";
      const humanModel = {
        ...abstentionModel,
        applicabilityFacts: [
          {
            assessmentRuleId: "rule-retention",
            facts: [
              {
                factId: "fact-human-1",
                statement:
                  "Customer answer: Hỗ trợ khách hàng hoặc dịch vụ thương mại cho doanh nghiệp (commercial_customer_support)\nAgent-authored question (context only): Hệ thống AI được dùng cho mục đích gì?",
                authority: "HUMAN_PROVIDED",
                evidenceIds: [humanEvId],
              },
            ],
            evidence: [
              {
                evidenceId: humanEvId,
                type: "HUMAN_ANSWER",
                repositoryKey: null,
                safeLocator: null,
                contentSha256: null,
                documentProvenance: null,
              },
            ],
          },
        ],
      };

      const html = assessmentReportV3Html(humanModel as never, {
        locale: RESPONSE_LANGUAGES.vi,
      });

      expect(html).toContain("Thông tin khách hàng cung cấp:");
      expect(html).toContain("Câu hỏi làm rõ:");
      expect(html).toContain(
        "Hỗ trợ khách hàng hoặc dịch vụ thương mại cho doanh nghiệp",
      );
      expect(html).toContain("Phản hồi từ người dùng");
      expect(html).not.toContain("Customer answer:");
      expect(html).not.toContain("Agent-authored question");
      expect(html).not.toContain("commercial_customer_support");
    });

    it("strips Customer answer, Agent-authored question, and snake_case option codes even when copied into rule rationales", () => {
      const leakyRationaleModel = {
        ...abstentionModel,
        obligationDetails: [
          {
            ...abstentionModel.obligationDetails[0],
            rationale:
              "Customer answer: Hỗ trợ khách hàng (commercial_customer_support). Agent-authored question (context only): Hệ thống dùng cho mục đích gì?",
          },
        ],
      };

      const html = assessmentReportV3Html(leakyRationaleModel as never, {
        locale: RESPONSE_LANGUAGES.vi,
      });

      expect(html).toContain("Hỗ trợ khách hàng.");
      expect(html).not.toContain("Customer answer:");
      expect(html).not.toContain("Agent-authored question");
      expect(html).not.toContain("commercial_customer_support");
    });
  });
});
