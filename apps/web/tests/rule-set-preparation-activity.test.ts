import { readFileSync } from "node:fs";
import { resolveMessage } from "@lcsp/i18n";
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AGENT_STREAM_BOUNDARY_TYPES,
  ASSESSMENT_AGENT_STREAM_EVENT_TYPES as T,
  type AssessmentAgentStreamEvent,
} from "@lcsp/contracts/evidence";
import { AGENT_EXECUTION_STATES } from "@lcsp/contracts/assessment";
import { CLAIM_DISCOVERY_ACTIVITY_KINDS } from "@lcsp/contracts/compliance-rule-set";

import {
  isPreparationActivityLive,
  preparationTokenUsage,
  preparationCanonicalProgress,
  preparationProgress,
  projectPreparationActivity,
} from "../src/features/admin/utils/rule-set-preparation-activity";

test("cancellation request keeps preparation activity stream live until cancellation finishes", () => {
  assert.equal(isPreparationActivityLive(AGENT_EXECUTION_STATES.CANCEL_REQUESTED), true);
  assert.equal(isPreparationActivityLive(AGENT_EXECUTION_STATES.CANCELLED), false);
});

test("canonical Source Review progress comes from persisted frontier counts", () => {
  assert.deepEqual(
    preparationCanonicalProgress({
      total: 10,
      pending: 2,
      inReview: 1,
      reviewedWithClaims: 4,
      reviewedNoClaims: 3,
      blockedReferences: 5,
      persistedClaims: 7,
    }),
    {
      reviewed: 7,
      total: 10,
      inconsistent: false,
      partial: false,
      remaining: 3,
      reviewedWithClaims: 4,
      reviewedNoClaims: 3,
      inReview: 1,
      pending: 2,
      blocked: null,
      blockedReferences: 5,
      persistedClaims: 7,
      claims: null,
      requirements: null,
      rules: null,
    },
  );
});

test("inconsistent canonical counters do not define remaining units", () => {
  const progress = preparationCanonicalProgress({
    total: 9,
    pending: 2,
    inReview: 1,
    reviewedWithClaims: 4,
    reviewedNoClaims: 3,
    blockedReferences: 0,
    persistedClaims: 2,
  });
  assert.equal(progress.inconsistent, true);
  assert.equal(progress.remaining, null);
});

test("frontier counters use the latest recorded progress without inventing missing values", () => {
  assert.equal(preparationProgress([event(1, T.boundaryStarted)]), null);
  const progress = (sequence: number, reviewed: number) =>
    event(sequence, T.customProgress, {
      data: {
        source_nodes_reviewed: reviewed,
        review_frontier: { progress: { total: 3231 } },
        claim_count: 7,
      },
    });
  assert.deepEqual(
    preparationProgress([
      progress(3, 5),
      progress(2, 4),
      event(4, T.customProgress),
    ]),
    {
      reviewed: 5,
      total: 3231,
      partial: true,
      inconsistent: false,
      remaining: null,
      reviewedWithClaims: null,
      reviewedNoClaims: null,
      inReview: null,
      pending: null,
      blocked: null,
      blockedReferences: null,
      persistedClaims: null,
      claims: 7,
      requirements: null,
      rules: null,
    },
  );
});

function event(
  sequence: number,
  eventType: AssessmentAgentStreamEvent["eventType"],
  overrides: Partial<AssessmentAgentStreamEvent> = {},
): AssessmentAgentStreamEvent {
  return {
    eventId: `event-${sequence}`,
    sequence,
    clientSequence: sequence,
    emittedAt: new Date(Date.UTC(2026, 9, 13, 0, 0, sequence)).toISOString(),
    assessmentId: null,
    boundaryType: AGENT_STREAM_BOUNDARY_TYPES.ruleSetPreparation,
    boundaryId: "preparation-1",
    preparationRunId: "preparation-1",
    runId: "preparation-1",
    correlationId: "correlation-1",
    eventType,
    source: null,
    agentName: "rule-set-preparation",
    subagentName: null,
    namespace: [],
    nodeName: null,
    messageId: null,
    toolName: null,
    toolCallId: null,
    status: "RUNNING",
    text: null,
    data: null,
    ...overrides,
  };
}

