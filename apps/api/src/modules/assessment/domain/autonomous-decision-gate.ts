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
  ASSESSMENT_RECORD_STATES,
  DECISION_DISPOSITIONS,
  DECISION_SEMANTIC_FAILURE_CODES,
  DECISION_SOURCES,
  DECISION_VERIFICATION_STATUSES,
  EVIDENCE_SUFFICIENCY_CRITERIA,
  EVIDENCE_SUFFICIENCY_STATUSES,
  LIFECYCLE_DECISION_PHASES,
  searchCoverageEvidenceRequestSchema,
  type DecisionDisposition,
  type DecisionTraceRecord,
  type EvidenceSufficiencyAssessment,
  type LifecycleDecisionPhase,
} from "@lcsp/contracts/assessment-domain";
import {
  evidenceBelongsToPinnedSet,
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
  /** Explicit server-derived or investigation-receipt flags — never optimistically defaulted. */
  provenanceVerified: boolean;
  authorityValid: boolean;
  isComplete: boolean;
  isFresh: boolean;
  counterevidenceChecked: boolean;
  missingMaterialInfo?: readonly string[];
  hasMaterialConflict?: boolean;
  canInvestigateFurther?: boolean;
  isPermanentlyUnverifiable?: boolean;
  /**
   * True only for a proposal that concludes the evidence cannot settle the matter (an abstention). Such a
   * proposal can be accepted only as a deferral, never through the sufficient auto-accept path, and a
   * non-abstaining proposal can never be accepted as a deferral. Never defaulted to true.
   */
  acceptDeferral?: boolean;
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
 * - Never defaults provenance, authority, completeness, freshness, or counterevidence to true.
 * - Evaluates every proposal against the Unified Evidence Sufficiency Policy.
 * - Accepts and marks VERIFIED only when sufficiency is SUFFICIENT and validation/semantic checks pass.
 * - An abstention (`acceptDeferral`) is the auditor's honest conclusion that the evidence cannot settle the
 *   matter. It is accepted only as a deferral: the policy must return UNVERIFIABLE with DEFER_AS_UNKNOWN and the
 *   only failed criterion must be the missing material information the abstention names. Every other criterion
 *   (provenance, authority, completeness, freshness, counterevidence, traceability) must still pass, and an
 *   abstention can never be accepted through the sufficient auto-accept path.
 *
 * Execution flow:
 * 1. Evaluate all 9 evidence sufficiency criteria using explicit server-derived flags.
 * 2. Verify zero validation and semantic failures.
 * 3. Accept through exactly one path: auto-accept for a conclusion, deferral for an abstention.
 * 4. Emit a canonical DecisionTraceRecord reflecting the true verification status and disposition.
 *
 * Failure cases:
 * - Unverified provenance, stale pins, missing counterevidence check, or semantic violations
 *   return accepted=false with explicit disposition.
 *
 * Side effects:
 * - Pure deterministic gate evaluation; callers own persistence.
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
      proposal.provenanceVerified && validationFailures.length === 0,
    authorityValid: proposal.authorityValid && semanticFailures.length === 0,
    isComplete: proposal.isComplete && validationFailures.length === 0,
    hasMaterialConflict: proposal.hasMaterialConflict ?? false,
    isTraceable,
    isFresh: proposal.isFresh,
    counterevidenceChecked: proposal.counterevidenceChecked,
    missingMaterialInfo: proposal.missingMaterialInfo ?? [],
    canInvestigateFurther: proposal.canInvestigateFurther ?? false,
    isPermanentlyUnverifiable: proposal.isPermanentlyUnverifiable ?? false,
    rationale: proposal.rationale,
  });

  const acceptedAsConclusion =
    sufficiency.status === EVIDENCE_SUFFICIENCY_STATUSES.SUFFICIENT &&
    sufficiency.disposition === DECISION_DISPOSITIONS.AUTO_ACCEPT;
  // The only thing an accepted abstention may be missing is the information its gaps name.
  const acceptedAsDeferral =
    sufficiency.status === EVIDENCE_SUFFICIENCY_STATUSES.UNVERIFIABLE &&
    sufficiency.disposition === DECISION_DISPOSITIONS.DEFER_AS_UNKNOWN &&
    sufficiency.failedCriteria.length === 1 &&
    sufficiency.failedCriteria[0] === EVIDENCE_SUFFICIENCY_CRITERIA.MATERIALITY;
  const accepted =
    (proposal.acceptDeferral === true
      ? acceptedAsDeferral
      : acceptedAsConclusion) &&
    validationFailures.length === 0 &&
    semanticFailures.length === 0;

  const traceRecord: DecisionTraceRecord = {
    phase: proposal.phase,
    decisionSource: DECISION_SOURCES.AGENT,
    disposition: sufficiency.disposition,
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
 * Business purpose: Run the Server-Owned Autonomous Decision Gate for a RuleDecision packet,
 * deriving all sufficiency flags from authoritative server-owned records.
 *
 * Business rules:
 * - Provenance, freshness, authority, completeness, and counterevidence are derived strictly from
 *   `context` and explicit investigation receipts, never optimistic defaults.
 * - `COMPLIANT` requires every rule criterion to be `MET` and positive `REPOSITORY_SOURCE` or
 *   `HUMAN_ANSWER` evidence (not `SEARCH_COVERAGE` alone).
 * - `NON_COMPLIANT` requires at least one `NOT_MET` criterion; undetermined criteria may sit beside it, so a
 *   proven violation is never hidden by an unrelated gap.
 * - `INSUFFICIENT_EVIDENCE` is the auditor's own conclusion that bounded investigation could not settle some
 *   criteria. It requires at least one `NOT_DETERMINED` criterion, no `NOT_MET` criterion, and is accepted only as
 *   a deferral (policy `DEFER_AS_UNKNOWN`) when every other sufficiency criterion holds, including recorded
 *   complete search coverage behind each gap. It never counts as compliant and never passes the auto-accept path.
 *
 * Execution flow:
 * 1. Run `validateRuleDecision` against authoritative `DecisionValidationContext`.
 * 2. Derive provenanceVerified, isFresh, authorityValid, isComplete, and counterevidenceChecked.
 * 3. For an abstention, name the gaps as the missing material information and prove the investigation is spent.
 * 4. Evaluate through `evaluateAutonomousProposalGate` and return the honest gate result.
 *
 * Failure cases:
 * - Any validation, semantic, or sufficiency failure sets `accepted: false`; an abstention without coverage,
 *   with an unmet criterion or without an undetermined one is rejected with an actionable failure token.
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

  // Derive provenance strictly from server-owned accepted evidence & fact records.
  const provenanceVerified =
    validationFailures.length === 0 &&
    evidenceIds.every(
      (id) =>
        context.evidence.get(id)?.state === ASSESSMENT_RECORD_STATES.ACCEPTED,
    ) &&
    factIds.every(
      (id) =>
        context.facts.get(id)?.state === ASSESSMENT_RECORD_STATES.ACCEPTED,
    );

  // Derive freshness strictly from pinned repository commits and current case revision.
  const isFresh =
    decision.caseRevision === context.caseRevision &&
    evidenceIds.every((id) => {
      const ev = context.evidence.get(id);
      return ev != null && evidenceBelongsToPinnedSet(ev, context.pins);
    }) &&
    factIds.every((id) => {
      const fact = context.facts.get(id);
      return fact != null && fact.caseRevision <= decision.caseRevision;
    });

  // Derive completeness from rule criteria coverage and compliance outcomes.
  let isComplete = validationFailures.length === 0;
  // An abstention names what it could not settle; those gaps are the material information the policy sees as missing.
  let abstains = false;
  let missingMaterialInfo: string[] = [];
  if (decision.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE) {
    const submittedCriteriaIds = new Set(
      decision.criteria.map((c) => c.criterionId),
    );
    const expectedCriteriaIds = context.rule?.criterionIds ?? new Set<string>();
    for (const cid of expectedCriteriaIds) {
      if (!submittedCriteriaIds.has(cid)) {
        isComplete = false;
      }
    }
    if (
      decision.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT &&
      decision.criteria.some(
        (c) => c.outcome !== RULE_DECISION_CRITERION_OUTCOMES.MET,
      )
    ) {
      semanticFailures.push(
        DECISION_SEMANTIC_FAILURE_CODES.COMPLIANT_OUTCOME_REQUIRES_ALL_CRITERIA_MET,
      );
    }
    if (
      decision.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT &&
      !decision.criteria.some(
        (c) => c.outcome === RULE_DECISION_CRITERION_OUTCOMES.NOT_MET,
      )
    ) {
      semanticFailures.push(
        DECISION_SEMANTIC_FAILURE_CODES.NON_COMPLIANT_OUTCOME_REQUIRES_NOT_MET_CRITERION,
      );
    }
    if (
      decision.compliance ===
      RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE
    ) {
      abstains = true;
      const undetermined = decision.criteria.filter(
        (c) => c.outcome === RULE_DECISION_CRITERION_OUTCOMES.NOT_DETERMINED,
      );
      if (undetermined.length === 0) {
        semanticFailures.push(
          DECISION_SEMANTIC_FAILURE_CODES.INSUFFICIENT_EVIDENCE_OUTCOME_REQUIRES_NOT_DETERMINED_CRITERION,
        );
      }
      if (
        decision.criteria.some(
          (c) => c.outcome === RULE_DECISION_CRITERION_OUTCOMES.NOT_MET,
        )
      ) {
        semanticFailures.push(
          DECISION_SEMANTIC_FAILURE_CODES.INSUFFICIENT_EVIDENCE_OUTCOME_FORBIDS_NOT_MET_CRITERION,
        );
      }
      missingMaterialInfo = undetermined.map(
        (c) => c.gap?.missingInformation ?? c.criterionId,
      );
    }
  }

  // Derive authority validity: COMPLIANT cannot rely solely on SEARCH_COVERAGE.
  let authorityValid = semanticFailures.length === 0;
  if (
    decision.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE &&
    decision.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT
  ) {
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
        DECISION_SEMANTIC_FAILURE_CODES.COMPLIANT_CANNOT_RELY_ONLY_ON_SEARCH_COVERAGE,
      );
      authorityValid = false;
    }
  }

  // Never default counterevidenceChecked to true and never accept an arbitrary unreferenced
  // SEARCH_COVERAGE record in context.evidence. Require a rule/criterion-referenced ACCEPTED
  // SEARCH_COVERAGE item matching current pins with no knownGaps or truncated queries, or an
  // explicit investigation receipt.
  const hasBoundSearchCoverage = evidenceIds.some((id) => {
    const ev = context.evidence.get(id);
    if (
      !ev ||
      ev.state !== ASSESSMENT_RECORD_STATES.ACCEPTED ||
      ev.type !== ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE ||
      !evidenceBelongsToPinnedSet(ev, context.pins)
    ) {
      return false;
    }
    const parsedCoverage = searchCoverageEvidenceRequestSchema
      .omit({ type: true, repositoryCommit: true })
      .safeParse(ev.payload);
    return (
      parsedCoverage.success &&
      parsedCoverage.data.knownGaps.length === 0 &&
      !parsedCoverage.data.queries.some((q) => q.truncated)
    );
  });
  const counterevidenceChecked =
    options?.counterevidenceChecked ?? hasBoundSearchCoverage;

  const phase =
    decision.applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE
      ? LIFECYCLE_DECISION_PHASES.APPLICABILITY
      : LIFECYCLE_DECISION_PHASES.AUDIT_RULE;

  // Bounded investigation is proven only when every other sufficiency criterion holds: the one thing left
  // unsettled must be the information the gaps name, never a stale, unproven or inconsistent packet.
  const abstentionIsProven =
    abstains &&
    validationFailures.length === 0 &&
    semanticFailures.length === 0 &&
    provenanceVerified &&
    isFresh &&
    isComplete &&
    counterevidenceChecked;

  return evaluateAutonomousProposalGate(
    {
      phase,
      conclusion: `${decision.applicability}:${decision.compliance}`,
      evidenceRefs: evidenceIds,
      legalReferences,
      factDependencies: factIds,
      rationale: decision.rationale,
      provenanceVerified,
      authorityValid,
      isComplete,
      isFresh,
      counterevidenceChecked,
      missingMaterialInfo,
      isPermanentlyUnverifiable: abstentionIsProven,
      acceptDeferral: abstains,
      canInvestigateFurther:
        validationFailures.length > 0 ||
        semanticFailures.length > 0 ||
        !counterevidenceChecked,
      snapshotRevision: `case-rev:${decision.caseRevision}@${context.pins.repositoryCommit}`,
    },
    { validationFailures, semanticFailures },
  );
}
