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
  ASSESSMENT_EVIDENCE_TYPES,
  ASSESSMENT_RECORD_STATES,
  CODE_REUSE_MODES,
  CODE_RULE_VERDICTS,
  DECISION_REUSE_FAILURE_CODES as FAILURE,
  LEGAL_DEPENDENCY_COMPLETENESS,
  type CodeReuseMode,
  type CodeRuleVerdict,
  type DecisionReuseFailureCode,
  type LegalDependencyManifest,
} from "@lcsp/contracts/assessment-domain";
import { coverageTouchedByPaths } from "./code-impact.js";
import { buildDecisionTechnicalManifest } from "./decision-technical-manifest.js";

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
  /**
   * Every path the pinned, complete change set of a changed repository touches. Null or absent means the change is
   * not proven (incomplete, missing or mismatching stored change set); it is only read for changed repositories.
   */
  changedPaths?: readonly string[] | null;
}

/** Where one cited source excerpt of the base decision was proven to live in the target commit. */
export interface EvidenceRebinding {
  baseEvidenceId: string;
  path: string;
  startLine: number;
  endLine: number;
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
    /** Needed only for evidence on a changed repository (source rebinding, coverage intersection). */
    type?: string;
    payload?: unknown;
  }>;
  /** The plan's per-rule code verdict; null or absent when the plan analysed no code for this rule. */
  codeVerdict?: CodeRuleVerdict | null;
  /** The rollout mode pinned in the plan's code-impact block (D8); absent when the plan has none. */
  reuseMode?: CodeReuseMode;
  /** Proven target locations of source evidence on changed repositories; null when rebinding was not attempted. */
  evidenceRebinding?: readonly EvidenceRebinding[] | null;
}

