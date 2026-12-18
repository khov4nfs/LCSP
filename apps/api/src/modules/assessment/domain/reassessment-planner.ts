import {
  CODE_IMPACT_REASONS as CodeReason,
  CODE_RULE_VERDICTS as CodeVerdict,
  LEGAL_DEPENDENCY_COMPLETENESS as Completeness,
  MANIFEST_COMPONENTS as Component,
  REASSESSMENT_PLAN_REASONS as Reason,
  REASSESSMENT_RULE_ACTIONS as Action,
  RULE_LINEAGE_RELATIONSHIPS as Relationship,
  RULE_LINEAGE_VERIFICATION_STATES as Verification,
  type LegalDependencyManifest,
  type ManifestComponent,
  type ReassessmentRulePlanEntry,
  type RuleCodeVerdict,
  type RuleLineageRelationship,
  type RuleLineageVerificationState,
} from "@lcsp/contracts/assessment-domain";
import {
  diffManifests,
  digestLegalDependency,
  EFFECT_POLICY_REVISION,
} from "../../compliance-rule-set/domain/legal-dependency-manifest.js";

export interface PlannerRuleInput {
  assessmentRuleId: string;
  lineage: {
    relationship: RuleLineageRelationship;
    verificationState: RuleLineageVerificationState;
  } | null;
  baseManifest: LegalDependencyManifest | null;
  targetManifest: LegalDependencyManifest;
  baseDecisionId: string | null;
  /** Code verdict of the rule when code impact was analysed; null means none was produced for it. */
  codeVerdict: RuleCodeVerdict | null;
}

/**
 * How code change enters the plan. `null` means no repository changed. `analyzed: false` keeps the historical
 * behaviour (a bare CODE_CHANGED reason on revalidation, reuse blocked downstream); `analyzed: true` merges each rule's
 * code verdict into its action (D4).
 */
export interface PlannerCodeImpact {
  analyzed: boolean;
}

// Severity order of D4; NEW_RULE and REMOVED_RULE come from legal lineage only and are never merged.
const ACTION_SEVERITY: Partial<
  Record<ReassessmentRulePlanEntry["action"], number>
> = {
  [Action.REVALIDATE]: 0,
  [Action.REEVALUATE]: 1,
  [Action.REINVESTIGATE]: 2,
  [Action.REQUIRES_REVIEW]: 3,
};

const UNKNOWN_CODE: Pick<RuleCodeVerdict, "verdict" | "reasons"> = {
  verdict: CodeVerdict.UNKNOWN,
  reasons: [CodeReason.CODE_IMPACT_UNKNOWN],
};

// The legal component determines the reason and whether existing investigation can still inform execution.
const changes: Record<
  ManifestComponent,
  {
    reason: ReassessmentRulePlanEntry["reasons"][number];
    reinvestigate: boolean;
  }
> = {
  [Component.PROVISIONS]: {
    reason: Reason.PROVISIONS_CHANGED,
    reinvestigate: false,
  },
  [Component.EFFECTIVE_CONTENT]: {
    reason: Reason.PROVISIONS_CHANGED,
    reinvestigate: false,
  },
  [Component.INCOMING_RELATIONS]: {
    reason: Reason.INCOMING_RELATION_CHANGED,
    reinvestigate: false,
  },
  [Component.APPLICABILITY]: {
    reason: Reason.APPLICABILITY_CHANGED,
    reinvestigate: true,
  },
  [Component.EXCEPTIONS]: {
    reason: Reason.EXCEPTIONS_CHANGED,
    reinvestigate: true,
  },
  [Component.DEFINITIONS]: {
    reason: Reason.DEFINITIONS_CHANGED,
    reinvestigate: true,
  },
  [Component.SEMANTIC_CLOSURE]: {
    reason: Reason.SEMANTIC_CLOSURE_CHANGED,
    reinvestigate: true,
  },
  [Component.RULE_CONTENT]: {
    reason: Reason.RULE_CONTENT_CHANGED,
    reinvestigate: true,
  },
  [Component.EFFECT_POLICY]: {
    reason: Reason.EFFECT_POLICY_CHANGED,
    reinvestigate: true,
  },
};

