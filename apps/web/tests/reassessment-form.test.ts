import assert from "node:assert/strict";
import { test } from "node:test";

import {
  REASSESSMENT_BUSINESS_CONTEXT_MODES,
  REASSESSMENT_ERROR_CODES,
  REASSESSMENT_LEGAL_VERSION_TYPES,
  REASSESSMENT_SCOPE_TYPES,
  REASSESSMENT_SELECTOR_TYPES,
  reassessmentPreviewRequestSchema,
  type ReassessmentOptions,
} from "@lcsp/contracts/assessment-domain";
import { BILLING_ERROR_CODES } from "@lcsp/contracts/billing";

import { ApiRequestError } from "../src/lib/api/api-request.ts";
import {
  REASSESSMENT_VALIDATION_KEYS,
} from "../src/features/assessment-reassessment/config/reassessment.config.ts";
import {
  buildReassessmentReviewSchema,
  reassessmentFormSchema,
  type ReassessmentFormValues,
} from "../src/features/assessment-reassessment/schemas/reassessment-form.schema.ts";
import {
  isBaseNotEligible,
  reassessmentErrorMessageKey,
  requiresNewPreview,
} from "../src/features/assessment-reassessment/utils/reassessment-problem.ts";
import {
  buildReassessmentDefaults,
  shortCommit,
  toConfirmRequest,
  toPreviewRequest,
} from "../src/features/assessment-reassessment/utils/reassessment-request.ts";
import { reassessmentHref } from "../src/features/assessment-reassessment/utils/reassessment-href.ts";
import {
  canOfferReassessOnAssessmentPage,
  isReassessableLifecycle,
} from "../src/features/assessment-reassessment/utils/reassessment-eligibility.ts";
import {
  ruleConceptLabel,
  ruleSetLabel,
} from "../src/features/assessment-reassessment/utils/reassessment-plan.ts";

const SHA = "a".repeat(40);
const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const options: ReassessmentOptions = {
  assessmentName: "Checkout audit",
  repositories: [
    {
      baseRepositorySnapshotId: "snap-1",
      repositoryKey: "backend",
      repositoryFullName: "acme/backend",
      sourcePathPrefix: null,
      commit: SHA,
      branch: "main",
    },
    {
      baseRepositorySnapshotId: "snap-2",
      repositoryKey: "web",
      repositoryFullName: "acme/web",
      sourcePathPrefix: "apps/shop",
      commit: "b".repeat(40),
      branch: null,
    },
  ],
  baseRuleSet: { id: uuid(1), version: "v4" },
  currentRuleSet: { id: uuid(2), version: "v5" },
  historicalRuleSets: [
    { id: uuid(3), version: "v3", activatedAt: null, supersededAt: null },
  ],
  rules: [
    { assessmentRuleId: "R1", assessmentRuleVersion: "1", concept: "Retention" },
    { assessmentRuleId: "R2", assessmentRuleVersion: "2", concept: "Consent" },
    { assessmentRuleId: "R3", assessmentRuleVersion: "3", concept: "" },
  ],
  previousSelectedRuleIds: ["R1", "R2"],
};

test("defaults reassess exactly what was assessed before, so only deliberate choices change it", () => {
  const defaults = buildReassessmentDefaults(options);
  assert.deepEqual(
    defaults.repositories.map((repository) => repository.mode),
    [REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT, REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT],
  );
  assert.equal(defaults.legalMode, REASSESSMENT_LEGAL_VERSION_TYPES.SAME_RULE_SET);
  assert.equal(defaults.scopeType, REASSESSMENT_SCOPE_TYPES.PREVIOUS_SELECTED_RULES);
  assert.equal(
    defaults.businessContextMode,
    REASSESSMENT_BUSINESS_CONTEXT_MODES.COLLECT_AGAIN,
  );
  assert.deepEqual(defaults.customRuleIds, ["R1", "R2"]);
  assert.equal(reassessmentFormSchema.safeParse(defaults).success, true);
});

