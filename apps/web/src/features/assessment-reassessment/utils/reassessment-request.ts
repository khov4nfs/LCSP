import {
  REASSESSMENT_BUSINESS_CONTEXT_MODES,
  REASSESSMENT_EXECUTION_MODES,
  REASSESSMENT_LEGAL_VERSION_TYPES,
  REASSESSMENT_RUN_TIMINGS,
  REASSESSMENT_SCOPE_TYPES,
  REASSESSMENT_SELECTOR_TYPES,
  type ReassessmentConfirmRequest,
  type ReassessmentLegalVersion,
  type ReassessmentOptions,
  type ReassessmentPlanPayload,
  type ReassessmentPreviewRequest,
  type ReassessmentRunTiming,
  type ReassessmentSelector,
} from "@lcsp/contracts/assessment-domain";

import { REASSESSMENT_SHORT_COMMIT_LENGTH } from "../config/reassessment.config";
import type { ReassessmentFormValues } from "../schemas/reassessment-form.schema";

/**
 * Business purpose: Start the configure screen from the safest choices, so doing nothing reassesses exactly what was
 * assessed before and the customer changes only what they mean to change.
 * Business rules:
 * - Every repository keeps its previous commit, the legal version stays the same, and the previously assessed rules
 *   are reused (or the whole catalog when the earlier selection is unknown).
 * - Business facts are collected again unless the customer asks to review earlier answers.
 * - When the customer arrived from a "new commit" prompt, a repository with a known branch starts on the newest commit
 *   of that branch; one without a known branch keeps its commit rather than guessing a branch.
 * Execution flow:
 * 1. Map each base repository to a keep-the-commit choice, or to its branch when the newest commit was asked for.
 * 2. Preselect the earlier rules for the choose-again list.
 * Failure cases:
 * - None; any options view produces valid defaults.
 * Side effects:
 * - Pure calculation.
 */
export function buildReassessmentDefaults(
  options: ReassessmentOptions,
  prefill: { latestCode?: boolean } = {},
): ReassessmentFormValues {
  return {
    repositories: options.repositories.map((repository) =>
      prefill.latestCode && repository.branch
        ? {
            baseRepositorySnapshotId: repository.baseRepositorySnapshotId,
            mode: REASSESSMENT_SELECTOR_TYPES.BRANCH,
            value: repository.branch,
          }
        : {
            baseRepositorySnapshotId: repository.baseRepositorySnapshotId,
            mode: REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT,
            value: "",
          },
    ),
    legalMode: REASSESSMENT_LEGAL_VERSION_TYPES.SAME_RULE_SET,
    ruleSetVersionId: "",
    scopeType:
      options.previousSelectedRuleIds.length > 0
        ? REASSESSMENT_SCOPE_TYPES.PREVIOUS_SELECTED_RULES
        : REASSESSMENT_SCOPE_TYPES.FULL_CATALOG,
    customRuleIds: options.previousSelectedRuleIds,
    businessContextMode: REASSESSMENT_BUSINESS_CONTEXT_MODES.COLLECT_AGAIN,
    // Why: When rerunning previously evaluated rules, default to INCREMENTAL so valid base
    // decisions are carried over into the new version instead of starting empty.
    executionMode:
      options.previousSelectedRuleIds.length > 0
        ? REASSESSMENT_EXECUTION_MODES.INCREMENTAL
        : REASSESSMENT_EXECUTION_MODES.FULL,
  };
}

/**
 * Business purpose: Turn the customer's choices into the request the server resolves into a confirmable plan.
 * Business rules:
 * - Typed text is trimmed; a revision is sent as the kind the customer chose and never guessed.
 * - A custom scope sends exact rule identities (id and version) taken from the base catalog, never ids alone.
 * - The execution mode (INCREMENTAL or FULL) matches what the customer selected on the form.
 * Execution flow:
 * 1. Map each repository choice to its selector.
 * 2. Map the legal choice, resolving a specific version to its id.
 * 3. Map the scope, attaching the base catalog version to each chosen rule.
 * Failure cases:
 * - A chosen rule that is not in the catalog is left out; the schema already requires at least one valid choice.
 * Side effects:
 * - Pure calculation.
 */
