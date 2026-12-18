import {
  REASSESSMENT_RULE_ACTIONS,
  type ReassessmentPreviewResponse,
} from "@lcsp/contracts/assessment-domain";

export const COMMIT_A = "a".repeat(40);
export const COMMIT_B = "b".repeat(40);

export function planEntry(
  assessmentRuleId: string,
  action: keyof typeof REASSESSMENT_RULE_ACTIONS,
) {
  return {
    assessmentRuleId,
    action: REASSESSMENT_RULE_ACTIONS[action],
    reasons: [],
    changedComponents: [],
    needsHumanReview: false,
    targetDependencyDigest: null,
    baseDecisionId: null,
  };
}

/** Only the parts of a preview response the monitoring services read. */
export function previewResponse(
  options: {
    rulePlan?: ReturnType<typeof planEntry>[];
    estimatedRulesToExecute?: number;
    reviewRules?: Array<{
      assessmentRuleId: string;
      assessmentRuleVersion: string;
    }>;
    changes?: Array<{
      documentId: string;
      locator: string;
      type: string;
      affectedRuleIds: string[];
    }>;
    planId?: string;
  } = {},
): ReassessmentPreviewResponse {
  const rulePlan = options.rulePlan ?? [
    planEntry("r1", "REVALIDATE"),
    planEntry("r2", "REVALIDATE"),
    planEntry("r3", "REEVALUATE"),
  ];
  return {
    planId: options.planId ?? "22222222-2222-4222-8222-222222222222",
    planDigest: `sha256:${"0".repeat(64)}`,
    expiresAt: "2026-12-19T00:00:00.000Z",
    selectedRuleCount: rulePlan.length,
    estimatedRulesToExecute: options.estimatedRulesToExecute ?? 2,
    plan: {
      // Summary tests resolve publication facts within this exact source version.
      legalSourceVersionId: "legal-source-1",
      repositories: [
        {
          repositoryKey: "api",
          repositoryFullName: "acme/api",
          previousCommit: COMMIT_A,
          targetCommit: COMMIT_B,
          changed: true,
        },
      ],
      selectedRules: rulePlan.map((rule) => ({
        assessmentRuleId: rule.assessmentRuleId,
        assessmentRuleVersion: "1",
      })),
      unmappedRules: [],
      legalImpact: {
        rulePlan,
        reviewRules: options.reviewRules ?? [],
        changes: options.changes ?? [],
      },
    },
  } as unknown as ReassessmentPreviewResponse;
}