test("defaults fall back to the whole catalog when the earlier selection is unknown", () => {
  const defaults = buildReassessmentDefaults({
    ...options,
    previousSelectedRuleIds: [],
  });
  assert.equal(defaults.scopeType, REASSESSMENT_SCOPE_TYPES.FULL_CATALOG);
});

function form(overrides: Partial<ReassessmentFormValues> = {}): ReassessmentFormValues {
  return { ...buildReassessmentDefaults(options), ...overrides };
}

function messages(values: ReassessmentFormValues): string[] {
  const parsed = reassessmentFormSchema.safeParse(values);
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
}

test("a branch, tag or commit choice needs text and a commit must be a full id", () => {
  const withRepository = (mode: ReassessmentFormValues["repositories"][number]["mode"], value: string) =>
    form({
      repositories: [
        { baseRepositorySnapshotId: "snap-1", mode, value },
        { baseRepositorySnapshotId: "snap-2", mode: REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT, value: "" },
      ],
    });
  for (const mode of [
    REASSESSMENT_SELECTOR_TYPES.BRANCH,
    REASSESSMENT_SELECTOR_TYPES.COMMIT,
    REASSESSMENT_SELECTOR_TYPES.REF,
  ]) {
    assert.deepEqual(messages(withRepository(mode, "   ")), [
      REASSESSMENT_VALIDATION_KEYS.revisionRequired,
    ]);
  }
  assert.deepEqual(
    messages(withRepository(REASSESSMENT_SELECTOR_TYPES.COMMIT, "a12bc34")),
    [REASSESSMENT_VALIDATION_KEYS.commitInvalid],
  );
  assert.deepEqual(
    messages(withRepository(REASSESSMENT_SELECTOR_TYPES.COMMIT, SHA.toUpperCase())),
    [],
  );
  assert.deepEqual(
    messages(withRepository(REASSESSMENT_SELECTOR_TYPES.BRANCH, "release/1.0")),
    [],
  );
});

test("an earlier legal version must be named and a custom scope needs at least one rule", () => {
  assert.deepEqual(
    messages(
      form({
        legalMode: REASSESSMENT_LEGAL_VERSION_TYPES.SPECIFIC_RULE_SET,
        ruleSetVersionId: "",
      }),
    ),
    [REASSESSMENT_VALIDATION_KEYS.ruleSetRequired],
  );
  assert.deepEqual(
    messages(
      form({ scopeType: REASSESSMENT_SCOPE_TYPES.CUSTOM, customRuleIds: [] }),
    ),
    [REASSESSMENT_VALIDATION_KEYS.rulesRequired],
  );
  // The hidden inputs of an unchosen option never block the form.
  assert.deepEqual(
    messages(form({ legalMode: REASSESSMENT_LEGAL_VERSION_TYPES.LATEST_APPROVED, ruleSetVersionId: "" })),
    [],
  );
});

test("the preview request carries exactly what was chosen including executionMode", () => {
  const defaultRequest = toPreviewRequest(form(), options);
  assert.equal(defaultRequest.executionMode, "INCREMENTAL");

  const request = toPreviewRequest(
    form({
      repositories: [
        { baseRepositorySnapshotId: "snap-1", mode: REASSESSMENT_SELECTOR_TYPES.BRANCH, value: "  develop " },
        { baseRepositorySnapshotId: "snap-2", mode: REASSESSMENT_SELECTOR_TYPES.COMMIT, value: ` ${SHA} ` },
      ],
      legalMode: REASSESSMENT_LEGAL_VERSION_TYPES.SPECIFIC_RULE_SET,
      ruleSetVersionId: uuid(3),
      scopeType: REASSESSMENT_SCOPE_TYPES.CUSTOM,
      customRuleIds: ["R3", "R1"],
      businessContextMode: REASSESSMENT_BUSINESS_CONTEXT_MODES.CONFIRM_PREVIOUS,
      executionMode: "FULL",
    }),
    options,
  );
  assert.deepEqual(request.repositories, [
    { baseRepositorySnapshotId: "snap-1", selector: { type: "BRANCH", branch: "develop" } },
    { baseRepositorySnapshotId: "snap-2", selector: { type: "COMMIT", commitSha: SHA } },
  ]);
  assert.deepEqual(request.legalVersion, {
    type: "SPECIFIC_RULE_SET",
    ruleSetVersionId: uuid(3),
  });
  // Exact identities (id and version) in catalog order, never bare ids.
  assert.deepEqual(request.scope, {
    type: "CUSTOM",
    rules: [
      { assessmentRuleId: "R1", assessmentRuleVersion: "1" },
      { assessmentRuleId: "R3", assessmentRuleVersion: "3" },
    ],
  });
  assert.equal(request.businessContextMode, "CONFIRM_PREVIOUS");
  assert.equal(request.executionMode, "FULL");
  assert.equal(reassessmentPreviewRequestSchema.safeParse(request).success, true);
});

