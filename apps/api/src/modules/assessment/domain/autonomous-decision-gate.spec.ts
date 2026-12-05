import {
  DECISION_DISPOSITIONS,
  DECISION_VERIFICATION_STATUSES,
  EVIDENCE_SUFFICIENCY_STATUSES,
  LIFECYCLE_DECISION_PHASES,
} from "@lcsp/contracts/assessment-domain";
import { evaluateAutonomousProposalGate } from "./autonomous-decision-gate.js";

describe("evaluateAutonomousProposalGate", () => {
  it("auto-accepts a fully supported, verified proposal and emits a VERIFIED trace record", () => {
    const result = evaluateAutonomousProposalGate({
      phase: LIFECYCLE_DECISION_PHASES.AUDIT_RULE,
      conclusion: "APPLICABLE:COMPLIANT",
      evidenceRefs: ["ev-1"],
      legalReferences: ["req-1:ver-1"],
      factDependencies: ["fact-1"],
      rationale: "Verified human oversight gate in inference handler.",
      provenanceVerified: true,
      authorityValid: true,
      isComplete: true,
      isFresh: true,
      counterevidenceChecked: true,
      snapshotRevision: "case-rev:2@abc123",
    });

    expect(result.accepted).toBe(true);
    expect(result.disposition).toBe(DECISION_DISPOSITIONS.AUTO_ACCEPT);
    expect(result.sufficiency.status).toBe(
      EVIDENCE_SUFFICIENCY_STATUSES.SUFFICIENT,
    );
    expect(result.traceRecord.verificationStatus).toBe(
      DECISION_VERIFICATION_STATUSES.VERIFIED,
    );
  });

  it("rejects proposals with semantic failures and routes to INVESTIGATE_FURTHER", () => {
    const result = evaluateAutonomousProposalGate(
      {
        phase: LIFECYCLE_DECISION_PHASES.AUDIT_RULE,
        conclusion: "APPLICABLE:COMPLIANT",
        evidenceRefs: ["ev-search-only"],
        legalReferences: ["req-1:ver-1"],
        factDependencies: [],
        rationale: "Claimed compliant from search coverage only.",
        provenanceVerified: true,
        authorityValid: false,
        isComplete: true,
        isFresh: true,
        counterevidenceChecked: true,
        canInvestigateFurther: true,
        snapshotRevision: "case-rev:2@abc123",
      },
      {
        semanticFailures: ["COMPLIANT_CANNOT_RELY_ONLY_ON_SEARCH_COVERAGE"],
      },
    );

    expect(result.accepted).toBe(false);
    expect(result.disposition).toBe(DECISION_DISPOSITIONS.INVESTIGATE_FURTHER);
    expect(result.traceRecord.verificationStatus).toBe(
      DECISION_VERIFICATION_STATUSES.REJECTED,
    );
  });

  it("rejects proposals without counterevidence check", () => {
    const result = evaluateAutonomousProposalGate({
      phase: LIFECYCLE_DECISION_PHASES.FINDING_VERIFICATION,
      conclusion: "APPLICABLE:NON_COMPLIANT",
      evidenceRefs: ["ev-1"],
      legalReferences: ["req-1:ver-1"],
      factDependencies: [],
      rationale: "Found missing check in one file.",
      provenanceVerified: true,
      authorityValid: true,
      isComplete: true,
      isFresh: true,
      counterevidenceChecked: false,
      canInvestigateFurther: true,
      snapshotRevision: "case-rev:2@abc123",
    });

    expect(result.accepted).toBe(false);
    expect(result.disposition).toBe(DECISION_DISPOSITIONS.INVESTIGATE_FURTHER);
    expect(result.sufficiency.failedCriteria).toContain("COUNTEREVIDENCE");
  });
});