test("preparation activity groups native work and settles terminal events", () => {
  const events = [
    event(1, T.boundaryStarted),
    event(2, T.semanticToolCall, {
      toolName: "task",
      toolCallId: "reader-134",
      data: {
        native_tool: "task",
        subagent_type: "legal-source-reader",
        source_path: "/legal-source/134-2025-QH15",
      },
    }),
    event(3, T.toolResult, {
      toolName: "task",
      toolCallId: "reader-134",
      status: "COMPLETED",
      data: {
        native_tool: "task",
        subagent_type: "legal-source-reader",
      },
    }),
    event(4, T.semanticToolCall, {
      toolName: "validate_compliance_rule_set",
      toolCallId: "validate-1",
    }),
    event(5, T.toolResult, {
      toolName: "validate_compliance_rule_set",
      toolCallId: "validate-1",
      status: "COMPLETED",
      data: { native_tool: "validate_compliance_rule_set", outcome: "PASSED" },
    }),
    event(6, T.semanticToolCall, {
      toolName: "submit_compliance_rule_set",
      toolCallId: "submit-1",
    }),
    event(7, T.toolResult, {
      toolName: "submit_compliance_rule_set",
      toolCallId: "submit-1",
      status: "COMPLETED",
    }),
    event(8, T.boundaryCompleted, { status: "COMPLETED" }),
  ];

  const activities = projectPreparationActivity(
    events,
    true,
    AGENT_EXECUTION_STATES.SUCCEEDED,
  );
  assert.equal(activities.length, 5);
  assert.equal(
    activities[1]?.details.sourcePath,
    "/legal-source/134-2025-QH15",
  );
  assert.equal(activities[1]?.status, "COMPLETED");
  assert.equal(
    activities[2]?.labelKey,
    "pages.complianceRuleSets.activity.validationPassed",
  );
  assert.equal(
    activities[3]?.labelKey,
    "pages.complianceRuleSets.activity.submitting",
  );
  assert.equal(
    activities.at(-1)?.labelKey,
    "pages.complianceRuleSets.activity.completed",
  );
  assert.ok(
    activities.every(
      (activity) => !JSON.stringify(activity).includes("private source"),
    ),
  );
});

test("boundary completion reflects the authoritative preparation outcome", () => {
  const events = [
    event(1, T.boundaryStarted),
    event(2, T.semanticToolCall, {
      toolName: "task",
      toolCallId: "reader-71",
      status: "RUNNING",
      data: { native_tool: "task", subagent_type: "legal-source-reader" },
    }),
    event(3, T.boundaryCompleted, { status: "COMPLETED" }),
  ];

  const failed = projectPreparationActivity(
    events,
    true,
    AGENT_EXECUTION_STATES.FAILED,
  );
  assert.equal(
    failed.at(-1)?.labelKey,
    "pages.complianceRuleSets.activity.failed",
  );
  assert.equal(failed.at(-1)?.status, "FAILED");
  assert.equal(failed[1]?.status, "FAILED");

  const succeeded = projectPreparationActivity(
    events,
    true,
    AGENT_EXECUTION_STATES.SUCCEEDED,
  );
  assert.equal(
    succeeded.at(-1)?.labelKey,
    "pages.complianceRuleSets.activity.completed",
  );

  const unknown = projectPreparationActivity(events, true);
  assert.equal(
    unknown.at(-1)?.labelKey,
    "pages.complianceRuleSets.activity.executionFinished",
  );
});

test("preparation token usage deduplicates provider completion events", () => {
  const usage = {
    input_tokens: 10,
    output_tokens: 4,
    total_tokens: 14,
  };
  const events = [
    event(1, T.modelCallCompleted, {
      messageId: "message-1",
      data: { invocation_id: "invocation-1", usage },
    }),
    event(2, T.modelCallCompleted, {
      messageId: "message-1",
      data: { invocation_id: "invocation-1", usage },
    }),
  ];

  assert.deepEqual(preparationTokenUsage(events), {
    inputTokens: 10,
    outputTokens: 4,
    totalTokens: 14,
  });
});

