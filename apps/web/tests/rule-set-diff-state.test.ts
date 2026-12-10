import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ACTIVE_BASELINE_ITEM_STATUSES as S } from "@lcsp/contracts/legal-rule-catalog";
import { RULE_SET_DIFF_CHANGE_KINDS as K } from "@lcsp/contracts/compliance-rule-set";
import { LEGAL_RULE_CATALOG_ERRORS } from "@lcsp/contracts/legal-rule-catalog";
import { ApiRequestError } from "../src/lib/api/api-request";
import { resolveAppMessage } from "../src/lib/i18n";
import {
  DIFF_FILTERS,
  DIFF_PREVIEW_STATUSES,
} from "../src/features/admin/config/rule-set-diff";
import {
  filterDiffEntries,
  isRemovalAcknowledgementRejection,
  resolveAcknowledgeRemovalsPayload,
  resolveActivationFailureMessage,
  resolveActivationPreviewStatus,
  resolveActivationConfirmGate,
  isRuleSetComparable,
  resolveBaselineSelection,
  shouldShowZeroOverlapNote,
} from "../src/features/admin/utils/rule-set-diff-state";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("resolveActivationConfirmGate", () => {
  it("blocks while the preview is pending or failed", () => {
    for (const previewStatus of ["pending", "error"] as const)
      assert.equal(
        resolveActivationConfirmGate({ previewStatus, requiresAcknowledgement: false, acknowledged: false }).canConfirm,
        false,
      );
  });
  it("requires acknowledgement only when rules would be removed", () => {
    const base = { previewStatus: "success" as const };
    assert.equal(resolveActivationConfirmGate({ ...base, requiresAcknowledgement: false, acknowledged: false }).canConfirm, true);
    assert.equal(resolveActivationConfirmGate({ ...base, requiresAcknowledgement: true, acknowledged: false }).canConfirm, false);
    assert.equal(resolveActivationConfirmGate({ ...base, requiresAcknowledgement: true, acknowledged: true }).canConfirm, true);
  });
});

describe("isRuleSetComparable", () => {
  it("is true only for ACTIVE and SUPERSEDED versions", () => {
    assert.equal(isRuleSetComparable("ACTIVE"), true);
    assert.equal(isRuleSetComparable("SUPERSEDED"), true);
    assert.equal(isRuleSetComparable("BUILDING"), false);
    assert.equal(isRuleSetComparable("INVALID"), false);
  });
});

describe("shouldShowZeroOverlapNote", () => {
  const entry = { assessmentRuleId: "r1", concept: "c", kind: K.REMOVED, baseDigest: "a".repeat(64), candidateDigest: null };
  const diff = { baseRuleSetVersionId: uuid(1), added: 0, removed: 1, overlap: 0, entries: [entry] };
  it("shows only when a base exists, nothing overlaps and there are entries to explain", () => {
    assert.equal(shouldShowZeroOverlapNote(diff), true);
    assert.equal(shouldShowZeroOverlapNote({ ...diff, baseRuleSetVersionId: null }), false);
    assert.equal(shouldShowZeroOverlapNote({ ...diff, overlap: 2 }), false);
    assert.equal(shouldShowZeroOverlapNote({ ...diff, entries: [] }), false);
  });
});

describe("resolveBaselineSelection", () => {
  it("selects only CURRENT items and counts the rest as skipped", () => {
    const result = resolveBaselineSelection({
      activeRuleSetVersionId: uuid(1),
      items: [
        { ruleId: uuid(2), legalRuleId: "A", status: S.CURRENT, resultId: uuid(3), revision: 2 },
        { ruleId: uuid(4), legalRuleId: "B", status: S.STALE, resultId: uuid(5), revision: 3 },
        { ruleId: null, legalRuleId: "C", status: S.MISSING, resultId: null, revision: null },
      ],
    });
    assert.deepEqual(result, {
      selected: [{ ruleId: uuid(2), resultId: uuid(3), revision: 2 }],
      skippedCount: 2,
    });
  });
});

describe("filterDiffEntries", () => {
  const entries = [
    { assessmentRuleId: "a", concept: "A", kind: K.ADDED, baseDigest: null, candidateDigest: "x".repeat(64) },
    { assessmentRuleId: "b", concept: "B", kind: K.REMOVED, baseDigest: "y".repeat(64), candidateDigest: null },
  ];
  it("returns everything for ALL and one kind otherwise", () => {
    assert.equal(filterDiffEntries(entries, DIFF_FILTERS.ALL).length, 2);
    assert.deepEqual(filterDiffEntries(entries, DIFF_FILTERS.REMOVED).map((e) => e.assessmentRuleId), ["b"]);
  });
});

