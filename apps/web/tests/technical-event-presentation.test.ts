import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  ASSESSMENT_ACTIVITY_OUTCOMES,
  ASSESSMENT_ACTIVITY_TOOL_CATEGORIES,
} from "@lcsp/contracts/assessment";
import { setAppLocale } from "../src/lib/locale.ts";
import type { TechnicalEvent } from "../src/features/assessment-runtime/types/conversation.types.ts";
import { presentTechnicalEvent } from "../src/features/assessment-runtime/utils/technical-event-presentation.ts";
import {
  EXECUTION_ID,
  LABEL,
} from "./support/assessment-conversation-fixtures.ts";

const event = (overrides: Partial<TechnicalEvent> = {}): TechnicalEvent => ({
  eventId: "00000000-0000-4000-8000-000000000004",
  sequence: 4,
  timestamp: "2026-10-11T10:00:04.000Z",
  eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.ACTIVITY_RECORDED,
  actorType: "ASSESSMENT_ROOT",
  labelKey: LABEL.REPOSITORY_INSPECTED,
  executionId: EXECUTION_ID,
  taskId: null,
  toolCallId: "call_0123456789abcdef",
  invocationId: null,
  usage: null,
  detail: null,
  ...overrides,
});

test("en: a repository read becomes plain-language parts without raw codes", () => {
  setAppLocale("en");
  const row = presentTechnicalEvent(
    event({
      detail: {
        toolCategory: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE,
        outcome: ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
        durationMs: 2400,
        resultCount: 12,
      },
      invocationId: "inv-a",
      usage: {
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 120,
        invocations: 1,
      },
    }),
  );
  assert.match(row.time, /^\d{2}:\d{2}:\d{2}$/);
  assert.equal(row.activity, "Repository evidence inspected");
  assert.equal(row.toolPhrase, "Read file");
  assert.equal(row.duration, "2s");
  assert.equal(row.resultCount, "Results: 12");
  assert.equal(row.tokens, "100 tokens in · 20 tokens out");
  assert.equal(row.outcome, null);
  assert.equal(row.outcomeLabel, null);
});

test("a sub-second duration is shown in milliseconds", () => {
  setAppLocale("en");
  const row = presentTechnicalEvent(event({ detail: { durationMs: 30 } }));
  assert.equal(row.duration, "30 ms");
});

test("failed and truncated outcomes are labelled; completed is not", () => {
  setAppLocale("vi");
  try {
    const failed = presentTechnicalEvent(
      event({ detail: { outcome: ASSESSMENT_ACTIVITY_OUTCOMES.FAILED } }),
    );
    assert.equal(failed.outcome, ASSESSMENT_ACTIVITY_OUTCOMES.FAILED);
    assert.equal(failed.outcomeLabel, "Thất bại");
    const truncated = presentTechnicalEvent(
      event({ detail: { outcome: ASSESSMENT_ACTIVITY_OUTCOMES.TRUNCATED } }),
    );
    assert.equal(truncated.outcomeLabel, "Kết quả bị cắt bớt");
  } finally {
    setAppLocale("en");
  }
});

test("a legacy event without detail still reads cleanly", () => {
  setAppLocale("en");
  const row = presentTechnicalEvent(event());
  assert.equal(row.activity, "Repository evidence inspected");
  assert.equal(row.toolPhrase, null);
  assert.equal(row.duration, null);
  assert.equal(row.resultCount, null);
  assert.equal(row.tokens, null);
});

test("unknown or foreign label keys never leak: they fall back to the generic activity text", () => {
  setAppLocale("en");
  assert.equal(
    presentTechnicalEvent(
      event({ labelKey: "assessment.activity.somethingNew" }),
    ).activity,
    "Activity",
  );
  assert.equal(
    presentTechnicalEvent(event({ labelKey: "pages.secret.key" })).activity,
    "Activity",
  );
  assert.equal(
    presentTechnicalEvent(event({ labelKey: null })).activity,
    "Activity",
  );
});

test("an accepted-evidence event is translated, not printed as its event type", () => {
  setAppLocale("en");
  const row = presentTechnicalEvent(
    event({
      eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.EVIDENCE_ACCEPTED,
      labelKey: null,
    }),
  );
  assert.equal(row.activity, "Evidence accepted");
});

test("identifiers are shortened to eight characters and keep the full value", () => {
  setAppLocale("en");
  const row = presentTechnicalEvent(event());
  assert.deepEqual(
    row.identifiers.map((id) => [id.label, id.shortValue, id.value]),
    [
      ["Tool call", "call_012", "call_0123456789abcdef"],
      ["Execution", "33333333", EXECUTION_ID],
    ],
  );
});

test("the scrubbed target of a repository step is passed through as plain text", () => {
  setAppLocale("en");
  const row = presentTechnicalEvent(
    event({
      detail: {
        toolCategory: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE,
        target: "src/retention/policy.ts",
      },
    }),
  );
  assert.equal(row.target, "src/retention/policy.ts");
  assert.equal(presentTechnicalEvent(event()).target, null);
});
