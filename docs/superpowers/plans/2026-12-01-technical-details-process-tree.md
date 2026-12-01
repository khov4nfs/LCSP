# Technical Details Process Tree Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show "Chi tiết kỹ thuật" as a nested rule → task → step tree, with a bounded, secret-scrubbed file path or search text on each repository step.

**Architecture:** The runner publishes a truncated `target` for file and search tools; the API re-validates and scrubs it into `AssessmentActivityDetail.target` and stamps the rule-investigation event with `assessmentRuleId`. The web projection resolves the rule concept, a pure `buildTechnicalTimeline` turns the flat events of one work turn into a tree, and two molecules render it.

**Tech Stack:** TypeScript (zod contracts, NestJS/Jest API, Next.js/React + node:test web), Python (deepagents runner, pytest), `@lcsp/i18n` message catalogs.

**Spec:** `docs/superpowers/specs/2026-12-01-technical-details-process-tree-design.md` (builds on `2026-12-01-runtime-technical-details-design.md`).

## Global Constraints

- Branch is `feat/LCSP-428-assessment-flow`. **Do not run `git commit` or `git push`**: the user decides when. If the user later asks for a commit, it must carry NO `Co-Authored-By` trailer (explicit user rule for this branch).
- Contract values are `as const` objects with derived types; no TypeScript `enum`, no string-literal unions (`AGENTS.md` "Contract value-set typing").
- Every new or changed business function carries the five-heading JSDoc (TS) or docstring (Python): **Business purpose / Business rules / Execution flow / Failure cases / Side effects**. Run `pnpm run check:business-logic-docs` at the end; never regenerate its baseline.
- All customer-facing copy comes from `@lcsp/i18n` keys in BOTH `vi` and `en`; no hardcoded display strings in `apps/web`.
- Tailwind: canonical utilities only, no arbitrary `-[...]` values where a built-in exists. Feature components live in `features/assessment-runtime/components/molecules/`; types in `types/`, config in `config/`.
- Raw label keys, event types, tool names and full identifiers are never printed to the customer (unchanged from sub-project A).
- `target` limits: at most **160** characters, one line, no control characters. A rejected `target` is dropped alone; the rest of the detail is kept.
- Secret-like patterns for `target` (mirror `deepagents/decision/redaction.py` `SECRET_VALUE_PATTERNS`): `Bearer …`, `gh[pousr]_…{20,}`, `sk-…{20,}`, `AKIA…{16}`, `api_key|token|secret|password|credential` followed by `:`/`=` and ≥ 12 value characters.
- Attribution rule: a tool step goes inside a task group only while **exactly one** task is open; otherwise it stays at rule level.
- The runner is Python 3.11 under `deepagents/.venv`; run tests with `PYTHONUTF8=1 .venv/Scripts/python -m pytest …` from `deepagents/`.

## File Structure

| File | Responsibility |
|---|---|
| `packages/contracts/src/assessment/agentic-runtime.ts` (modify) | `target` limit + field, `assessmentRuleId` on the activity payload |
| `packages/contracts/test/activity-detail.spec.ts` (modify) | contract tests for the two fields |
| `apps/api/.../publish-agent-stream-event/activity-detail.ts` (modify) | `safeTarget` trust boundary; `buildActivityDetail` carries `target` |
| `apps/api/.../publish-agent-stream-event/activity-detail.spec.ts` (modify) | target tests |
| `apps/api/.../start-rule-investigation/start-rule-investigation.handler.ts` (modify) | stamp `assessmentRuleId` |
| `apps/api/.../start-rule-investigation/start-rule-investigation.handler.spec.ts` (create) | handler test |
| `deepagents/assessment_root/tools.py` (modify) | `_activity_target`; `_publish_result` adds `target` |
| `deepagents/tests/test_assessment_root_agent.py` (modify) | runner tests; two existing tests updated |
| `packages/i18n/src/{types.ts,locales/vi/pages.ts,locales/en/pages.ts}` (modify) | 8 new `work.*` keys |
| `apps/web/src/features/assessment-runtime/types/technical-timeline.types.ts` (create) | group/item constants and types |
| `apps/web/src/features/assessment-runtime/utils/technical-timeline.ts` (create) | pure `buildTechnicalTimeline` |
| `apps/web/src/features/assessment-runtime/utils/technical-group-presentation.ts` (create) | group header text |
| `apps/web/src/features/assessment-runtime/types/conversation.types.ts` (modify) | `TechnicalEvent.assessmentRuleId` / `ruleConcept` |
| `apps/web/src/features/assessment-runtime/utils/conversation-projection.ts` (modify) | copy rule id, post-pass fills concept |
| `apps/web/src/features/assessment-runtime/utils/technical-event-presentation.ts` (modify) | row `target`; export `durationText` |
| `apps/web/src/features/assessment-runtime/components/molecules/conversation-technical-event-row.tsx` (modify) | render `target` line |
| `apps/web/src/features/assessment-runtime/components/molecules/conversation-technical-process-group.tsx` (create) | recursive group disclosure |
| `apps/web/src/features/assessment-runtime/components/molecules/conversation-technical-details.tsx` (modify) | build tree, flat fallback, `running` prop |
| `apps/web/src/features/assessment-runtime/components/molecules/conversation-work-turn.tsx` (modify) | pass `running` |
| `apps/web/tests/support/assessment-conversation-fixtures.ts` (modify) | `activity()` accepts `assessmentRuleId` |
| `apps/web/tests/{technical-timeline.test.ts (create), technical-event-presentation.test.ts, conversation-technical-details.test.tsx, assessment-conversation-projection.test.ts}` | web tests |

---

### Task 1: Contract — `target` and `assessmentRuleId`

**Files:**
- Modify: `packages/contracts/src/assessment/agentic-runtime.ts` (limits near line 240, detail schema near line 1037, payload schema near line 1058)
- Test: `packages/contracts/test/activity-detail.spec.ts`

**Interfaces:**
- Produces: `ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_TARGET_LENGTH` (= 160); `AssessmentActivityDetail.target?: string`; `AssessmentActivityPayload.assessmentRuleId?: string`. Tasks 2, 3, 5, 6 rely on these names.

- [ ] **Step 1: Write the failing tests**

In `packages/contracts/test/activity-detail.spec.ts`, inside `describe("assessment activity detail", …)` directly after the test `"still accepts a legacy payload without detail and an empty detail"`, add:

```ts
  it("accepts a bounded single-line target and a rule id on the payload", () => {
    expect(
      assessmentActivityDetailSchema.safeParse({
        toolCategory: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE,
        target: "src/auth/session.ts",
      }).success,
    ).toBe(true);
    expect(
      assessmentActivityDetailSchema.safeParse({
        target: "x".repeat(ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_TARGET_LENGTH),
      }).success,
    ).toBe(true);
    expect(
      assessmentActivityPayloadSchema.safeParse({
        kind: ASSESSMENT_ACTIVITY_KINDS.DOMAIN,
        labelKey: "assessment.activity.ruleInvestigationStarted",
        assessmentRuleId: "ER-RET",
      }).success,
    ).toBe(true);
  });

  it.each(["", "a\nb", "a\u0000b", "x".repeat(161)])(
    "rejects an unusable target %p",
    (target) => {
      expect(assessmentActivityDetailSchema.safeParse({ target }).success).toBe(
        false,
      );
    },
  );

  it("rejects an empty rule id on the payload", () => {
    expect(
      assessmentActivityPayloadSchema.safeParse({
        ...base,
        assessmentRuleId: "",
      }).success,
    ).toBe(false);
  });
```

