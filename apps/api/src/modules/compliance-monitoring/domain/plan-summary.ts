import {
  REASSESSMENT_RULE_ACTIONS,
  type ReassessmentPreviewResponse,
} from "@lcsp/contracts/assessment-domain";
import type {
  CompliancePlanSummary,
  CompliancePlanSummaryLegal,
} from "@lcsp/contracts/compliance-monitoring";

/** What the legal-source read side knows about a changed document, when it can say. */
export interface LegalDocumentFacts {
  documentNumberRef: string | null;
  effectiveDate: string | null;
}

/**
 * Business purpose: Condense a reassessment preview into the advisory summary shown to the owner, so they can judge
 * what a change might cost before approving anything. The counts are candidates, never a guarantee.
 * Business rules:
 * - Potentially affected rules are plan entries whose action is anything but a plain revalidation; unchanged candidates
 *   are the revalidation entries.
 * - Review-required rules, rules the plan excludes for review, and unmapped rules set `hasReviewOrUnmappedRules`; such
 *   a plan is never executed automatically.
 * - Only repositories whose commit actually moved are listed, with the exact commits the plan pinned.
 * - Legal changes are listed per provision group with the number of affected rules; the document reference falls back
 *   to the stored document id and the effective date to null when no legal-source read result is supplied.
 * Execution flow:
 * 1. Count plan entries by action.
 * 2. Detect review and unmapped rules.
 * 3. List changed repositories and grouped legal changes.
 * Failure cases:
 * - None; a plan without legal impact (a full reassessment) counts every selected rule as potentially affected.
 * Side effects:
 * - Pure; no persistence.
 */
export function summarizePlan(input: {
  response: ReassessmentPreviewResponse;
  estimatedCredits: number | null;
  legalDocuments?: ReadonlyMap<string, LegalDocumentFacts>;
}): CompliancePlanSummary {
  const { plan, estimatedRulesToExecute } = input.response;
  const impact = plan.legalImpact;
  const rulePlan = impact?.rulePlan ?? [];
  const unchangedCandidates = rulePlan.filter(
    (entry) => entry.action === REASSESSMENT_RULE_ACTIONS.REVALIDATE,
  ).length;
  const potentiallyAffected = impact
    ? rulePlan.length - unchangedCandidates
    : plan.selectedRules.length;
  const hasReviewOrUnmappedRules =
    plan.unmappedRules.length > 0 ||
    (impact?.reviewRules.length ?? 0) > 0 ||
    rulePlan.some(
      (entry) => entry.action === REASSESSMENT_RULE_ACTIONS.REQUIRES_REVIEW,
    );

  const summary: CompliancePlanSummary = {
    potentiallyAffected,
    unchangedCandidates,
    estimatedRulesToExecute,
    hasReviewOrUnmappedRules,
    estimatedCredits: input.estimatedCredits,
    repositories: plan.repositories
      .filter((repository) => repository.changed)
      .map((repository) => ({
        repositoryKey: repository.repositoryKey,
        repositoryFullName: repository.repositoryFullName,
        previousCommit: repository.previousCommit,
        targetCommit: repository.targetCommit,
      })),
  };
  const legal = groupLegalChanges(
    impact?.changes ?? [],
    input.legalDocuments ?? new Map(),
  );
  if (legal.length > 0) summary.legal = legal;
  return summary;
}

/**
 * Business purpose: Group changed legal provisions by document and locator so the owner sees one line per changed
 * provision with how many rules it touches.
 * Business rules:
 * - A rule counts once per provision even when it is listed under several change types.
 * - Output order follows the first appearance of each provision, so it is stable.
 * Execution flow:
 * 1. Collect the distinct affected rule ids per document and locator.
 * 2. Attach the document facts when known.
 * Failure cases:
 * - None; an empty change list gives an empty result.
 * Side effects:
 * - Pure; no persistence.
 */
function groupLegalChanges(
  changes: ReadonlyArray<{
    documentId: string;
    locator: string;
    affectedRuleIds: string[];
  }>,
  documents: ReadonlyMap<string, LegalDocumentFacts>,
): CompliancePlanSummaryLegal[] {
  const groups = new Map<
    string,
    { documentId: string; locator: string; rules: Set<string> }
  >();
  for (const change of changes) {
    const key = JSON.stringify([change.documentId, change.locator]);
    const group = groups.get(key) ?? {
      documentId: change.documentId,
      locator: change.locator,
      rules: new Set<string>(),
    };
    for (const ruleId of change.affectedRuleIds) group.rules.add(ruleId);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => {
    const facts = documents.get(group.documentId);
    return {
      documentNumberRef: facts?.documentNumberRef ?? group.documentId,
      locator: group.locator,
      effectiveDate: facts?.effectiveDate ?? null,
      affectedRuleCount: group.rules.size,
    };
  });
}
