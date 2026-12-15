import { HttpStatus } from "@nestjs/common";
import { Prisma, AgentExecutionState as A } from "@prisma/client";
import { z } from "zod";
import {
  LEGAL_RULE_CATALOG_ERRORS as E,
  LEGAL_RULE_VALIDATION_ISSUES as ISSUE,
  ASSESSMENT_RULE_IMPORT_DEFAULT_ANALYSIS,
  preparationRuleOutputSchema,
  type AssessmentRuleImportItem,
  type PreparationRuleInput,
  type PreparationRuleOutput,
} from "@lcsp/contracts/legal-rule-catalog";
import {
  LEGAL_REQUIREMENT_COVERAGE_STATES,
  PREPARATION_SCOPE_REVIEW_REQUIRED_REASON_PREFIX,
  declaresApplicabilityScope,
} from "@lcsp/contracts/compliance-rule-set";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { canonicalJson } from "../../../assessment/domain/domain-ids.js";
import { matchesCurrentPreparationInput } from "./legal-rule-catalog-shared.js";
import { validateAssessmentRuleBindings } from "../../../compliance-rule-set/domain/compliance-rule-set-integrity.validator.js";
import { selectedScopeKey } from "../../../compliance-rule-set/infrastructure/persistence/selected-scope-authority.js";

// Why: Activation and import must validate the same persisted selected-output contract.
// How: Keep normalization, replay comparison, and structural checks in one pure module.
// Invariant: No handler can bypass source-reference and parent-binding validation.
/**
 * Business purpose: Categorize an invalid selected result without disclosing the authoring schema.
 * Business rules:
 * - Only canonical public issue codes leave the API; exact paths and authored values stay private.
 * Execution flow:
 * 1. Map a server-side validation path to a bounded public issue category.
 * 2. Return the catalog result rejection with that category and request correlation.
 * Failure cases:
 * - Always rejects settlement with HTTP 422 so the worker can record a failed attempt.
 * Side effects:
 * - Throws a typed problem without changing run state.
 */
export function rejectSelectedOutput(
  cid: string,
  issues: string,
  code:
    typeof E.RESULT_INVALID | typeof E.SCOPE_REVIEW_REQUIRED = E.RESULT_INVALID,
): never {
  if (code === E.SCOPE_REVIEW_REQUIRED) {
    throw problemException(code, cid, {
      status: HttpStatus.UNPROCESSABLE_ENTITY,
      meta: { issues },
    });
  }
  // Why: Nested paths reveal the shape and positions of internal AI output collections.
  // How: Collapse field paths into stable, allowlisted contract categories before creating the problem.
  // Invariant: The response never includes the raw path, array index, or submitted value.
  const issueCode = /sourceRefs|toSourceRef/u.test(issues)
    ? ISSUE.SOURCE_REFERENCE_INVALID
    : /legalRequirementIds|fromLegalRequirementId|toLegalRequirementId/u.test(
          issues,
        )
      ? ISSUE.REQUIREMENT_LINK_INVALID
      : /applicabilityConditions|applicabilityMode/u.test(issues)
        ? ISSUE.APPLICABILITY_INVALID
        : /legalRequirementId|assessmentRuleId|relationId/u.test(issues)
          ? ISSUE.IDENTITY_INVALID
          : ISSUE.OUTPUT_INVALID;
  throw problemException(code, cid, {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    meta: { issueCode },
  });
}

/**
 * Business purpose: Turn one externally authored import item into the same selected-rule output an agent would have produced.
 * Business rules:
 * - Investigation hints the import does not carry are stored empty; server-derived prose is never supplied by the author.
 * - The shared selected-output contract decides validity; the import adds no legal interpretation.
 * Execution flow:
 * 1. Fill the fixed analysis note and empty investigation hints.
 * 2. Parse through the shared output contract, which derives intent, guidance and context relations.
 * Failure cases:
 * - A contract violation is rejected as RESULT_INVALID with a public issue category; authored values and paths are never echoed.
 * Side effects:
 * - Pure normalization; nothing is persisted.
 */