test("non-custom scopes send no rule list and keep-commit sends no revision text", () => {
  const request = toPreviewRequest(form(), options);
  assert.deepEqual(request.scope, { type: "PREVIOUS_SELECTED_RULES", rules: [] });
  assert.deepEqual(request.repositories[0].selector, { type: "SAME_COMMIT" });
  assert.deepEqual(request.legalVersion, { type: "SAME_RULE_SET" });
  assert.equal(reassessmentPreviewRequestSchema.safeParse(request).success, true);
});

test("the confirmation acknowledges unmapped rules only when the customer ticked the box", () => {
  const plan = {
    unmappedRules: [
      { assessmentRuleId: "R9", assessmentRuleVersion: "1" },
      { assessmentRuleId: "R8", assessmentRuleVersion: "2" },
    ],
  } as never;
  const base = { planId: uuid(5), planDigest: `sha256:${"c".repeat(64)}`, idempotencyKey: uuid(6), plan };
  assert.deepEqual(toConfirmRequest({ ...base, acknowledged: true }).acknowledgedUnmappedRuleIds, [
    "R9",
    "R8",
  ]);
  assert.deepEqual(toConfirmRequest({ ...base, acknowledged: false }).acknowledgedUnmappedRuleIds, []);
});

test("the review requires acknowledgement only when the plan lists rules that will not be assessed", () => {
  const required = buildReassessmentReviewSchema(true);
  assert.equal(required.safeParse({ acknowledged: false }).success, false);
  assert.equal(required.safeParse({ acknowledged: true }).success, true);
  const notRequired = buildReassessmentReviewSchema(false);
  assert.equal(notRequired.safeParse({ acknowledged: false }).success, true);
});

test("commits are shown short and rule set and rule names come from what the customer was offered", () => {
  assert.equal(shortCommit(SHA.toUpperCase()), "aaaaaaa");
  assert.equal(shortCommit("abc"), "abc");
  assert.equal(ruleSetLabel(options, uuid(1)), "v4");
  assert.equal(ruleSetLabel(options, uuid(2)), "v5");
  assert.equal(ruleSetLabel(options, uuid(3)), "v3");
  assert.equal(ruleSetLabel(options, uuid(99)), null);
  assert.equal(ruleConceptLabel(options, "R1"), "Retention");
  // A rule without a readable name falls back to its id rather than showing nothing.
  assert.equal(ruleConceptLabel(options, "R3"), "R3");
  assert.equal(ruleConceptLabel(options, "R404"), "R404");
});

