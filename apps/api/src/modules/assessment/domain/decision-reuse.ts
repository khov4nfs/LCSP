import {
  decisionDependencyIds,
  RULE_DECISION_REFERENCE_TYPES,
  ruleDecisionReferences,
  ruleDecisionSchema,
  type RuleDecision,
  type RuleDecisionReference,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DECISION_RECORD_STATES,
  ASSESSMENT_RECORD_STATES,
  DECISION_REUSE_FAILURE_CODES as FAILURE,
  LEGAL_DEPENDENCY_COMPLETENESS,
  type DecisionReuseFailureCode,
  type LegalDependencyManifest,
} from "@lcsp/contracts/assessment-domain";

type ManifestProof = Pick<
  LegalDependencyManifest,
  "assessmentRuleId" | "completeness" | "dependencyDigest"
>;

// Both commits are present in the persisted lineage. The optional shape also accepts preview pins;
// an absent commit cannot prove that an evidence dependency still refers to the same source.
export interface ReuseRepository {
  repositoryKey: string;
  changed: boolean;
  previousCommit?: string;
  targetCommit?: string;
}

export interface ReuseCandidate {
  baseDecision: {
    decisionId: string;
    state: string;
    dependencyGraphComplete: boolean;
    assessmentRuleVersion: string;
    decision: unknown;
    evidenceDependencyIds: string[];
    factDependencyIds: string[];
  };
  baseManifest: ManifestProof | null;
  targetManifest: ManifestProof;
  planDependencyDigest: string;
  repositories: readonly ReuseRepository[];
  baseEvidence: Array<{
    evidenceId: string;
    state: string;
    repositoryKey: string | null;
    repositoryCommit: string;
    contentSha256: string;
  }>;
}
interface ReuseCheckRecord {
  code: DecisionReuseFailureCode;
  passed: boolean;
}
export type ReuseCheck =
  | { ok: true; checks: ReuseCheckRecord[] }
  | {
      ok: false;
      failures: DecisionReuseFailureCode[];
      checks: ReuseCheckRecord[];
    };

/**
 * Business purpose: Establish whether historical evidence and legal decisions may be revalidated for unchanged repositories.
 * Business rules:
 * - Accepted decisions need their exact recorded support, no confirmed facts, complete equal legal manifests and the preview's target digest.
 * Execution flow:
 * 1. Parse the stored decision and compare the explicit dependency ledger with its references.
 * 2. Check legal and repository continuity, then prove each referenced evidence row is accepted on its unchanged pin.
 * 3. Return the outcome and all checks so an unsuccessful reuse remains explainable.
 * Failure cases:
 * - Missing, inconsistent, or unaccepted support falls through to Root with failure codes.
 * Side effects:
 * - Pure calculation over the caller's loaded data.
 */
export function validateDecisionReuse(c: ReuseCandidate): ReuseCheck {
  const base = ruleDecisionSchema.safeParse(c.baseDecision.decision);
  const references = base.success ? decisionDependencyIds(base.data) : null;
  const evidenceIds = new Set(c.baseDecision.evidenceDependencyIds);
  const evidenceById = new Map(
    c.baseEvidence.map((row) => [row.evidenceId, row]),
  );
  const complete = LEGAL_DEPENDENCY_COMPLETENESS.COMPLETE;
  const checks: ReuseCheckRecord[] = [
    {
      code: FAILURE.BASE_DECISION_NOT_ACCEPTED,
      passed:
        c.baseDecision.state === ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
    },
    {
      code: FAILURE.DEPENDENCY_GRAPH_INCOMPLETE,
      passed:
        c.baseDecision.dependencyGraphComplete &&
        base.success &&
        base.data.assessmentRuleId === c.targetManifest.assessmentRuleId &&
        base.data.assessmentRuleVersion ===
          c.baseDecision.assessmentRuleVersion &&
        references !== null &&
        references.evidenceIds.length === evidenceIds.size &&
        references.evidenceIds.every((id) => evidenceIds.has(id)),
    },
    { code: FAILURE.BASE_MANIFEST_MISSING, passed: c.baseManifest !== null },
    {
      code: FAILURE.LEGAL_MANIFEST_INCOMPLETE,
      passed:
        (c.baseManifest === null || c.baseManifest.completeness === complete) &&
        c.targetManifest.completeness === complete,
    },
    {
      code: FAILURE.LEGAL_DEPENDENCY_CHANGED,
      passed:
        c.baseManifest === null ||
        (c.baseManifest.assessmentRuleId ===
          c.targetManifest.assessmentRuleId &&
          c.baseManifest.dependencyDigest ===
            c.targetManifest.dependencyDigest),
    },
    {
      code: FAILURE.PLAN_DIGEST_MISMATCH,
      passed: c.targetManifest.dependencyDigest === c.planDependencyDigest,
    },
    {
      code: FAILURE.CODE_CHANGED,
      passed:
        c.repositories.length > 0 &&
        c.repositories.every(
          (pin) => !pin.changed && pin.previousCommit === pin.targetCommit,
        ),
    },
    {
      code: FAILURE.FACT_DEPENDENCY_PRESENT,
      passed:
        c.baseDecision.factDependencyIds.length === 0 &&
        references?.factIds.length === 0,
    },
    {
      code: FAILURE.EVIDENCE_NOT_ACCEPTED,
      passed: [...evidenceIds].every((id) => {
        const evidence = evidenceById.get(id);
        return (
          evidence?.state === ASSESSMENT_RECORD_STATES.ACCEPTED &&
          !!evidence.contentSha256
        );
      }),
    },
    {
      code: FAILURE.EVIDENCE_PIN_UNCHANGED_REQUIRED,
      passed: c.baseEvidence.every((evidence) =>
        c.repositories.some(
          (pin) =>
            (evidence.repositoryKey === pin.repositoryKey ||
              (evidence.repositoryKey === null &&
                c.repositories.length === 1)) &&
            !pin.changed &&
            evidence.repositoryCommit === pin.previousCommit &&
            evidence.repositoryCommit === pin.targetCommit,
        ),
      ),
    },
  ];
  const failures = checks.flatMap(({ code, passed }) => (passed ? [] : [code]));
  return failures.length
    ? { ok: false, failures, checks }
    : { ok: true, checks };
}

