import { describe, expect, it } from "@jest/globals";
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
});
