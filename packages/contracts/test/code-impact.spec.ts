import { describe, expect, it } from "@jest/globals";
import {
  CHANGE_SET_INCOMPLETE_REASONS,
  CODE_CHANGE_CLASSES,
  CODE_IMPACT_POLICY_REVISION,
  CODE_REUSE_MODES,
  CODE_RULE_VERDICTS,
  COMMIT_RELATIONS,
  GRAPH_IMPACT_STATUSES,
  changedRangeSchema,
  codeImpactSchema,
  decisionTechnicalManifestSchema,
  repositoryChangeSetSchema,
  ruleCodeVerdictSchema,
} from "../src/assessment-domain/code-impact.ts";
import { DECISION_REUSE_FAILURE_CODES } from "../src/assessment-domain/decision-reuse.ts";
import {
  REASSESSMENT_ERROR_CODES,
  reassessmentPlanPayloadSchema,
} from "../src/assessment-domain/reassessment.ts";
import {
  REASSESSMENT_PLAN_REASONS,
  reassessmentRulePlanEntrySchema,
} from "../src/assessment-domain/reassessment-legal-impact.ts";

const SCREAMING_SNAKE_CASE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/u;
const sha = "a".repeat(40);

const changeSet = {
  repositoryKey: "repo-1",
  baseCommit: sha,
  targetCommit: "b".repeat(40),
  relation: COMMIT_RELATIONS.AHEAD,
  mergeBaseCommit: sha,
  addedFiles: ["src/new.ts"],
  modifiedFiles: ["src/a.ts"],
  deletedFiles: [],
  renamedFiles: [{ oldPath: "a.ts", newPath: "b.ts", identical: true }],
  typeChangedFiles: [],
  changedRanges: [
    { path: "src/a.ts", oldStart: 1, oldLines: 2, newStart: 1, newLines: 3 },
  ],
  unpatchedFiles: [],
  complete: true,
  incompleteReasons: [],
  digest: "digest",
};

const manifest = {
  assessmentRuleId: "R1",
  decisionId: "decision-1",
  repositoryCommits: { "repo-1": sha },
  positiveEvidence: [
    {
      repositoryKey: "repo-1",
      path: "src/a.ts",
      startLine: 1,
      endLine: 4,
      excerptSha256: "c".repeat(64),
    },
  ],
  searchCoverage: [
    {
      repositoryKey: null,
      scopes: [{ kind: "DIRECTORY", path: "src" }],
      queries: ["consent"],
      matchedPaths: ["src/a.ts"],
      complete: true,
    },
  ],
  businessFactIds: ["fact-1"],
  manifestIncomplete: false,
  digest: "digest",
};

const verdict = {
  assessmentRuleId: "R1",
  verdict: CODE_RULE_VERDICTS.CLEAN,
  reasons: [REASSESSMENT_PLAN_REASONS.CODE_COSMETIC_ONLY],
  rebindRequired: false,
  repositoryKeys: ["repo-1"],
};

const codeImpact = {
  policyRevision: CODE_IMPACT_POLICY_REVISION,
  reuseMode: CODE_REUSE_MODES.SHADOW,
  repositories: [
    {
      repositoryKey: "repo-1",
      changeSetDigest: "digest",
      complete: true,
      classHistogram: { [CODE_CHANGE_CLASSES.SOURCE]: 2 },
      graphImpactStatus: GRAPH_IMPACT_STATUSES.NOT_REQUESTED,
      graphImpactDigest: null,
    },
  ],
  newCapabilitySignals: [],
  impactDigest: "digest",
};

const planEntry = {
  assessmentRuleId: "R1",
  action: "REVALIDATE",
  reasons: [REASSESSMENT_PLAN_REASONS.NO_LEGAL_CHANGE],
  changedComponents: [],
  needsHumanReview: false,
  targetDependencyDigest: null,
  baseDecisionId: null,
};

const planPayload = {
  baseAssessmentId: "11111111-1111-4111-8111-111111111111",
  triggerType: "MANUAL_RERUN",
  executionMode: "FULL",
  purpose: "CURRENT_ASSESSMENT",
  businessContextMode: "COLLECT_AGAIN",
  repositories: [
    {
      baseRepositorySnapshotId: "snapshot-1",
      repositoryKey: "repo-1",
      repositoryId: "1",
      repositoryFullName: "org/repo",
      sourcePathPrefix: null,
      selectorType: "SAME_COMMIT",
      requestedRevision: sha,
      previousCommit: sha,
      targetCommit: sha,
      changed: false,
    },
  ],
  ruleSetVersionId: "22222222-2222-4222-8222-222222222222",
  ruleSetDigest: "digest",
  legalSourceVersionId: "legal-1",
  historicalLegalBasis: false,
  legalEvaluationDate: "2026-12-17",
  scopeMode: "SELECTED_RULES",
  selectedRules: [{ assessmentRuleId: "R1", assessmentRuleVersion: "1" }],
  unmappedRules: [],
  versionChangedRuleCount: 0,
};