- [ ] **Step 2: Run to verify failure**

Run: `pnpm --dir packages/contracts test -- activity-detail`
Expected: FAIL (`MAX_TARGET_LENGTH` undefined / `target` rejected by the strict object).

- [ ] **Step 3: Implement**

In `packages/contracts/src/assessment/agentic-runtime.ts`:

1. Replace the limits block:

```ts
export const ASSESSMENT_ACTIVITY_DETAIL_LIMITS = {
  MAX_DURATION_MS: 86_400_000,
  MAX_RESULT_COUNT: 1_000_000,
  MAX_TARGET_LENGTH: 160,
} as const;
```

2. In `assessmentActivityDetailSchema`, add after the `resultCount` field (before the closing `});`):

```ts
  /** The file path or search text of a repository step: one line, no control characters, already scrubbed by the API. */
  target: z
    .string()
    .min(1)
    .max(ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_TARGET_LENGTH)
    .regex(/^[^\p{Cc}]+$/u)
    .optional(),
```

3. In `assessmentActivityPayloadSchema`, add after `summary: privateTextSchema.optional(),`:

```ts
  /** Set only by the rule-investigation domain event so the timeline can group work by rule. */
  assessmentRuleId: identifierSchema.optional(),
```

- [ ] **Step 4: Run tests and the contract literal check**

Run: `pnpm --dir packages/contracts test -- activity-detail` → PASS.
Run: `pnpm exec prettier --write packages/contracts/test/activity-detail.spec.ts packages/contracts/src/assessment/agentic-runtime.ts` then `pnpm run check:contracts` → pass.

---

### Task 2: API — scrub `target`, stamp the rule id

**Files:**
- Modify: `apps/api/src/modules/assessment/application/commands/publish-agent-stream-event/activity-detail.ts`
- Modify: `apps/api/src/modules/assessment/application/commands/start-rule-investigation/start-rule-investigation.handler.ts` (payload near line 105)
- Test: `.../publish-agent-stream-event/activity-detail.spec.ts`; create `.../start-rule-investigation/start-rule-investigation.handler.spec.ts`

**Interfaces:**
- Consumes: Task 1 contract names.
- Produces: `buildActivityDetail` input is unchanged (`data` may now contain `target`); `safeTarget(value: unknown): string | undefined` (module-private).

- [ ] **Step 1: Write the failing tests**

Append to `activity-detail.spec.ts` (after the last `describe`'s closing, as a new top-level block):

```ts
describe("buildActivityDetail target", () => {
  it.each([
    ["read_file", "src/auth/session.ts"],
    ["ls", "src/auth"],
    ["glob", "**/*.ts"],
    ["grep", "retention"],
    ["search_code_text", "retention days"],
  ])("keeps the target of %p", (toolName, target) => {
    expect(
      tool(toolName, ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED, { target })?.target,
    ).toBe(target);
  });

  it.each([
    "search_code_graph",
    "trace_call_path",
    "get_repository_architecture",
    "something_new",
  ])("never carries a target for %p", (toolName) => {
    expect(
      tool(toolName, ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED, {
        target: "src/auth/session.ts",
      })?.target,
    ).toBeUndefined();
  });

  it("never carries a target on a model call", () => {
    expect(
      buildActivityDetail({
        isModel: true,
        toolName: null,
        status: null,
        data: { target: "src/auth/session.ts", duration_ms: 5 },
      }),
    ).toEqual({
      outcome: ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
      durationMs: 5,
    });
  });

  it("keeps the target of a failed call and still omits its result count", () => {
    expect(
      tool("read_file", ASSESSMENT_ACTIVITY_OUTCOMES.FAILED, {
        target: "src/missing.ts",
        result_count: 0,
        duration_ms: 3,
      }),
    ).toEqual({
      toolCategory: CATEGORY.READ_FILE,
      outcome: ASSESSMENT_ACTIVITY_OUTCOMES.FAILED,
      durationMs: 3,
      target: "src/missing.ts",
    });
  });

  it("collapses whitespace and truncates to the contract maximum", () => {
    const collapsed = tool("grep", ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED, {
      target: "  notice \n\t retention  ",
    });
    expect(collapsed?.target).toBe("notice retention");
    const long = tool("grep", ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED, {
      target: "a".repeat(500),
    });
    expect(long?.target).toHaveLength(160);
    expect(long?.target?.endsWith("…")).toBe(true);
  });

  it.each([
    "Bearer abcdefghijklmnop",
    `ghp_${"a".repeat(30)}`,
    `sk-${"a".repeat(24)}`,
    `AKIA${"ABCDEFGHIJKLMNOP"}`,
    "api_key=abcdefghijkl1234",
    "password: 'hunter2hunter2xx'",
  ])("drops only the target when it looks like a secret: %p", (target) => {
    expect(
      tool("grep", ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED, {
        target,
        duration_ms: 30,
        result_count: 4,
      }),
    ).toEqual({
      toolCategory: CATEGORY.SEARCH_TEXT,
      outcome: ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
      durationMs: 30,
      resultCount: 4,
    });
  });

  it.each([undefined, null, 42, "", "   ", "a\u0000b"])(
    "ignores an unusable target %p",
    (target) => {
      expect(
        tool("grep", ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED, { target })
          ?.target,
      ).toBeUndefined();
    },
  );
});
```

Create `start-rule-investigation.handler.spec.ts`:

```ts
import { describe, expect, it, jest } from "@jest/globals";
import { randomUUID } from "node:crypto";
import {
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  ASSESSMENT_ACTIVITY_KINDS,
  DECISION_RESOLUTION_STATES,
} from "@lcsp/contracts/assessment";
import { ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS } from "@lcsp/contracts/assessment-domain";
import { AssessmentCaseSupport } from "../../../infrastructure/persistence/assessment-case-support.service.js";
import { AssessmentEventAppender } from "../../services/assessment-event-appender.service.js";
import { AssessmentRuntimeAuthority } from "../../services/assessment-runtime-authority.service.js";
import { StartRuleInvestigationCommand } from "./start-rule-investigation.command.js";
import { StartRuleInvestigationHandler } from "./start-rule-investigation.handler.js";

describe("StartRuleInvestigationHandler", () => {
  const assessmentId = randomUUID();
  const executionId = randomUUID();

  function setup(resolutionState: string) {
    const tx = {
      assessmentDecisionCoverage: {
        update: jest
          .fn<(...args: unknown[]) => Promise<unknown>>()
          .mockResolvedValue({}),
      },
    };
    const prisma = {
      $transaction: async (work: (client: typeof tx) => Promise<unknown>) =>
        work(tx),
    };
    const authority = {
      authorizeInTx: jest
        .fn<(...args: unknown[]) => Promise<unknown>>()
        .mockResolvedValue({ assessmentId, executionId }),
      requireSelectedRuleMembershipInTx: jest
        .fn<(...args: unknown[]) => Promise<void>>()
        .mockResolvedValue(),
    };
    const support = {
      requireCoverage: jest
        .fn<(...args: unknown[]) => Promise<unknown>>()
        .mockResolvedValue({ resolutionState }),
    };
    const events = {
      appendInTx: jest
        .fn<(...args: unknown[]) => Promise<unknown>>()
        .mockResolvedValue({ eventId: "ev-1" }),
    };
    const handler = new StartRuleInvestigationHandler(
      prisma as never,
      authority as unknown as AssessmentRuntimeAuthority,
      support as unknown as AssessmentCaseSupport,
      events as unknown as AssessmentEventAppender,
    );
    return { handler, tx, events };
  }

  const command = () =>
    new StartRuleInvestigationCommand(
      assessmentId,
      "lease-token",
      { assessmentRuleId: "ER-RET" },
      "corr-rule-1",
    );

  it("records which rule the investigation started for", async () => {
    const { handler, events } = setup(DECISION_RESOLUTION_STATES.PENDING);

    await expect(handler.execute(command())).resolves.toEqual({
      resolutionState: DECISION_RESOLUTION_STATES.INVESTIGATING,
    });

    expect(events.appendInTx).toHaveBeenCalledTimes(1);
    expect(events.appendInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.ACTIVITY_RECORDED,
        executionId,
        payload: {
          kind: ASSESSMENT_ACTIVITY_KINDS.DOMAIN,
          labelKey:
            ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS.RULE_INVESTIGATION_STARTED,
          assessmentRuleId: "ER-RET",
        },
      }),
    );
  });

  it("records nothing when the rule is already being investigated", async () => {
    const { handler, events, tx } = setup(
      DECISION_RESOLUTION_STATES.INVESTIGATING,
    );

    await handler.execute(command());

    expect(events.appendInTx).not.toHaveBeenCalled();
    expect(tx.assessmentDecisionCoverage.update).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run (from `apps/api`): `NODE_OPTIONS=--experimental-vm-modules pnpm exec jest --config ./jest.config.ts src/modules/assessment/application/commands/publish-agent-stream-event/activity-detail.spec.ts src/modules/assessment/application/commands/start-rule-investigation`
Expected: FAIL (`target` undefined; payload lacks `assessmentRuleId`).

- [ ] **Step 3: Implement `activity-detail.ts`**

Replace the whole file with (unchanged helpers kept verbatim, new parts marked):

```ts
import {
  ASSESSMENT_ACTIVITY_DETAIL_LIMITS,
  ASSESSMENT_ACTIVITY_OUTCOMES,
  ASSESSMENT_ACTIVITY_TOOL_CATEGORIES,
  assessmentActivityDetailSchema,
  assessmentActivityToolCategoryOf,
  type AssessmentActivityDetail,
  type AssessmentActivityOutcome,
  type AssessmentActivityToolCategory,
} from "@lcsp/contracts/assessment";

/** Tool categories whose single file path or search text may be shown to the customer. */
const TARGET_TOOL_CATEGORIES: ReadonlySet<AssessmentActivityToolCategory> =
  new Set([
    ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.LIST_FILES,
    ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.FIND_FILES,
    ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.SEARCH_TEXT,
    ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE,
  ]);

/** Mirrors SECRET_VALUE_PATTERNS in deepagents/decision/redaction.py. */
const SECRET_LIKE_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/,
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9._-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:api[_-]?key|token|secret|password|credential)\s*[:=]\s*['"]?[A-Za-z0-9._~+/-]{12,}/i,
];

