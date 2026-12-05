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
    expect(html).toContain("Assessment ID");
    expect(html).toContain("Entire repository");
    expect(html).not.toContain("KẾT QUẢ ĐÁNH GIÁ");
    expect(html).not.toContain("Áp dụng");
    expect(html).not.toContain("Chưa đáp ứng");
    expect(html).not.toContain("Ưu tiên cao");
  });
});