describe("code impact value sets", () => {
  it("uses SCREAMING_SNAKE_CASE for every value", () => {
    for (const set of [
      COMMIT_RELATIONS,
      CHANGE_SET_INCOMPLETE_REASONS,
      CODE_CHANGE_CLASSES,
      CODE_RULE_VERDICTS,
      CODE_REUSE_MODES,
      GRAPH_IMPACT_STATUSES,
    ]) {
      for (const value of Object.values(set)) {
        expect(value).toMatch(SCREAMING_SNAKE_CASE);
      }
    }
  });

  it("pins the exact value sets later tasks depend on", () => {
    expect(Object.values(COMMIT_RELATIONS)).toEqual([
      "IDENTICAL",
      "AHEAD",
      "BEHIND",
      "DIVERGED",
    ]);
    expect(Object.values(CODE_CHANGE_CLASSES)).toEqual([
      "COSMETIC",
      "NON_EXECUTABLE",
      "RENAMED_IDENTICAL",
      "SOURCE",
      "CONFIGURATION",
      "DEPENDENCY",
      "INFRASTRUCTURE",
      "UNKNOWN",
    ]);
    expect(CODE_IMPACT_POLICY_REVISION).toBe("code-impact-v1");
  });
});

describe("code impact schemas", () => {
  it.each([
    ["changedRangeSchema", changedRangeSchema, changeSet.changedRanges[0]],
    ["repositoryChangeSetSchema", repositoryChangeSetSchema, changeSet],
    [
      "decisionTechnicalManifestSchema",
      decisionTechnicalManifestSchema,
      manifest,
    ],
    ["ruleCodeVerdictSchema", ruleCodeVerdictSchema, verdict],
    ["codeImpactSchema", codeImpactSchema, codeImpact],
  ])(
    "%s accepts a minimal sample and rejects unknown keys",
    (_n, schema, sample) => {
      expect(schema.safeParse(sample).success).toBe(true);
      expect(schema.safeParse({ ...sample, extra: 1 }).success).toBe(false);
    },
  );

  it("rejects a short commit sha and an unknown relation", () => {
    expect(
      repositoryChangeSetSchema.safeParse({ ...changeSet, baseCommit: "abc" })
        .success,
    ).toBe(false);
    expect(
      repositoryChangeSetSchema.safeParse({
        ...changeSet,
        relation: "SIDEWAYS",
      }).success,
    ).toBe(false);
  });
});

describe("incremental plan extensions", () => {
  it("keeps a plan payload without codeImpact valid (backward compatible)", () => {
    expect(reassessmentPlanPayloadSchema.safeParse(planPayload).success).toBe(
      true,
    );
  });

  it("accepts codeImpact inside the plan payload", () => {
    expect(
      reassessmentPlanPayloadSchema.safeParse({ ...planPayload, codeImpact })
        .success,
    ).toBe(true);
  });

  it("accepts a plan entry with a code verdict and its reasons", () => {
    expect(
      reassessmentRulePlanEntrySchema.safeParse({
        ...planEntry,
        codeVerdict: CODE_RULE_VERDICTS.IMPACTED,
        rebindRequired: false,
        codeReasons: [REASSESSMENT_PLAN_REASONS.CODE_EVIDENCE_TOUCHED],
      }).success,
    ).toBe(true);
    expect(reassessmentRulePlanEntrySchema.safeParse(planEntry).success).toBe(
      true,
    );
  });

  it("rejects an entry with codeVerdict but no codeReasons", () => {
    expect(
      reassessmentRulePlanEntrySchema.safeParse({
        ...planEntry,
        codeVerdict: CODE_RULE_VERDICTS.IMPACTED,
      }).success,
    ).toBe(false);
  });

  it("exposes the new reason, error and reuse-failure codes", () => {
    expect(REASSESSMENT_PLAN_REASONS).toMatchObject({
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
    });
    expect(REASSESSMENT_ERROR_CODES.CODE_PROJECTION_CHANGED).toBe(
      "REASSESSMENT_CODE_PROJECTION_CHANGED",
    );
    expect(DECISION_REUSE_FAILURE_CODES).toMatchObject({
      CODE_IMPACTED: "CODE_IMPACTED",
      CODE_IMPACT_UNKNOWN: "CODE_IMPACT_UNKNOWN",
      EVIDENCE_REBIND_FAILED: "EVIDENCE_REBIND_FAILED",
      COVERAGE_SCOPE_CHANGED: "COVERAGE_SCOPE_CHANGED",
    });
  });
});