export function normalizeImportItem(
  item: AssessmentRuleImportItem,
  index: number,
  cid: string,
): PreparationRuleOutput {
  const parsed = preparationRuleOutputSchema.safeParse({
    analysis: item.analysis ?? ASSESSMENT_RULE_IMPORT_DEFAULT_ANALYSIS,
    legalRequirements: item.legalRequirements,
    contextRelations: item.contextRelations,
    assessmentRules: item.assessmentRules.map((rule) => ({
      investigationGoals: [],
      startingNodeTypes: [],
      targetNodeTypes: [],
      edgeStrategies: [],
      graphQueries: [],
      keywords: [],
      commonApis: [],
      commonLibraries: [],
      patterns: [],
      supportingEvidence: [],
      negativeEvidence: [],
      ...rule,
    })),
  });
  if (!parsed.success)
    rejectSelectedOutput(
      cid,
      `items.${index}.${parsed.error.issues[0]?.path.join(".") ?? "output"}`,
    );
  return parsed.data;
}

/**
 * Business purpose: Recognize an import that would only repeat the rule's current prepared result, so re-running an import never creates noise revisions.
 * Business rules:
 * - Only a SUCCEEDED current result built from the same pinned input counts as identical.
 * - Identity is the legal material of the result (source, obligations, context, criteria and evidence), the same projection reviewers approve. Search hints and non-normative analysis never make a result different, so a Preparation run and an import of the same rule replace each other without noise revisions.
 * - A declared main group is presentation metadata outside the legal-material key; a different declared group still counts as a change so re-importing a corrected group records a new revision. An output that declares no group never changes the stored group.
 * - Declared investigation goals and criterion investigation focus follow the same rule: they steer the repository search and never alter legal material, but a re-import that declares different ones is a deliberate correction and records a new revision. An output that declares none never changes the stored hints.
 * Execution flow:
 * 1. Compare the current result's input fingerprint and run state.
 * 2. Parse the stored output, compare the declared main groups and declared investigation hints, then compare its material key with the incoming output's.
 * Failure cases:
 * - No current result, a different input, a non-succeeded run, an unreadable stored output or different legal material is not identical.
 * Side effects:
 * - Pure comparison; nothing is persisted.
 */
export function isIdenticalCurrentResult(
  last: {
    inputFingerprint: string;
    inputSnapshot?: Prisma.JsonValue;
    output: Prisma.JsonValue | null;
    preparationRun: { executionState: A };
  },
  fingerprint: string,
  input: PreparationRuleInput,
  output: PreparationRuleOutput,
): boolean {
  if (
    (last.inputFingerprint !== fingerprint &&
      !matchesCurrentPreparationInput(
        {
          inputSnapshot: last.inputSnapshot,
          inputFingerprint: last.inputFingerprint,
        },
        input,
      )) ||
    last.preparationRun.executionState !== A.SUCCEEDED ||
    !last.output
  )
    return false;
  const stored = preparationRuleOutputSchema.safeParse(last.output);
  if (!stored.success) return false;
  // The scope key ignores presentation metadata, so a declared main group is compared on its own:
  // an output that declares a different group is a real change, one that declares none keeps the stored group.
  const storedGroups = new Map(
    stored.data.assessmentRules.map((rule) => [
      rule.assessmentRuleId,
      rule.mainGroup,
    ]),
  );
  const sameDeclaredGroups = output.assessmentRules.every(
    (rule) =>
      rule.mainGroup === undefined ||
      storedGroups.get(rule.assessmentRuleId) === rule.mainGroup,
  );
  const storedRules = new Map(
    stored.data.assessmentRules.map((rule) => [rule.assessmentRuleId, rule]),
  );
  const sameDeclaredHints = output.assessmentRules.every((rule) => {
    const before = storedRules.get(rule.assessmentRuleId);
    if (!before) return true;
    const goalsMatch =
      !rule.investigationGoals?.length ||
      JSON.stringify(rule.investigationGoals) ===
        JSON.stringify(before.investigationGoals ?? []);
    const beforeFocus = new Map(
      before.criteria.map((c) => [c.criterionId, c.investigationFocus]),
    );
    return (
      goalsMatch &&
      rule.criteria.every(
        (c) =>
          !c.investigationFocus ||
          beforeFocus.get(c.criterionId) === c.investigationFocus,
      )
    );
  });
  return (
    sameDeclaredGroups &&
    sameDeclaredHints &&
    selectedScopeKey(input, stored.data) === selectedScopeKey(input, output)
  );
}

/**
 * Business purpose: Validate selected preparation structure and provenance without deciding legal applicability.
 * Business rules:
 * - References stay within pinned chunks; AssessmentRule parents must be present, assessable and uniquely identified.
 * Execution flow:
 * 1. Parse canonical downstream contracts
 * 2. Verify unique identities, source allowlist and parent links.
 * Failure cases:
 * - Invalid structure, duplicates, foreign sources or missing/non-assessable parents return RESULT_INVALID with an allowlisted issue category.
 * Side effects:
 * - Pure validation; no semantic decision, publication or model work.
 */
