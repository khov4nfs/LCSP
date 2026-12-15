import { describe, expect, it } from "@jest/globals";
import {
  MAX_REASSESSMENT_HISTORICAL_RULE_SETS,
  REASSESSMENT_ERROR_CODES,
  REASSESSMENT_LEGAL_VERSION_TYPES,
  REASSESSMENT_SCOPE_TYPES,
  REASSESSMENT_SELECTOR_TYPES,
  reassessmentConfirmRequestSchema,
  reassessmentOptionsSchema,
  reassessmentPreviewRequestSchema,
} from "../src/assessment-domain/reassessment.ts";

const snapshotId = "11111111-1111-4111-8111-111111111111";
const base = {
  repositories: [
    {
      baseRepositorySnapshotId: snapshotId,
      selector: { type: REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT },
    },
  ],
  legalVersion: { type: REASSESSMENT_LEGAL_VERSION_TYPES.SAME_RULE_SET },
  scope: { type: REASSESSMENT_SCOPE_TYPES.PREVIOUS_SELECTED_RULES },
  businessContextMode: "COLLECT_AGAIN",
  executionMode: "FULL",
};

describe("reassessmentPreviewRequestSchema", () => {
  it("accepts same-commit / same-rule-set / previous scope", () => {
    expect(reassessmentPreviewRequestSchema.safeParse(base).success).toBe(true);
  });

  it("rejects a COMMIT selector that is not a full sha (no short sha, no HEAD)", () => {
    for (const commitSha of ["a12bc34", "HEAD", ""]) {
      const parsed = reassessmentPreviewRequestSchema.safeParse({
        ...base,
        repositories: [
          {
            baseRepositorySnapshotId: snapshotId,
            selector: { type: REASSESSMENT_SELECTOR_TYPES.COMMIT, commitSha },
          },
        ],
      });
      expect(parsed.success).toBe(false);
    }
    expect(
      reassessmentPreviewRequestSchema.safeParse({
        ...base,
        repositories: [
          {
            baseRepositorySnapshotId: snapshotId,
            selector: {
              type: REASSESSMENT_SELECTOR_TYPES.COMMIT,
              commitSha: "a".repeat(40),
            },
          },
        ],
      }).success,
    ).toBe(true);
  });

  it("rejects duplicate base snapshots and an empty repository list", () => {
    const entry = base.repositories[0];
    expect(
      reassessmentPreviewRequestSchema.safeParse({
        ...base,
        repositories: [entry, entry],
      }).success,
    ).toBe(false);
    expect(
      reassessmentPreviewRequestSchema.safeParse({ ...base, repositories: [] })
        .success,
    ).toBe(false);
  });

  it("requires rule identities (id + version) for a CUSTOM scope and forbids them otherwise", () => {
    const rule = { assessmentRuleId: "R1", assessmentRuleVersion: "1" };
    expect(
      reassessmentPreviewRequestSchema.safeParse({
        ...base,
        scope: { type: REASSESSMENT_SCOPE_TYPES.CUSTOM, rules: [rule] },
      }).success,
    ).toBe(true);
    expect(
      reassessmentPreviewRequestSchema.safeParse({
        ...base,
        scope: { type: REASSESSMENT_SCOPE_TYPES.CUSTOM, rules: [] },
      }).success,
    ).toBe(false);
    expect(
      reassessmentPreviewRequestSchema.safeParse({
        ...base,
        scope: { type: REASSESSMENT_SCOPE_TYPES.FULL_CATALOG, rules: [rule] },
      }).success,
    ).toBe(false);
  });

  it("rejects 'latest' as an executable rule-set id and unknown keys", () => {
    expect(
      reassessmentPreviewRequestSchema.safeParse({
        ...base,
        legalVersion: {
          type: REASSESSMENT_LEGAL_VERSION_TYPES.SPECIFIC_RULE_SET,
          ruleSetVersionId: "latest",
        },
      }).success,
    ).toBe(false);
    expect(
      reassessmentPreviewRequestSchema.safeParse({ ...base, extra: 1 }).success,
    ).toBe(false);
  });

  it("accepts incremental execution and defaults new rules to notification only", () => {
    expect(
      reassessmentPreviewRequestSchema.parse({
        ...base,
        executionMode: "INCREMENTAL",
      }).newRuleScope,
    ).toBe("NOTIFY_ONLY");
    expect(
      reassessmentPreviewRequestSchema.safeParse({
        ...base,
        executionMode: "UNSUPPORTED",
      }).success,
    ).toBe(false);
  });
});

