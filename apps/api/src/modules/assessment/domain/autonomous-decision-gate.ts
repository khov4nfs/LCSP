import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
  RULE_DECISION_REFERENCE_TYPES,
  ruleDecisionReferences,
  type RuleDecision,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_EVIDENCE_TYPES,
  DECISION_DISPOSITIONS,
  DECISION_SOURCES,
  DECISION_VERIFICATION_STATUSES,
  EVIDENCE_SUFFICIENCY_STATUSES,
  LIFECYCLE_DECISION_PHASES,
  type DecisionDisposition,
  type DecisionTraceRecord,
  type EvidenceSufficiencyAssessment,
  type LifecycleDecisionPhase,
} from "@lcsp/contracts/assessment-domain";
import {
  validateRuleDecision,
  type DecisionValidationContext,
  type DecisionValidationFailure,
} from "./decision-validator.js";
import {
  EVIDENCE_SUFFICIENCY_POLICY_VERSION,
  evaluateEvidenceSufficiency,
} from "./evidence-sufficiency-policy.js";

export interface AutonomousDecisionProposal {
  phase: LifecycleDecisionPhase;
  conclusion: string;
  evidenceRefs: readonly string[];
  legalReferences: readonly string[];
  factDependencies: readonly string[];
  rationale: string;
  counterevidenceChecked: boolean;
  missingMaterialInfo?: readonly string[];
  hasMaterialConflict?: boolean;
  canInvestigateFurther?: boolean;
  isPermanentlyUnverifiable?: boolean;
  provenanceVerified?: boolean;
  authorityValid?: boolean;
  isComplete?: boolean;
  isFresh?: boolean;
  snapshotRevision: string;
}

export interface AutonomousDecisionGateResult {
  accepted: boolean;
  disposition: DecisionDisposition;
  sufficiency: EvidenceSufficiencyAssessment;
  traceRecord: DecisionTraceRecord;
  validationFailures: DecisionValidationFailure[];
  semanticFailures: string[];
}

/**
 * Business purpose: Server-owned autonomous decision gate for any lifecycle phase proposal.
 *
 * Business rules:
 * - Evaluates every proposal against the Unified Evidence Sufficiency Policy (never trusting
 *   model self-reported confidence alone).
 * - Accepts and marks VERIFIED only when sufficiency is SUFFICIENT and semantic/validation
 *   checks pass with zero failures.
 * - Rejects insufficient, conflicting, or semantically invalid proposals and routes them to
 *   INVESTIGATE_FURTHER, REQUEST_HUMAN_INPUT, or DEFER_AS_UNKNOWN.
 *
 * Execution flow:
 * 1. Evaluate the 9 evidence sufficiency criteria for the proposal.
 * 2. Verify no validation or semantic failures block acceptance.
 * 3. Emit a canonical DecisionTraceRecord for audit and persistence.
 *
 * Failure cases:
 * - Missing provenance, stale pins, material conflicts, or semantic violations return
 *   accepted=false with explicit rejection reasons.
 *
 * Side effects:
 * - Pure deterministic gate evaluation; callers own database persistence.
 */
export function evaluateAutonomousProposalGate(
  proposal: AutonomousDecisionProposal,
  options?: {
    validationFailures?: DecisionValidationFailure[];
    semanticFailures?: string[];
  },
): AutonomousDecisionGateResult {
  const validationFailures = options?.validationFailures ?? [];
  const semanticFailures = options?.semanticFailures ?? [];
  const hasRelevantEvidence =
    proposal.evidenceRefs.length > 0 || proposal.factDependencies.length > 0;
  const isTraceable =
    proposal.evidenceRefs.length > 0 || proposal.legalReferences.length > 0;

  const sufficiency = evaluateEvidenceSufficiency({
    hasRelevantEvidence,
    provenanceVerified:
      (proposal.provenanceVerified ?? true) && validationFailures.length === 0,
    authorityValid:
      (proposal.authorityValid ?? true) && semanticFailures.length === 0,
    isComplete: (proposal.isComplete ?? true) && validationFailures.length === 0,
    hasMaterialConflict: proposal.hasMaterialConflict ?? false,
    isTraceable,
    isFresh: proposal.isFresh ?? true,
    counterevidenceChecked: proposal.counterevidenceChecked,
    missingMaterialInfo: proposal.missingMaterialInfo ?? [],
    canInvestigateFurther: proposal.canInvestigateFurther ?? false,
    isPermanentlyUnverifiable: proposal.isPermanentlyUnverifiable ?? false,
    rationale: proposal.rationale,
  });

  const accepted =
    sufficiency.status === EVIDENCE_SUFFICIENCY_STATUSES.SUFFICIENT &&
    sufficiency.disposition === DECISION_DISPOSITIONS.AUTO_ACCEPT &&
    validationFailures.length === 0 &&
    semanticFailures.length === 0;

  const traceRecord: DecisionTraceRecord = {
    phase: proposal.phase,
    decisionSource: DECISION_SOURCES.AGENT,
    disposition: accepted
      ? DECISION_DISPOSITIONS.AUTO_ACCEPT
      : sufficiency.disposition,
    evidenceSufficiency: sufficiency.status,
    evidenceRefs: [...new Set(proposal.evidenceRefs)],
    legalReferences: [...new Set(proposal.legalReferences)],
    factDependencies: [...new Set(proposal.factDependencies)],
    decisionRationale: sufficiency.rationale,
    verificationStatus: accepted
      ? DECISION_VERIFICATION_STATUSES.VERIFIED
      : DECISION_VERIFICATION_STATUSES.REJECTED,
    policyVersion: EVIDENCE_SUFFICIENCY_POLICY_VERSION,
    snapshotRevision: proposal.snapshotRevision,
  };

  return {
    accepted,
    disposition: traceRecord.disposition,
    sufficiency,
    traceRecord,
    validationFailures,
    semanticFailures,
  };
}