/**
 * Business purpose: Explain the work needed on each obligation before a reassessment is confirmed, combining what
 * changed in the law with what changed in the code.
 * Business rules:
 * - Unresolved target law blocks execution even for newly published rules. Exact, complete comparisons alone
 *   can qualify for revalidation.
 * - Without code analysis, changed code stays an independent reuse obstacle (bare CODE_CHANGED reason).
 * - With code analysis (D4) the final action is the more severe of the legal and the code action
 *   (REVALIDATE < REEVALUATE < REINVESTIGATE < REQUIRES_REVIEW): IMPACTED/UNKNOWN code means REINVESTIGATE,
 *   REBIND_REQUIRED keeps the legal action and flags rebinding, CLEAN keeps the legal action. A rule without a verdict
 *   is UNKNOWN. New and removed obligations come from legal lineage only. Human review is decided by law alone.
 * Execution flow:
 * 1. Classify target rules legally, then merge their code verdicts when code was analysed.
 * 2. Record removed obligations.
 * 3. Return stable rule-id order.
 * Failure cases:
 * - Missing or unresolved prior law requires a new investigation; unknown code impact requires one too.
 * Side effects:
 * - Pure calculation.
 */
export function planReassessmentRules(input: {
  rules: readonly PlannerRuleInput[];
  removed: readonly string[];
  codeImpact: PlannerCodeImpact | null;
}): ReassessmentRulePlanEntry[] {
  const analyzed = input.codeImpact?.analyzed === true;
  const legacyCodeChanged = input.codeImpact !== null && !analyzed;
  const entries: ReassessmentRulePlanEntry[] = input.rules.map((rule) => {
    const legal = classifyTarget(rule, legacyCodeChanged);
    return {
      ...(analyzed ? mergeCodeVerdict(legal, rule.codeVerdict) : legal),
      assessmentRuleId: rule.assessmentRuleId,
      targetDependencyDigest: rule.targetManifest.dependencyDigest,
      baseDecisionId: rule.baseDecisionId,
    };
  });
  for (const assessmentRuleId of input.removed) {
    entries.push({
      assessmentRuleId,
      action: Action.REMOVED_RULE,
      reasons: [Reason.OBLIGATION_REMOVED],
      changedComponents: [],
      needsHumanReview: false,
      targetDependencyDigest: null,
      baseDecisionId: null,
    });
  }
  return entries.sort((a, b) =>
    a.assessmentRuleId.localeCompare(b.assessmentRuleId, "en"),
  );
}

type Classification = Pick<
  ReassessmentRulePlanEntry,
  | "action"
  | "reasons"
  | "changedComponents"
  | "needsHumanReview"
  | "codeVerdict"
  | "rebindRequired"
  | "codeReasons"
>;

/**
 * Business purpose: Combine one rule's legal classification with its code verdict so the plan never reuses a decision
 * whose code footprint may have changed (D4).
 * Business rules:
 * - IMPACTED and UNKNOWN code require REINVESTIGATE unless the law already requires more; CLEAN and REBIND_REQUIRED
 *   keep the legal action. A missing verdict counts as UNKNOWN.
 * - NEW_RULE comes from legal lineage only and is returned unchanged.
 * - Reasons are the legal reasons followed by the code reasons; human review stays a legal decision.
 * Execution flow:
 * 1. Return NEW_RULE classifications untouched.
 * 2. Pick the more severe of the legal and code actions and attach the verdict fields.
 * Failure cases:
 * - None: unknown code impact degrades to reinvestigation.
 * Side effects:
 * - Pure calculation.
 */
function mergeCodeVerdict(
  legal: Classification,
  codeVerdict: RuleCodeVerdict | null,
): Classification {
  const legalSeverity = ACTION_SEVERITY[legal.action];
  if (legalSeverity === undefined) return legal;
  const code = codeVerdict ?? UNKNOWN_CODE;
  const codeAction =
    code.verdict === CodeVerdict.IMPACTED ||
    code.verdict === CodeVerdict.UNKNOWN
      ? Action.REINVESTIGATE
      : Action.REVALIDATE;
  return {
    ...legal,
    action:
      (ACTION_SEVERITY[codeAction] ?? 0) > legalSeverity
        ? codeAction
        : legal.action,
    reasons: [...new Set([...legal.reasons, ...code.reasons])],
    codeVerdict: code.verdict,
    rebindRequired: code.verdict === CodeVerdict.REBIND_REQUIRED,
    codeReasons: [...code.reasons],
  };
}

