/**
 * A complete ASSESSMENT_FINAL_REPORT_V3 artifact with one NON_COMPLIANT rule, shared by report-view tests. It mirrors the
 * artifact the API stores; tests derive other outcomes from it (for example an INSUFFICIENT_EVIDENCE rule).
 * Identifiers are parameters so each test controls the technical values it must prove never reach the customer.
 */
export type ReportFixtureIds = {
  artifactId: string;
  assessmentId: string;
  snapshotId: string;
  legalSourceVersionId: string;
  ruleSetVersionId: string;
  factId: string;
  evidenceId: string;
  commitSha: string;
  sha256: string;
};

export function v3ReportFixture(ids: ReportFixtureIds) {
  const {
    artifactId,
    assessmentId,
    snapshotId,
    legalSourceVersionId,
    ruleSetVersionId,
    factId,
    evidenceId,
    commitSha,
    sha256,
  } = ids;
  return {
    schemaVersion: "ASSESSMENT_FINAL_REPORT_V3",
    artifactId,
    assessmentId,
    kind: "FINAL_REPORT",
    identity: {
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha,
      sourcePathPrefix: null,
    },
    pins: {
      legalSourceVersionId,
      legalSourceVersion: "law-test.v3",
      ruleSetVersionId,
      ruleSetVersion: "law-test.v3.demo-1",
      ruleSetDigest: "d".repeat(64),
      repositorySnapshotId: snapshotId,
      repositoryScanJobId: "scan-1",
      repositoryCommit: commitSha,
      sourcePathPrefix: null,
    },
    caseRevision: 1,
    decisionFingerprint: sha256,
    outcomeSummary: {
      totalRules: 1,
      applicableCompliant: 0,
      applicableNonCompliant: 1,
      notApplicable: 0,
    },
    sourceScope: {
      mode: "WHOLE_REPOSITORY",
      visibility: "KNOWN_FULL",
      sourcePathPrefix: null,
      excludedPaths: [],
      limitationReasons: [],
      searchCoverageEvidenceIds: [evidenceId],
    },
    legalRequirements: [
      {
        legalRequirementId: "REQ-CONSENT-01",
        title: "Thu thập sự đồng ý trước khi xử lý",
        proposition: "Phải có sự đồng ý rõ ràng trước khi thu thập.",
        applicabilityConditions: ["Xử lý dữ liệu cá nhân."],
        qualifiers: [],
        exceptions: [],
        nonRepositoryDuty: false,
        coverageState: "COVERED_BY_ASSESSMENT_RULES",
        sourceRefs: [
          {
            legalSourceVersionId,
            legalSourceVersion: "v1.0",
            documentId: "LAW-DATA-2025",
            documentTitle: "Luật Dữ liệu số 60/2024/QH15",
            locator: "art-11::cl-1",
            contentSha256: sha256,
          },
        ],
      },
      {
        legalRequirementId: "REQ-EX-01",
        title: "Miễn trừ xử lý khẩn cấp",
        proposition: "Miễn trừ trong trường hợp khẩn cấp.",
        applicabilityConditions: [],
        qualifiers: [],
        exceptions: [],
        nonRepositoryDuty: false,
        coverageState: "CONTEXT_ONLY",
        sourceRefs: [
          {
            legalSourceVersionId,
            legalSourceVersion: "v1.0",
            documentId: "LAW-DATA-2025",
            documentTitle: "Luật Dữ liệu số 60/2024/QH15",
            locator: "art-11::cl-2",
            contentSha256: sha256,
          },
        ],
      },
    ],
    ruleDetails: [
      {
        assessmentRuleId: "RULE-CONSENT-01",
        assessmentRuleVersion: "v1",
        legalRequirementIds: ["REQ-CONSENT-01"],
        relatedLegalContexts: [
          {
            relationId: "rel-1",
            kind: "EXCEPTION",
            fromLegalRequirementId: "REQ-CONSENT-01",
            toLegalRequirementId: "REQ-EX-01",
            sourceRefs: [
              {
                legalSourceVersionId,
                legalSourceVersion: "v1.0",
                documentId: "LAW-DATA-2025",
                documentTitle: "Luật Dữ liệu số 60/2024/QH15",
                locator: "art-11::cl-2",
                contentSha256: sha256,
              },
            ],
          },
        ],
        concept: "Consent",
        legalIntent: "Require opt-in.",
        applicabilityGuidance: "Áp dụng cho luồng thu thập dữ liệu.",
        criteria: [
          {
            criterionId: "crit-1",
            statement: "Ghi nhận sự đồng ý.",
            sourceRefs: [],
          },
        ],
        decisionId: "33333333-3333-4333-8333-333333333333",
        decisionRevision: 1,
        decision: {
          assessmentRuleId: "RULE-CONSENT-01",
          assessmentRuleVersion: "v1",
          scopeId: "ASSESSMENT",
          ruleSetVersionId,
          repositorySnapshotId: snapshotId,
          repositoryCommit: commitSha,
          caseRevision: 1,
          legalContextRefs: [{ legalContextId: "REQ-CONSENT-01" }],
          applicability: "APPLICABLE",
          rationale: "Không thấy kiểm tra đồng ý trước khi lưu.",
          references: [{ type: "CONFIRMED_FACT", factId, caseRevision: 1 }],
          criteria: [
            {
              criterionId: "crit-1",
              outcome: "NOT_MET",
              rationale: "Thiếu middleware kiểm tra.",
              references: [
                {
                  type: "EVIDENCE_ARTIFACT",
                  evidenceId,
                  evidenceType: "REPOSITORY_SOURCE",
                },
              ],
            },
          ],
          compliance: "NON_COMPLIANT",
        },
        dependencyValidation: {
          caseRevision: 1,
          dependencyGraphComplete: true,
          evidenceDependencies: [{ evidenceId }],
        },
        recommendations: ["Bổ sung bước xác nhận sự đồng ý."],
        narrative: {
          rationaleSummary: "Không thấy kiểm tra đồng ý trước khi lưu.",
          criteriaSummaries: [],
          recommendations: ["Bổ sung bước xác nhận sự đồng ý."],
        },
        evidenceIds: [evidenceId],
        factIds: [factId],
        applicabilityBasisReferences: [
          {
            reference: { type: "CONFIRMED_FACT", factId, caseRevision: 1 },
          },
        ],
        factEvidenceReferences: [
          {
            factId,
            reference: { type: "EVIDENCE_ARTIFACT", evidenceId },
          },
        ],
        criteriaDecisions: [
          {
            criterionId: "crit-1",
            statement: "Ghi nhận sự đồng ý.",
            outcome: "NOT_MET",
            rationale: "Thiếu middleware kiểm tra.",
            references: [
              {
                type: "EVIDENCE_ARTIFACT",
                evidenceId,
                evidenceType: "REPOSITORY_SOURCE",
              },
            ],
          },
        ],
        decisionReferences: [
          { type: "CONFIRMED_FACT", factId, caseRevision: 1 },
        ],
        sourceRefs: [
          {
            legalSourceVersionId,
            legalSourceVersion: "v1.0",
            documentId: "LAW-DATA-2025",
            documentTitle: "Luật Dữ liệu số 60/2024/QH15",
            locator: "art-11::cl-1",
            contentSha256: sha256,
          },
        ],
      },
    ],
    factIndex: [
      {
        factId,
        statement: "Hệ thống thu thập dữ liệu định danh.",
        authority: "EVIDENCE_CITED",
        evidenceIds: [evidenceId],
      },
    ],
    evidenceIndex: [
      {
        evidenceId,
        type: "REPOSITORY_SOURCE",
        contentSha256: sha256,
        repositoryCommit: commitSha,
        safeLocator: "src/consent.ts:1-20",
      },
    ],
    boundedActionPlan: {
      items: [
        {
          actionId: "ACT-1",
          assessmentRuleId: "RULE-CONSENT-01",
          priority: "HIGH",
          ruleDetailRef: "RULE-CONSENT-01",
          recommendationIndex: 0,
        },
      ],
    },
    boundedNarrative: {
      scopeLimitations: ["PARTIAL_COVERAGE_RECORDED"],
    },
  };
}
