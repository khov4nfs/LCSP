import { expect, it } from "@jest/globals";
import {
  ASSESSMENT_AGENT_STREAM_EVENT_TYPES as E,
  AGENT_STREAM_BOUNDARY_TYPES,
  type AssessmentAgentStreamEvent,
} from "@lcsp/contracts/evidence";
import { preparationActivityView } from "./preparation-activity-view.js";
const event: AssessmentAgentStreamEvent = {
  eventId: "fixture",
  sequence: 1,
  clientSequence: null,
  emittedAt: "2026-11-09T00:00:00Z",
  assessmentId: null,
  boundaryType: AGENT_STREAM_BOUNDARY_TYPES.ruleSetPreparation,
  boundaryId: "run",
  preparationRunId: "run",
  runId: "run",
  correlationId: "correlation",
  eventType: E.customProgress,
  source: null,
  agentName: null,
  subagentName: null,
  namespace: [],
  nodeName: null,
  messageId: null,
  toolName: null,
  toolCallId: null,
  status: null,
  text: "private source body",
  data: {
    activity_kind: "PREPARATION_FAILURE",
    terminal_stage: "AGENT_GRAPH",
    prompt: "PRIVATE_PROMPT",
    raw_error_body: "PRIVATE_PROVIDER_BODY",
    failing_model_call: {
      provider: "inception",
      http_status: 429,
      raw_error_body: "PRIVATE_PROVIDER_BODY",
    },
    usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 },
    review_frontier: {
      progress: { total: 10, blocked: 1 },
      sourceBody: "PRIVATE_SOURCE",
    },
  },
};
it("operations projection drops private model/content events and never mutates the journal", () => {
  expect(
    preparationActivityView({ ...event, eventType: E.modelReasoningDelta }),
  ).toBeNull();
  expect(
    preparationActivityView({ ...event, eventType: E.modelRequest }),
  ).toBeNull();
  const view = preparationActivityView(event);
  expect(view?.text).toBeNull();
  expect(JSON.stringify(view)).not.toContain("PRIVATE_");
  expect(view?.data).toEqual(
    expect.objectContaining({
      terminal_stage: "AGENT_GRAPH",
      usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 },
    }),
  );
  expect(event.text).toBe("private source body");
});

it("exposes only the bounded selected-rule business preview on its explicit output event", () => {
  const preview = {
    summary: "A generated requirement",
    requirement_count: 1,
    assessment_rule_count: 0,
    requirements: ["A duty"],
    rules: [],
    prompt: "PRIVATE_PROMPT",
    sourceRefs: ["PRIVATE_SOURCE"],
  };
  const input = {
    ...event,
    data: {
      activity_kind: "SELECTED_RULE_DRAFT_RETURNED",
      selected_attempt: 2,
      draft_preview: preview,
    },
  };
  const view = preparationActivityView(input);
  expect(view?.data).toMatchObject({
    selected_attempt: 2,
    draft_preview: {
      summary: preview.summary,
      requirement_count: 1,
      assessment_rule_count: 0,
      requirements: ["A duty"],
      rules: [],
    },
  });
  expect(JSON.stringify(view)).not.toContain("PRIVATE_");
  expect(
    preparationActivityView({ ...input, eventType: E.modelCallCompleted })
      ?.data,
  ).not.toHaveProperty("draft_preview");
});

it("projects explicit criterion and obligation descriptions without nested IDs or raw objects", () => {
  const input = {
    ...event,
    data: {
      activity_kind: "SELECTED_RULE_DRAFT_RETURNED",
      draft_preview: {
        requirements: [
          {
            title: "Duty",
            description: "Preserve control",
            points: ["Regulated use"],
            id: "PRIVATE_ID",
          },
        ],
        rules: [
          {
            title: "Safeguard",
            description: "Verify approval",
            points: [
              "Check approval",
              { prompt: "PRIVATE_PROMPT" },
              '{"raw":1}',
            ],
            sourceRefs: ["PRIVATE_SOURCE"],
          },
        ],
      },
    },
  };
  expect(preparationActivityView(input)?.data).toEqual(
    expect.objectContaining({
      draft_preview: {
        requirements: [
          {
            title: "Duty",
            description: "Preserve control",
            points: ["Regulated use"],
          },
        ],
        rules: [
          {
            title: "Safeguard",
            description: "Verify approval",
            points: ["Check approval"],
          },
        ],
      },
    }),
  );
  expect(JSON.stringify(preparationActivityView(input))).not.toContain(
    "PRIVATE_",
  );
  expect(
    preparationActivityView({ ...input, preparationRunId: null })?.data,
  ).not.toHaveProperty("draft_preview");
});

it("rejects malformed and JSON-shaped preview fields instead of exposing raw output", () => {
  const input = {
    ...event,
    data: {
      activity_kind: "SELECTED_RULE_DRAFT_RETURNED",
      draft_preview: {
        summary: '{"private":"PRIVATE_JSON"}',
        requirement_count: -1,
        assessment_rule_count: 1.5,
        requirements: ["", "[PRIVATE_ARRAY]", { description: "no title" }],
        rules: [
          { title: "Valid rule", description: '{"private":"PRIVATE_BODY"}' },
        ],
      },
    },
  };
  expect(preparationActivityView(input)?.data).toMatchObject({
    draft_preview: {
      requirements: [],
      rules: [{ title: "Valid rule" }],
    },
  });
  const preview = preparationActivityView(input)?.data?.draft_preview;
  expect(preview).not.toHaveProperty("summary");
  expect(preview).not.toHaveProperty("requirement_count");
  expect(preview).not.toHaveProperty("assessment_rule_count");
  expect(JSON.stringify(preview)).not.toContain("PRIVATE_");
  expect(
    preparationActivityView({
      ...input,
      data: { ...input.data, draft_preview: "not a record" },
    })?.data,
  ).not.toHaveProperty("draft_preview");
});
