import {
  DECISION_DISPOSITIONS,
  EVIDENCE_SUFFICIENCY_CRITERIA,
  EVIDENCE_SUFFICIENCY_STATUSES,
  type DecisionDisposition,
  type EvidenceSufficiencyAssessment,
  type EvidenceSufficiencyCriterion,
  type EvidenceSufficiencyCriterionResult,
  type EvidenceSufficiencyStatus,
} from "@lcsp/contracts/assessment-domain";

export const EVIDENCE_SUFFICIENCY_POLICY_VERSION =
  "LCSP_EVIDENCE_SUFFICIENCY_V1" as const;

export interface EvidenceSufficiencyInput {
  /** Whether referenced evidence/facts directly address the decision target. */
  hasRelevantEvidence: boolean;
  /** Whether all referenced evidence items have verifiable provenance (accepted state + hash/source). */
  provenanceVerified: boolean;
  /** Whether the authority of each evidence item matches the fact type (e.g. SEARCH_COVERAGE cannot prove positive implementation). */
  authorityValid: boolean;
  /** Whether all required criteria / material conditions are covered. */
  isComplete: boolean;
  /** Whether any unresolved material contradiction exists among evidence or facts. */
  hasMaterialConflict: boolean;
  /** Whether the decision has explicit traceability links (evidenceRefs + legalReferences). */
  isTraceable: boolean;
  /** Whether all evidence matches the current pinned repository snapshot and case revision. */
  isFresh: boolean;
  /** Whether counterevidence, bypasses, and alternative implementations were checked. */
  counterevidenceChecked: boolean;
  /** Missing information items that could change the decision outcome. */
  missingMaterialInfo: readonly string[];
  /** Whether additional autonomous investigation can still resolve missing info. */
  canInvestigateFurther: boolean;
  /** Whether missing material info is permanently unverifiable. */
  isPermanentlyUnverifiable?: boolean;
  /** Optional human-readable rationale override. */
  rationale?: string;
}

/**
 * Business purpose: Deterministically evaluate whether available evidence is sufficient to
 * auto-accept an autonomous assessment decision or route it to further investigation, HITL, or UNKNOWN.
 *
 * Business rules:
 * - Never uses LLM self-reported confidence as a sufficiency substitute.
 * - Evaluates all 9 canonical criteria: Relevance, Provenance, Authority, Completeness, Consistency,
 *   Traceability, Freshness, Counterevidence, and Materiality.
 * - Material conflicts block AUTO_ACCEPT and route to INVESTIGATE_FURTHER (or REQUEST_HUMAN_INPUT if exhausted).
 * - Missing non-material details do not fail Materiality or block AUTO_ACCEPT.
 *
 * Execution flow:
 * 1. Evaluate each of the 9 criteria into pass/fail results.
 * 2. Compute the overall EvidenceSufficiencyStatus (SUFFICIENT, CONFLICTING, UNVERIFIABLE, INSUFFICIENT).
 * 3. Map status + investigation state to DecisionDisposition (AUTO_ACCEPT, INVESTIGATE_FURTHER, REQUEST_HUMAN_INPUT, DEFER_AS_UNKNOWN).
 *
 * Failure cases:
 * - Never throws on incomplete inputs; returns INSUFFICIENT/CONFLICTING/UNVERIFIABLE with explicit failedCriteria.
 *
 * Side effects:
 * - Pure deterministic policy evaluation; no persistence or network calls.
 */
