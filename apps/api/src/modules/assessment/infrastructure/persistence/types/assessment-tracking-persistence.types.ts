import type { Prisma } from "@prisma/client";
import type { TrackingFreshnessStatus } from "@lcsp/contracts/assessment-domain";

export type FilteredTrackingReportPagePayload = {
  total: number;
  items: Array<{
    assessmentId: string;
    artifactId: string;
    createdAt: string;
    freshnessStatus: TrackingFreshnessStatus;
    observedAt: string | null;
  }>;
};

export type TrackingObligationAggregatePayload = {
  total: number;
  evaluationSummary: {
    evaluatedAssessmentCount: number;
    notEvaluatedAssessmentCount: number;
  };
  items: Array<{
    ruleSetVersionId: string;
    ruleSetVersion: string | null;
    assessmentRuleId: string;
    concept: string;
    compliantCount: number;
    nonCompliantCount: number;
    notApplicableCount: number;
    unresolvedCount: number;
    affectedAssessmentCount: number;
    previewAssessmentIds: string[];
  }>;
};

// Preserve the selected metadata projection at the persistence boundary instead of propagating an untyped delegate result.
export type TrackingObligationRuleMetadata = Prisma.AssessmentRuleGetPayload<{
  select: {
    ruleSetVersionId: true;
    assessmentRuleId: true;
    contract: true;
    legalRequirementLinks: {
      select: { legalRequirement: { select: { qualifiers: true } } };
    };
  };
}>;
