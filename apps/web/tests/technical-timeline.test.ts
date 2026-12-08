import assert from "node:assert/strict";
import { test } from "node:test";
import { AGENTIC_ASSESSMENT_EVENT_TYPES } from "@lcsp/contracts/assessment";
import {
  TECHNICAL_GROUP_KINDS as GROUP,
  TECHNICAL_ITEM_TYPES as ITEM,
  type TechnicalTimelineGroup,
} from "../src/features/assessment-runtime/types/technical-timeline.types.ts";
// Both summaries describe the same work states.
import {
  WORK_STEP_STATUSES as STATUS,
  type TechnicalEvent,
  type UsageTotals,
} from "../src/features/assessment-runtime/types/conversation.types.ts";
import { buildTechnicalTimeline } from "../src/features/assessment-runtime/utils/technical-timeline.ts";
import { LABEL } from "./support/assessment-conversation-fixtures.ts";

const ev = (
  sequence: number,
  seconds: number,
  labelKey: string | null,
  overrides: Partial<TechnicalEvent> = {},
): TechnicalEvent => ({
  eventId: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
  sequence,
  timestamp: new Date(Date.UTC(2026, 9, 11, 10, 0, seconds)).toISOString(),
  eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.ACTIVITY_RECORDED,
  actorType: "ASSESSMENT_ROOT",
  labelKey,
  executionId: null,
  taskId: null,
  toolCallId: null,
  invocationId: null,
  usage: null,
  detail: null,
  ...overrides,
});
const ruleStart = (sequence: number, seconds: number, concept: string | null) =>
  ev(sequence, seconds, LABEL.RULE_INVESTIGATION_STARTED, {
    assessmentRuleId: concept ? `rule-${sequence}` : null,
    ruleConcept: concept,
  });
const taskStart = (sequence: number, seconds: number, taskId: string | null) =>
  ev(sequence, seconds, LABEL.TASK_STARTED, { taskId, actorType: "SUBAGENT" });
const taskEnd = (sequence: number, seconds: number, taskId: string | null) =>
  ev(sequence, seconds, LABEL.TASK_FINISHED, { taskId, actorType: "SUBAGENT" });
const step = (
  sequence: number,
  seconds: number,
  overrides: Partial<TechnicalEvent> = {},
) => ev(sequence, seconds, LABEL.REPOSITORY_INSPECTED, overrides);
const usage = (input: number, output: number): UsageTotals => ({
  inputTokens: input,
  outputTokens: output,
  totalTokens: input + output,
  invocations: 1,
});

const sequences = (group: TechnicalTimelineGroup) =>
  group.items.flatMap((item) =>
    item.type === ITEM.STEP ? [item.event.sequence] : [],
  );
const tasks = (group: TechnicalTimelineGroup) =>
  group.items.flatMap((item) => (item.type === ITEM.GROUP ? [item.group] : []));
const DONE = { running: false };
const RUNNING = { running: true };

test("events without a rule start form one general group of plain steps", () => {
  const roots = buildTechnicalTimeline([step(1, 0), step(2, 3)], DONE);
  assert.equal(roots.length, 1);
  const [general] = roots;
  assert.equal(general?.kind, GROUP.GENERAL);
  assert.deepEqual(sequences(general!), [1, 2]);
  assert.equal(general?.stepCount, 2);
  assert.equal(general?.durationMs, 3000);
  assert.equal(general?.status, STATUS.DONE);
});

test("each rule start opens a rule group titled by its concept; only the last one is active while running", () => {
  const input = [
    step(1, 0),
    ruleStart(2, 1, "Notice retention"),
    step(3, 2),
    step(4, 5),
    ruleStart(5, 6, "Notice definition"),
    step(6, 8),
  ];
  const running = buildTechnicalTimeline(input, RUNNING);
  assert.deepEqual(
    running.map((group) => [group.kind, group.ruleConcept]),
    [
      [GROUP.GENERAL, null],
      [GROUP.RULE, "Notice retention"],
      [GROUP.RULE, "Notice definition"],
    ],
  );
  assert.deepEqual(running.map(sequences), [[1], [3, 4], [6]]);
  assert.deepEqual(
    running.map((group) => group.status),
    [STATUS.DONE, STATUS.DONE, STATUS.ACTIVE],
  );
  assert.equal(running[1]?.durationMs, 4000);
  const finished = buildTechnicalTimeline(input, DONE);
  assert.equal(finished.at(-1)?.status, STATUS.DONE);
});

