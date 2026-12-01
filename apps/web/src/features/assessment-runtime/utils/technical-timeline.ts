import { ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS } from "@lcsp/contracts/assessment-domain";
import {
  WORK_STEP_STATUSES,
  type TechnicalEvent,
  type UsageTotals,
} from "../types/conversation.types";
import {
  TECHNICAL_GROUP_KINDS,
  TECHNICAL_ITEM_TYPES,
  type TechnicalGroupKind,
  type TechnicalTimelineGroup,
  type TechnicalTimelineItem,
} from "../types/technical-timeline.types";
import { addUsage } from "./conversation-usage";

const LABELS = ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS;

type GroupBuilder = {
  key: string;
  kind: TechnicalGroupKind;
  ruleConcept: string | null;
  taskIndex: number | null;
  firstAt: number;
  lastAt: number;
  /** False once a task finished or a later rule started; only open groups may show as running. */
  open: boolean;
  stepCount: number;
  usage: UsageTotals | null;
  items: Array<
    | { type: typeof TECHNICAL_ITEM_TYPES.STEP; event: TechnicalEvent }
    | { type: typeof TECHNICAL_ITEM_TYPES.GROUP; builder: GroupBuilder }
  >;
};

/**
 * Business purpose: Start one rule, task or general bucket of the technical-details tree so its steps, usage and time span can be accumulated.
 *
 * Business rules:
 * - A new group is always open and empty; only rule groups carry a concept and only task groups carry their 1-based position inside the rule.
 *
 * Execution flow:
 * 1. Parse the opening event time as the initial start and end of the span.
 * 2. Return an empty open builder tagged with its kind, key and optional concept or task index.
 *
 * Failure cases:
 * - An unparseable timestamp yields a NaN span start, which later events cannot widen; the finished duration is clamped to zero.
 *
 * Side effects:
 * - Pure construction of an in-memory builder; nothing is persisted or published.
 */
function newGroup(
  kind: TechnicalGroupKind,
  key: string,
  at: string,
  extra: { ruleConcept?: string | null; taskIndex?: number } = {},
): GroupBuilder {
  const time = Date.parse(at);
  return {
    key,
    kind,
    ruleConcept: extra.ruleConcept ?? null,
    taskIndex: extra.taskIndex ?? null,
    firstAt: time,
    lastAt: time,
    open: true,
    stepCount: 0,
    usage: null,
    items: [],
  };
}

/**
 * Business purpose: Keep each group's reported duration equal to the time between its first and last recorded event.
 *
 * Business rules:
 * - The span only ever widens; events with an unreadable timestamp never change it.
 *
 * Execution flow:
 * 1. Parse the event time and ignore it when it is not a finite number.
 * 2. Move the group's start earlier or its end later when the event falls outside the span.
 *
 * Failure cases:
 * - An invalid timestamp leaves the span unchanged instead of corrupting the duration.
 *
 * Side effects:
 * - Mutates only the in-memory group builder owned by the current projection call.
 */
function touch(group: GroupBuilder, at: string): void {
  const time = Date.parse(at);
  if (!Number.isFinite(time)) return;
  group.firstAt = Math.min(group.firstAt, time);
  group.lastAt = Math.max(group.lastAt, time);
}

/**
 * Business purpose: Make a group's step total, token usage and duration reflect every step that counts toward it.
 *
 * Business rules:
 * - Each step adds exactly one to the step count; token usage is summed only when the step carries an invocation's usage, so groups without usage stay null.
 *
 * Execution flow:
 * 1. Increment the group's step count.
 * 2. Add the step's usage to the group's running total when present.
 * 3. Widen the group's time span to the step's timestamp.
 *
 * Failure cases:
 * - A step without usage is still counted and never produces fabricated token numbers.
 *
 * Side effects:
 * - Mutates only the in-memory group builder owned by the current projection call; the step itself is pushed by the caller.
 */
function count(group: GroupBuilder, event: TechnicalEvent): void {
  group.stepCount += 1;
  if (event.usage) group.usage = addUsage(group.usage, event.usage);
  touch(group, event.timestamp);
}

/**
 * Business purpose: Turn the accumulated group builders into the immutable tree the customer sees, with a clear running or done state per group.
 *
 * Business rules:
 * - A group is shown as running only while the turn itself is running, the group is still open and every enclosing group is also running.
 * - Duration is the span between the group's first and last event and is never negative.
 *
 * Execution flow:
 * 1. Resolve the group's active state from the turn state, its own open flag and its parent's state.
 * 2. Finish nested task groups recursively with that state and keep plain steps as they are.
 * 3. Return the group with status, duration, step count and usage.
 *
 * Failure cases:
 * - A closed or superseded group always resolves to done, even when the turn is still running.
 *
 * Side effects:
 * - Pure conversion into new result objects; nothing is persisted or published.
 */