export function toPreviewRequest(
  values: ReassessmentFormValues,
  options: ReassessmentOptions,
): ReassessmentPreviewRequest {
  const chosen = new Set(values.customRuleIds);
  return {
    repositories: values.repositories.map((repository) => ({
      baseRepositorySnapshotId: repository.baseRepositorySnapshotId,
      selector: toSelector(repository.mode, repository.value.trim()),
    })),
    legalVersion: toLegalVersion(values),
    scope: {
      type: values.scopeType,
      rules:
        values.scopeType === REASSESSMENT_SCOPE_TYPES.CUSTOM
          ? options.rules
              .filter((rule) => chosen.has(rule.assessmentRuleId))
              .map((rule) => ({
                assessmentRuleId: rule.assessmentRuleId,
                assessmentRuleVersion: rule.assessmentRuleVersion,
              }))
          : [],
    },
    businessContextMode: values.businessContextMode,
    executionMode: values.executionMode,
  };
}

/**
 * Business purpose: Build the confirmation that binds the customer's approval to the exact plan they reviewed.
 * Business rules:
 * - The plan id and digest identify what was reviewed; the key makes a repeated click create only one assessment.
 * - Only rules the customer actually acknowledged are sent as acknowledged.
 * Execution flow:
 * 1. Copy the plan identity. 2. Attach the idempotency key and the acknowledged rule ids.
 * Failure cases:
 * - None; the server rejects unacknowledged rules.
 * Side effects:
 * - Pure calculation.
 */
export function toConfirmRequest(input: {
  planId: string;
  planDigest: string;
  idempotencyKey: string;
  acknowledged: boolean;
  runTiming?: ReassessmentRunTiming;
  plan: ReassessmentPlanPayload;
}): ReassessmentConfirmRequest {
  return {
    planId: input.planId,
    planDigest: input.planDigest,
    idempotencyKey: input.idempotencyKey,
    runTiming: input.runTiming ?? REASSESSMENT_RUN_TIMINGS.DEFERRED,
    acknowledgedUnmappedRuleIds: input.acknowledged
      ? input.plan.unmappedRules.map((rule) => rule.assessmentRuleId)
      : [],
  };
}

/**
 * Business purpose: Show a commit the way people recognise it, without the whole identifier.
 * Business rules:
 * - Only the leading characters are shown, lower-cased.
 * Execution flow:
 * 1. Lower-case the commit and keep its leading characters.
 * Failure cases:
 * - None; shorter text is returned unchanged.
 * Side effects:
 * - Pure calculation.
 */
export function shortCommit(commit: string): string {
  return commit.toLowerCase().slice(0, REASSESSMENT_SHORT_COMMIT_LENGTH);
}

/**
 * Business purpose: Send the kind of code revision the customer actually chose, never a guess.
 * Business rules:
 * - Branch, commit and tag choices carry their typed text; keeping the previous commit carries nothing.
 * Execution flow:
 * 1. Match the chosen kind. 2. Build the selector with the trimmed text where one is needed.
 * Failure cases:
 * - An unrecognised kind falls back to keeping the previous commit, the safest meaning.
 * Side effects:
 * - Pure calculation with no persistence.
 */
function toSelector(mode: string, text: string): ReassessmentSelector {
  switch (mode) {
    case REASSESSMENT_SELECTOR_TYPES.BRANCH:
      return { type: REASSESSMENT_SELECTOR_TYPES.BRANCH, branch: text };
    case REASSESSMENT_SELECTOR_TYPES.COMMIT:
      return { type: REASSESSMENT_SELECTOR_TYPES.COMMIT, commitSha: text };
    case REASSESSMENT_SELECTOR_TYPES.REF:
      return { type: REASSESSMENT_SELECTOR_TYPES.REF, ref: text };
    default:
      return { type: REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT };
  }
}

/**
 * Business purpose: Send the legal version the customer chose, naming an earlier version only when they picked one.
 * Business rules:
 * - "Latest" is only an intent; the server turns it into a concrete version before the customer confirms.
 * - An earlier version is sent by its id.
 * Execution flow:
 * 1. Match the chosen legal mode. 2. Build the matching request, adding the version id for an earlier version.
 * Failure cases:
 * - An unrecognised mode falls back to keeping the previous legal version, the safest meaning.
 * Side effects:
 * - Pure calculation with no persistence.
 */
function toLegalVersion(values: ReassessmentFormValues): ReassessmentLegalVersion {
  switch (values.legalMode) {
    case REASSESSMENT_LEGAL_VERSION_TYPES.LATEST_APPROVED:
      return { type: REASSESSMENT_LEGAL_VERSION_TYPES.LATEST_APPROVED };
    case REASSESSMENT_LEGAL_VERSION_TYPES.SPECIFIC_RULE_SET:
      return {
        type: REASSESSMENT_LEGAL_VERSION_TYPES.SPECIFIC_RULE_SET,
        ruleSetVersionId: values.ruleSetVersionId,
      };
    default:
      return { type: REASSESSMENT_LEGAL_VERSION_TYPES.SAME_RULE_SET };
  }
}