interface RebindTarget {
  ruleSetVersionId: string;
  repositorySnapshotId: string;
  repositoryCommit: string;
  caseRevision: number;
  assessmentRuleVersion: string;
  evidenceIdMap: ReadonlyMap<string, string>;
  legalContextIds: ReadonlySet<string>;
}

type RebindResult =
  | { ok: true; decision: RuleDecision }
  | { ok: false; failure: DecisionReuseFailureCode };

/**
 * Business purpose: Attach the original finding and reasoning to the target case and its freshly verified support.
 * Business rules:
 * - All evidence ids must point to the target ledger. Legal context and applicability basis use business requirement ids.
 * Execution flow:
 * 1. Verify that every reference can be rebound and every legal id is authorized by the target rule set.
 * 2. Replace the pins and evidence identities at each reference site, then parse the complete decision.
 * Failure cases:
 * - A missing target id, confirmed fact reference or invalid rebound decision rejects the reuse.
 * Side effects:
 * - Pure transformation. The input decision stays immutable.
 */
export function rebindDecision(
  decision: RuleDecision,
  target: RebindTarget,
): RebindResult {
  const { evidenceIdMap, legalContextIds, ...pins } = target;
  const missing = {
    ok: false,
    failure: FAILURE.REBIND_REFERENCE_MISSING,
  } as const;
  if (
    ruleDecisionReferences(decision).some(
      (reference) =>
        reference.type !== RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE ||
        !evidenceIdMap.has(reference.evidenceId),
    ) ||
    decision.legalContextRefs.some(
      (ref) => !legalContextIds.has(ref.legalContextId),
    ) ||
    decision.applicabilityBasis?.some(
      (basis) => !legalContextIds.has(basis.legalRequirementId),
    )
  ) {
    return missing;
  }
  /**
   * Business purpose: Use the target ledger's id for each previously accepted code citation.
   * Business rules:
   * - The preceding authorization requires a mapping for each referenced evidence identifier.
   * Execution flow:
   * 1. Replace the source citation's id with its target id.
   * Failure cases:
   * - An absent mapping leaves an invalid citation that the rebound decision parser rejects.
   * Side effects:
   * - Pure transformation of individual reference objects.
   */
  const rebind = (reference: RuleDecisionReference) =>
    reference.type === RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE
      ? { ...reference, evidenceId: evidenceIdMap.get(reference.evidenceId) }
      : reference;
  /**
   * Business purpose: Keep a reused violation's risk basis pointing at the same accepted evidence.
   * Business rules:
   * - The basis cites only the decision's own references, so their authorized mapping covers it.
   * Execution flow:
   * 1. Replace each cited evidence id with its target id.
   * Failure cases:
   * - An absent mapping leaves an invalid id that the rebound decision parser rejects.
   * Side effects:
   * - Pure transformation of one risk dimension.
   */
  const rebindRisk = <T extends { evidenceIds: string[] }>(dimension: T) => ({
    ...dimension,
    evidenceIds: dimension.evidenceIds.map((id) => evidenceIdMap.get(id)),
  });
  const rebound = ruleDecisionSchema.safeParse({
    ...decision,
    ...pins,
    ...("riskBasis" in decision && decision.riskBasis
      ? {
          riskBasis: {
            impact: rebindRisk(decision.riskBasis.impact),
            exposure: rebindRisk(decision.riskBasis.exposure),
          },
        }
      : {}),
    references: decision.references.map(rebind),
    criteria: decision.criteria.map((criterion) => ({
      ...criterion,
      references: criterion.references.map(rebind),
    })),
    ...(decision.applicabilityBasis
      ? {
          applicabilityBasis: decision.applicabilityBasis.map((basis) => ({
            ...basis,
            references: basis.references.map(rebind),
          })),
        }
      : {}),
  });
  return rebound.success ? { ok: true, decision: rebound.data } : missing;
}