function finish(
  group: GroupBuilder,
  running: boolean,
  parentActive: boolean,
): TechnicalTimelineGroup {
  const active = running && group.open && parentActive;
  const items: TechnicalTimelineItem[] = group.items.map((item) =>
    item.type === TECHNICAL_ITEM_TYPES.STEP
      ? item
      : {
          type: TECHNICAL_ITEM_TYPES.GROUP,
          group: finish(item.builder, running, active),
        },
  );
  return {
    key: group.key,
    kind: group.kind,
    ruleConcept: group.ruleConcept,
    taskIndex: group.taskIndex,
    // Keep disclosure state aligned with the work turn's running/done vocabulary.
    status: active ? WORK_STEP_STATUSES.ACTIVE : WORK_STEP_STATUSES.DONE,
    durationMs: Math.max(0, group.lastAt - group.firstAt),
    stepCount: group.stepCount,
    usage: group.usage,
    items,
  };
}

/**
 * Business purpose: Show the customer the order of the work behind one turn as rules, the tasks delegated inside each rule, and the steps each performed, instead of one flat event list.
 *
 * Business rules:
 * - A rule-investigation start event opens a rule group and closes the previous one together with any task still open; steps before the first rule start belong to a general group.
 * - A task start with a task id opens a task group inside the current rule; the finish event with the same id closes it. Markers that cannot be matched stay visible as plain steps.
 * - A step belongs to a task only while exactly one task is open; with none or several open it stays at rule level, because a wrong attribution is worse than a flatter tree.
 * - A group shows as running only while the turn itself is running and the group has not been closed; rule titles come from the already-resolved rule concept, never from raw ids or label keys.
 *
 * Execution flow:
 * 1. Walk the events in canonical sequence order, keeping the current rule group and the open tasks.
 * 2. Route each event: rule start, task start, task finish, or step; update counters, token usage and time span of every group the step counts toward.
 * 3. Resolve each group's running/done status and duration, then return the groups in order of appearance.
 *
 * Failure cases:
 * - An empty list returns no groups; unknown or missing rule concepts yield a rule group without a concept so the caller can use generic wording; an unfinished task is closed by the next rule start or by the end of the turn.
 *
 * Side effects:
 * - Pure projection of already-recorded events: nothing is persisted, published or mutated, and the input is not modified.
 */
export function buildTechnicalTimeline(
  events: readonly TechnicalEvent[],
  options: { running: boolean },
): TechnicalTimelineGroup[] {
  const roots: GroupBuilder[] = [];
  const openTasks = new Map<string, GroupBuilder>();
  // Boxed so the helper below and the loop share one mutable "current rule" without type narrowing surprises.
  const state: { current: GroupBuilder | null; taskCount: number } = {
    current: null,
    taskCount: 0,
  };

  /**
   * Business purpose: Make sure every step has a group to live in, even when the turn recorded work before any rule investigation started.
   *
   * Business rules:
   * - Steps seen before the first rule start go into a single general group; once a rule or general group exists it stays the current group.
   *
   * Execution flow:
   * 1. Return the current group when one exists.
   * 2. Otherwise open a general group at this event and make it current.
   *
   * Failure cases:
   * - No failure path: a missing current group is created rather than dropping the event.
   *
   * Side effects:
   * - Adds a general group to the in-memory result of the current projection call only.
   */
  const ensureCurrent = (event: TechnicalEvent): GroupBuilder => {
    if (state.current) return state.current;
    const general = newGroup(
      TECHNICAL_GROUP_KINDS.GENERAL,
      `general:${event.sequence}`,
      event.timestamp,
    );
    state.current = general;
    roots.push(general);
    return general;
  };

  for (const event of events) {
    if (event.labelKey === LABELS.RULE_INVESTIGATION_STARTED) {
      for (const task of openTasks.values()) task.open = false;
      openTasks.clear();
      if (state.current) state.current.open = false;
      const rule = newGroup(
        TECHNICAL_GROUP_KINDS.RULE,
        `rule:${event.sequence}`,
        event.timestamp,
        { ruleConcept: event.ruleConcept ?? null },
      );
      state.current = rule;
      state.taskCount = 0;
      roots.push(rule);
      continue;
    }
    if (
      event.labelKey === LABELS.TASK_STARTED &&
      event.taskId &&
      !openTasks.has(event.taskId)
    ) {
      const rule = ensureCurrent(event);
      state.taskCount += 1;
      const task = newGroup(
        TECHNICAL_GROUP_KINDS.TASK,
        `task:${event.sequence}`,
        event.timestamp,
        { taskIndex: state.taskCount },
      );
      rule.items.push({ type: TECHNICAL_ITEM_TYPES.GROUP, builder: task });
      openTasks.set(event.taskId, task);
      touch(rule, event.timestamp);
      continue;
    }
    if (event.labelKey === LABELS.TASK_FINISHED && event.taskId) {
      const task = openTasks.get(event.taskId);
      if (task) {
        task.open = false;
        openTasks.delete(event.taskId);
        touch(task, event.timestamp);
        touch(ensureCurrent(event), event.timestamp);
        continue;
      }
    }
    const rule = ensureCurrent(event);
    const [onlyTask] = openTasks.size === 1 ? [...openTasks.values()] : [];
    const target = onlyTask ?? rule;
    target.items.push({ type: TECHNICAL_ITEM_TYPES.STEP, event });
    count(target, event);
    if (target !== rule) count(rule, event);
  }

  return roots.map((group) => finish(group, options.running, true));
}
