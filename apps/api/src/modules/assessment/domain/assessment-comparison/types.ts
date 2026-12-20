import type {
  ChangeFactor,
  ComparisonSnapshotSource,
  RuleComparisonVerdict,
  RuleLineageRelationship,
  RuleLineageVerificationState,
} from "@lcsp/contracts/assessment-domain";

export interface RuleSnapshot {
  assessmentRuleId: string;
  assessmentRuleVersion: string;
  contentDigest: string;
  concept: string;
  mainGroup: string | null;
  /** Sorted. */
  legalRequirementIds: readonly string[];
  /** Sorted `documentId\u0000locator\u0000contentSha256` keys. */
  legalCitationKeys: readonly string[];
  inScope: boolean;
  /** NOT_RUN when the assessment holds no accepted decision for the rule. */
  verdict: RuleComparisonVerdict;
  /** The accepted decision that supplied a provisional verdict. Published reports pin their artifact instead. */
  liveDecisionId?: string;
}

export interface AttributionSide {
  repositoryPin: string; // repositorySetDigest ?? repositoryCommit
  legalSourceVersionId: string;
  ruleSetVersionId: string;
  ruleSetDigest: string;
  businessFactsDigest: string | null;
  models: readonly string[] | null; // sorted "provider/model"; null = unknown
  rootAgentVersion: string | null; // null = unknown
}

export interface ComparisonSnapshot {
  assessmentId: string;
  name: string;
  createdAt: string;
  snapshotSource: ComparisonSnapshotSource;
  reportArtifactId: string | null;
  reportDigest: string | null;
  /** Canonical digest used to pin the comparison: reportDigest for FINAL_REPORT, or live verdicts hash for LIVE_DECISIONS. */
  snapshotDigest: string;
  ruleSetVersionId: string;
  ruleSetVersion: string;
  ruleSetDigest: string;
  legalSourceVersionId: string;
  repositoryCommit: string;
  repositorySetDigest: string | null;
  scopeMode: string;
  attribution: AttributionSide;
  rules: readonly RuleSnapshot[];
}

export interface LineageEdge {
  sourceRuleId: string | null;
  targetRuleId: string | null;
  groupId: string | null;
  relationship: RuleLineageRelationship;
  verificationState: RuleLineageVerificationState;
}

export const RULE_MATCH_KINDS = {
  PAIR: "PAIR",
  BASE_ONLY: "BASE_ONLY",
  TARGET_ONLY: "TARGET_ONLY",
  GROUP: "GROUP",
} as const;
export type RuleMatchKind =
  (typeof RULE_MATCH_KINDS)[keyof typeof RULE_MATCH_KINDS];

export type RuleMatch =
  | {
      kind: typeof RULE_MATCH_KINDS.PAIR;
      base: RuleSnapshot;
      target: RuleSnapshot;
      relationship: RuleLineageRelationship;
    }
  | {
      kind: typeof RULE_MATCH_KINDS.BASE_ONLY;
      base: RuleSnapshot;
      relationship: RuleLineageRelationship;
    }
  | {
      kind: typeof RULE_MATCH_KINDS.TARGET_ONLY;
      target: RuleSnapshot;
      relationship: RuleLineageRelationship;
    }
  | {
      kind: typeof RULE_MATCH_KINDS.GROUP;
      groupId: string;
      base: readonly RuleSnapshot[];
      target: readonly RuleSnapshot[];
      relationship: RuleLineageRelationship;
      /** True when the group's edges are not admin/auto verified. */
      unverified: boolean;
    };

export type { ChangeFactor };
