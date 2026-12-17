import { z } from "zod";

// How the target commit relates to the base commit of a repository; only AHEAD is a linear increment.
export const COMMIT_RELATIONS = {
  IDENTICAL: "IDENTICAL",
  AHEAD: "AHEAD",
  BEHIND: "BEHIND",
  DIVERGED: "DIVERGED",
} as const;
export type CommitRelation =
  (typeof COMMIT_RELATIONS)[keyof typeof COMMIT_RELATIONS];

// Each reason makes a change set unusable as proof that nothing else changed.
export const CHANGE_SET_INCOMPLETE_REASONS = {
  PROVIDER_UNSUPPORTED: "PROVIDER_UNSUPPORTED",
  NON_LINEAR_HISTORY: "NON_LINEAR_HISTORY",
  FILE_LIMIT_REACHED: "FILE_LIMIT_REACHED",
  PAGINATION_TRUNCATED: "PAGINATION_TRUNCATED",
  PATCH_UNAVAILABLE: "PATCH_UNAVAILABLE",
  PROVIDER_ERROR: "PROVIDER_ERROR",
} as const;
export type ChangeSetIncompleteReason =
  (typeof CHANGE_SET_INCOMPLETE_REASONS)[keyof typeof CHANGE_SET_INCOMPLETE_REASONS];

// Deterministic classification of a changed file; UNKNOWN must never be treated as harmless.
export const CODE_CHANGE_CLASSES = {
  COSMETIC: "COSMETIC",
  NON_EXECUTABLE: "NON_EXECUTABLE",
  RENAMED_IDENTICAL: "RENAMED_IDENTICAL",
  SOURCE: "SOURCE",
  CONFIGURATION: "CONFIGURATION",
  DEPENDENCY: "DEPENDENCY",
  INFRASTRUCTURE: "INFRASTRUCTURE",
  UNKNOWN: "UNKNOWN",
} as const;
export type CodeChangeClass =
  (typeof CODE_CHANGE_CLASSES)[keyof typeof CODE_CHANGE_CLASSES];

export const CODE_RULE_VERDICTS = {
  CLEAN: "CLEAN",
  REBIND_REQUIRED: "REBIND_REQUIRED",
  IMPACTED: "IMPACTED",
  UNKNOWN: "UNKNOWN",
} as const;
export type CodeRuleVerdict =
  (typeof CODE_RULE_VERDICTS)[keyof typeof CODE_RULE_VERDICTS];

// OFF never consults code impact, SHADOW records it without acting, ENFORCED lets it gate reuse.
export const CODE_REUSE_MODES = {
  OFF: "OFF",
  SHADOW: "SHADOW",
  ENFORCED: "ENFORCED",
} as const;
export type CodeReuseMode =
  (typeof CODE_REUSE_MODES)[keyof typeof CODE_REUSE_MODES];

export const GRAPH_IMPACT_STATUSES = {
  NOT_REQUESTED: "NOT_REQUESTED",
  PENDING: "PENDING",
  RESOLVED: "RESOLVED",
  UNRESOLVED: "UNRESOLVED",
} as const;
export type GraphImpactStatus =
  (typeof GRAPH_IMPACT_STATUSES)[keyof typeof GRAPH_IMPACT_STATUSES];

// Bump whenever the code-impact classification table changes so stored plans are not reinterpreted.
export const CODE_IMPACT_POLICY_REVISION = "code-impact-v1";

// Code-derived reasons; the legal plan reasons include them so one plan entry can carry both kinds.
export const CODE_IMPACT_REASONS = {
  CODE_IMPACT_UNSCOPED: "CODE_IMPACT_UNSCOPED",
  CODE_IMPACT_UNKNOWN: "CODE_IMPACT_UNKNOWN",
  CODE_CONFIGURATION_CHANGED: "CODE_CONFIGURATION_CHANGED",
  CODE_DEPENDENCY_CHANGED: "CODE_DEPENDENCY_CHANGED",
  CODE_INFRASTRUCTURE_CHANGED: "CODE_INFRASTRUCTURE_CHANGED",
  CODE_EVIDENCE_DELETED: "CODE_EVIDENCE_DELETED",
  CODE_EVIDENCE_TOUCHED: "CODE_EVIDENCE_TOUCHED",
  CODE_COVERAGE_SCOPE_CHANGED: "CODE_COVERAGE_SCOPE_CHANGED",
  CODE_COSMETIC_ONLY: "CODE_COSMETIC_ONLY",
  CODE_CHANGE_SET_INCOMPLETE: "CODE_CHANGE_SET_INCOMPLETE",
  CODE_GRAPH_AFFECTED: "CODE_GRAPH_AFFECTED",
} as const;
export type CodeImpactReason =
  (typeof CODE_IMPACT_REASONS)[keyof typeof CODE_IMPACT_REASONS];