export function evaluateEvidenceSufficiency(
  input: EvidenceSufficiencyInput,
): EvidenceSufficiencyAssessment {
  const hasMissingMaterial = input.missingMaterialInfo.length > 0;

  // Evaluate all 9 canonical criteria in fixed order for deterministic auditability.
  const criteriaResults: EvidenceSufficiencyCriterionResult[] = [
    {
      criterion: EVIDENCE_SUFFICIENCY_CRITERIA.RELEVANCE,
      passed: input.hasRelevantEvidence,
      ...(input.hasRelevantEvidence
        ? {}
        : {
            reason: "No relevant evidence or accepted fact linked to target.",
          }),
    },
    {
      criterion: EVIDENCE_SUFFICIENCY_CRITERIA.PROVENANCE,
      passed: input.provenanceVerified,
      ...(input.provenanceVerified
        ? {}
        : {
            reason:
              "Evidence provenance or accepted state could not be verified.",
          }),
    },
    {
      criterion: EVIDENCE_SUFFICIENCY_CRITERIA.AUTHORITY,
      passed: input.authorityValid,
      ...(input.authorityValid
        ? {}
        : {
            reason:
              "Evidence authority does not match the required claim type.",
          }),
    },
    {
      criterion: EVIDENCE_SUFFICIENCY_CRITERIA.COMPLETENESS,
      passed: input.isComplete,
      ...(input.isComplete
        ? {}
        : {
            reason:
              "Required criteria or material applicability conditions are incomplete.",
          }),
    },
    {
      criterion: EVIDENCE_SUFFICIENCY_CRITERIA.CONSISTENCY,
      passed: !input.hasMaterialConflict,
      ...(input.hasMaterialConflict
        ? {
            reason:
              "Unresolved material contradiction detected across evidence or facts.",
          }
        : {}),
    },
    {
      criterion: EVIDENCE_SUFFICIENCY_CRITERIA.TRACEABILITY,
      passed: input.isTraceable,
      ...(input.isTraceable
        ? {}
        : {
            reason:
              "Decision lacks explicit evidence or legal reference traceability.",
          }),
    },
    {
      criterion: EVIDENCE_SUFFICIENCY_CRITERIA.FRESHNESS,
      passed: input.isFresh,
      ...(input.isFresh
        ? {}
        : {
            reason:
              "Evidence snapshot or case revision is stale relative to current pins.",
          }),
    },
    {
      criterion: EVIDENCE_SUFFICIENCY_CRITERIA.COUNTEREVIDENCE,
      passed: input.counterevidenceChecked,
      ...(input.counterevidenceChecked
        ? {}
        : {
            reason:
              "Counterevidence, bypass paths, and alternative controls were not checked.",
          }),
    },
    {
      criterion: EVIDENCE_SUFFICIENCY_CRITERIA.MATERIALITY,
      passed: !hasMissingMaterial,
      ...(hasMissingMaterial
        ? {
            reason: `Material information missing: ${input.missingMaterialInfo.join("; ")}`,
          }
        : {}),
    },
  ];

  const failedCriteria: EvidenceSufficiencyCriterion[] = criteriaResults
    .filter((r) => !r.passed)
    .map((r) => r.criterion);

  let status: EvidenceSufficiencyStatus;
  let disposition: DecisionDisposition;

  if (failedCriteria.length === 0) {
    status = EVIDENCE_SUFFICIENCY_STATUSES.SUFFICIENT;
    disposition = DECISION_DISPOSITIONS.AUTO_ACCEPT;
  } else if (input.hasMaterialConflict) {
    status = EVIDENCE_SUFFICIENCY_STATUSES.CONFLICTING;
    disposition = input.canInvestigateFurther
      ? DECISION_DISPOSITIONS.INVESTIGATE_FURTHER
      : DECISION_DISPOSITIONS.REQUEST_HUMAN_INPUT;
  } else if (input.isPermanentlyUnverifiable) {
    status = EVIDENCE_SUFFICIENCY_STATUSES.UNVERIFIABLE;
    disposition = DECISION_DISPOSITIONS.DEFER_AS_UNKNOWN;
  } else {
    status = EVIDENCE_SUFFICIENCY_STATUSES.INSUFFICIENT;
    disposition = input.canInvestigateFurther
      ? DECISION_DISPOSITIONS.INVESTIGATE_FURTHER
      : hasMissingMaterial
        ? DECISION_DISPOSITIONS.REQUEST_HUMAN_INPUT
        : DECISION_DISPOSITIONS.DEFER_AS_UNKNOWN;
  }

  const defaultRationale =
    status === EVIDENCE_SUFFICIENCY_STATUSES.SUFFICIENT
      ? "All 9 evidence sufficiency criteria satisfied; eligible for autonomous acceptance."
      : `Evidence sufficiency ${status} (failed: ${failedCriteria.join(", ")}); disposition=${disposition}.`;

  return {
    status,
    disposition,
    criteriaResults,
    failedCriteria,
    missingMaterialInfo: [...input.missingMaterialInfo],
    counterevidenceChecked: input.counterevidenceChecked,
    rationale: input.rationale?.trim() || defaultRationale,
  };
}