/**
 * Business purpose: Keep a runtime-reported duration or result count only when it is safe to show a customer.
 *
 * Business rules:
 * - The value must be a finite number that rounds to a whole number between zero and the contract maximum; anything else is not shown.
 *
 * Execution flow:
 * 1. Reject non-numbers, round to a whole number, then accept it only inside the allowed range.
 *
 * Failure cases:
 * - A missing, non-numeric, negative or oversized value returns undefined so only that field is omitted.
 *
 * Side effects:
 * - Pure: no persistence or publishing.
 */
function boundedInteger(value: unknown, max: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const rounded = Math.round(value);
  return rounded >= 0 && rounded <= max ? rounded : undefined;
}

/**
 * Business purpose: Tell the customer whether a tool call finished, was cut short, or failed.
 *
 * Business rules:
 * - Only the contract outcomes COMPLETED, TRUNCATED and FAILED are reported; any other stream status counts as COMPLETED.
 *
 * Execution flow:
 * 1. Match the stream status against the contract outcome set and default to COMPLETED.
 *
 * Failure cases:
 * - A null or unknown status returns COMPLETED rather than failing.
 *
 * Side effects:
 * - Pure: no persistence or publishing.
 */
function outcomeOf(status: string | null): AssessmentActivityOutcome {
  return (
    Object.values(ASSESSMENT_ACTIVITY_OUTCOMES).find(
      (outcome) => outcome === status,
    ) ?? ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED
  );
}

/**
 * Business purpose: Decide whether the file path or search text a repository tool reported may be stored and shown to the customer.
 *
 * Business rules:
 * - The API, not the runner, is the trust boundary: the value is re-collapsed to one line and re-truncated to the contract maximum here.
 * - A value that looks like a credential (bearer token, provider key, key/secret/password assignment) or contains a control character is never kept.
 * - The target is stored permanently in the append-only event ledger, so doubt means drop.
 *
 * Execution flow:
 * 1. Reject non-strings and values that are empty after whitespace is collapsed to single spaces.
 * 2. Reject control characters and secret-like text.
 * 3. Truncate to the contract maximum with a trailing ellipsis.
 *
 * Failure cases:
 * - Any rejected value returns undefined so only the target is omitted; the rest of the activity detail is unaffected.
 *
 * Side effects:
 * - Pure: no persistence or publishing.
 */
function safeTarget(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) return undefined;
  if (/\p{Cc}/u.test(collapsed)) return undefined;
  if (SECRET_LIKE_PATTERNS.some((pattern) => pattern.test(collapsed)))
    return undefined;
  const max = ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_TARGET_LENGTH;
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed;
}

/**
 * Business purpose: Turn one runtime model/tool stream event into the bounded detail a customer sees under "Technical details".
 *
 * Business rules:
 * - Only a fixed tool category, an outcome, a duration, a result count and, for file and search tools, a scrubbed single-line target may leave this function; the tool name, other arguments and text never do.
 * - Unknown tool names become OTHER and unknown statuses become COMPLETED; model calls report outcome and duration only and never a target.
 * - A numeric field outside the contract bounds, or a target that fails scrubbing, is dropped on its own; it never discards the rest of the detail.
 * - A failed tool call never reports a result count: the runner sends 0 for failures, which would misleadingly read as "0 results". Its target is kept so the customer can see which step failed.
 *
 * Execution flow:
 * 1. Classify the tool name into a category, or skip it for a model call.
 * 2. Derive the outcome from the stream status.
 * 3. Keep the duration, the result count (unless FAILED) and the target (only for file and search categories) when each is valid.
 * 4. Validate against the activity detail contract and return it, or nothing when validation fails.
 *
 * Failure cases:
 * - A detail that fails contract validation yields undefined, so the caller still records the activity without it.
 *
 * Side effects:
 * - Pure: it reads its input and returns a new object; nothing is persisted or published here.
 */