export function validateSelectedOutput(
  input: PreparationRuleInput,
  rawOutput: z.infer<typeof preparationRuleOutputSchema>,
  cid: string,
  retainUnresolvedDraft = false,
): void {
  const parsed = preparationRuleOutputSchema.safeParse(rawOutput);
  if (!parsed.success) rejectSelectedOutput(cid, "output");
  // The schema trims coverage reasons; all guards must inspect the same canonical
  // values, including callers that invoke this validator without a parsed DTO.
  const output = parsed.data;
  // Check ambiguity before other structural defects can route the draft into repair.
  const unresolvedIndex = output.legalRequirements.findIndex((rule) =>
    rule.coverage.nonAssessableReason?.startsWith(
      PREPARATION_SCOPE_REVIEW_REQUIRED_REASON_PREFIX,
    ),
  );
  if (unresolvedIndex !== -1 && !retainUnresolvedDraft)
    rejectSelectedOutput(
      cid,
      `output.legalRequirements.${unresolvedIndex}.coverage.nonAssessableReason`,
      E.SCOPE_REVIEW_REQUIRED,
    );
  // A structurally valid but unauthorized normative candidate may be retained as a failed
  // review draft, even when the model did not emit its own ambiguity marker.
  if (retainUnresolvedDraft && !output.legalRequirements.length)
    rejectSelectedOutput(cid, "output.legalRequirements");
  const requirements = new Map(
    output.legalRequirements.map((rule) => [rule.legalRequirementId, rule]),
  );
  const assessmentIds = new Set(
    output.assessmentRules.map((rule) => rule.assessmentRuleId),
  );
  const relationIds = new Set(
    output.contextRelations.map((edge) => edge.relationId),
  );
  if (requirements.size !== output.legalRequirements.length)
    rejectSelectedOutput(cid, "output.legalRequirements.legalRequirementId");
  if (assessmentIds.size !== output.assessmentRules.length)
    rejectSelectedOutput(cid, "output.assessmentRules.assessmentRuleId");
  if (relationIds.size !== output.contextRelations.length)
    rejectSelectedOutput(cid, "output.contextRelations.relationId");
  const allowed = new Set(
    input.citations.map((ref) =>
      canonicalJson([ref.documentId, ref.locator, ref.contentSha256]),
    ),
  );
  // Why: An import may address a rule by its stable legalRuleId, which the author knows, instead of the catalog row id.
  // How: Identities may carry either the row-id prefix or the legalRuleId prefix of the same rule.
  // Invariant: An identity can never carry another rule's prefix, so rules cannot collide.
  const prefixes = [`${input.ruleId}:`, `${input.legalRuleId}:`];
  /**
   * Business purpose: Keep every authored identity owned by exactly the rule it is authored for.
   * Business rules:
   * - An identity must start with this rule's catalog row id or its legalRuleId, never another rule's.
   * Execution flow:
   * 1. Compare the identity with both accepted prefixes.
   * Failure cases:
   * - A foreign or unprefixed identity is not accepted; the caller rejects it as an invalid result.
   * Side effects:
   * - Pure check; nothing is persisted.
   */
  const hasPrefix = (identity: string) =>
    prefixes.some((prefix) => identity.startsWith(prefix));
  for (const [index, rule] of output.legalRequirements.entries()) {
    const path = `output.legalRequirements.${index}`;
    if (!hasPrefix(rule.legalRequirementId))
      rejectSelectedOutput(cid, `${path}.legalRequirementId`);
    if (!rule.operativePropositions?.length)
      rejectSelectedOutput(cid, `${path}.operativePropositions`);
    if (
      !declaresApplicabilityScope(
        rule.coverage.state,
        rule.applicabilityConditions,
        rule.applicabilityMode,
      )
    )
      rejectSelectedOutput(
        cid,
        `${path}.applicabilityConditions,${path}.applicabilityMode`,
      );
    const own = new Set(rule.sourceRefs.map((ref) => canonicalJson(ref)));
    if (
      rule.operativePropositions.some((proposition) =>
        proposition.sourceRefs.some((ref) => !own.has(canonicalJson(ref))),
      )
    )
      rejectSelectedOutput(cid, `${path}.operativePropositions.sourceRefs`);
  }
  for (const collection of ["legalRequirements", "assessmentRules"] as const) {
    for (const [index, rule] of output[collection].entries()) {
      if (
        !rule.sourceRefs.length ||
        rule.sourceRefs.some(
          (ref) =>
            !allowed.has(
              canonicalJson([ref.documentId, ref.locator, ref.contentSha256]),
            ),
        )
      )
        rejectSelectedOutput(cid, `output.${collection}.${index}.sourceRefs`);
    }
  }
  for (const [index, edge] of output.contextRelations.entries()) {
    if (
      !hasPrefix(edge.relationId) ||
      !requirements.has(edge.fromLegalRequirementId) ||
      (edge.toLegalRequirementId &&
        !requirements.has(edge.toLegalRequirementId)) ||
      (edge.toSourceRef &&
        !allowed.has(
          canonicalJson([
            edge.toSourceRef.documentId,
            edge.toSourceRef.locator,
            edge.toSourceRef.contentSha256,
          ]),
        ))
    )
      rejectSelectedOutput(cid, `output.contextRelations.${index}`);
  }
  for (const [index, rule] of output.assessmentRules.entries()) {
    const path = `output.assessmentRules.${index}`;
    if (!hasPrefix(rule.assessmentRuleId))
      rejectSelectedOutput(cid, `${path}.assessmentRuleId`);
    if (
      rule.legalRequirementIds.some(
        (id) =>
          !requirements.has(id) ||
          requirements.get(id)!.coverage.state ===
            LEGAL_REQUIREMENT_COVERAGE_STATES.NON_ASSESSABLE,
      )
    )
      rejectSelectedOutput(cid, `${path}.legalRequirementIds`);
  }
  const unaccounted = firstUnaccountedRequirementSource(output);
  if (unaccounted !== null)
    rejectSelectedOutput(
      cid,
      `output.legalRequirements.${unaccounted}.sourceRefs`,
    );
  if (validateAssessmentRuleBindings(output).length)
    rejectSelectedOutput(cid, "output.assessmentRules");
}