export interface ReuseValidationOptions {
  /**
   * The preview estimate cannot read files: source evidence on a changed repository counts as rebindable there, and
   * seeding proves it later. Never set when a decision is actually reused.
   */
  rebindingProvisional?: boolean;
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
 * Business purpose: Establish whether historical evidence and legal decisions may be revalidated for the target pins,
 * including across a code change whose impact on the rule is provably nil (D2, D6, D8).
 * Business rules:
 * - Accepted decisions need their exact recorded support, no confirmed facts, complete equal legal manifests and the preview's target digest.
 * - Without a changed repository the checks are exactly the Phase 3 ones: every evidence must sit on its unchanged pin.
 * - A changed repository is acceptable only in the ENFORCED mode pinned by the plan, only for a CLEAN or REBIND_REQUIRED
 *   verdict and only when its stored change set is complete; SHADOW and OFF never pass a changed-code candidate.
 * - Evidence on a changed repository must come from that pin's previous commit. Source evidence needs a proven
 *   rebinding to the target commit; any other positive evidence (documents) cannot be rebound. Search coverage is
 *   carried only when no changed file, even a cosmetic one, lies inside its scopes or matched paths.
 * Execution flow:
 * 1. Parse the stored decision and compare the explicit dependency ledger with its references.
 * 2. Check legal continuity, then repository continuity or, for changed repositories, the mode, verdict and change-set proof.
 * 3. Prove each referenced evidence row is accepted on its pin, then that changed-pin evidence is rebound or untouched coverage.
 * 4. Return the outcome and all checks so an unsuccessful reuse remains explainable.
 * Failure cases:
 * - Missing, inconsistent, or unaccepted support falls through to Root with failure codes; code-change failures are
 *   CODE_CHANGED, CODE_IMPACTED, CODE_IMPACT_UNKNOWN, EVIDENCE_REBIND_FAILED and COVERAGE_SCOPE_CHANGED.
 * Side effects:
 * - Pure calculation over the caller's loaded data.
 */
export function validateDecisionReuse(
  c: ReuseCandidate,
  options: ReuseValidationOptions = {},
): ReuseCheck {
  const base = ruleDecisionSchema.safeParse(c.baseDecision.decision);
  const references = base.success ? decisionDependencyIds(base.data) : null;
  const evidenceIds = new Set(c.baseDecision.evidenceDependencyIds);
  const evidenceById = new Map(
    c.baseEvidence.map((row) => [row.evidenceId, row]),
  );
  const complete = LEGAL_DEPENDENCY_COMPLETENESS.COMPLETE;
  const codeChanged = c.repositories.some((pin) => pin.changed);
  /**
   * Business purpose: Find the pinned repository a historical evidence row belongs to.
   * Business rules:
   * - A keyless row (single-repository history) belongs to the only pin; otherwise the keys must be equal.
   * Execution flow:
   * 1. Return the first pin whose key matches.
   * Failure cases:
   * - Undefined when no pin can own the row; the pin check then fails.
   * Side effects:
   * - Pure lookup over the candidate's repositories; nothing is written.
   */
  const pinOf = (evidence: ReuseCandidate["baseEvidence"][number]) =>
    c.repositories.find(
      (pin) =>
        evidence.repositoryKey === pin.repositoryKey ||
        (evidence.repositoryKey === null && c.repositories.length === 1),
    );
  const changedPinEvidence = c.baseEvidence.flatMap((evidence) => {
    const pin = pinOf(evidence);
    return pin?.changed ? [{ evidence, pin }] : [];
  });
  const rebound = new Set(
    (c.evidenceRebinding ?? []).map(({ baseEvidenceId }) => baseEvidenceId),
  );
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
        c.repositories.every((pin) =>
          pin.changed
            ? c.reuseMode === CODE_REUSE_MODES.ENFORCED &&
              !!pin.previousCommit &&
              !!pin.targetCommit
            : pin.previousCommit === pin.targetCommit,
        ),
    },
    ...(codeChanged
      ? [
          {
            code: FAILURE.CODE_IMPACTED,
            passed: c.codeVerdict !== CODE_RULE_VERDICTS.IMPACTED,
          },
          {
            code: FAILURE.CODE_IMPACT_UNKNOWN,
            passed:
              !!c.codeVerdict &&
              c.codeVerdict !== CODE_RULE_VERDICTS.UNKNOWN &&
              c.repositories.every(
                (pin) => !pin.changed || Array.isArray(pin.changedPaths),
              ),
          },
        ]
      : []),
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
      passed: c.baseEvidence.every((evidence) => {
        const pin = pinOf(evidence);
        if (!pin) return false;
        return pin.changed
          ? evidence.repositoryCommit === pin.previousCommit
          : evidence.repositoryCommit === pin.previousCommit &&
              evidence.repositoryCommit === pin.targetCommit;
      }),
    },
    ...(codeChanged
      ? [
          {
            code: FAILURE.EVIDENCE_REBIND_FAILED,
            passed: changedPinEvidence.every(
              ({ evidence }) =>
                evidence.type === ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE ||
                (evidence.type ===
                  ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE &&
                  (options.rebindingProvisional === true ||
                    rebound.has(evidence.evidenceId))),
            ),
          },
          {
            code: FAILURE.COVERAGE_SCOPE_CHANGED,
            passed: changedPinEvidence.every(
              ({ evidence, pin }) =>
                evidence.type !== ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE ||
                coverageUntouched(evidence, pin.changedPaths),
            ),
          },
        ]
      : []),
  ];
  const failures = checks.flatMap(({ code, passed }) => (passed ? [] : [code]));
  return failures.length
    ? { ok: false, failures, checks }
    : { ok: true, checks };
}

/**
 * Business purpose: Prove that a search a decision recorded on a changed repository still describes the target commit.
 * Business rules:
 * - Coverage is carried only when the change set is proven and no changed path (cosmetic ones included) lies inside
 *   any of its scopes or equals any path its queries matched (D6).
 * - A coverage payload that no longer parses as search coverage proves nothing.
 * Execution flow:
 * 1. Reject an unproven change set, derive the coverage footprint of the row and intersect it with the changed paths.
 * Failure cases:
 * - Returns false for unproven change sets, malformed or unaccepted coverage and any intersection.
 * Side effects:
 * - Pure function.
 */
function coverageUntouched(
  evidence: ReuseCandidate["baseEvidence"][number],
  changedPaths: readonly string[] | null | undefined,
): boolean {
  if (!Array.isArray(changedPaths)) return false;
  const footprint = buildDecisionTechnicalManifest({
    assessmentRuleId: "",
    decisionId: "",
    pins: {},
    evidence: [
      {
        ...evidence,
        type: ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE,
        payload: evidence.payload,
      },
    ],
    factIds: [],
  });
  return (
    !footprint.manifestIncomplete &&
    footprint.searchCoverage.length > 0 &&
    footprint.searchCoverage.every(
      (coverage) => !coverageTouchedByPaths(coverage, changedPaths),
    )
  );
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
