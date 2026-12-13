import {
  REASSESSMENT_SCOPE_TYPES,
  RULE_AUDIT_SCOPE_MODES,
  type ReassessmentScopeType,
} from "@lcsp/contracts/assessment-domain";

export interface RuleIdentity {
  assessmentRuleId: string;
  assessmentRuleVersion: string;
}

export interface ReassessmentRuleMapping {
  scopeMode: (typeof RULE_AUDIT_SCOPE_MODES)[keyof typeof RULE_AUDIT_SCOPE_MODES];
  /** Target-catalog identities (id + TARGET version), in target catalog order. */
  selectedRules: RuleIdentity[];
  /** Requested identities with no counterpart in the target Rule Set; they keep their base version. */
  unmappedRules: RuleIdentity[];
  /** Selected rules whose version differs between what was requested and the target catalog. */
  versionChangedRuleCount: number;
}

/**
 * Business purpose: Translate the customer's rule scope from the base Rule Set onto the target Rule Set,
 * so a legal reassessment never silently audits fewer rules than the customer expects.
 * Business rules:
 * - FULL_CATALOG means the whole target catalog regardless of earlier selections.
 * - Rules are matched by stable assessmentRuleId; the audit always runs the TARGET version of a matched rule.
 * - A requested rule with no counterpart is reported as unmapped and is never dropped silently or substituted.
 * - Selected rules follow the target catalog's order so the frozen request is deterministic.
 * Execution flow:
 * 1. Choose the requested rules for the scope type (previous selection or custom list) and de-duplicate by id.
 * 2. Match each against the target catalog; collect unmapped ones and count version changes.
 * 3. Order matched rules by target catalog order.
 * Failure cases:
 * - None thrown; an empty result is for the caller to reject as an invalid request.
 * Side effects:
 * - Pure calculation.
 */
export function mapReassessmentRules(input: {
  scopeType: ReassessmentScopeType;
  previousSelected: ReadonlyArray<RuleIdentity>;
  customRules: ReadonlyArray<RuleIdentity>;
  targetCatalog: ReadonlyArray<RuleIdentity>;
}): ReassessmentRuleMapping {
  if (input.scopeType === REASSESSMENT_SCOPE_TYPES.FULL_CATALOG) {
    return {
      scopeMode: RULE_AUDIT_SCOPE_MODES.FULL_RULE_SET,
      selectedRules: input.targetCatalog.map(identity),
      unmappedRules: [],
      versionChangedRuleCount: 0,
    };
  }
  const requestedSource =
    input.scopeType === REASSESSMENT_SCOPE_TYPES.CUSTOM
      ? input.customRules
      : input.previousSelected;
  const requested = new Map<string, RuleIdentity>();
  for (const rule of requestedSource) {
    if (!requested.has(rule.assessmentRuleId)) {
      requested.set(rule.assessmentRuleId, rule);
    }
  }
  const targetIds = new Set(
    input.targetCatalog.map((rule) => rule.assessmentRuleId),
  );
  const unmappedRules: RuleIdentity[] = [];
  for (const [id, rule] of requested) {
    if (!targetIds.has(id)) unmappedRules.push(identity(rule));
  }
  const selectedRules: RuleIdentity[] = [];
  let versionChangedRuleCount = 0;
  for (const target of input.targetCatalog) {
    const wanted = requested.get(target.assessmentRuleId);
    if (!wanted) continue;
    selectedRules.push(identity(target));
    if (wanted.assessmentRuleVersion !== target.assessmentRuleVersion) {
      versionChangedRuleCount += 1;
    }
  }
  return {
    scopeMode: RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
    selectedRules,
    unmappedRules,
    versionChangedRuleCount,
  };
}

/**
 * Business purpose: Copy only the identifying fields of a rule so planned scopes never carry catalog extras.
 * Business rules:
 * - A rule identity is exactly its id and version, matching the audit-submit contract.
 * Execution flow:
 * 1. Return a new object with the id and version.
 * Failure cases:
 * - None; any rule produces an identity.
 * Side effects:
 * - Pure copy with no persistence.
 */
function identity(rule: RuleIdentity): RuleIdentity {
  return {
    assessmentRuleId: rule.assessmentRuleId,
    assessmentRuleVersion: rule.assessmentRuleVersion,
  };
}