/**
 * Business purpose: Catch, at authoring time, a cited provision that activation would later refuse to publish.
 * Business rules:
 * - Every sourceRef of a requirement must be used by one of its operative propositions or by a typed context relation from that requirement (to a pinned source or to another requirement's operative sources).
 * - A lead-in or parent provision that only qualifies the duty is declared as a context relation, never left as a bare citation.
 * - This is the same accounting rule publication enforces; it decides structure only, never legal meaning.
 * Execution flow:
 * 1. Collect, per requirement, the sources its operative propositions and its outgoing context relations account for.
 * 2. Return the index of the first requirement that cites a source outside that set.
 * Failure cases:
 * - Returns null when every citation is accounted for; the caller rejects the output otherwise.
 * Side effects:
 * - Pure check; nothing is persisted.
 */
function firstUnaccountedRequirementSource(
  output: PreparationRuleOutput,
): number | null {
  /**
   * Business purpose: Identify a cited provision independently of its content hash.
   * Business rules:
   * - Two references to the same document and locator account for the same provision.
   * Execution flow:
   * 1. Combine documentId and locator into one canonical key.
   * Failure cases:
   * - None; every reference has both parts.
   * Side effects:
   * - Pure; nothing is persisted.
   */
  const key = (ref: { documentId: string; locator: string }) =>
    canonicalJson([ref.documentId, ref.locator]);
  const operativeByRequirement = new Map(
    output.legalRequirements.map((rule) => [
      rule.legalRequirementId,
      (rule.operativePropositions ?? []).flatMap((proposition) =>
        proposition.sourceRefs.map(key),
      ),
    ]),
  );
  const contextByRequirement = new Map<string, Set<string>>();
  for (const edge of output.contextRelations) {
    const refs = edge.toSourceRef
      ? [key(edge.toSourceRef)]
      : (operativeByRequirement.get(edge.toLegalRequirementId ?? "") ?? []);
    const accounted =
      contextByRequirement.get(edge.fromLegalRequirementId) ??
      new Set<string>();
    for (const ref of refs) accounted.add(ref);
    contextByRequirement.set(edge.fromLegalRequirementId, accounted);
  }
  const index = output.legalRequirements.findIndex((rule) => {
    const operative = new Set(
      operativeByRequirement.get(rule.legalRequirementId),
    );
    const context = contextByRequirement.get(rule.legalRequirementId);
    return rule.sourceRefs.some(
      (ref) => !operative.has(key(ref)) && !context?.has(key(ref)),
    );
  });
  return index === -1 ? null : index;
}