/**
 * Business purpose: Route one target obligation through legal review, revalidation, or a fresh investigation.
 * Business rules:
 * - Review status and completeness take precedence over text equality. Changes to an incoming relation
 *   require human review of the impact even when execution may proceed.
 * Execution flow:
 * 1. Check blocked effects and rule lineage.
 * 2. Check historical evidence.
 * 3. Compare components.
 * Failure cases:
 * - An untrusted comparison always takes the conservative investigation path.
 * Side effects:
 * - Pure calculation.
 */
function classifyTarget(
  rule: PlannerRuleInput,
  codeChanged: boolean,
): Classification {
  const lineage = rule.lineage;
  const base = rule.baseManifest;
  const target = rule.targetManifest;
  /**
   * Business purpose: Record a classification decided by eligibility without a component comparison.
   * Business rules:
   * - The caller supplies the governing reason. A blocking action requires explicit review acknowledgement.
   * Execution flow:
   * 1. Set the reason and initialize the uncomputed component list.
   * Failure cases:
   * - Eligibility failures are represented by the requested action and reason.
   * Side effects:
   * - Pure classification construction.
   */
  const classify = (
    action: Classification["action"],
    reason: Classification["reasons"][number],
  ): Classification => ({
    action,
    reasons: [reason],
    changedComponents: [],
    needsHumanReview: action === Action.REQUIRES_REVIEW,
  });
  if (target.completeness === Completeness.UNRESOLVED) {
    return classify(Action.REQUIRES_REVIEW, Reason.EFFECT_UNRESOLVED);
  }
  if (
    lineage?.relationship === Relationship.NEW ||
    lineage?.verificationState === Verification.ADMIN_REJECTED
  ) {
    return classify(Action.NEW_RULE, Reason.NEW_OBLIGATION);
  }
  if (
    lineage &&
    lineage.relationship !== Relationship.UNCHANGED &&
    lineage.relationship !== Relationship.MODIFIED
  ) {
    return lineage.verificationState === Verification.ADMIN_VERIFIED
      ? classify(Action.REINVESTIGATE, Reason.LINEAGE_REBOUND)
      : classify(Action.REQUIRES_REVIEW, Reason.LINEAGE_UNVERIFIED);
  }
  if (!base) {
    return classify(Action.REINVESTIGATE, Reason.BASE_MANIFEST_MISSING);
  }
  if (
    base.completeness !== Completeness.COMPLETE ||
    target.completeness !== Completeness.COMPLETE
  ) {
    return classify(Action.REINVESTIGATE, Reason.MANIFEST_INCOMPLETE);
  }
  const diff = diffManifests(base, target);
  if (diff.unchanged) {
    return {
      ...classify(Action.REVALIDATE, Reason.NO_LEGAL_CHANGE),
      reasons: codeChanged
        ? [Reason.NO_LEGAL_CHANGE, Reason.CODE_CHANGED]
        : [Reason.NO_LEGAL_CHANGE],
    };
  }
  return {
    action: diff.changed.some((component) => changes[component].reinvestigate)
      ? Action.REINVESTIGATE
      : Action.REEVALUATE,
    reasons: [
      ...new Set(diff.changed.map((component) => changes[component].reason)),
    ],
    changedComponents: diff.changed,
    needsHumanReview: diff.changed.includes(Component.INCOMING_RELATIONS),
  };
}

/**
 * Business purpose: Bind the reviewed legal projection through confirmation, reuse and audit submission.
 * Business rules:
 * - Every target rule contributes, including rules excluded from execution. Completeness and reasons are pinned
 *   because a previously unreadable dependency can become actionable without changing its hash.
 * Execution flow:
 * 1. Sort target rule IDs and copy their portable inputs.
 * 2. Hash them with the UTC day and policy.
 * Failure cases:
 * - Builds a different digest whenever a covered input changes.
 * Side effects:
 * - Pure calculation.
 */
export function projectReassessmentLaw(
  evaluatedAt: Date,
  targetManifests: ReadonlyMap<string, LegalDependencyManifest>,
): string {
  return digestLegalDependency({
    evaluatedAt: evaluatedAt.toISOString().slice(0, 10),
    effectPolicyRevision: EFFECT_POLICY_REVISION,
    manifests: [...targetManifests]
      .sort(([a], [b]) => a.localeCompare(b, "en"))
      .map(([id, manifest]) => [
        id,
        manifest.dependencyDigest,
        manifest.completeness,
        [...manifest.incompleteReasons].sort(),
      ]),
  });
}
