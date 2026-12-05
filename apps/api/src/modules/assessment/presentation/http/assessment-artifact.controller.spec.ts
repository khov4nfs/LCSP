import { authoredLocalizationFixture } from "../../../../../test/support/authored-localization.fixture.js";
import { describe, expect, it, jest } from "@jest/globals";
import { RESPONSE_LANGUAGES } from "@lcsp/contracts/shared/locale";
import {
  AssessmentArtifactController,
  buildPdfResponseHeaders,
} from "./assessment-artifact.controller.js";

describe("assessment PDF response headers", () => {
  it("distinguishes source JSON integrity from the generated PDF entity", () => {
    const headers = buildPdfResponseHeaders("artifact-1", "a".repeat(64), 1234);
    expect(headers["Content-Type"]).toBe("application/pdf");
    expect(headers["Content-Length"]).toBe("1234");
    expect(headers["Content-Disposition"]).toContain("artifact-1.pdf");
    expect(headers["Cache-Control"]).toBe("private, no-store");
    expect(headers["X-LCSP-Source-Artifact-SHA256"]).toBe("a".repeat(64));
    expect(headers).not.toHaveProperty("ETag");
  });

  it("rejects historical V1 bytes before invoking the PDF renderer", async () => {
    const queries = {
      execute: jest.fn(() => ({
        artifactId: "artifact-1",
        contentSha256: "a".repeat(64),
        content: Buffer.from(
          JSON.stringify({ schemaVersion: "ASSESSMENT_FINAL_REPORT_V1" }),
        ),
      })),
    };
    const renderer = { render: jest.fn() };
    const controller = new AssessmentArtifactController(
      queries as never,
      renderer as never,
      authoredLocalizationFixture().service,
    );
    const response = { setHeader: jest.fn() };
    const request = {
      rbacContext: { userId: "user-1", role: "CUSTOMER" },
      correlationId: "corr-1",
    };
    await expect(
      controller.downloadPdf(
        "11111111-1111-4111-8111-111111111111",
        "11111111-1111-4111-8111-111111111111",
        request as never,
        response as never,
      ),
    ).rejects.toThrow();
    expect(renderer.render).not.toHaveBeenCalled();
    expect(response.setHeader).not.toHaveBeenCalled();
  });

  it("forwards the resolved English request locale to the PDF renderer", async () => {
    const queries = {
      execute: jest.fn(() => ({
        artifactId: "11111111-1111-4111-8111-111111111111",
        contentSha256: "a".repeat(64),
        repositorySource: null,
        content: Buffer.from(
          JSON.stringify({
            schemaVersion: "ASSESSMENT_FINAL_REPORT_V2",
            artifactId: "11111111-1111-4111-8111-111111111111",
            assessmentId: "11111111-1111-4111-8111-111111111111",
            kind: "FINAL_REPORT",
            identity: {
              repositorySnapshotId: "22222222-2222-4222-8222-222222222222",
              repositoryCommit: "a".repeat(40),
            },
            pins: {
              legalSourceVersionId: "11111111-1111-4111-8111-111111111111",
              legalSourceVersion: "LAW-1",
              ruleSetVersionId: "11111111-1111-4111-8111-111111111111",
              ruleSetVersion: "RULES-1",
              ruleSetDigest: "b".repeat(64),
              repositorySnapshotId: "22222222-2222-4222-8222-222222222222",
              repositoryScanJobId: "scan-1",
              repositoryCommit: "a".repeat(40),
            },
            caseRevision: 1,
            decisionFingerprint: `sha256:${"a".repeat(64)}`,
            legalRequirements: [
              {
                legalRequirementId: "requirement-1",
                title: "Data duty",
                proposition: "Keep data safely.",
                applicabilityConditions: ["The duty applies."],
                qualifiers: [],
                exceptions: [],
                nonRepositoryDuty: false,
                coverageState: "COVERED_BY_ASSESSMENT_RULES",
                sourceRefs: [
                  {
                    legalSourceVersionId:
                      "11111111-1111-4111-8111-111111111111",
                    legalSourceVersion: "LAW-1",
                    documentId: "doc-1",
                    locator: "article-1",
                    contentSha256: `sha256:${"a".repeat(64)}`,
                  },
                ],
              },
            ],
            ruleDetails: [
              {
                assessmentRuleId: "rule-1",
                assessmentRuleVersion: "1",
                legalRequirementIds: ["requirement-1"],
                concept: "Data",
                legalIntent: "Protect data",
                applicabilityGuidance: "Apply when relevant.",
                criteria: [
                  { criterionId: "criterion-1", statement: "Criterion" },
                ],
                decisionId: "11111111-1111-4111-8111-111111111111",
                decisionRevision: 1,
                decision: {
                  assessmentRuleId: "rule-1",
                  assessmentRuleVersion: "1",
                  scopeId: "ASSESSMENT",
                  ruleSetVersionId: "11111111-1111-4111-8111-111111111111",
                  repositorySnapshotId: "22222222-2222-4222-8222-222222222222",
                  repositoryCommit: "a".repeat(40),
                  caseRevision: 1,
                  legalContextRefs: [{ legalContextId: "requirement-1" }],
                  applicability: "APPLICABLE",
                  rationale: "Accepted rationale",
                  references: [
                    {
                      type: "CONFIRMED_FACT",
                      factId: "33333333-3333-4333-8333-333333333333",
                      caseRevision: 1,
                    },
                  ],
                  criteria: [
                    {
                      criterionId: "criterion-1",
                      outcome: "MET",
                      rationale: "Accepted criterion rationale",
                      references: [
                        {
                          type: "CONFIRMED_FACT",
                          factId: "33333333-3333-4333-8333-333333333333",
                          caseRevision: 1,
                        },
                      ],
                    },
                  ],
                  compliance: "COMPLIANT",
                },
                decisionReferences: [
                  {
                    origin: "DECISION",
                    reference: {
                      type: "CONFIRMED_FACT",
                      factId: "33333333-3333-4333-8333-333333333333",
                      caseRevision: 1,
                    },
                  },
                ],
                criteriaDecisions: [
                  {
                    criterionId: "criterion-1",
                    statement: "Criterion",
                    outcome: "MET",
                    rationale: "Accepted criterion rationale",
                    references: [
                      {
                        origin: "CRITERION",
                        reference: {
                          type: "CONFIRMED_FACT",
                          factId: "33333333-3333-4333-8333-333333333333",
                          caseRevision: 1,
                        },
                      },
                    ],
                  },
                ],
                narrative: {
                  summary: "Accepted summary",
                  recommendations: ["Review controls."],
                },
                factIds: ["33333333-3333-4333-8333-333333333333"],
                evidenceIds: [],
                sourceRefs: [
                  {
                    legalSourceVersionId:
                      "11111111-1111-4111-8111-111111111111",
                    legalSourceVersion: "LAW-1",
                    documentId: "doc-1",
                    locator: "article-1",
                    contentSha256: `sha256:${"a".repeat(64)}`,
                  },
                ],
              },
            ],
            factIndex: [
              {
                factId: "33333333-3333-4333-8333-333333333333",
                caseRevision: 1,
                kind: "FACT",
                authority: "HUMAN_PROVIDED",
                statement: "Accepted fact",
                evidenceIds: [],
              },
            ],
            evidenceIndex: [],
            outcomeSummary: {
              totalRules: 1,
              applicableCompliant: 1,
              applicableNonCompliant: 0,
              notApplicable: 0,
            },
            boundedNarrative: {
              summary: "Summary",
              actionPlan: [],
              scopeLimitations: [],
            },
            publicationProvenance: {
              sourceManifestDigest: null,
              publishedAt: null,
            },
          }),
        ),
      })),
    };
    const renderer = {
      render: jest.fn<(report: unknown, options?: unknown) => Promise<Buffer>>(
        () => Promise.resolve(Buffer.from("%PDF-1.7")),
      ),
    };
    const localization = {
      localizedReportDocument: jest.fn<
        (
          assessmentId: string,
          artifactId: string,
          sha: string,
          canonical: unknown,
        ) => Promise<unknown>
      >((...args) => Promise.resolve(args[3])),
    };
    const controller = new AssessmentArtifactController(
      queries as never,
      renderer as never,
      localization as never,
    );
    const response = { setHeader: jest.fn() };
    const request = {
      headers: { "x-lcsp-locale": RESPONSE_LANGUAGES.en },
      rbacContext: { userId: "user-1", role: "CUSTOMER" },
      correlationId: "corr-1",
    };

    await controller.downloadPdf(
      "11111111-1111-4111-8111-111111111111",
      "11111111-1111-4111-8111-111111111111",
      request as never,
      response as never,
    );

    expect(renderer.render).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ locale: RESPONSE_LANGUAGES.en }),
    );
  });
});
