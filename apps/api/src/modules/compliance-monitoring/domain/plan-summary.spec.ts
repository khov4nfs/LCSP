import {
  REASSESSMENT_RULE_ACTIONS,
  type ReassessmentPreviewResponse,
} from "@lcsp/contracts/assessment-domain";

import { summarizePlan } from "./plan-summary.js";

const entry = (
  assessmentRuleId: string,
  action: keyof typeof REASSESSMENT_RULE_ACTIONS,
) => ({
  assessmentRuleId,
  action: REASSESSMENT_RULE_ACTIONS[action],
  reasons: [],
  changedComponents: [],
  needsHumanReview: false,
  targetDependencyDigest: null,
  baseDecisionId: null,
});

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);

/** Only the parts of a preview response the summary reads. */
function response(overrides: {
  rulePlan?: ReturnType<typeof entry>[];
  reviewRules?: Array<{
    assessmentRuleId: string;
    assessmentRuleVersion: string;
  }>;
  unmappedRules?: Array<{
    assessmentRuleId: string;
    assessmentRuleVersion: string;
  }>;
  changes?: Array<{
    documentId: string;
    locator: string;
    type: string;
    affectedRuleIds: string[];
  }>;
  withoutImpact?: boolean;
}): ReassessmentPreviewResponse {
  const rulePlan = overrides.rulePlan ?? [];
  return {
    planId: "11111111-1111-4111-8111-111111111111",
    planDigest: `sha256:${"0".repeat(64)}`,
    expiresAt: "2026-12-18T00:00:00.000Z",
    selectedRuleCount: rulePlan.length,
    estimatedRulesToExecute: 3,
    plan: {
      repositories: [
        {
          repositoryKey: "web",
          repositoryFullName: "acme/web",
          previousCommit: COMMIT_A,
          targetCommit: COMMIT_B,
          changed: true,
        },
        {
          repositoryKey: "api",
          repositoryFullName: "acme/api",
          previousCommit: COMMIT_A,
          targetCommit: COMMIT_A,
          changed: false,
        },
      ],
      selectedRules: rulePlan.map((rule) => ({
        assessmentRuleId: rule.assessmentRuleId,
        assessmentRuleVersion: "1",
      })),
      unmappedRules: overrides.unmappedRules ?? [],
      ...(overrides.withoutImpact
        ? {}
        : {
            legalImpact: {
              rulePlan,
              reviewRules: overrides.reviewRules ?? [],
              changes: overrides.changes ?? [],
            },
          }),
    },
  } as unknown as ReassessmentPreviewResponse;
}

describe("summarizePlan", () => {
  it("counts non-revalidation entries as potentially affected and revalidation as unchanged candidates", () => {
    const summary = summarizePlan({
      response: response({
        rulePlan: [
          ...["r1", "r2", "r3"].map((id) => entry(id, "REVALIDATE")),
          entry("r4", "REEVALUATE"),
          entry("r5", "REINVESTIGATE"),
        ],
      }),
      estimatedCredits: 12,
    });
    expect(summary).toMatchObject({
      potentiallyAffected: 2,
      unchangedCandidates: 3,
      estimatedRulesToExecute: 3,
      hasReviewOrUnmappedRules: false,
      estimatedCredits: 12,
    });
    expect(summary.legal).toBeUndefined();
  });

  it("lists only repositories whose commit moved, with the pinned commits", () => {
    const summary = summarizePlan({
      response: response({ rulePlan: [entry("r1", "REVALIDATE")] }),
      estimatedCredits: null,
    });
    expect(summary.repositories).toEqual([
      {
        repositoryKey: "web",
        repositoryFullName: "acme/web",
        previousCommit: COMMIT_A,
        targetCommit: COMMIT_B,
      },
    ]);
    expect(summary.estimatedCredits).toBeNull();
  });

  it("flags review-required entries, review rules and unmapped rules", () => {
    expect(
      summarizePlan({
        response: response({ rulePlan: [entry("r1", "REQUIRES_REVIEW")] }),
        estimatedCredits: 1,
      }).hasReviewOrUnmappedRules,
    ).toBe(true);
    expect(
      summarizePlan({
        response: response({
          rulePlan: [entry("r1", "REVALIDATE")],
          reviewRules: [{ assessmentRuleId: "r9", assessmentRuleVersion: "1" }],
        }),
        estimatedCredits: 1,
      }).hasReviewOrUnmappedRules,
    ).toBe(true);
    expect(
      summarizePlan({
        response: response({
          rulePlan: [entry("r1", "REVALIDATE")],
          unmappedRules: [
            { assessmentRuleId: "r8", assessmentRuleVersion: "1" },
          ],
        }),
        estimatedCredits: 1,
      }).hasReviewOrUnmappedRules,
    ).toBe(true);
  });

  it("groups legal changes per provision with distinct affected rules and falls back to the document id", () => {
    const summary = summarizePlan({
      response: response({
        rulePlan: [entry("r1", "REEVALUATE")],
        changes: [
          {
            documentId: "doc-1",
            locator: "Điều 5",
            type: "MODIFIED",
            affectedRuleIds: ["r1", "r2"],
          },
          {
            documentId: "doc-1",
            locator: "Điều 5",
            type: "ADDED",
            affectedRuleIds: ["r2", "r3"],
          },
          {
            documentId: "doc-2",
            locator: "Điều 9",
            type: "MODIFIED",
            affectedRuleIds: ["r1"],
          },
        ],
      }),
      estimatedCredits: 4,
      legalDocuments: new Map([
        [
          "doc-2",
          { documentNumberRef: "13/2023/NĐ-CP", effectiveDate: "2023-07-01" },
        ],
      ]),
    });
    expect(summary.legal).toEqual([
      {
        documentNumberRef: "doc-1",
        locator: "Điều 5",
        effectiveDate: null,
        affectedRuleCount: 3,
      },
      {
        documentNumberRef: "13/2023/NĐ-CP",
        locator: "Điều 9",
        effectiveDate: "2023-07-01",
        affectedRuleCount: 1,
      },
    ]);
  });

  it("treats every selected rule of a plan without legal impact as potentially affected", () => {
    const summary = summarizePlan({
      response: {
        ...response({
          rulePlan: [entry("r1", "REVALIDATE")],
          withoutImpact: true,
        }),
        selectedRuleCount: 1,
      },
      estimatedCredits: 0,
    });
    expect(summary).toMatchObject({
      potentiallyAffected: 1,
      unchangedCandidates: 0,
    });
  });
});