/**
 * Business purpose: Run the Server-Owned Autonomous Decision Gate specifically for a RuleDecision packet.
 *
 * Business rules:
 * - Combines structural/pin validation (`validateRuleDecision`) with semantic and evidence
 *   sufficiency checks before persisting a rule decision.
 * - `COMPLIANT` requires every criterion to be `COMPLIANT` and at least one non-search-coverage
 *   accepted evidence or fact reference (cannot auto-pass on negative search coverage alone).
 * - `NON_COMPLIANT` requires at least one `NON_COMPLIANT` criterion.
 * - `NOT_APPLICABLE` must have empty criteria and valid refuted applicability basis.
 *
 * Execution flow:
 * 1. Run `validateRuleDecision` against authoritative `DecisionValidationContext`.
 * 2. Check semantic alignment between `compliance`, `criteria`, and evidence authority.
 * 3. Evaluate through `evaluateAutonomousProposalGate` and return the gate result.
 *
 * Failure cases:
 * - Any validation or semantic failure rejects the proposal (`accepted: false`).
 *
 * Side effects:
 * - Pure deterministic evaluation; no database writes.
 */
export function evaluateRuleDecisionGate(
  decision: RuleDecision,
  context: DecisionValidationContext,
  options?: {
    counterevidenceChecked?: boolean;
  },
): AutonomousDecisionGateResult {
  const validationFailures = validateRuleDecision(decision, context);
  const semanticFailures: string[] = [];

  const refs = ruleDecisionReferences(decision);
  const evidenceIds = refs
    .filter((r) => r.type === RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE)
    .map((r) => r.evidenceId);
  const factIds = refs
    .filter((r) => r.type === RULE_DECISION_REFERENCE_TYPES.CONFIRMED_FACT)
    .map((r) => r.factId);
  const legalReferences = (decision.legalContextRefs ?? []).map(
    (lc) => lc.legalContextId,
  );

  // Semantic check 1: COMPLIANT cannot be backed exclusively by SEARCH_COVERAGE without
  // positive REPOSITORY_SOURCE or HUMAN_ANSWER evidence, and all criteria must be MET.
  if (
    decision.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE &&
    decision.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT
  ) {
    const hasUnmetCriterion = decision.criteria.some(
      (c) => c.outcome !== RULE_DECISION_CRITERION_OUTCOMES.MET,
    );
    if (hasUnmetCriterion) {
      semanticFailures.push(
        "COMPLIANT_OUTCOME_REQUIRES_ALL_CRITERIA_MET",
      );
    }

    const hasPositiveAuthority =
      factIds.length > 0 ||
      evidenceIds.some((id) => {
        const ev = context.evidence.get(id);
        return (
          ev != null && ev.type !== ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE
        );
      });
    if (!hasPositiveAuthority) {
      semanticFailures.push(
        "COMPLIANT_CANNOT_RELY_ONLY_ON_SEARCH_COVERAGE",
      );
    }
  }

  // Semantic check 2: NON_COMPLIANT must have at least one NOT_MET criterion.
  if (
    decision.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE &&
    decision.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT
  ) {
    const hasNotMetCriterion = decision.criteria.some(
      (c) => c.outcome === RULE_DECISION_CRITERION_OUTCOMES.NOT_MET,
    );
    if (!hasNotMetCriterion) {
      semanticFailures.push(
        "NON_COMPLIANT_OUTCOME_REQUIRES_NOT_MET_CRITERION",
      );
    }
  }

  const phase =
    decision.applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE
      ? LIFECYCLE_DECISION_PHASES.APPLICABILITY
      : LIFECYCLE_DECISION_PHASES.AUDIT_RULE;

  return evaluateAutonomousProposalGate(
    {
      phase,
      conclusion: `${decision.applicability}:${decision.compliance}`,
      evidenceRefs: evidenceIds,
      legalReferences,
      factDependencies: factIds,
      rationale: decision.rationale,
      counterevidenceChecked: options?.counterevidenceChecked ?? true,
      canInvestigateFurther:
        validationFailures.length > 0 || semanticFailures.length > 0,
      snapshotRevision: `case-rev:${decision.caseRevision}@${context.pins.repositoryCommit}`,
    },
    { validationFailures, semanticFailures },
  );
}