describe("resolveActivationPreviewStatus", () => {
  it("is SUCCESS only with data, ERROR on failure and PENDING otherwise", () => {
    assert.equal(resolveActivationPreviewStatus({ isError: false, hasData: false }), DIFF_PREVIEW_STATUSES.PENDING);
    assert.equal(resolveActivationPreviewStatus({ isError: false, hasData: true }), DIFF_PREVIEW_STATUSES.SUCCESS);
    assert.equal(resolveActivationPreviewStatus({ isError: true, hasData: false }), DIFF_PREVIEW_STATUSES.ERROR);
  });
  it("treats an in-flight re-read as PENDING even when cached data exists, and lets the landed read end in SUCCESS", () => {
    assert.equal(resolveActivationPreviewStatus({ isError: false, hasData: true, isFetching: true }), DIFF_PREVIEW_STATUSES.PENDING);
    assert.equal(resolveActivationPreviewStatus({ isError: false, hasData: true, isFetching: false }), DIFF_PREVIEW_STATUSES.SUCCESS);
    assert.equal(resolveActivationPreviewStatus({ isError: true, hasData: true, isFetching: true }), DIFF_PREVIEW_STATUSES.ERROR);
  });
});

describe("resolveAcknowledgeRemovalsPayload", () => {
  it("sends acknowledgeRemovals pinned to the previewed ACTIVE version only when required and ticked", () => {
    assert.deepEqual(
      resolveAcknowledgeRemovalsPayload({ requiresAcknowledgement: true, acknowledged: true, activeRuleSetVersionId: uuid(10) }),
      { acknowledgeRemovals: true, expectedActiveRuleSetVersionId: uuid(10) },
    );
    assert.deepEqual(resolveAcknowledgeRemovalsPayload({ requiresAcknowledgement: true, acknowledged: false, activeRuleSetVersionId: uuid(10) }), {});
    // A stale tick never leaks into a publication the preview said needs no acknowledgement.
    assert.deepEqual(resolveAcknowledgeRemovalsPayload({ requiresAcknowledgement: false, acknowledged: true, activeRuleSetVersionId: uuid(10) }), {});
  });
  it("sends no acknowledgement at all when the preview was computed against no ACTIVE version", () => {
    assert.deepEqual(resolveAcknowledgeRemovalsPayload({ requiresAcknowledgement: true, acknowledged: true, activeRuleSetVersionId: null }), {});
  });
});

describe("activation rejection helpers", () => {
  const guardError = new ApiRequestError(LEGAL_RULE_CATALOG_ERRORS.REMOVAL_ACKNOWLEDGEMENT_REQUIRED);
  it("uses the dedicated message only for the removal acknowledgement code", () => {
    assert.equal(
      resolveActivationFailureMessage(guardError, "generic"),
      resolveAppMessage("pages.complianceRuleSets.diff.removalRejected"),
    );
    assert.equal(resolveActivationFailureMessage(new ApiRequestError("OTHER"), "generic"), "generic");
    assert.equal(resolveActivationFailureMessage(new Error("boom"), "generic"), "generic");
    assert.equal(resolveActivationFailureMessage(null, "generic"), "generic");
  });
  it("flags only the acknowledgement rejection as a reason to re-read the preview", () => {
    assert.equal(isRemovalAcknowledgementRejection(guardError), true);
    assert.equal(isRemovalAcknowledgementRejection(new ApiRequestError("OTHER")), false);
    assert.equal(isRemovalAcknowledgementRejection(undefined), false);
  });
  it("shows the outdated-source message without treating it as an acknowledgement rejection", () => {
    // Re-reading the removal preview cannot fix a catalog built on an outdated source.
    const outdated = new ApiRequestError(LEGAL_RULE_CATALOG_ERRORS.SOURCE_NOT_ACTIVE);
    assert.equal(
      resolveActivationFailureMessage(outdated, "generic"),
      resolveAppMessage("pages.complianceRuleSets.diff.sourceNotActive"),
    );
    assert.equal(isRemovalAcknowledgementRejection(outdated), false);
  });
});
