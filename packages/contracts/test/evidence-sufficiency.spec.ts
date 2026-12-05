import {
  DECISION_DISPOSITIONS,
  DECISION_SOURCES,
  DECISION_VERIFICATION_STATUSES,
  EVIDENCE_SUFFICIENCY_CRITERIA,
  EVIDENCE_SUFFICIENCY_STATUSES,
  LIFECYCLE_DECISION_PHASES,
  decisionTraceRecordSchema,
  evidenceSufficiencyAssessmentSchema,
} from "../src/assessment-domain/evidence-sufficiency.ts";

describe("evidence-sufficiency contracts", () => {
  it("validates a sufficient auto-accept assessment across all 9 criteria", () => {
    const parsed = evidenceSufficiencyAssessmentSchema.parse({
      status: EVIDENCE_SUFFICIENCY_STATUSES.SUFFICIENT,
      disposition: DECISION_DISPOSITIONS.AUTO_ACCEPT,
      criteriaResults: Object.values(EVIDENCE_SUFFICIENCY_CRITERIA).map(
        (criterion) => ({
          criterion,
          passed: true,
        }),
      ),
      failedCriteria: [],
      missingMaterialInfo: [],
      counterevidenceChecked: true,
      rationale:
        "All 9 evidence sufficiency criteria satisfied by pinned repository source and accepted legal provenance.",
    });

    expect(parsed.status).toBe("SUFFICIENT");
    expect(parsed.disposition).toBe("AUTO_ACCEPT");
    expect(parsed.criteriaResults).toHaveLength(9);
  });

  it("validates a decision trace record with provenance and policy version", () => {
    const trace = decisionTraceRecordSchema.parse({
      phase: LIFECYCLE_DECISION_PHASES.AUDIT_RULE,
      decisionSource: DECISION_SOURCES.AGENT,
      disposition: DECISION_DISPOSITIONS.AUTO_ACCEPT,
      evidenceSufficiency: EVIDENCE_SUFFICIENCY_STATUSES.SUFFICIENT,
      evidenceRefs: ["ev-001"],
      legalReferences: ["req-art-14"],
      factDependencies: ["fact-001"],
      decisionRationale:
        "Repository implements explicit human override gate in inference pipeline.",
      verificationStatus: DECISION_VERIFICATION_STATUSES.VERIFIED,
      policyVersion: "LCSP_EVIDENCE_SUFFICIENCY_V1",
      snapshotRevision: "case-rev:3@sha256:abc123",
    });

    expect(trace.verificationStatus).toBe("VERIFIED");
    expect(trace.phase).toBe("AUDIT_RULE");
  });

  it("rejects extra unknown fields on strict schemas", () => {
    const res = decisionTraceRecordSchema.safeParse({
      phase: LIFECYCLE_DECISION_PHASES.AUDIT_RULE,
      decisionSource: DECISION_SOURCES.AGENT,
      disposition: DECISION_DISPOSITIONS.AUTO_ACCEPT,
      evidenceSufficiency: EVIDENCE_SUFFICIENCY_STATUSES.SUFFICIENT,
      evidenceRefs: [],
      legalReferences: [],
      factDependencies: [],
      decisionRationale: "Valid rationale",
      verificationStatus: DECISION_VERIFICATION_STATUSES.VERIFIED,
      policyVersion: "LCSP_EVIDENCE_SUFFICIENCY_V1",
      snapshotRevision: "case-rev:1",
      llmConfidenceScore: 0.99,
    });
    expect(res.success).toBe(false);
  });
});