test("refusals map to plain wording, unknown ones to a generic message, and plan-ending ones ask for a new preview", () => {
  const refusal = (code: string) => new ApiRequestError(code);
  assert.equal(
    reassessmentErrorMessageKey(refusal(REASSESSMENT_ERROR_CODES.REVISION_NOT_RESOLVABLE)),
    "assessment.reassessment.errors.revisionNotResolvable",
  );
  assert.equal(
    reassessmentErrorMessageKey(refusal(BILLING_ERROR_CODES.paymentRequired)),
    "assessment.reassessment.errors.paymentRequired",
  );
  assert.equal(
    reassessmentErrorMessageKey(refusal("SOMETHING_ELSE")),
    "assessment.reassessment.errors.generic",
  );
  assert.equal(
    reassessmentErrorMessageKey(new Error("network")),
    "assessment.reassessment.errors.generic",
  );
  for (const code of [
    REASSESSMENT_ERROR_CODES.PLAN_EXPIRED,
    REASSESSMENT_ERROR_CODES.PLAN_NOT_FOUND,
    REASSESSMENT_ERROR_CODES.PLAN_DIGEST_MISMATCH,
    REASSESSMENT_ERROR_CODES.IDEMPOTENCY_CONFLICT,
  ]) {
    assert.equal(requiresNewPreview(refusal(code)), true, code);
  }
  assert.equal(requiresNewPreview(refusal(REASSESSMENT_ERROR_CODES.RULE_SET_NOT_ADMITTED)), false);
  assert.equal(requiresNewPreview(new Error("network")), false);
  assert.equal(
    isBaseNotEligible(refusal(REASSESSMENT_ERROR_CODES.BASE_NOT_ELIGIBLE)),
    true,
  );
  assert.equal(isBaseNotEligible(refusal(REASSESSMENT_ERROR_CODES.PLAN_EXPIRED)), false);
});

test("a newer-commit entry point preselects the branch head, but never guesses a branch for a repository without one", () => {
  const defaults = buildReassessmentDefaults(options, { latestCode: true });
  assert.deepEqual(defaults.repositories, [
    {
      baseRepositorySnapshotId: "snap-1",
      mode: REASSESSMENT_SELECTOR_TYPES.BRANCH,
      value: "main",
    },
    {
      baseRepositorySnapshotId: "snap-2",
      mode: REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT,
      value: "",
    },
  ]);
  // Without the prefill every repository still keeps its commit.
  assert.ok(
    buildReassessmentDefaults(options).repositories.every(
      (repository) => repository.mode === REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT,
    ),
  );
});

test("reassessment links point to the one screen and only ask for the newest commit when told to", () => {
  assert.equal(reassessmentHref("a b"), "/assessments/a%20b/reassess");
  assert.equal(
    reassessmentHref("abc", { latestCode: true }),
    "/assessments/abc/reassess?revision=latest",
  );
  assert.equal(
    reassessmentHref("abc", { latestCode: false }),
    "/assessments/abc/reassess",
  );
});

test("Reassess is offered only for assessments whose own lifecycle has ended", () => {
  for (const state of ["COMPLETE", "FAILED", "CANCELLED"]) {
    assert.equal(isReassessableLifecycle(state), true, state);
  }
  for (const state of ["ACTIVE", "PAUSED", "BLOCKED", "WAITING_FOR_HUMAN", null, undefined]) {
    assert.equal(isReassessableLifecycle(state), false, String(state));
  }
});

test("the assessment page offers Reassess to an open customer-selected assessment only while its latest rule run is closed", () => {
  const open = { lifecycleState: "ACTIVE", customerSelected: true };
  for (const latestRunStatus of ["COMPLETED", "FAILED", "CANCELLED"]) {
    assert.equal(canOfferReassessOnAssessmentPage({ ...open, latestRunStatus }), true, latestRunStatus);
  }
  for (const latestRunStatus of ["QUEUED", "RUNNING", "WAITING_FOR_CUSTOMER", "INTERRUPTED", null, undefined]) {
    assert.equal(canOfferReassessOnAssessmentPage({ ...open, latestRunStatus }), false, String(latestRunStatus));
  }
  // A full-run assessment that is still active, or any other unfinished state, is never offered.
  assert.equal(
    canOfferReassessOnAssessmentPage({ lifecycleState: "ACTIVE", customerSelected: false, latestRunStatus: "COMPLETED" }),
    false,
  );
  assert.equal(
    canOfferReassessOnAssessmentPage({ lifecycleState: "PAUSED", customerSelected: true, latestRunStatus: "COMPLETED" }),
    false,
  );
  // A finished assessment is offered whatever its run history.
  assert.equal(
    canOfferReassessOnAssessmentPage({ lifecycleState: "COMPLETE", customerSelected: false, latestRunStatus: null }),
    true,
  );
});