test("a task group wraps the steps between its start and finish and counts toward its rule", () => {
  const roots = buildTechnicalTimeline(
    [
      ruleStart(1, 0, "Notice retention"),
      taskStart(2, 1, "t-1"),
      step(3, 2),
      step(4, 4),
      taskEnd(5, 6, "t-1"),
      step(6, 7),
    ],
    DONE,
  );
  assert.equal(roots.length, 1);
  const [rule] = roots;
  const [task] = tasks(rule!);
  assert.equal(task?.kind, GROUP.TASK);
  assert.equal(task?.taskIndex, 1);
  assert.deepEqual(sequences(task!), [3, 4]);
  assert.equal(task?.stepCount, 2);
  assert.equal(task?.durationMs, 5000);
  assert.equal(task?.status, STATUS.DONE);
  assert.deepEqual(sequences(rule!), [6]);
  assert.equal(rule?.stepCount, 3);
});

test("overlapping tasks leave their steps at rule level rather than guessing", () => {
  const [rule] = buildTechnicalTimeline(
    [
      ruleStart(1, 0, "Notice retention"),
      taskStart(2, 1, "t-1"),
      taskStart(3, 2, "t-2"),
      step(4, 3),
      taskEnd(5, 4, "t-1"),
      taskEnd(6, 5, "t-2"),
    ],
    DONE,
  );
  assert.deepEqual(sequences(rule!), [4]);
  assert.deepEqual(
    tasks(rule!).map((task) => [task.taskIndex, task.stepCount]),
    [
      [1, 0],
      [2, 0],
    ],
  );
  assert.equal(rule?.stepCount, 1);
});

test("an unfinished task is active only while the turn runs, and a new rule closes it", () => {
  const input = [
    ruleStart(1, 0, "A"),
    taskStart(2, 1, "t-1"),
    step(3, 2),
  ];
  const [runningRule] = buildTechnicalTimeline(input, RUNNING);
  assert.equal(runningRule?.status, STATUS.ACTIVE);
  assert.equal(tasks(runningRule!)[0]?.status, STATUS.ACTIVE);
  const [finishedRule] = buildTechnicalTimeline(input, DONE);
  assert.equal(finishedRule?.status, STATUS.DONE);
  assert.equal(tasks(finishedRule!)[0]?.status, STATUS.DONE);

  const [first, second] = buildTechnicalTimeline(
    [...input, ruleStart(4, 3, "B"), step(5, 4)],
    RUNNING,
  );
  assert.equal(first?.status, STATUS.DONE);
  assert.equal(tasks(first!)[0]?.status, STATUS.DONE);
  assert.equal(second?.status, STATUS.ACTIVE);
});

test("token usage is summed per task and into its rule, and absent usage stays null", () => {
  const [rule] = buildTechnicalTimeline(
    [
      ruleStart(1, 0, "A"),
      taskStart(2, 1, "t-1"),
      step(3, 2, { usage: usage(100, 20), invocationId: "inv-a" }),
      taskEnd(4, 3, "t-1"),
      step(5, 4, { usage: usage(50, 10), invocationId: "inv-b" }),
    ],
    DONE,
  );
  assert.deepEqual(tasks(rule!)[0]?.usage, usage(100, 20));
  assert.equal(rule?.usage?.inputTokens, 150);
  assert.equal(rule?.usage?.outputTokens, 30);
  assert.equal(rule?.usage?.invocations, 2);
  const [bare] = buildTechnicalTimeline([step(1, 0)], DONE);
  assert.equal(bare?.usage, null);
});

test("unmatched task markers stay visible as steps instead of vanishing", () => {
  const [general] = buildTechnicalTimeline(
    [taskEnd(1, 0, "ghost"), taskStart(2, 1, null)],
    DONE,
  );
  assert.equal(general?.kind, GROUP.GENERAL);
  assert.deepEqual(sequences(general!), [1, 2]);
});
