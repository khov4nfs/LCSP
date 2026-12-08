import {
  DECISION_DISPOSITIONS,
  EVIDENCE_SUFFICIENCY_CRITERIA,
  EVIDENCE_SUFFICIENCY_STATUSES,
} from "@lcsp/contracts/assessment-domain";
import { evaluateEvidenceSufficiency } from "./evidence-sufficiency-policy.js";

describe("evaluateEvidenceSufficiency", () => {
  it("returns SUFFICIENT + AUTO_ACCEPT when all 9 criteria pass", () => {
    const result = evaluateEvidenceSufficiency({
      hasRelevantEvidence: true,
      provenanceVerified: true,
      authorityValid: true,
      isComplete: true,
      hasMaterialConflict: false,
      isTraceable: true,
      isFresh: true,
      counterevidenceChecked: true,
      missingMaterialInfo: [],
      canInvestigateFurther: false,
    });

    expect(result.status).toBe(EVIDENCE_SUFFICIENCY_STATUSES.SUFFICIENT);
    expect(result.disposition).toBe(DECISION_DISPOSITIONS.AUTO_ACCEPT);
    expect(result.failedCriteria).toEqual([]);
    expect(result.criteriaResults).toHaveLength(9);
  });

  it("routes CONFLICTING evidence to INVESTIGATE_FURTHER when autonomous investigation remains", () => {
    const result = evaluateEvidenceSufficiency({
      hasRelevantEvidence: true,
      provenanceVerified: true,
      authorityValid: true,
      isComplete: true,
      hasMaterialConflict: true,
      isTraceable: true,
      isFresh: true,
      counterevidenceChecked: true,
      missingMaterialInfo: [],
      canInvestigateFurther: true,
    });

    expect(result.status).toBe(EVIDENCE_SUFFICIENCY_STATUSES.CONFLICTING);
    expect(result.disposition).toBe(DECISION_DISPOSITIONS.INVESTIGATE_FURTHER);
    expect(result.failedCriteria).toContain(
      EVIDENCE_SUFFICIENCY_CRITERIA.CONSISTENCY,
    );
  });

  it("routes INSUFFICIENT + missing material info to REQUEST_HUMAN_INPUT when autonomous investigation is exhausted", () => {
    const result = evaluateEvidenceSufficiency({
      hasRelevantEvidence: true,
      provenanceVerified: true,
      authorityValid: true,
      isComplete: false,
      hasMaterialConflict: false,
      isTraceable: true,
      isFresh: true,
      counterevidenceChecked: true,
      missingMaterialInfo: ["production_deployment_scope"],
      canInvestigateFurther: false,
    });

    expect(result.status).toBe(EVIDENCE_SUFFICIENCY_STATUSES.INSUFFICIENT);
    expect(result.disposition).toBe(DECISION_DISPOSITIONS.REQUEST_HUMAN_INPUT);
    expect(result.failedCriteria).toEqual([
      EVIDENCE_SUFFICIENCY_CRITERIA.COMPLETENESS,
      EVIDENCE_SUFFICIENCY_CRITERIA.MATERIALITY,
    ]);
  });

  it("routes permanently unverifiable gaps to DEFER_AS_UNKNOWN", () => {
    const result = evaluateEvidenceSufficiency({
      hasRelevantEvidence: false,
      provenanceVerified: true,
      authorityValid: true,
      isComplete: false,
      hasMaterialConflict: false,
      isTraceable: true,
      isFresh: true,
      counterevidenceChecked: true,
      missingMaterialInfo: ["external_operator_audit_log"],
      canInvestigateFurther: false,
      isPermanentlyUnverifiable: true,
    });

    expect(result.status).toBe(EVIDENCE_SUFFICIENCY_STATUSES.UNVERIFIABLE);
    expect(result.disposition).toBe(DECISION_DISPOSITIONS.DEFER_AS_UNKNOWN);
  });
});