export function buildActivityDetail(input: {
  isModel: boolean;
  toolName: string | null;
  status: string | null;
  data: Record<string, unknown> | null;
}): AssessmentActivityDetail | undefined {
  const durationMs = boundedInteger(
    input.data?.duration_ms,
    ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_DURATION_MS,
  );
  const outcome = input.isModel
    ? ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED
    : outcomeOf(input.status);
  const resultCount =
    input.isModel || outcome === ASSESSMENT_ACTIVITY_OUTCOMES.FAILED
      ? undefined
      : boundedInteger(
          input.data?.result_count,
          ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_RESULT_COUNT,
        );
  const toolCategory = input.isModel
    ? undefined
    : assessmentActivityToolCategoryOf(input.toolName);
  const target =
    toolCategory !== undefined && TARGET_TOOL_CATEGORIES.has(toolCategory)
      ? safeTarget(input.data?.target)
      : undefined;
  const parsed = assessmentActivityDetailSchema.safeParse({
    ...(toolCategory === undefined ? {} : { toolCategory }),
    outcome,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(resultCount === undefined ? {} : { resultCount }),
    ...(target === undefined ? {} : { target }),
  });
  return parsed.success ? parsed.data : undefined;
}
```

- [ ] **Step 4: Implement the handler change**

In `start-rule-investigation.handler.ts`, replace the activity payload and extend the JSDoc side effects:

```ts
        payload: {
          kind: ASSESSMENT_ACTIVITY_KINDS.DOMAIN,
          labelKey:
            ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS.RULE_INVESTIGATION_STARTED,
          assessmentRuleId: request.assessmentRuleId,
        },
```

and change the doc line `* - Updates decision coverage and appends one domain activity event.` to
`* - Updates decision coverage and appends one domain activity event that names the rule, so the customer timeline can group the work that follows under it.`

- [ ] **Step 5: Run tests, type-check, lint**

Run (from `apps/api`): the Step 2 jest command → PASS. Then `pnpm exec tsc -p tsconfig.json --noEmit` and `pnpm exec eslint` on the three changed API files; `pnpm exec prettier --write` on the same files.

---

### Task 3: Runner — publish a bounded `target`

**Files:**
- Modify: `deepagents/assessment_root/tools.py` (constants after line 149; `_publish_result` near line 270)
- Test: `deepagents/tests/test_assessment_root_agent.py`

**Interfaces:**
- Produces: `_activity_target(tool: str, args: Any) -> str | None` (module-level in `assessment_root.tools`); `TOOL_RESULT` stream data gains optional `"target": str`.

- [ ] **Step 1: Write / update the tests**

In `test_assessment_root_agent.py`:

1. Change the import on line 24 to
`from assessment_root.tools import ROOT_TOOL_NAMES, RootRun, SearchTrace, _activity_target, build_root_tools`.

2. Replace `test_repository_tool_activity_never_exposes_arguments_or_source` with:

```python
def test_repository_tool_activity_exposes_only_the_bounded_target(monkeypatch) -> None:
    events = []
    monkeypatch.setattr("orchestration.agent_stream.publish_agent_stream_event", lambda kind, **fields: events.append((kind, fields)))
    trace = SearchTrace()
    trace.on_tool_start(
        {"name": "read_file"}, "private-input", run_id="call-a",
        inputs={"file_path": "/src/app.py", "content": "private customer source"},
    )
    trace.on_tool_end("private customer source", run_id="call-a")
    kind, fields = events[0]
    assert kind == "TOOL_RESULT"
    assert {key: fields[key] for key in ("tool_name", "tool_call_id", "status")} == {
        "tool_name": "read_file", "tool_call_id": "call-a", "status": "COMPLETED",
    }
    assert set(fields["data"]) == {"result_count", "duration_ms", "target"}
    assert fields["data"]["target"] == "/src/app.py"
    trace.on_tool_start({"name": "grep"}, "private query", run_id="call-b")
    trace.on_tool_error(RuntimeError("private failure"), run_id="call-b")
    assert [fields["status"] for _, fields in events] == ["COMPLETED", "FAILED"]
    assert "target" not in events[1][1]["data"]
    assert "private" not in repr(events)
```

3. In `test_tool_result_reports_status_duration_and_result_count`, change `inputs={"pattern": "secret-token"}` to `inputs={"pattern": "retention days"}` and replace the line `assert "secret-token" not in repr(events)` with:

```python
    assert [fields["data"].get("target") for _, fields in events] == ["retention days", None, None, None]
```

(keep the `assert "private" not in repr(events)` line).

4. Add after it:

```python
def test_activity_target_picks_the_one_displayable_argument_per_tool() -> None:
    assert _activity_target("read_file", {"file_path": "/src/a.py"}) == "/src/a.py"
    assert _activity_target("read_file", {"path": "src/a.py"}) == "src/a.py"
    assert _activity_target("ls", {"path": "/src"}) == "/src"
    assert _activity_target("glob", {"pattern": "**/*.py"}) == "**/*.py"
    assert _activity_target("grep", {"pattern": "retention"}) == "retention"
    assert _activity_target("search_code_text", {"pattern": "notice"}) == "notice"
    for tool in ("search_code_graph", "trace_call_path", "get_repository_architecture", "task"):
        assert _activity_target(tool, {"pattern": "x", "file_path": "y"}) is None


def test_activity_target_is_one_bounded_line_or_nothing() -> None:
    assert _activity_target("grep", {"pattern": "  notice \n\t retention "}) == "notice retention"
    long = _activity_target("grep", {"pattern": "a" * 500})
    assert long is not None and len(long) == 160 and long.endswith("…")
    for args in (None, "grep", {}, {"pattern": ""}, {"pattern": "   "}, {"pattern": 7}, {"pattern": ["a"]}):
        assert _activity_target("grep", args) is None
```

- [ ] **Step 2: Run to verify failure**

Run (from `deepagents/`): `PYTHONUTF8=1 .venv/Scripts/python -m pytest tests/test_assessment_root_agent.py -q -k "activity_target or tool_result or repository_tool_activity"`
Expected: FAIL (ImportError on `_activity_target`).

- [ ] **Step 3: Implement**

In `tools.py`, replace the block

```python
# Mirrors ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_RESULT_COUNT in packages/contracts; the API drops larger values.
_TOOL_RESULT_COUNT_CAP = 1_000_000
```

with

```python
# Mirrors ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_RESULT_COUNT in packages/contracts; the API drops larger values.
_TOOL_RESULT_COUNT_CAP = 1_000_000
# Mirrors ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_TARGET_LENGTH in packages/contracts; the API re-truncates and scrubs.
_ACTIVITY_TARGET_MAX_LENGTH = 160
# The one argument per tool that names what the step looked at; first non-empty string wins.
_ACTIVITY_TARGET_ARGUMENTS = {
    "read_file": ("file_path", "path"),
    "ls": ("path",),
    "glob": ("pattern",),
    "grep": ("pattern",),
    "search_code_text": ("pattern",),
}