describe("reassessmentConfirmRequestSchema", () => {
  it("binds planId, planDigest and idempotencyKey", () => {
    const ok = reassessmentConfirmRequestSchema.safeParse({
      planId: snapshotId,
      planDigest: `sha256:${"a".repeat(64)}`,
      idempotencyKey: snapshotId,
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.acknowledgedUnmappedRuleIds).toEqual([]);
      expect(ok.data.acknowledgedReviewRuleIds).toEqual([]);
    }
    expect(
      reassessmentConfirmRequestSchema.safeParse({
        planId: snapshotId,
        planDigest: "sha256:short",
        idempotencyKey: snapshotId,
      }).success,
    ).toBe(false);
  });
});

describe("REASSESSMENT_ERROR_CODES", () => {
  it("uses SCREAMING_SNAKE_CASE values", () => {
    for (const value of Object.values(REASSESSMENT_ERROR_CODES)) {
      expect(value).toMatch(/^[A-Z][A-Z0-9_]+$/u);
    }
  });
});

describe("reassessmentOptionsSchema", () => {
  const ruleSet = (n: number) => ({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    version: `v${n}`,
  });
  const valid = {
    assessmentName: "Checkout audit",
    repositories: [
      {
        baseRepositorySnapshotId: "snap-1",
        repositoryKey: "backend",
        repositoryFullName: "acme/backend",
        sourcePathPrefix: null,
        commit: "a".repeat(40),
        branch: "main",
      },
    ],
    baseRuleSet: ruleSet(1),
    currentRuleSet: ruleSet(2),
    historicalRuleSets: [
      {
        ...ruleSet(3),
        activatedAt: null,
        supersededAt: "2026-06-01T00:00:00.000Z",
      },
    ],
    rules: [
      {
        assessmentRuleId: "R1",
        assessmentRuleVersion: "1",
        concept: "Retention",
      },
    ],
    previousSelectedRuleIds: ["R1"],
  };

  it("accepts a complete view and a missing current rule set", () => {
    expect(reassessmentOptionsSchema.safeParse(valid).success).toBe(true);
    expect(
      reassessmentOptionsSchema.safeParse({ ...valid, currentRuleSet: null }).success,
    ).toBe(true);
  });

  it("rejects a repository commit that is not a full id, an empty repository list and unknown keys", () => {
    expect(
      reassessmentOptionsSchema.safeParse({
        ...valid,
        repositories: [{ ...valid.repositories[0], commit: "a12bc34" }],
      }).success,
    ).toBe(false);
    expect(
      reassessmentOptionsSchema.safeParse({ ...valid, repositories: [] }).success,
    ).toBe(false);
    expect(
      reassessmentOptionsSchema.safeParse({ ...valid, extra: 1 }).success,
    ).toBe(false);
  });

  it("caps the offered historical rule sets", () => {
    const many = Array.from(
      { length: MAX_REASSESSMENT_HISTORICAL_RULE_SETS + 1 },
      (_, index) => ({
        ...ruleSet(index + 10),
        activatedAt: null,
        supersededAt: null,
      }),
    );
    expect(
      reassessmentOptionsSchema.safeParse({
        ...valid,
        historicalRuleSets: many,
      }).success,
    ).toBe(false);
  });
});