test("cancellation is terminal and settles every active preparation activity", () => {
  const activities = projectPreparationActivity(
    [
      event(1, T.boundaryStarted),
      event(2, T.semanticToolCall, {
        toolName: "task",
        toolCallId: "reader-71",
        status: "RUNNING",
        data: { native_tool: "task", subagent_type: "legal-source-reader" },
      }),
      event(3, T.preparationCancelled, {
        status: "COMPLETED",
        data: { execution_state: AGENT_EXECUTION_STATES.CANCELLED },
      }),
    ],
    true,
    AGENT_EXECUTION_STATES.CANCELLED,
  );

  assert.equal(
    activities.at(-1)?.labelKey,
    "pages.complianceRuleSets.activity.cancelled",
  );
  assert.ok(activities.every((activity) => activity.status === "CANCELLED"));
});

const committed = JSON.parse(
  readFileSync(
    new URL(
      "../src/public/assets/mocks/admin/claim-file-activity.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
test("article commit events retain per-file progress and replace retries without adding counts", () => {
  const activities = projectPreparationActivity([
    event(1, T.customProgress, { data: committed }),
    event(2, T.customProgress, {
      data: { ...committed, committedNodes: 3, rejected: 0 },
    }),
    event(3, T.customProgress, {
      data: {
        ...committed,
        file: "luat-134/dieu-6.json",
        committedNodes: ["node-1"],
        rejected: { claim1: ["source gap"], claim2: ["other gap"] },
      },
    }),
  ]);
  assert.equal(activities.length, 2);
  assert.equal(activities[0]?.details.claimFile, committed.file);
  assert.equal(activities[0]?.details.committedNodes, 3);
  assert.equal(activities[0]?.details.rejected, 0);
  assert.equal(activities[1]?.details.committedNodes, 1);
  assert.equal(activities[1]?.details.rejected, 2);
  for (const locale of ["en", "vi"] as const) {
    assert.notEqual(
      resolveMessage(locale, activities[0]!.labelKey),
      activities[0]!.labelKey,
    );
    assert.match(resolveMessage(locale, activities[0]!.labelKey), /\{file\}/u);
  }
});
test("file events leave authoritative frontier counts intact", () => {
  const progress = preparationProgress([
    event(1, T.customProgress, {
      data: {
        review_frontier: {
          progress: {
            total: 10,
            pending: 2,
            inReview: 1,
            blocked: 1,
            reviewedWithClaims: 4,
            reviewedNoClaims: 2,
            persistedClaims: 7,
          },
        },
      },
    }),
    event(2, T.customProgress, { data: committed }),
  ]);
  assert.equal(progress?.reviewed, 6);
  assert.equal(progress?.remaining, 4);
  assert.equal(progress?.persistedClaims, 7);
});
test("budget PAUSED is distinct from failure and settles active work", () => {
  const activities = projectPreparationActivity(
    [event(1, T.boundaryStarted), event(2, T.boundaryFailed)],
    true,
    AGENT_EXECUTION_STATES.PAUSED,
  );
  assert.ok(
    activities.every((a) => a.status === AGENT_EXECUTION_STATES.PAUSED),
  );
  assert.equal(
    activities.at(-1)?.labelKey,
    "pages.complianceRuleSets.activity.paused",
  );
});

test("budget pause telemetry is visible before the history refresh", () => {
  const [activity] = projectPreparationActivity([
    event(1, T.customProgress, {
      data: {
        activity_kind: CLAIM_DISCOVERY_ACTIVITY_KINDS.PREPARATION_PAUSED,
      },
    }),
  ]);
  assert.equal(activity?.labelKey, "pages.complianceRuleSets.activity.paused");
  assert.equal(activity?.status, AGENT_EXECUTION_STATES.PAUSED);
});

test("selected rule timeline distinguishes build, returned drafts, validation and repair", () => {
  const progress = (sequence: number, activity_kind: string, data: Record<string, string | number> = {}) =>
    event(sequence, T.customProgress, { data: { activity_kind, ...data } });
  const rows = projectPreparationActivity([
    event(1, T.boundaryStarted),
    progress(2, "SELECTED_RULE_PREPARATION", { selected_attempt: 1 }),
    event(3, T.modelCallStarted, { data: { model_step_id: "step-a" } }),
    event(4, T.modelCallCompleted, { data: { model_step_id: "step-a" }, status: "COMPLETED" }),
    event(5, T.customProgress, { data: { activity_kind: "SELECTED_RULE_DRAFT_RETURNED", selected_attempt: 1, draft_preview: { summary: "Draft analysis", requirement_count: 1, assessment_rule_count: 0, requirements: ["Duty"], rules: [] } } }),
    progress(6, "SELECTED_RULE_VALIDATION", { outcome: "REJECTED" }),
    progress(7, "SELECTED_RULE_REPAIR", { selected_attempt: 2 }),
    event(8, T.modelCallStarted, { data: { model_step_id: "step-b" } }),
  ]);
  assert.equal(rows[0]?.status, "COMPLETED");
  assert.deepEqual(rows.map((row) => row.labelKey.split(".").at(-1)), [
    "started", "selectedBuild", "selectedDraft", "selectedRejected", "selectedRepair",
  ]);
  assert.equal(rows[1]?.status, "COMPLETED");
  assert.equal(rows[2]?.details.draftPreview?.summary, "Draft analysis");
  assert.equal(rows[3]?.status, "FAILED");
  assert.equal(rows[4]?.status, "RUNNING");
  assert.equal(rows[4]?.details.selectedAttempt, 2);
});


test("selected output supports structured criteria and historical title strings without exposing raw objects", () => {
  const [row, validation] = projectPreparationActivity([
    event(1, T.customProgress, { data: { activity_kind: "SELECTED_RULE_DRAFT_RETURNED", selected_attempt: 2,
      draft_preview: { requirements: ["Historical duty"], rules: [{ title: "Check control", description: "Approval safeguard", points: ["Approval is required", '{"raw":1}'], id: "PRIVATE_ID" }] } } }),
    event(2, T.customProgress, { data: { activity_kind: "SELECTED_RULE_VALIDATION", selected_attempt: 2, outcome: "PASSED" } }),
  ]);
  assert.deepEqual(row?.details.draftPreview?.requirements, [{ title: "Historical duty", description: null, points: [] }]);
  assert.deepEqual(row?.details.draftPreview?.rules, [{ title: "Check control", description: "Approval safeguard", points: ["Approval is required"] }]);
  assert.equal(validation?.details.selectedAttempt, 2);
  assert.equal(validation?.status, "COMPLETED");
});


test("selected draft reassembles all ordered pages without clipping text or sharing citation positions", () => {
  const summary = "Full context. ".repeat(100);
  const description = "Full proposition. ".repeat(100);
  const points = Array.from({ length: 64 }, (_, i) => `Condition ${i}`);
  const rows = projectPreparationActivity([
    event(1, T.customProgress, { data: { activity_kind: "SELECTED_RULE_DRAFT_RETURNED", selected_attempt: 1,
      draft_preview: { part_index: 0, part_count: 2, summary, requirement_count: 9, assessment_rule_count: 0,
        requirements: Array.from({ length: 8 }, (_, i) => ({ title: `Duty ${i}`, description, points, citation_indexes: [0] })), rules: [] } } }),
    event(2, T.customProgress, { data: { activity_kind: "SELECTED_RULE_DRAFT_RETURNED", selected_attempt: 1,
      draft_preview: { part_index: 1, part_count: 2, requirement_count: 9, assessment_rule_count: 0,
        requirements: [{ title: "Duty 8", description, points, citation_indexes: [1] }], rules: [] } } }),
  ]);
  assert.equal(rows.length, 1);
  const preview = rows[0]?.details.draftPreview;
  assert.equal(preview?.summary, summary);
  assert.equal(preview?.requirements.length, 9);
  assert.equal(preview?.requirements[8]?.description, description);
  assert.deepEqual(preview?.requirements[8]?.points, points);
  assert.deepEqual(preview?.requirements[8]?.citationIndexes, [1]);
  assert.deepEqual(preview?.requirements[0]?.citationIndexes, [0]);
});