def _activity_target(tool: str, args: Any) -> str | None:
    """Business purpose:
    Name what one repository step looked at (a file path or search text) in a form that is safe to stream to the customer timeline.

    Business rules:
    - Only file and text-search tools have a target; graph, architecture, delegation and unknown tools never do.
    - The target is a single line of at most 160 characters; this is a convenience bound, the API re-validates and scrubs it before anything is stored.
    - No other argument and no tool output is ever read.

    Execution flow:
    1. Look up the argument names for the tool and return nothing when the arguments are not a mapping.
    2. Collapse whitespace of the first non-empty string argument to single spaces.
    3. Truncate to the maximum length with a trailing ellipsis.

    Failure cases:
    - Missing, empty, whitespace-only or non-string arguments return None, so the step is published without a target.

    Side effects:
    - Pure: it reads its input and returns a string; nothing is published or stored.
    """
    if not isinstance(args, dict):
        return None
    for name in _ACTIVITY_TARGET_ARGUMENTS.get(tool, ()):
        value = args.get(name)
        if not isinstance(value, str):
            continue
        text = " ".join(value.split())
        if text:
            if len(text) <= _ACTIVITY_TARGET_MAX_LENGTH:
                return text
            return text[: _ACTIVITY_TARGET_MAX_LENGTH - 1] + "…"
    return None
```

In `_publish_result`, replace the data construction:

```python
        count = max(0, int(entry.get("resultCount") or 0))
        data: dict[str, int | str] = {"result_count": min(count, _TOOL_RESULT_COUNT_CAP)}
        if started is not None:
            data["duration_ms"] = max(0, int((time.monotonic() - started) * 1000))
        target = _activity_target(str(entry["tool"]), entry.get("args"))
        if target is not None:
            data["target"] = target
```

and update its docstring: Business rules line `- Published data is limited ...` is in `on_tool_end`; there change
`- Published data is limited to the outcome, a capped result count and a duration; never arguments, paths or source text.` to
`- Published data is limited to the outcome, a capped result count, a duration and a bounded file path or search text; never other arguments or source text.`
In `on_tool_error` the rule `- The error text and type are never published; only the FAILED outcome, a zero result count and the duration.` becomes
`- The error text and type are never published; only the FAILED outcome, a zero result count, the duration and the bounded target.`
In `_publish_result` add under Business rules: `- A bounded target (file path or search text) is added only for file and text-search tools.`

- [ ] **Step 4: Run tests**

Run: the Step 2 command → PASS. Then the whole file: `PYTHONUTF8=1 .venv/Scripts/python -m pytest tests/test_assessment_root_agent.py -q` and compare with the pre-change baseline (known environment failures need `/bin/bash` or cp1252; any other new failure is yours).

---

### Task 4: i18n — group and target copy

**Files:**
- Modify: `packages/i18n/src/types.ts` (after line 938), `packages/i18n/src/locales/en/pages.ts` (after line 1031), `packages/i18n/src/locales/vi/pages.ts` (after line 1039) — all under `pages.assessmentConversation.work`, directly after `technicalUnknownActivity`.

**Interfaces:**
- Produces keys read through `copy("work.<key>")`: `technicalGeneralSteps`, `technicalRuleGroup` (`{name}`), `technicalRuleGroupGeneric`, `technicalTaskGroup` (`{index}`), `technicalGroupSteps` (`{count}`), `technicalGroupActive`, `technicalGroupDone`, `technicalTargetLabel`.

- [ ] **Step 1: Add the type members** (after `technicalUnknownActivity: string;`):

```ts
      technicalGeneralSteps: string;
      technicalRuleGroup: string;
      technicalRuleGroupGeneric: string;
      technicalTaskGroup: string;
      technicalGroupSteps: string;
      technicalGroupActive: string;
      technicalGroupDone: string;
      technicalTargetLabel: string;
```

- [ ] **Step 2: English** (after `technicalUnknownActivity: "Activity",`):

```ts
      technicalGeneralSteps: "General steps",
      technicalRuleGroup: "Rule: {name}",
      technicalRuleGroupGeneric: "Rule investigation",
      technicalTaskGroup: "Task {index}",
      technicalGroupSteps: "Steps: {count}",
      technicalGroupActive: "Running",
      technicalGroupDone: "Done",
      technicalTargetLabel: "Target",
```

- [ ] **Step 3: Vietnamese** (after `technicalUnknownActivity: "Hoạt động",`):

```ts
      technicalGeneralSteps: "Các bước chung",
      technicalRuleGroup: "Quy tắc: {name}",
      technicalRuleGroupGeneric: "Điều tra quy tắc",
      technicalTaskGroup: "Tác vụ {index}",
      technicalGroupSteps: "Số bước: {count}",
      technicalGroupActive: "Đang chạy",
      technicalGroupDone: "Hoàn tất",
      technicalTargetLabel: "Đối tượng",
```

- [ ] **Step 4: Build to verify shape parity**

Run: `pnpm --dir packages/i18n build` → no errors (a missing key in either locale fails the type check). Then `pnpm exec prettier --write` on the three files.

---

### Task 5: Web — projection carries the rule, pure timeline builder

**Files:**
- Create: `apps/web/src/features/assessment-runtime/types/technical-timeline.types.ts`
- Create: `apps/web/src/features/assessment-runtime/utils/technical-timeline.ts`
- Modify: `apps/web/src/features/assessment-runtime/types/conversation.types.ts` (`TechnicalEvent`)
- Modify: `apps/web/src/features/assessment-runtime/utils/conversation-projection.ts` (`technicalOf`, end of `projectConversation`)
- Modify: `apps/web/tests/support/assessment-conversation-fixtures.ts` (`events.activity`)
- Test: create `apps/web/tests/technical-timeline.test.ts`; modify `apps/web/tests/assessment-conversation-projection.test.ts`

**Interfaces:**
- Consumes: `TechnicalEvent` (`labelKey`, `taskId`, `usage`, `timestamp`, `sequence`), `addUsage(total: UsageTotals | null, next: UsageTotals): UsageTotals` from `utils/conversation-usage`, Task 1 contract.
- Produces (Task 6 relies on these exact names):
  - `TECHNICAL_GROUP_KINDS = { GENERAL, RULE, TASK }`, `TECHNICAL_GROUP_STATUSES = { ACTIVE, DONE }`, `TECHNICAL_ITEM_TYPES = { STEP, GROUP }`
  - `TechnicalTimelineGroup = { key: string; kind; ruleConcept: string | null; taskIndex: number | null; status; durationMs: number; stepCount: number; usage: UsageTotals | null; items: TechnicalTimelineItem[] }`
  - `TechnicalTimelineItem = { type: STEP; event: TechnicalEvent } | { type: GROUP; group: TechnicalTimelineGroup }`
  - `buildTechnicalTimeline(events: readonly TechnicalEvent[], options: { running: boolean }): TechnicalTimelineGroup[]`
  - `TechnicalEvent.assessmentRuleId?: string | null`, `TechnicalEvent.ruleConcept?: string | null`

- [ ] **Step 1: Write the failing util tests**

Create `apps/web/tests/technical-timeline.test.ts`:

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { AGENTIC_ASSESSMENT_EVENT_TYPES } from "@lcsp/contracts/assessment";
import {
  TECHNICAL_GROUP_KINDS as GROUP,
  TECHNICAL_GROUP_STATUSES as STATUS,
  TECHNICAL_ITEM_TYPES as ITEM,
  type TechnicalTimelineGroup,
} from "../src/features/assessment-runtime/types/technical-timeline.types.ts";
import type {
  TechnicalEvent,
  UsageTotals,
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
```

