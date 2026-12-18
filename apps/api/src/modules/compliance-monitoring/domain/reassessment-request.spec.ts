import {
  reassessmentPreviewRequestSchema,
  REASSESSMENT_EXECUTION_MODES,
  REASSESSMENT_LEGAL_VERSION_TYPES,
  REASSESSMENT_SCOPE_TYPES,
  REASSESSMENT_SELECTOR_TYPES,
} from "@lcsp/contracts/assessment-domain";
import { COMPLIANCE_CHANGE_EVENT_KINDS } from "@lcsp/contracts/compliance-monitoring";

import {
  buildReassessmentPreviewRequest,
  isPlannableKind,
  scopeOfEvents,
} from "./reassessment-request.js";

const COMMIT_OLD = "1".repeat(40);
const COMMIT_NEW = "2".repeat(40);
const PINS = [
  { repositoryKey: "api", baseRepositorySnapshotId: "snap-api" },
  { repositoryKey: "web", baseRepositorySnapshotId: "snap-web" },
];
const codeEvent = (targetCommit: string, key = "api") => ({
  kind: COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED,
  payload: {
    repositories: { [key]: { baseCommit: COMMIT_OLD, targetCommit } },
  },
});
const legalEvent = {
  kind: COMPLIANCE_CHANGE_EVENT_KINDS.LEGAL_RULE_SET_ACTIVATED,
  payload: {},
};

describe("reassessment request of a monitored change", () => {
  it("uses the exact commit for a changed repository and SAME_COMMIT for the others", () => {
    const request = buildReassessmentPreviewRequest(
      PINS,
      scopeOfEvents([codeEvent(COMMIT_NEW)]),
    );
    expect(request.repositories).toEqual([
      {
        baseRepositorySnapshotId: "snap-api",
        selector: {
          type: REASSESSMENT_SELECTOR_TYPES.COMMIT,
          commitSha: COMMIT_NEW,
        },
      },
      {
        baseRepositorySnapshotId: "snap-web",
        selector: { type: REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT },
      },
    ]);
    // Never a branch, ref or default-branch selector.
    expect(
      request.repositories.every(
        (repository) =>
          repository.selector.type === REASSESSMENT_SELECTOR_TYPES.COMMIT ||
          repository.selector.type === REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT,
      ),
    ).toBe(true);
  });

  it("keeps the baseline rule set for code events and takes the latest approved one for legal events", () => {
    expect(
      buildReassessmentPreviewRequest(
        PINS,
        scopeOfEvents([codeEvent(COMMIT_NEW)]),
      ).legalVersion,
    ).toEqual({ type: REASSESSMENT_LEGAL_VERSION_TYPES.SAME_RULE_SET });
    expect(
      buildReassessmentPreviewRequest(PINS, scopeOfEvents([legalEvent]))
        .legalVersion,
    ).toEqual({ type: REASSESSMENT_LEGAL_VERSION_TYPES.LATEST_APPROVED });
  });

  it("merges a code event and a legal event into one request with both changes", () => {
    const request = buildReassessmentPreviewRequest(
      PINS,
      scopeOfEvents([codeEvent(COMMIT_NEW), legalEvent]),
    );
    expect(request.legalVersion.type).toBe(
      REASSESSMENT_LEGAL_VERSION_TYPES.LATEST_APPROVED,
    );
    expect(request.repositories[0]?.selector).toEqual({
      type: REASSESSMENT_SELECTOR_TYPES.COMMIT,
      commitSha: COMMIT_NEW,
    });
  });

  it("always plans the previously selected rules incrementally and satisfies the preview schema", () => {
    const request = buildReassessmentPreviewRequest(
      PINS,
      scopeOfEvents([codeEvent(COMMIT_NEW, "web")]),
    );
    expect(request.scope.type).toBe(
      REASSESSMENT_SCOPE_TYPES.PREVIOUS_SELECTED_RULES,
    );
    expect(request.executionMode).toBe(
      REASSESSMENT_EXECUTION_MODES.INCREMENTAL,
    );
    expect(reassessmentPreviewRequestSchema.safeParse(request).success).toBe(
      true,
    );
  });

  it("lets a later event win for the same repository and ignores unparsable payloads", () => {
    const newest = "3".repeat(40);
    expect(
      scopeOfEvents([
        codeEvent(COMMIT_NEW),
        { ...codeEvent(newest) },
        {
          kind: COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED,
          payload: { nonsense: true },
        },
      ]).targetCommits,
    ).toEqual({ api: newest });
  });

  it("plans only repository-change and legal events", () => {
    expect(isPlannableKind(codeEvent(COMMIT_NEW).kind)).toBe(true);
    expect(isPlannableKind(legalEvent.kind)).toBe(true);
    expect(
      isPlannableKind(COMPLIANCE_CHANGE_EVENT_KINDS.BUSINESS_FACT_EXPIRED),
    ).toBe(false);
    expect(
      isPlannableKind(
        COMPLIANCE_CHANGE_EVENT_KINDS.COMPLIANCE_REASSESSMENT_REQUESTED,
      ),
    ).toBe(false);
  });
});
