import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act } from "react";
import {
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  ASSESSMENT_ACTIVITY_OUTCOMES,
  ASSESSMENT_ACTIVITY_TOOL_CATEGORIES,
} from "@lcsp/contracts/assessment";
import { render } from "./support/dom.ts";
import { TooltipProvider } from "../src/components/ui/tooltip.tsx";
import { setAppLocale } from "../src/lib/locale.ts";
import { ConversationTechnicalDetails } from "../src/features/assessment-runtime/components/molecules/conversation-technical-details.tsx";
import type { TechnicalEvent } from "../src/features/assessment-runtime/types/conversation.types.ts";
import {
  EXECUTION_ID,
  LABEL,
} from "./support/assessment-conversation-fixtures.ts";

const event = (
  sequence: number,
  overrides: Partial<TechnicalEvent> = {},
): TechnicalEvent => ({
  eventId: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
  sequence,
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

const EVENTS = [
  event(4, {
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
  event(5, {
    detail: {
      toolCategory: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.SEARCH_TEXT,
      outcome: ASSESSMENT_ACTIVITY_OUTCOMES.FAILED,
      durationMs: 30,
    },
  }),
  event(6),
];

test("en: rows read as plain sentences with tool, duration, results and tokens", () => {
  act(() => setAppLocale("en"));
  const view = render(<ConversationTechnicalDetails events={EVENTS} />);
  const rows = [...view.querySelectorAll('[data-slot="technical-event"]')];
  assert.equal(rows.length, 3);
  const first = rows[0]?.textContent ?? "";
  assert.match(first, /\d{2}:\d{2}:\d{2}/);
  assert.match(first, /Repository evidence inspected/);
  assert.match(first, /Read file/);
  assert.match(first, /2s/);
  assert.match(first, /Results: 12/);
  assert.match(first, /100 tokens in · 20 tokens out/);
});

test("a failed step is marked with text and a data attribute, not colour alone", () => {
  act(() => setAppLocale("en"));
  const view = render(<ConversationTechnicalDetails events={EVENTS} />);
  const failed = view.querySelector('[data-outcome="FAILED"]');
  assert.ok(failed);
  assert.match(failed.textContent ?? "", /Failed/);
  assert.match(failed.textContent ?? "", /Searched text/);
});

test("no raw event type, label key or full identifier appears in the visible text", () => {
  act(() => setAppLocale("en"));
  const view = render(<ConversationTechnicalDetails events={EVENTS} />);
  const text = view.textContent ?? "";
  assert.doesNotMatch(text, /ACTIVITY_RECORDED|EVIDENCE_ACCEPTED/);
  assert.doesNotMatch(text, /assessment\.activity\./);
  assert.doesNotMatch(text, /call_0123456789abcdef/);
  assert.doesNotMatch(text, new RegExp(EXECUTION_ID));
  const shown = view.querySelector('[data-slot="technical-event-identifier"]');
  assert.ok(shown);
  // A shortened identifier has a keyboard-focusable hint and no native hover title.
  assert.equal(shown.getAttribute("title"), null);
  const hint = shown.closest<HTMLElement>('[data-slot="tooltip-trigger"]');
  assert.equal(hint?.tabIndex, 0);
  assert.equal(hint.getAttribute("title"), null);
  assert.equal(shown.textContent, "call_012");
});

test("a legacy event without detail renders its translated label only", () => {
  act(() => setAppLocale("en"));
  const view = render(<ConversationTechnicalDetails events={[event(6)]} />);
  const text = view.textContent ?? "";
  assert.match(text, /Repository evidence inspected/);
  assert.doesNotMatch(text, /undefined|null/);
  assert.doesNotMatch(text, /Results:/);
});

test("vi: copy is localized", () => {
  act(() => setAppLocale("vi"));
  try {
    const view = render(<ConversationTechnicalDetails events={EVENTS} />);
    const text = view.textContent ?? "";
    assert.match(text, /Chi tiết kỹ thuật/);
    assert.match(text, /Đọc tệp/);
    assert.match(text, /Kết quả: 12/);
    assert.match(text, /Thất bại/);
    assert.match(text, /Mã định danh/);
  } finally {
    act(() => setAppLocale("en"));
  }
});

test("an empty list keeps the no-events message", () => {
  act(() => setAppLocale("en"));
  const view = render(<ConversationTechnicalDetails events={[]} />);
  assert.match(view.textContent ?? "", /No events recorded\./);
});

const GROUPED = [
  event(1, {
    labelKey: LABEL.RULE_INVESTIGATION_STARTED,
    assessmentRuleId: "ER-RET",
    ruleConcept: "Notice retention",
    toolCallId: null,
  }),
  event(2, {
    labelKey: LABEL.TASK_STARTED,
    taskId: "task-1",
    actorType: "SUBAGENT",
    toolCallId: null,
  }),
  event(3, {
    toolCallId: "call-3",
    detail: {
      toolCategory: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE,
      outcome: ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
      durationMs: 40,
      target: "src/retention/policy.ts",
    },
  }),
  event(4, {
    labelKey: LABEL.TASK_FINISHED,
    taskId: "task-1",
    actorType: "SUBAGENT",
    toolCallId: null,
  }),
  event(5, {
    labelKey: LABEL.RULE_INVESTIGATION_STARTED,
    assessmentRuleId: "ER-DEF",
    ruleConcept: "Notice definition",
    toolCallId: null,
  }),
  event(6, {
    toolCallId: "call-6",
    detail: {
      toolCategory: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.SEARCH_TEXT,
      outcome: ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
      resultCount: 2,
      target: "retention days",
    },
  }),
];

test("en: rules and tasks become nested groups, the running rule is open and targets are shown", () => {
  act(() => setAppLocale("en"));
  const view = render(
    <TooltipProvider>
      <ConversationTechnicalDetails events={GROUPED} running />
    </TooltipProvider>,
  );
  const groups = [...view.querySelectorAll('[data-slot="technical-group"]')];
  assert.equal(groups.length, 3);
  const opened = groups.map(
    (group) => group.querySelector("details")?.open ?? false,
  );
  assert.deepEqual(opened, [false, false, true]);
  const text = view.textContent ?? "";
  assert.match(text, /Rule: Notice retention/);
  assert.match(text, /Task 1/);
  assert.match(text, /Rule: Notice definition/);
  assert.match(text, /Running/);
  assert.match(text, /Done/);
  assert.equal(
    view.querySelectorAll('[data-slot="technical-event"]').length,
    2,
  );
  // Preserve visible target text and expose its hint to keyboard users.
  const target = view.querySelector<HTMLElement>(
    '[data-slot="technical-event-target"]',
  );
  assert.ok(target);
  assert.equal(target.querySelector("[title]"), null);
  assert.equal(target.getAttribute("title"), null);
  assert.equal(
    target.querySelector<HTMLElement>('[data-slot="tooltip-trigger"]')?.tabIndex,
    0,
  );
  assert.match(target?.textContent ?? "", /src\/retention\/policy\.ts/);
  assert.doesNotMatch(text, /assessment\.activity/);
});

test("vi: group titles are translated", () => {
  act(() => setAppLocale("vi"));
  try {
    const view = render(<ConversationTechnicalDetails events={GROUPED} />);
    const text = view.textContent ?? "";
    assert.match(text, /Quy tắc: Notice retention/);
    assert.match(text, /Tác vụ 1/);
    assert.match(text, /Hoàn tất/);
    assert.doesNotMatch(text, /Đang chạy/);
  } finally {
    act(() => setAppLocale("en"));
  }
});