- [ ] **Step 2: Add the fixture parameter and the projection test (failing)**

In `apps/web/tests/support/assessment-conversation-fixtures.ts`, change `events.activity` to take a sixth parameter and write it into the payload:

```ts
  activity(
    sequence: number,
    seconds: number,
    labelKey: string,
    usage?: { id: string; input: number; output: number },
    detail?: AssessmentActivityDetail,
    assessmentRuleId?: string,
  ): AssessmentEvent {
```

and in its payload object, after `...(detail ? { detail } : {}),` add `...(assessmentRuleId ? { assessmentRuleId } : {}),`.

Append to `apps/web/tests/assessment-conversation-projection.test.ts`:

```ts
test("a rule investigation start carries its rule and the concept from coverage into the work disclosure", () => {
  const [turn] = work(
    projectConversation({
      assessmentId: ASSESSMENT_ID,
      events: [
        events.lifecycle(1, 0, LIFE.PREPARING, LIFE.ACTIVE),
        events.execution(2, 0, EXEC.QUEUED, EXEC.RUNNING),
        events.activity(3, 2, LABEL.ROOT_STARTED),
        events.activity(
          4,
          4,
          LABEL.RULE_INVESTIGATION_STARTED,
          undefined,
          undefined,
          "ER-RET",
        ),
        events.activity(
          5,
          6,
          LABEL.RULE_INVESTIGATION_STARTED,
          undefined,
          undefined,
          "ER-UNKNOWN",
        ),
      ],
      detail: detail({ lifecycle: LIFE.ACTIVE, execution: EXEC.RUNNING }),
      requests: [],
      repository: REPOSITORY,
    }).turns,
  );
  assert.ok(turn);
  assert.deepEqual(
    turn.technical
      .filter((event) => event.assessmentRuleId)
      .map((event) => [event.assessmentRuleId, event.ruleConcept]),
    [
      ["ER-RET", "Notice retention"],
      ["ER-UNKNOWN", null],
    ],
  );
});
```

- [ ] **Step 3: Run to verify failure**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/technical-timeline.test.ts apps/web/tests/assessment-conversation-projection.test.ts`
Expected: FAIL (module not found; `assessmentRuleId` undefined).

- [ ] **Step 4: Types file**

Create `apps/web/src/features/assessment-runtime/types/technical-timeline.types.ts`:

```ts
import type { TechnicalEvent, UsageTotals } from "./conversation.types";

/** What a group of technical events stands for. */
export const TECHNICAL_GROUP_KINDS = {
  /** Steps that happened before (or outside) any rule investigation in the turn. */
  GENERAL: "GENERAL",
  RULE: "RULE",
  TASK: "TASK",
} as const;
export type TechnicalGroupKind =
  (typeof TECHNICAL_GROUP_KINDS)[keyof typeof TECHNICAL_GROUP_KINDS];

export const TECHNICAL_GROUP_STATUSES = {
  ACTIVE: "ACTIVE",
  DONE: "DONE",
} as const;
export type TechnicalGroupStatus =
  (typeof TECHNICAL_GROUP_STATUSES)[keyof typeof TECHNICAL_GROUP_STATUSES];

export const TECHNICAL_ITEM_TYPES = {
  STEP: "STEP",
  GROUP: "GROUP",
} as const;

export type TechnicalTimelineItem =
  | { type: typeof TECHNICAL_ITEM_TYPES.STEP; event: TechnicalEvent }
  | { type: typeof TECHNICAL_ITEM_TYPES.GROUP; group: TechnicalTimelineGroup };

