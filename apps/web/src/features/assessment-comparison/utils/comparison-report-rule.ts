import {
  buildAssessmentReportPresentation,
  type AssessmentFinalReportArtifactVersioned,
} from "@lcsp/contracts/assessment-report";
import type { ComparisonDecisionDetail } from "@lcsp/contracts/assessment-domain";

/**
 * Business purpose:
 * Show the supporting details for a rule from the same published report used to compute its comparison verdict.
 * Business rules:
 * - Require the pinned assessment and artifact IDs and look up the exact rule ID for that side. A replacement may have a different ID on the other side.
 * Execution flow:
 * 1. Confirm both artifact identifiers.
 * 2. Build the existing report presentation and select the exact obligation detail.
 * 3. Resolve cited evidence to its repository within that report.
 * Failure cases:
 * - Mismatched pins, legacy artifacts without obligation details, and missing rules return no detail.
 * Side effects:
 * - Read-only projection of the authorized report artifact.
 */
export function findComparisonReportRule(
  artifact: AssessmentFinalReportArtifactVersioned,
  assessmentId: string,
  artifactId: string,
  ruleId: string,
) {
  if (
    artifact.assessmentId !== assessmentId ||
    artifact.artifactId !== artifactId
  ) {
    return null;
  }
  const presentation = buildAssessmentReportPresentation(artifact);
  if (!("obligationDetails" in presentation)) return null;
  const rule = presentation.obligationDetails.find(
    (detail) => detail.assessmentRuleId === ruleId,
  );
  if (!rule) return null;
  // The published report pins the original accepted decision, including applicability findings.
  const publishedDecision =
    "ruleDetails" in artifact
      ? artifact.ruleDetails.find(
          (detail) => detail.assessmentRuleId === ruleId,
        )?.decision
      : undefined;

  // Identical file paths can belong to different repositories in a multi-repository assessment.
  const repositoryByEvidenceId = new Map<string, string>();
  if ("repositories" in presentation.header) {
    for (const repository of presentation.header.repositories) {
      for (const evidenceId of repository.evidenceIds) {
        repositoryByEvidenceId.set(evidenceId, repository.repositoryFullName);
      }
    }
  }
  return { rule, repositoryByEvidenceId, publishedDecision };
}

/**
 * Business purpose: Present published and provisional rule details with the same fields in each column.
 * Business rules:
 * - Preserve published rule descriptions, rationale, evidence and citations from the verified report presentation.
 * Execution flow:
 * 1. Project the rule's requirements and recorded findings.
 * 2. Pair each evidence item with its report repository label when available.
 * Failure cases:
 * - Evidence lacking a repository or locator remains visible without an invented location.
 * Side effects:
 * - Pure presentation mapping.
 */
export function projectComparisonReportDetail(
  detail: NonNullable<ReturnType<typeof findComparisonReportRule>>,
): Omit<
  ComparisonDecisionDetail,
  "assessmentId" | "assessmentRuleId" | "decisionId"
> {
  const { rule, repositoryByEvidenceId, publishedDecision } = detail;
  // Read outcomes from the canonical decision and use the report presentation only for criterion labels.
  const criterionStatements = new Map(
    rule.criterionDecisions.map(({ criterionId, statement }) => [
      criterionId,
      statement,
    ]),
  );
  return {
    concept: rule.concept,
    legalIntent: rule.legalIntent,
    applicabilityGuidance: rule.applicabilityGuidance,
    rationale: rule.rationale,
    requirements: rule.legalRequirements.map(({ proposition }) => proposition),
    findings: rule.observedFacts.map(({ statement }) => statement),
    criteria: (publishedDecision?.criteria ?? []).map(
      ({ criterionId, outcome, rationale, gap }) => ({
        criterionId,
        statement: criterionStatements.get(criterionId) ?? "",
        outcome,
        rationale,
        missingInformation: gap?.missingInformation ?? null,
      }),
    ),
    applicabilityFindings: (publishedDecision?.applicabilityBasis ?? []).map(
      ({ finding, rationale }) => ({
        finding,
        rationale,
      }),
    ),
    evidence: rule.evidence.map(({ evidenceId, safeLocator }) => ({
      evidenceId,
      safeLocator,
      repository: repositoryByEvidenceId.get(evidenceId) ?? null,
    })),
    legalReferences: rule.legalReferences.map(
      ({ documentId, documentTitle, locator }) => ({
        // Preserve the real document identity and show the title only when the pinned report supplies it.
        documentId,
        locator,
        ...(documentTitle ? { documentTitle } : {}),
      }),
    ),
  };
}