export const changedRangeSchema = z.strictObject({
  path: z.string().min(1),
  oldStart: z.number().int().min(0),
  oldLines: z.number().int().min(0),
  newStart: z.number().int().min(0),
  newLines: z.number().int().min(0),
});
export type ChangedRange = z.infer<typeof changedRangeSchema>;

export const repositoryChangeSetSchema = z.strictObject({
  repositoryKey: z.string().min(1),
  baseCommit: z.string().min(40),
  targetCommit: z.string().min(40),
  relation: z.enum(COMMIT_RELATIONS),
  mergeBaseCommit: z.string().nullable(),
  addedFiles: z.array(z.string()),
  modifiedFiles: z.array(z.string()),
  deletedFiles: z.array(z.string()),
  renamedFiles: z.array(
    z.strictObject({
      oldPath: z.string(),
      newPath: z.string(),
      identical: z.boolean(),
    }),
  ),
  typeChangedFiles: z.array(z.string()),
  changedRanges: z.array(changedRangeSchema),
  // Binary files or files whose patch the provider omitted.
  unpatchedFiles: z.array(z.string()),
  complete: z.boolean(),
  incompleteReasons: z.array(z.enum(CHANGE_SET_INCOMPLETE_REASONS)),
  digest: z.string(),
});
export type RepositoryChangeSet = z.infer<typeof repositoryChangeSetSchema>;

// The technical footprint of an accepted decision: what it relied on and what it searched.
export const decisionTechnicalManifestSchema = z.strictObject({
  assessmentRuleId: z.string(),
  decisionId: z.string(),
  repositoryCommits: z.record(z.string(), z.string()),
  positiveEvidence: z.array(
    z.strictObject({
      repositoryKey: z.string().nullable(),
      path: z.string(),
      startLine: z.number().int(),
      endLine: z.number().int(),
      excerptSha256: z.string(),
    }),
  ),
  searchCoverage: z.array(
    z.strictObject({
      repositoryKey: z.string().nullable(),
      scopes: z.array(z.strictObject({ kind: z.string(), path: z.string() })),
      queries: z.array(z.string()),
      matchedPaths: z.array(z.string()),
      complete: z.boolean(),
    }),
  ),
  businessFactIds: z.array(z.string()),
  manifestIncomplete: z.boolean(),
  digest: z.string(),
});
export type DecisionTechnicalManifest = z.infer<
  typeof decisionTechnicalManifestSchema
>;

export const ruleCodeVerdictSchema = z.strictObject({
  assessmentRuleId: z.string().min(1),
  verdict: z.enum(CODE_RULE_VERDICTS),
  reasons: z.array(z.enum(CODE_IMPACT_REASONS)),
  rebindRequired: z.boolean(),
  repositoryKeys: z.array(z.string()),
});
export type RuleCodeVerdict = z.infer<typeof ruleCodeVerdictSchema>;

export const codeImpactSchema = z.strictObject({
  policyRevision: z.string().min(1),
  reuseMode: z.enum(CODE_REUSE_MODES),
  repositories: z.array(
    z.strictObject({
      repositoryKey: z.string().min(1),
      changeSetDigest: z.string(),
      complete: z.boolean(),
      // Only classes that occurred are present, so the record is partial rather than exhaustive.
      classHistogram: z.partialRecord(
        z.enum(CODE_CHANGE_CLASSES),
        z.number().int().min(0),
      ),
      graphImpactStatus: z.enum(GRAPH_IMPACT_STATUSES),
      graphImpactDigest: z.string().nullable(),
    }),
  ),
  newCapabilitySignals: z.array(z.string()),
  impactDigest: z.string(),
});
export type CodeImpact = z.infer<typeof codeImpactSchema>;