/** One rule, task or general bucket of the "Technical details" tree, in order of appearance. */
export type TechnicalTimelineGroup = {
  key: string;
  kind: TechnicalGroupKind;
  /** RULE only: the customer-visible concept, or null when the rule is unknown. */
  ruleConcept: string | null;
  /** TASK only: 1-based position of the task inside its rule. */
  taskIndex: number | null;
  status: TechnicalGroupStatus;
  durationMs: number;
  /** Steps in this group, including those inside its nested task groups. */
  stepCount: number;
  usage: UsageTotals | null;
  items: TechnicalTimelineItem[];
};
```

- [ ] **Step 5: Builder**

Create `apps/web/src/features/assessment-runtime/utils/technical-timeline.ts`:

```ts
import { ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS } from "@lcsp/contracts/assessment-domain";
import type {
  TechnicalEvent,
  UsageTotals,
} from "../types/conversation.types";
import {
  TECHNICAL_GROUP_KINDS,
  TECHNICAL_GROUP_STATUSES,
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

/** Stretches the group's time span to include one more event. */
function touch(group: GroupBuilder, at: string): void {
  const time = Date.parse(at);
  if (!Number.isFinite(time)) return;
  group.firstAt = Math.min(group.firstAt, time);
  group.lastAt = Math.max(group.lastAt, time);
}

/** Adds one step to a group's counters and time span (the step itself is pushed by the caller). */
function count(group: GroupBuilder, event: TechnicalEvent): void {
  group.stepCount += 1;
  if (event.usage) group.usage = addUsage(group.usage, event.usage);
  touch(group, event.timestamp);
}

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
    status: active
      ? TECHNICAL_GROUP_STATUSES.ACTIVE
      : TECHNICAL_GROUP_STATUSES.DONE,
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
```

Note for the implementer: `finish` for a root passes `parentActive = true`, and only the last root is still `open`, so only it can be active.

- [ ] **Step 6: Event type and projection**

In `conversation.types.ts`, add to `TechnicalEvent` after `summary?`:

```ts
  /** The rule a rule-investigation event is about; null for every other event. */
  assessmentRuleId?: string | null;
  /** Customer-visible concept of that rule, resolved by the projection from case coverage. */
  ruleConcept?: string | null;
```

In `conversation-projection.ts`:

1. In `technicalOf` (after the `detail:` field), add:

```ts
    assessmentRuleId:
      event.eventType === AGENTIC_ASSESSMENT_EVENT_TYPES.ACTIVITY_RECORDED
        ? (event.payload.assessmentRuleId ?? null)
        : null,
```

2. Add this function after `finishWork`:

```ts
/**
 * Business purpose: Let the work disclosure name each investigated rule by its customer-visible concept instead of an internal id.
 *
 * Business rules:
 * - Only events that carry a rule id are annotated; a rule id missing from case coverage gets no concept so the UI uses generic wording.
 * - The concept comes from the accepted case coverage, never from event text.
 *
 * Execution flow:
 * 1. Visit every work turn's technical events.
 * 2. Set the concept of each event that names a rule from the coverage lookup.
 *
 * Failure cases:
 * - Unknown rule ids resolve to null; nothing throws.
 *
 * Side effects:
 * - Updates only the freshly built projection objects passed in; no persisted state changes.
 */
function attachRuleConcepts(
  turns: readonly ConversationTurn[],
  concepts: ReadonlyMap<string, string | null>,
): void {
  for (const turn of turns) {
    if (turn.kind !== CONVERSATION_TURN_KINDS.WORK) continue;
    for (const event of turn.technical) {
      if (event.assessmentRuleId)
        event.ruleConcept = concepts.get(event.assessmentRuleId) ?? null;
    }
  }
}
```

3. In `projectConversation`, immediately before the final `return {` (after the superseded-notice loop), add `attachRuleConcepts(turns, concepts);`.

- [ ] **Step 7: Run tests and type-check**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/technical-timeline.test.ts apps/web/tests/assessment-conversation-projection.test.ts` → PASS.
Run: `cd apps/web && pnpm exec tsc -p tsconfig.json --noEmit` → no errors.

---

### Task 6: Web — render the tree and the target

**Files:**
- Create: `apps/web/src/features/assessment-runtime/utils/technical-group-presentation.ts`
- Create: `apps/web/src/features/assessment-runtime/components/molecules/conversation-technical-process-group.tsx`
- Modify: `.../utils/technical-event-presentation.ts` (export `durationText`; add `target` to row)
- Modify: `.../components/molecules/conversation-technical-event-row.tsx` (target line)
- Modify: `.../components/molecules/conversation-technical-details.tsx` (tree + flat fallback + `running` prop)
- Modify: `.../components/molecules/conversation-work-turn.tsx` (pass `running`)
- Test: `apps/web/tests/technical-event-presentation.test.ts`, `apps/web/tests/conversation-technical-details.test.tsx`

**Interfaces:**
- Consumes: Task 4 keys, Task 5 `buildTechnicalTimeline` / `TechnicalTimelineGroup` / constants, existing `presentTechnicalEvent`, `ConversationTechnicalEventRow`.
- Produces: `presentTechnicalGroup(group): { title: string; active: boolean; statusLabel: string; duration: string; steps: string; tokens: string | null }`; `ConversationTechnicalDetails({ events, running? })`; `TechnicalEventRow.target: string | null`.

- [ ] **Step 1: Write the failing tests**

In `technical-event-presentation.test.ts` append:

```ts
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
```

In `conversation-technical-details.test.tsx` append (reuses its `event` helper, imports, `EVENTS`, `LABEL`):

```tsx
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
    <ConversationTechnicalDetails events={GROUPED} running />,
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
  assert.equal(view.querySelectorAll('[data-slot="technical-event"]').length, 2);
  const target = view.querySelector('[data-slot="technical-event-target"]');
  assert.equal(target?.getAttribute("title"), "src/retention/policy.ts");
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
```

- [ ] **Step 2: Run to verify failure**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/technical-event-presentation.test.ts apps/web/tests/conversation-technical-details.test.tsx`
Expected: FAIL (`row.target` undefined; no `technical-group` elements).

- [ ] **Step 3: Row `target` and exported `durationText`**

In `technical-event-presentation.ts`:
- Change `function durationText(durationMs: number): string {` to `export function durationText(durationMs: number): string {`.
- Add `target: string | null;` to `TechnicalEventRow` (after `resultCount`).
- In the object returned by `presentTechnicalEvent`, add after `resultCount: …,`: `target: detail?.target ?? null,`.
- In the JSDoc of `presentTechnicalEvent`, add rule: `- A recorded target (file path or search text) is shown as plain text exactly as stored; it was scrubbed and truncated by the API.`

- [ ] **Step 4: Row component**

In `conversation-technical-event-row.tsx`, between the closing `</p>` of the main line and the identifiers `{row.identifiers.length > 0 ? (`, add:

```tsx
      {row.target ? (
        <p
          data-slot="technical-event-target"
          title={row.target}
          className="ml-3 font-mono break-all"
        >
          <span className="sr-only">{copy("work.technicalTargetLabel")}: </span>
          {row.target}
        </p>
      ) : null}
```

- [ ] **Step 5: Group presentation util**

Create `utils/technical-group-presentation.ts`:

```ts
import {
  TECHNICAL_GROUP_KINDS,
  TECHNICAL_GROUP_STATUSES,
  type TechnicalTimelineGroup,
} from "../types/technical-timeline.types";
import { copy } from "./conversation-copy";
import { durationText } from "./technical-event-presentation";

export type TechnicalGroupHeader = {
  title: string;
  active: boolean;
  statusLabel: string;
  duration: string;
  steps: string;
  tokens: string | null;
};

/**
 * Business purpose: Give each rule, task or general group of "Technical details" a plain-language header with its state, duration, step count and token use.
 *
 * Business rules:
 * - A rule is titled by its customer-visible concept; a rule without a known concept gets generic wording, never its id.
 * - A task has no recorded title, so it is numbered in order within its rule.
 * - Status is spelled out in words so it never depends on colour.
 *
 * Execution flow:
 * 1. Resolve the title from the group kind.
 * 2. Resolve the status label, duration, step count and token text.
 *
 * Failure cases:
 * - Missing concept or usage degrades to generic wording or no token text; nothing throws.
 *
 * Side effects:
 * - Pure and read-only: it reads the active locale and returns a new object.
 */
export function presentTechnicalGroup(
  group: TechnicalTimelineGroup,
): TechnicalGroupHeader {
  const active = group.status === TECHNICAL_GROUP_STATUSES.ACTIVE;
  const title =
    group.kind === TECHNICAL_GROUP_KINDS.RULE
      ? group.ruleConcept
        ? copy("work.technicalRuleGroup", { name: group.ruleConcept })
        : copy("work.technicalRuleGroupGeneric")
      : group.kind === TECHNICAL_GROUP_KINDS.TASK
        ? copy("work.technicalTaskGroup", { index: group.taskIndex ?? 0 })
        : copy("work.technicalGeneralSteps");
  return {
    title,
    active,
    statusLabel: copy(
      active ? "work.technicalGroupActive" : "work.technicalGroupDone",
    ),
    duration: durationText(group.durationMs),
    steps: copy("work.technicalGroupSteps", { count: group.stepCount }),
    tokens: group.usage
      ? copy("work.technicalTokens", {
          input: group.usage.inputTokens,
          output: group.usage.outputTokens,
        })
      : null,
  };
}
```

- [ ] **Step 6: Group molecule**

Create `components/molecules/conversation-technical-process-group.tsx`:

```tsx
import {
  TECHNICAL_ITEM_TYPES,
  type TechnicalTimelineGroup,
} from "../../types/technical-timeline.types";
import { presentTechnicalGroup } from "../../utils/technical-group-presentation";
import { presentTechnicalEvent } from "../../utils/technical-event-presentation";
import { ConversationTechnicalEventRow } from "./conversation-technical-event-row";

/**
 * One rule, task or general group of "Technical details" as a nested disclosure: header with title,
 * state, duration, step count and tokens; body with its steps and nested task groups in order.
 * The running group starts open, finished groups start collapsed.
 */
export function ConversationTechnicalProcessGroup({
  group,
}: {
  group: TechnicalTimelineGroup;
}) {
  const header = presentTechnicalGroup(group);
  const facts = [
    header.statusLabel,
    header.duration,
    header.steps,
    header.tokens,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
  return (
    <li
      data-slot="technical-group"
      data-kind={group.kind}
      data-status={group.status}
    >
      <details open={header.active || undefined}>
        <summary className="cursor-pointer list-none rounded-md py-0.5 select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden">
          <span className="font-medium text-foreground">{header.title}</span>
          {" · "}
          {facts}
        </summary>
        <ol className="mt-1 ml-3 flex flex-col gap-1.5 border-l border-border pl-3">
          {group.items.map((item) =>
            item.type === TECHNICAL_ITEM_TYPES.STEP ? (
              <ConversationTechnicalEventRow
                key={item.event.eventId}
                row={presentTechnicalEvent(item.event)}
              />
            ) : (
              <ConversationTechnicalProcessGroup
                key={item.group.key}
                group={item.group}
              />
            ),
          )}
        </ol>
      </details>
    </li>
  );
}
```

- [ ] **Step 7: Wire the container and the work turn**

Replace `conversation-technical-details.tsx` with:

```tsx
import type { TechnicalEvent } from "../../types/conversation.types";
import {
  TECHNICAL_GROUP_KINDS,
  TECHNICAL_ITEM_TYPES,
} from "../../types/technical-timeline.types";
import { copy } from "../../utils/conversation-copy";
import { presentTechnicalEvent } from "../../utils/technical-event-presentation";
import { buildTechnicalTimeline } from "../../utils/technical-timeline";
import { ConversationTechnicalEventRow } from "./conversation-technical-event-row";
import { ConversationTechnicalProcessGroup } from "./conversation-technical-process-group";

/**
 * Per-turn "Technical details": the order of the work as nested rule → task → step groups, each step
 * one readable line with translated action, target, duration, result count and token usage. A turn
 * without any rule or task marker keeps the flat list. Collapsed by default and local to the turn,
 * never a global feed. Raw event types, label keys and full identifiers are never printed.
 */
export function ConversationTechnicalDetails({
  events,
  running = false,
}: {
  events: readonly TechnicalEvent[];
  /** The turn is still executing, so its last open group shows as running. */
  running?: boolean;
}) {
  const roots = buildTechnicalTimeline(events, { running });
  const [only] = roots;
  const flat =
    roots.length === 1 &&
    only?.kind === TECHNICAL_GROUP_KINDS.GENERAL &&
    only.items.every((item) => item.type === TECHNICAL_ITEM_TYPES.STEP);
  return (
    <details
      data-slot="technical-details"
      className="group/technical text-xs text-muted-foreground"
    >
      <summary className="cursor-pointer list-none rounded-md py-0.5 select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden">
        {copy("work.technicalDetails")} ·{" "}
        {copy("work.technicalEvents", { count: events.length })}
      </summary>
      {events.length === 0 ? (
        <p className="mt-1">{copy("work.technicalNoEvents")}</p>
      ) : (
        <ol className="mt-1 flex max-h-72 flex-col gap-1.5 overflow-auto text-xs leading-4">
          {flat && only
            ? only.items.map((item) =>
                item.type === TECHNICAL_ITEM_TYPES.STEP ? (
                  <ConversationTechnicalEventRow
                    key={item.event.eventId}
                    row={presentTechnicalEvent(item.event)}
                  />
                ) : null,
              )
            : roots.map((group) => (
                <ConversationTechnicalProcessGroup
                  key={group.key}
                  group={group}
                />
              ))}
        </ol>
      )}
    </details>
  );
}
```

In `conversation-work-turn.tsx` change `<ConversationTechnicalDetails events={turn.technical} />` to
`<ConversationTechnicalDetails events={turn.technical} running={turn.running} />`.

- [ ] **Step 8: Run tests, type-check, lint, tailwind scan**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/conversation-technical-details.test.tsx apps/web/tests/technical-event-presentation.test.ts apps/web/tests/technical-timeline.test.ts apps/web/tests/assessment-conversation-ui.test.tsx apps/web/tests/assessment-conversation-projection.test.ts apps/web/tests/conversation-notice-turn.test.tsx` → PASS (the flat-list tests of Task A must still pass unchanged).
Run: `cd apps/web && pnpm exec tsc -p tsconfig.json --noEmit` → no errors; `pnpm exec eslint` on the changed web files; `pnpm exec prettier --write` on the changed and new web files.
Tailwind scan: `rg -n -e '-\[' apps/web/src/features/assessment-runtime/components/molecules/conversation-technical-process-group.tsx apps/web/src/features/assessment-runtime/components/molecules/conversation-technical-details.tsx` → only the pre-existing `[&::-webkit-details-marker]:hidden` variant lines.

---

### Task 7: Whole-change verification and report

**Files:** none (verification only).

- [ ] **Step 1: Repository gates**

Run (repo root): `pnpm run check:business-logic-docs` → 0 missing/invalid (the new functions `buildTechnicalTimeline`, `presentTechnicalGroup`, `attachRuleConcepts`, `safeTarget`, `_activity_target` are documented; if the checker also flags the small helpers `newGroup`, `touch`, `count` or `finish` in `technical-timeline.ts`, give each the five-heading block rather than touching the baseline); `pnpm run test:business-logic-docs`; `pnpm run check:contracts`; `node scripts/check-canonical-terminology.mjs` → exit 0.

- [ ] **Step 2: Cross-package type-check and tests**

Run: `pnpm --dir packages/i18n build`; `cd apps/web && pnpm exec tsc -p tsconfig.json --noEmit`; `cd apps/api && pnpm exec tsc -p tsconfig.json --noEmit`; the Task 2 jest command; `pnpm --dir packages/contracts test -- activity-detail runtime-failure-reasons`; the Task 3 pytest command; the Task 6 web test command.

- [ ] **Step 3: Confirm the rule id schema shape and no leftovers**

Run: `git grep -n "assessmentRuleId: identifierSchema.optional()" -- packages/contracts/src/assessment/agentic-runtime.ts` → exactly one match. Run `git status --short` and confirm only the files listed in "File Structure" (plus the spec and this plan) changed.

- [ ] **Step 4: Report to the user (Vietnamese)**

Report: what changed per layer, the verification output above (pass/fail counts, and any pre-existing failures reported honestly), that **nothing is committed** (spec, plan and code are uncommitted on `feat/LCSP-428-assessment-flow`), and the rollout: deploy contracts + web before or with the API, restart the agent container so the runner publishes `target`, and note that `target` is stored permanently in the event ledger and events recorded earlier show no target and no rule grouping beyond the general group.
