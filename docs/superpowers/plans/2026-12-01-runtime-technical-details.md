# Customer-Readable Technical Details Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the per-turn "Chi tiết kỹ thuật" panel readable for a customer and richer: each row shows time, a translated action, tool category, duration, result count, token usage and a failed/truncated marker, backed by a bounded `detail` block recorded on `ACTIVITY_RECORDED` events.

**Architecture:** Contracts gain a bounded `detail` schema on the activity payload. The Python runner measures tool duration and publishes failed/truncated tool results; the API maps the stream event into `payload.detail` through a fixed tool-name → category table; the web projection carries `detail` into `TechnicalEvent` and a rewritten panel renders translated one-line rows.

**Tech Stack:** zod (packages/contracts), NestJS + Jest (apps/api), Python + pytest (deepagents), Next.js/React + node:test + jsdom (apps/web), `@lcsp/i18n` (vi + en).

**Spec:** `docs/superpowers/specs/2026-12-01-runtime-technical-details-design.md`

## Global Constraints

- **No commits.** The user has not asked for commits. Leave every change in the working tree; skip any "commit" step. Do not run `git add`/`git commit`.
- **Shell:** the `rtk` prefix is not installed; run commands directly. Python tests: `cd deepagents && PYTHONUTF8=1 .venv/Scripts/python -m pytest <args>`.
- **Contract value sets:** no TS `enum`, no direct string-literal unions. Use `as const` objects and derive types. Canonical values are `SCREAMING_SNAKE_CASE`. Domain/API values live in `packages/contracts`; do not repeat raw strings in `apps/web` or `apps/api`.
- **Business-logic docs:** every new or changed production business function carries a JSDoc (TS) or docstring (Python) with exactly the five headings **Business purpose:**, **Business rules:**, **Execution flow:**, **Failure cases:**, **Side effects:**, each with real content. Never edit or regenerate the baseline. Run `pnpm run check:business-logic-docs`; fix any function it flags with a real doc.
- **Copy:** all customer-facing text resolves from `@lcsp/i18n` (vi + en); no hardcoded display strings in `apps/web`.
- **Tailwind v4.3:** prefer canonical utilities over arbitrary values (`text-xs`, not `text-[11px]`). Before finishing, search changed TSX for `-[` and replace built-in equivalents.
- **Atomic Design:** feature components live in `apps/web/src/features/assessment-runtime/components/{molecules,organisms}`; static config in sibling `config/`, types in `types/`, pure helpers in `utils/`.
- **Privacy:** never store or render tool arguments, file paths, file contents, tool names, or model text in `detail`. Only the bounded fields in the spec.
- **Customer audience:** UI text is plain language; no raw event types, no raw label keys, no full UUIDs in visible text.
- **Test commands:**
  - Contracts: `pnpm --dir packages/contracts test -- <spec-name>`
  - API: `cd apps/api && NODE_OPTIONS=--experimental-vm-modules pnpm exec jest --config ./jest.config.ts <path>` (if `@lcsp/*` module resolution fails, run `pnpm run build:runtime-packages` from the repo root once and retry)
  - Web: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test <path>` (from the repo root)

---

### Task 1: Contract — activity detail schema

**Files:**
- Modify: `packages/contracts/src/assessment/agentic-runtime.ts` (constants after `ASSESSMENT_ACTIVITY_KINDS` ≈ line 157-164; schema before `assessmentActivityPayloadSchema` ≈ line 957)
- Test: `packages/contracts/test/activity-detail.spec.ts` (create)

**Interfaces:**
- Produces (exported from `@lcsp/contracts/assessment`, which re-exports `agentic-runtime.ts` via `export *`):
  - `ASSESSMENT_ACTIVITY_TOOL_CATEGORIES` and type `AssessmentActivityToolCategory`
  - `ASSESSMENT_ACTIVITY_OUTCOMES` and type `AssessmentActivityOutcome`
  - `ASSESSMENT_ACTIVITY_DETAIL_LIMITS` = `{ MAX_DURATION_MS: 86_400_000, MAX_RESULT_COUNT: 1_000_000 }`
  - `assessmentActivityDetailSchema` and type `AssessmentActivityDetail`
  - `assessmentActivityPayloadSchema` now accepts optional `detail`

- [ ] **Step 1: Write the failing test**

Create `packages/contracts/test/activity-detail.spec.ts`:

```ts
import {
  ASSESSMENT_ACTIVITY_DETAIL_LIMITS,
  ASSESSMENT_ACTIVITY_KINDS,
  ASSESSMENT_ACTIVITY_OUTCOMES,
  ASSESSMENT_ACTIVITY_TOOL_CATEGORIES,
  assessmentActivityDetailSchema,
  assessmentActivityPayloadSchema,
} from "../src/assessment/agentic-runtime.ts";

const base = {
  kind: ASSESSMENT_ACTIVITY_KINDS.TOOL,
  labelKey: "assessment.activity.repositoryInspected",
};

describe("assessment activity detail", () => {
  it("defines the bounded tool categories and outcomes", () => {
    expect(Object.values(ASSESSMENT_ACTIVITY_TOOL_CATEGORIES).sort()).toEqual([
      "FIND_FILES",
      "LIST_FILES",
      "OTHER",
      "READ_FILE",
      "REPOSITORY_ARCHITECTURE",
      "SEARCH_CODE_GRAPH",
      "SEARCH_TEXT",
      "TRACE_CALL_PATH",
    ]);
    expect(Object.values(ASSESSMENT_ACTIVITY_OUTCOMES).sort()).toEqual([
      "COMPLETED",
      "FAILED",
      "TRUNCATED",
    ]);
  });

  it("accepts a full detail block on an activity payload", () => {
    const result = assessmentActivityPayloadSchema.safeParse({
      ...base,
      detail: {
        toolCategory: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE,
        outcome: ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
        durationMs: 1250,
        resultCount: 12,
      },
    });
    expect(result.success).toBe(true);
  });

  it("still accepts a legacy payload without detail and an empty detail", () => {
    expect(assessmentActivityPayloadSchema.safeParse(base).success).toBe(true);
    expect(
      assessmentActivityPayloadSchema.safeParse({ ...base, detail: {} })
        .success,
    ).toBe(true);
  });

  it.each([
    { toolCategory: "grep" },
    { outcome: "DONE" },
    { durationMs: -1 },
    { durationMs: ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_DURATION_MS + 1 },
    { durationMs: 1.5 },
    { resultCount: ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_RESULT_COUNT + 1 },
    { toolName: "read_file" },
    { path: "/private/secret.ts" },
  ])("rejects an out-of-contract detail: %p", (detail) => {
    expect(assessmentActivityDetailSchema.safeParse(detail).success).toBe(
      false,
    );
    expect(
      assessmentActivityPayloadSchema.safeParse({ ...base, detail }).success,
    ).toBe(false);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm --dir packages/contracts test -- activity-detail`
Expected: FAIL (`ASSESSMENT_ACTIVITY_TOOL_CATEGORIES` is not exported / undefined).

- [ ] **Step 3: Implement the constants**

In `packages/contracts/src/assessment/agentic-runtime.ts`, directly after the `AssessmentActivityKind` type (after line 164) add:

```ts
/**
 * Customer-safe classes of repository tool work. The runtime tool name is mapped to one of these
 * by the API; the tool name itself is never stored on the event.
 */
export const ASSESSMENT_ACTIVITY_TOOL_CATEGORIES = {
  LIST_FILES: "LIST_FILES",
  FIND_FILES: "FIND_FILES",
  SEARCH_TEXT: "SEARCH_TEXT",
  READ_FILE: "READ_FILE",
  SEARCH_CODE_GRAPH: "SEARCH_CODE_GRAPH",
  TRACE_CALL_PATH: "TRACE_CALL_PATH",
  REPOSITORY_ARCHITECTURE: "REPOSITORY_ARCHITECTURE",
  OTHER: "OTHER",
} as const;
export type AssessmentActivityToolCategory =
  (typeof ASSESSMENT_ACTIVITY_TOOL_CATEGORIES)[keyof typeof ASSESSMENT_ACTIVITY_TOOL_CATEGORIES];

/** How one recorded activity ended. The runner also sends these values as the tool-result stream status. */
export const ASSESSMENT_ACTIVITY_OUTCOMES = {
  COMPLETED: "COMPLETED",
  TRUNCATED: "TRUNCATED",
  FAILED: "FAILED",
} as const;
export type AssessmentActivityOutcome =
  (typeof ASSESSMENT_ACTIVITY_OUTCOMES)[keyof typeof ASSESSMENT_ACTIVITY_OUTCOMES];

export const ASSESSMENT_ACTIVITY_DETAIL_LIMITS = {
  MAX_DURATION_MS: 86_400_000,
  MAX_RESULT_COUNT: 1_000_000,
} as const;
```

- [ ] **Step 4: Implement the schema and extend the payload**

Replace the block at `agentic-runtime.ts:957-968` (the `assessmentActivityPayloadSchema` comment, schema and type) with:

```ts
/** Bounded, customer-safe facts about one activity. Every field is optional so legacy events stay valid. */
export const assessmentActivityDetailSchema = z.strictObject({
  toolCategory: z.enum(ASSESSMENT_ACTIVITY_TOOL_CATEGORIES).optional(),
  outcome: z.enum(ASSESSMENT_ACTIVITY_OUTCOMES).optional(),
  durationMs: z
    .number()
    .int()
    .min(0)
    .max(ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_DURATION_MS)
    .optional(),
  resultCount: z
    .number()
    .int()
    .min(0)
    .max(ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_RESULT_COUNT)
    .optional(),
});
export type AssessmentActivityDetail = z.infer<
  typeof assessmentActivityDetailSchema
>;

/** Catalog labels remain structural; optional authored summaries require durable locale projection. */
export const assessmentActivityPayloadSchema = z.strictObject({
  kind: z.enum(ASSESSMENT_ACTIVITY_KINDS),
  labelKey: z
    .string()
    .regex(/^[a-zA-Z][a-zA-Z0-9]*(?:\.[a-zA-Z][a-zA-Z0-9]*)+$/)
    .max(200),
  summary: privateTextSchema.optional(),
  detail: assessmentActivityDetailSchema.optional(),
});
export type AssessmentActivityPayload = z.infer<
  typeof assessmentActivityPayloadSchema
>;
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `pnpm --dir packages/contracts test -- activity-detail`
Expected: PASS (all cases). Also run `pnpm --dir packages/contracts test -- runtime-failure-reasons` to confirm nothing else regressed.

- [ ] **Step 6: Format and policy checks**

Run: `pnpm exec prettier --write packages/contracts/test/activity-detail.spec.ts` then `pnpm run check:contracts`
Expected: `check:contracts` passes (the new constants are contract values; no literal unions were added).

---

### Task 2: Runner — duration, truncated and failed tool results

**Files:**
- Modify: `deepagents/assessment_root/tools.py` (`SearchTrace`, ≈ lines 147-216; add `import time` if absent)
- Modify: `deepagents/tests/test_assessment_root_agent.py` (`test_repository_tool_activity_never_exposes_arguments_or_source`, ≈ lines 331-340; add new tests after it)

**Interfaces:**
- Consumes: `publish_agent_stream_event(event_type, **fields)` from `orchestration.agent_stream` (imported inside the method so test monkeypatching of `orchestration.agent_stream.publish_agent_stream_event` keeps working).
- Produces: every search/read tool call now publishes exactly one `TOOL_RESULT` event with `tool_name`, `tool_call_id`, `status` ∈ {`"COMPLETED"`, `"TRUNCATED"`, `"FAILED"`} (the `ASSESSMENT_ACTIVITY_OUTCOMES` wire values) and `data={"result_count": int, "duration_ms": int}` (`duration_ms` omitted when no start time was recorded). `SearchTrace.entries` shape is unchanged.

- [ ] **Step 1: Update the stale test and add failing tests**

In `deepagents/tests/test_assessment_root_agent.py`, replace `test_repository_tool_activity_never_exposes_arguments_or_source` with:

```python
def test_repository_tool_activity_never_exposes_arguments_or_source(monkeypatch) -> None:
    events = []
    monkeypatch.setattr("orchestration.agent_stream.publish_agent_stream_event", lambda kind, **fields: events.append((kind, fields)))
    trace = SearchTrace()
    trace.on_tool_start({"name": "read_file"}, "private-path", run_id="call-a", inputs={"file_path": "/private-path"})
    trace.on_tool_end("private customer source", run_id="call-a")
    kind, fields = events[0]
    assert kind == "TOOL_RESULT"
    assert {key: fields[key] for key in ("tool_name", "tool_call_id", "status")} == {
        "tool_name": "read_file", "tool_call_id": "call-a", "status": "COMPLETED",
    }
    assert set(fields["data"]) == {"result_count", "duration_ms"}
    trace.on_tool_start({"name": "grep"}, "private query", run_id="call-b")
    trace.on_tool_error(RuntimeError("private failure"), run_id="call-b")
    assert [fields["status"] for _, fields in events] == ["COMPLETED", "FAILED"]
    assert "private" not in repr(events)


def test_tool_result_reports_status_duration_and_result_count(monkeypatch) -> None:
    events = []
    monkeypatch.setattr("orchestration.agent_stream.publish_agent_stream_event", lambda kind, **fields: events.append((kind, fields)))
    trace = SearchTrace()
    trace.on_tool_start({"name": "grep"}, "", run_id="a", inputs={"pattern": "secret-token"})
    trace.on_tool_end('{"results":[1,2,3]}', run_id="a")
    trace.on_tool_start({"name": "grep"}, "", run_id="b")
    trace.on_tool_end('{"hasMore":true,"results":[1]}', run_id="b")
    trace.on_tool_start({"name": "read_file"}, "", run_id="c")
    trace.on_tool_end("Codebase Memory index is unavailable: boom", run_id="c")
    trace.on_tool_start({"name": "ls"}, "", run_id="d")
    trace.on_tool_error(RuntimeError("private"), run_id="d")

    assert [(fields["tool_name"], fields["status"]) for _, fields in events] == [
        ("grep", "COMPLETED"), ("grep", "TRUNCATED"), ("read_file", "FAILED"), ("ls", "FAILED"),
    ]
    assert [fields["data"]["result_count"] for _, fields in events] == [3, 1, 0, 0]
    assert all(isinstance(fields["data"]["duration_ms"], int) and fields["data"]["duration_ms"] >= 0 for _, fields in events)
    assert "secret-token" not in repr(events)
    assert "private" not in repr(events)


def test_tool_result_events_do_not_change_trace_entries(monkeypatch) -> None:
    monkeypatch.setattr("orchestration.agent_stream.publish_agent_stream_event", lambda kind, **fields: None)
    trace = SearchTrace()
    trace.on_tool_start({"name": "grep"}, "", run_id="a", inputs={"pattern": "notice"})
    trace.on_tool_end('{"results":[1]}', run_id="a")
    entries, _ = trace.snapshot_and_reset()
    assert set(entries[0]) == {"tool", "args", "input", "resultCount", "truncated", "failed"}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd deepagents && PYTHONUTF8=1 .venv/Scripts/python -m pytest tests/test_assessment_root_agent.py -q -k "tool_result or repository_tool_activity"`
Expected: FAIL (`fields` has no `data`; failed results publish nothing).

- [ ] **Step 3: Implement**

In `deepagents/assessment_root/tools.py`, ensure `import time` is among the stdlib imports. Above `class SearchTrace`, add:

```python
# Mirrors ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_RESULT_COUNT in packages/contracts; the API drops larger values.
_TOOL_RESULT_COUNT_CAP = 1_000_000
```

Change `SearchTrace.__init__` to add `self._started: dict[str, float] = {}` after `self._open`.

Replace `on_tool_start`, `on_tool_end`, `on_tool_error` and add `_publish_result` so the class reads:

```python
    def on_tool_start(self, serialized, input_str, *, run_id, inputs=None, **kwargs):  # noqa: ANN001
        """Business purpose:
        Remember when a repository search/read tool call began so its duration can be shown to the customer.

        Business rules:
        - Only search and read tools are traced; arguments stay inside the in-process trace and are never published.
        - The start time is kept apart from the trace entries so coverage and expansion audits are unchanged.

        Execution flow:
        1. Ignore tools outside the search/read sets.
        2. Record the open trace entry and a monotonic start time under the call's run id.

        Failure cases:
        - Untraced tools are skipped silently; no error is raised into the agent run.

        Side effects:
        - Mutates the in-process open-call maps under the trace lock; nothing is published or persisted.
        """
        name = (serialized or {}).get("name") or kwargs.get("name")
        if name not in _SEARCH_TOOLS and name not in _READ_TOOLS:
            return
        args = inputs if isinstance(inputs, dict) else {}
        with self._lock:
            self._open[str(run_id)] = {"tool": name, "args": args, "input": str(input_str)[:300]}
            self._started[str(run_id)] = time.monotonic()

    def on_tool_end(self, output, *, run_id, **kwargs):  # noqa: ANN001
        """Business purpose:
        Record a finished repository tool call and tell the customer how it ended, how long it took and how many results it returned.

        Business rules:
        - A result is FAILED when the Codebase Memory text reports unavailability, TRUNCATED when it carries affirmative truncation metadata, otherwise COMPLETED.
        - Published data is limited to the outcome, a capped result count and a duration; never arguments, paths or source text.

        Execution flow:
        1. Close the open call and read its start time; unknown calls are ignored.
        2. Measure the result count, truncation and failure from the output.
        3. Store the trace entry, then publish one TOOL_RESULT event with the outcome status.

        Failure cases:
        - A call with no recorded start time publishes without a duration; an unknown call publishes nothing.

        Side effects:
        - Appends to the trace and publishes one best-effort stream event; no API state is written here.
        """
        with self._lock:
            entry = self._open.pop(str(run_id), None)
            started = self._started.pop(str(run_id), None)
        if entry is None:
            return
        content = getattr(output, "content", output)
        if isinstance(content, list):
            text = "\n".join(
                block.get("text", "")
                for block in content
                if isinstance(block, dict) and isinstance(block.get("text"), str)
            )
        else:
            text = str(content or "")
        entry["resultCount"] = _result_count(output)
        entry["truncated"] = _is_truncated(text)
        entry["failed"] = "Codebase Memory " in text and (
            " is unavailable:" in text or " failed:" in text
        )
        self.record(entry)
        status = "FAILED" if entry["failed"] else "TRUNCATED" if entry["truncated"] else "COMPLETED"
        self._publish_result(entry, run_id, started, status)

    def on_tool_error(self, error, *, run_id, **kwargs):  # noqa: ANN001
        """Business purpose:
        Record a repository tool call that raised, so the customer can see the step failed.

        Business rules:
        - The error text and type are never published; only the FAILED outcome, a zero result count and the duration.

        Execution flow:
        1. Close the open call and read its start time; unknown calls are ignored.
        2. Mark the trace entry failed with zero results and store it.
        3. Publish one TOOL_RESULT event with status FAILED.

        Failure cases:
        - An unknown call publishes nothing; a missing start time omits the duration.

        Side effects:
        - Appends to the trace and publishes one best-effort stream event.
        """
        with self._lock:
            entry = self._open.pop(str(run_id), None)
            started = self._started.pop(str(run_id), None)
        if entry is None:
            return
        entry.update(resultCount=0, truncated=False, failed=True)
        self.record(entry)
        self._publish_result(entry, run_id, started, "FAILED")

    def _publish_result(self, entry: dict[str, Any], run_id: Any, started: float | None, status: str) -> None:
        """Business purpose:
        Publish the customer-safe summary of one finished tool call.

        Business rules:
        - Status uses the shared activity-outcome values COMPLETED, TRUNCATED and FAILED.
        - The result count is capped at the contract maximum; the duration is whole milliseconds measured on a monotonic clock.

        Execution flow:
        1. Build the bounded data block from the entry's result count and the elapsed time.
        2. Emit TOOL_RESULT with the tool name, call id, status and data.

        Failure cases:
        - Publishing is best-effort: with no active stream session the helper does nothing.

        Side effects:
        - Emits one live stream event; no persistence happens in this process.
        """
        from orchestration.agent_stream import publish_agent_stream_event

        count = max(0, int(entry.get("resultCount") or 0))
        data: dict[str, int] = {"result_count": min(count, _TOOL_RESULT_COUNT_CAP)}
        if started is not None:
            data["duration_ms"] = max(0, int((time.monotonic() - started) * 1000))
        publish_agent_stream_event(
            "TOOL_RESULT", tool_name=entry["tool"],
            tool_call_id=str(run_id), status=status, data=data,
        )
```

Leave `record`, `snapshot_and_reset` and `snapshot` as they are.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd deepagents && PYTHONUTF8=1 .venv/Scripts/python -m pytest tests/test_assessment_root_agent.py -q -k "search_trace or tool_result or repository_tool_activity or out_of_scope"`
Expected: PASS. Then run the whole file: `PYTHONUTF8=1 .venv/Scripts/python -m pytest tests/test_assessment_root_agent.py -q` and compare against the pre-change baseline failures (known environment failures need `/bin/bash` or cp1252; any other new failure is yours).

- [ ] **Step 5: Business-logic docs check**

Run (repo root): `pnpm run check:business-logic-docs`
Expected: no missing/invalid docs for the changed `SearchTrace` methods.

---

### Task 3: API — map stream events into `payload.detail`

**Files:**
- Create: `apps/api/src/modules/assessment/application/commands/publish-agent-stream-event/config/activity-tool-category.ts`
- Create: `apps/api/src/modules/assessment/application/commands/publish-agent-stream-event/activity-detail.ts`
- Create: `apps/api/src/modules/assessment/application/commands/publish-agent-stream-event/activity-detail.spec.ts`
- Modify: `apps/api/src/modules/assessment/application/commands/publish-agent-stream-event/publish-agent-stream-event.handler.ts` (≈ lines 41-67 JSDoc; 160-207 append)
- Modify: `apps/api/src/modules/assessment/application/commands/publish-agent-stream-event/publish-agent-stream-event.handler.spec.ts` (add one test)

**Interfaces:**
- Consumes (Task 1): `ASSESSMENT_ACTIVITY_TOOL_CATEGORIES`, `ASSESSMENT_ACTIVITY_OUTCOMES`, `ASSESSMENT_ACTIVITY_DETAIL_LIMITS`, `assessmentActivityDetailSchema`, `AssessmentActivityDetail` from `@lcsp/contracts/assessment`; `asRecord` from `@lcsp/contracts/shared`.
- Produces: `buildActivityDetail(input: { isModel: boolean; toolName: string | null; status: string | null; data: Record<string, unknown> | null }): AssessmentActivityDetail | undefined`.

- [ ] **Step 1: Write the failing unit spec**

Create `activity-detail.spec.ts`:

```ts
import { describe, expect, it } from "@jest/globals";
import {
  ASSESSMENT_ACTIVITY_OUTCOMES,
  ASSESSMENT_ACTIVITY_TOOL_CATEGORIES as CATEGORY,
} from "@lcsp/contracts/assessment";
import { buildActivityDetail } from "./activity-detail.js";

const tool = (toolName: string | null, status: string | null, data: Record<string, unknown> | null = null) =>
  buildActivityDetail({ isModel: false, toolName, status, data });

describe("buildActivityDetail", () => {
  it.each([
    ["ls", CATEGORY.LIST_FILES],
    ["glob", CATEGORY.FIND_FILES],
    ["grep", CATEGORY.SEARCH_TEXT],
    ["search_code_text", CATEGORY.SEARCH_TEXT],
    ["read_file", CATEGORY.READ_FILE],
    ["search_code_graph", CATEGORY.SEARCH_CODE_GRAPH],
    ["trace_call_path", CATEGORY.TRACE_CALL_PATH],
    ["get_repository_architecture", CATEGORY.REPOSITORY_ARCHITECTURE],
    ["something_new", CATEGORY.OTHER],
    ["constructor", CATEGORY.OTHER],
    [null, CATEGORY.OTHER],
  ])("maps tool %p to category %p", (toolName, category) => {
    expect(tool(toolName, "COMPLETED")?.toolCategory).toBe(category);
  });

  it.each([
    ["COMPLETED", ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED],
    ["TRUNCATED", ASSESSMENT_ACTIVITY_OUTCOMES.TRUNCATED],
    ["FAILED", ASSESSMENT_ACTIVITY_OUTCOMES.FAILED],
    ["RUNNING", ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED],
    [null, ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED],
  ])("maps stream status %p to outcome %p", (status, outcome) => {
    expect(tool("grep", status)?.outcome).toBe(outcome);
  });

  it("carries bounded duration and result count and never the tool name or other data", () => {
    const detail = tool("read_file", "COMPLETED", {
      duration_ms: 1249.6,
      result_count: 12,
      path: "/private/secret.ts",
    });
    expect(detail).toEqual({
      toolCategory: CATEGORY.READ_FILE,
      outcome: ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
      durationMs: 1250,
      resultCount: 12,
    });
    expect(JSON.stringify(detail)).not.toMatch(/read_file|private/);
  });

  it.each([-5, 1e12, Number.NaN, "fast", null])(
    "drops an invalid duration %p but keeps the rest of the detail",
    (duration) => {
      const detail = tool("grep", "COMPLETED", { duration_ms: duration, result_count: 3 });
      expect(detail).toEqual({
        toolCategory: CATEGORY.SEARCH_TEXT,
        outcome: ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
        resultCount: 3,
      });
    },
  );

  it("describes a model call by outcome and duration only", () => {
    expect(
      buildActivityDetail({
        isModel: true,
        toolName: "read_file",
        status: "FAILED",
        data: { duration_ms: 800, result_count: 9 },
      }),
    ).toEqual({ outcome: ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED, durationMs: 800 });
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd apps/api && NODE_OPTIONS=--experimental-vm-modules pnpm exec jest --config ./jest.config.ts src/modules/assessment/application/commands/publish-agent-stream-event/activity-detail.spec.ts`
Expected: FAIL (`./activity-detail.js` cannot be resolved).

- [ ] **Step 3: Create the category table**

`config/activity-tool-category.ts`:

```ts
import {
  ASSESSMENT_ACTIVITY_TOOL_CATEGORIES as CATEGORY,
  type AssessmentActivityToolCategory,
} from "@lcsp/contracts/assessment";

/**
 * Runtime repository tool name -> customer-safe category. A name that is not listed maps to OTHER;
 * the tool name itself is never stored on the canonical event.
 */
export const ACTIVITY_TOOL_CATEGORY_BY_TOOL_NAME: Readonly<
  Record<string, AssessmentActivityToolCategory>
> = {
  ls: CATEGORY.LIST_FILES,
  glob: CATEGORY.FIND_FILES,
  grep: CATEGORY.SEARCH_TEXT,
  search_code_text: CATEGORY.SEARCH_TEXT,
  read_file: CATEGORY.READ_FILE,
  search_code_graph: CATEGORY.SEARCH_CODE_GRAPH,
  trace_call_path: CATEGORY.TRACE_CALL_PATH,
  get_repository_architecture: CATEGORY.REPOSITORY_ARCHITECTURE,
};
```

- [ ] **Step 4: Implement `buildActivityDetail`**

`activity-detail.ts`:

```ts
import {
  ASSESSMENT_ACTIVITY_DETAIL_LIMITS,
  ASSESSMENT_ACTIVITY_OUTCOMES,
  ASSESSMENT_ACTIVITY_TOOL_CATEGORIES,
  assessmentActivityDetailSchema,
  type AssessmentActivityDetail,
  type AssessmentActivityOutcome,
  type AssessmentActivityToolCategory,
} from "@lcsp/contracts/assessment";
import { ACTIVITY_TOOL_CATEGORY_BY_TOOL_NAME } from "./config/activity-tool-category.js";

function boundedInteger(value: unknown, max: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const rounded = Math.round(value);
  return rounded >= 0 && rounded <= max ? rounded : undefined;
}

function toolCategoryOf(toolName: string | null): AssessmentActivityToolCategory {
  return toolName !== null &&
    Object.hasOwn(ACTIVITY_TOOL_CATEGORY_BY_TOOL_NAME, toolName)
    ? (ACTIVITY_TOOL_CATEGORY_BY_TOOL_NAME[toolName] ??
        ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.OTHER)
    : ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.OTHER;
}

function outcomeOf(status: string | null): AssessmentActivityOutcome {
  return (
    Object.values(ASSESSMENT_ACTIVITY_OUTCOMES).find(
      (outcome) => outcome === status,
    ) ?? ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED
  );
}

/**
 * Business purpose: Turn one runtime model/tool stream event into the bounded detail a customer sees under "Technical details".
 *
 * Business rules:
 * - Only a fixed tool category, an outcome, a duration and a result count may leave this function; the tool name, arguments, paths and text never do.
 * - Unknown tool names become OTHER and unknown statuses become COMPLETED; model calls report outcome and duration only.
 * - A numeric field outside the contract bounds is dropped on its own; it never discards the rest of the detail.
 *
 * Execution flow:
 * 1. Classify the tool name into a category, or skip it for a model call.
 * 2. Derive the outcome from the stream status.
 * 3. Keep the duration and result count only when they are whole, in-range numbers.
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
  const resultCount = input.isModel
    ? undefined
    : boundedInteger(
        input.data?.result_count,
        ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_RESULT_COUNT,
      );
  const parsed = assessmentActivityDetailSchema.safeParse({
    ...(input.isModel ? {} : { toolCategory: toolCategoryOf(input.toolName) }),
    outcome: input.isModel
      ? ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED
      : outcomeOf(input.status),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(resultCount === undefined ? {} : { resultCount }),
  });
  return parsed.success ? parsed.data : undefined;
}
```

- [ ] **Step 5: Run the unit spec to verify it passes**

Run the Step 2 command. Expected: PASS.

- [ ] **Step 6: Write the failing handler test**

In `publish-agent-stream-event.handler.spec.ts` extend the imports:

```ts
import {
  AGENT_EXECUTION_STATES,
  ASSESSMENT_ACTIVITY_KINDS,
  ASSESSMENT_ACTIVITY_OUTCOMES,
  ASSESSMENT_ACTIVITY_TOOL_CATEGORIES,
  ASSESSMENT_LIFECYCLE_STATES,
} from "@lcsp/contracts/assessment";
import { ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS } from "@lcsp/contracts/assessment-domain";
```

(merge with the existing `@lcsp/contracts/assessment` import) and add this test inside `describe("Root stream execution authorization", ...)`:

```ts
  it("records a bounded detail block for a repository tool result without the tool name or paths", async () => {
    const { handler, publish, append } = fixture();
    publish.mockResolvedValue({
      assessmentId: payload.assessment_id,
      runId: payload.run_id,
      eventId: "transport-event",
      eventType: ASSESSMENT_AGENT_STREAM_EVENT_TYPES.toolResult,
      toolName: "read_file",
      toolCallId: "call-a",
      status: "FAILED",
      data: { duration_ms: 1250, result_count: 0, path: "/private/secret.ts" },
    } as never);
    await handler.execute(
      new PublishAgentStreamEventCommand(payload, "correlation", "lease-a"),
    );
    expect(append.mock.calls[0]?.[1].payload).toEqual({
      kind: ASSESSMENT_ACTIVITY_KINDS.TOOL,
      labelKey: ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS.REPOSITORY_INSPECTED,
      detail: {
        toolCategory: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE,
        outcome: ASSESSMENT_ACTIVITY_OUTCOMES.FAILED,
        durationMs: 1250,
        resultCount: 0,
      },
    });
    expect(JSON.stringify(append.mock.calls[0]?.[1])).not.toMatch(
      /read_file|private/,
    );
  });
```

Run: `cd apps/api && NODE_OPTIONS=--experimental-vm-modules pnpm exec jest --config ./jest.config.ts src/modules/assessment/application/commands/publish-agent-stream-event/publish-agent-stream-event.handler.spec.ts`
Expected: the new test FAILS (payload has no `detail`).

- [ ] **Step 7: Wire it into the handler**

In `publish-agent-stream-event.handler.ts`: add `import { buildActivityDetail } from "./activity-detail.js";` beside the other local imports. After the `tokens` constant (before `await this.events.appendInTx`) add:

```ts
          // Customer-safe detail from the persisted stream event; never from tool arguments or text.
          const detail = buildActivityDetail({
            isModel,
            toolName: event.toolName,
            status: event.status,
            data: asRecord(event.data),
          });
```

and extend the payload:

```ts
            payload: {
              kind: isModel
                ? ASSESSMENT_ACTIVITY_KINDS.MODEL
                : ASSESSMENT_ACTIVITY_KINDS.TOOL,
              labelKey: isModel
                ? ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS.MODEL_STEP_COMPLETED
                : ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS.REPOSITORY_INSPECTED,
              ...(detail ? { detail } : {}),
            },
```

Update the handler's JSDoc: in **Business rules** add `- A canonical activity may carry only a bounded, customer-safe detail block (tool category, outcome, duration, result count); tool names and arguments are never persisted.`; in **Execution flow** extend step 5 with `…and record a bounded activity detail for model and repository tool results.`; in **Side effects** keep the existing lines. If `event.toolName`/`event.status` do not type-check on `AssessmentAgentStreamEvent`, use the field names from `AssessmentRuntimeEventService.publishAgentStreamEvent` (`toolName`, `status`, both `string | null`).

- [ ] **Step 8: Run API tests and typecheck**

Run both spec files (`publish-agent-stream-event.handler.spec.ts`, `activity-detail.spec.ts`) with the Step 2 command shape.
Expected: PASS (existing handler tests still pass; their model events now also receive `detail: { outcome: COMPLETED }`).
Run: `cd apps/api && pnpm exec tsc -p tsconfig.json --noEmit`
Expected: no errors. Also run `pnpm exec eslint` on the four changed/new API files and `pnpm exec prettier --write` on the two new files and the new spec.

---

### Task 4: Web — carry `detail` through the projection

**Files:**
- Modify: `apps/web/src/features/assessment-runtime/types/conversation.types.ts` (`TechnicalEvent`, ≈ lines 74-87)
- Modify: `apps/web/src/features/assessment-runtime/utils/conversation-projection.ts` (`technicalOf` ≈ lines 70-105; `ACTIVITY_RECORDED` case ≈ lines 351-389; add `ASSESSMENT_ACTIVITY_OUTCOMES` to the existing `@lcsp/contracts/assessment` import at lines 1-12)
- Modify: `apps/web/tests/support/assessment-conversation-fixtures.ts` (`events.activity`)
- Test: `apps/web/tests/assessment-conversation-projection.test.ts` (append)

**Interfaces:**
- Consumes (Task 1): `AssessmentActivityDetail`, `ASSESSMENT_ACTIVITY_OUTCOMES`, `ASSESSMENT_ACTIVITY_TOOL_CATEGORIES`.
- Produces: `TechnicalEvent.detail: AssessmentActivityDetail | null`; fixture `events.activity(sequence, seconds, labelKey, usage?, detail?)` (a `detail` with a `toolCategory` makes the payload `kind` `"TOOL"`, otherwise `"MODEL"`).

- [ ] **Step 1: Extend the fixture**

In `assessment-conversation-fixtures.ts`, import `type AssessmentActivityDetail` from `@lcsp/contracts/assessment`, then change `events.activity`:

```ts
  activity(
    sequence: number,
    seconds: number,
    labelKey: string,
    usage?: { id: string; input: number; output: number },
    detail?: AssessmentActivityDetail,
  ): AssessmentEvent {
    return assessmentEventSchema.parse({
      eventId: uuid(sequence),
      assessmentId: ASSESSMENT_ID,
      threadId: THREAD_ID,
      sequence,
      timestamp: at(seconds),
      actorType: ASSESSMENT_EVENT_ACTOR_TYPES.ASSESSMENT_ROOT,
      executionId: EXECUTION_ID,
      eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.ACTIVITY_RECORDED,
      payload: {
        kind: detail?.toolCategory ? "TOOL" : "MODEL",
        labelKey,
        ...(detail ? { detail } : {}),
      },
      ...(usage
        ? {
            tokenUsage: {
              invocationId: usage.id,
              promptTokens: usage.input,
              completionTokens: usage.output,
              totalTokens: usage.input + usage.output,
            },
          }
        : {}),
    });
  },
```

- [ ] **Step 2: Write the failing tests**

Append to `apps/web/tests/assessment-conversation-projection.test.ts` (add `ASSESSMENT_ACTIVITY_OUTCOMES, ASSESSMENT_ACTIVITY_TOOL_CATEGORIES` to the `@lcsp/contracts/assessment` import):

```ts
test("technical events carry the recorded detail and null for legacy events", () => {
  const [turn] = work(
    projectConversation({
      assessmentId: ASSESSMENT_ID,
      events: [
        events.lifecycle(1, 0, LIFE.PREPARING, LIFE.ACTIVE),
        events.execution(2, 0, EXEC.QUEUED, EXEC.RUNNING),
        events.activity(3, 2, LABEL.ROOT_STARTED),
        events.activity(4, 4, LABEL.REPOSITORY_INSPECTED, undefined, {
          toolCategory: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE,
          outcome: ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
          durationMs: 1200,
          resultCount: 1,
        }),
        events.activity(5, 6, LABEL.REPOSITORY_INSPECTED),
      ],
      detail: detail(),
      requests: [],
      repository: REPOSITORY,
    }),
  );
  assert.ok(turn);
  assert.equal(turn.technical[0]?.detail?.durationMs, 1200);
  assert.equal(
    turn.technical[0]?.detail?.toolCategory,
    ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE,
  );
  assert.equal(turn.technical[1]?.detail, null);
});

test("a failed repository tool step is listed in technical details but not counted as inspected evidence", () => {
  const failed = {
    toolCategory: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.SEARCH_TEXT,
    outcome: ASSESSMENT_ACTIVITY_OUTCOMES.FAILED,
    durationMs: 30,
  };
  const [turn] = work(
    projectConversation({
      assessmentId: ASSESSMENT_ID,
      events: [
        events.lifecycle(1, 0, LIFE.PREPARING, LIFE.ACTIVE),
        events.execution(2, 0, EXEC.QUEUED, EXEC.RUNNING),
        events.activity(3, 2, LABEL.ROOT_STARTED),
        events.activity(4, 4, LABEL.REPOSITORY_INSPECTED, undefined, failed),
        events.activity(5, 5, LABEL.REPOSITORY_INSPECTED, undefined, {
          toolCategory: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE,
          outcome: ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
        }),
        events.activity(6, 6, LABEL.REPOSITORY_INSPECTED, undefined, failed),
      ],
      detail: detail(),
      requests: [],
      repository: REPOSITORY,
    }),
  );
  assert.ok(turn);
  assert.equal(turn.technical.length, 3);
  assert.deepEqual(
    turn.steps.map((step) => [step.kind, step.count]),
    [[WORK_STEP_KINDS.INSPECTION, 1]],
  );
});

test("a run that starts with a failed tool still opens a work group with no counted steps", () => {
  const [turn] = work(
    projectConversation({
      assessmentId: ASSESSMENT_ID,
      events: [
        events.lifecycle(1, 0, LIFE.PREPARING, LIFE.ACTIVE),
        events.execution(2, 0, EXEC.QUEUED, EXEC.RUNNING),
        events.activity(3, 2, LABEL.ROOT_STARTED),
        events.activity(4, 4, LABEL.REPOSITORY_INSPECTED, undefined, {
          toolCategory: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.LIST_FILES,
          outcome: ASSESSMENT_ACTIVITY_OUTCOMES.FAILED,
        }),
      ],
      detail: detail(),
      requests: [],
      repository: REPOSITORY,
    }),
  );
  assert.ok(turn);
  assert.deepEqual(turn.steps, []);
  assert.equal(turn.technical.length, 1);
});
```

- [ ] **Step 3: Run to verify failure**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/assessment-conversation-projection.test.ts`
Expected: the three new tests FAIL (`detail` is `undefined`; failed step counted).

- [ ] **Step 4: Implement the type and projection**

`conversation.types.ts`: import `type AssessmentActivityDetail` from `@lcsp/contracts/assessment` (reuse the file's existing contract import if present) and add to `TechnicalEvent`:

```ts
  /** Bounded facts the API recorded for the activity (tool category, outcome, duration, result count). */
  detail: AssessmentActivityDetail | null;
```

`conversation-projection.ts`: in `technicalOf` add after `summary`:

```ts
    detail:
      event.eventType === AGENTIC_ASSESSMENT_EVENT_TYPES.ACTIVITY_RECORDED
        ? (event.payload.detail ?? null)
        : null,
```

and update its JSDoc **Execution flow** step 1 to read `Copy structural event fields, the optional activity summary and the bounded activity detail into the work disclosure.`

In the `ACTIVITY_RECORDED` case, right after `builder.lastAt = event.timestamp;` insert:

```ts
        // A failed tool call is real activity the customer should see, but it is not inspected
        // evidence: list it in the technical details without counting it toward a step.
        if (
          event.payload.detail?.outcome === ASSESSMENT_ACTIVITY_OUTCOMES.FAILED
        ) {
          builder.technical.push(technicalOf(event, invocation));
          break;
        }
```

- [ ] **Step 5: Run to verify success and typecheck**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/assessment-conversation-projection.test.ts apps/web/tests/assessment-conversation-ui.test.tsx`
Expected: PASS (all existing projection/UI tests plus the new ones).
Run: `cd apps/web && pnpm exec tsc -p tsconfig.json --noEmit`
Expected: no errors.

---

### Task 5: i18n copy and the presentation helper

**Files:**
- Modify: `packages/i18n/src/types.ts` (`pages.assessmentConversation.work`, ≈ lines 840-850)
- Modify: `packages/i18n/src/locales/vi/pages.ts` (≈ lines 919-925) and `packages/i18n/src/locales/en/pages.ts` (≈ lines 912-918)
- Create: `apps/web/src/features/assessment-runtime/utils/technical-event-presentation.ts`
- Test: `apps/web/tests/technical-event-presentation.test.ts` (create)

**Interfaces:**
- Consumes (Tasks 1, 4): `TechnicalEvent` (with `detail`), `ASSESSMENT_ACTIVITY_OUTCOMES`, `AGENTIC_ASSESSMENT_EVENT_TYPES`, `copy()` from `utils/conversation-copy.ts`, `formatDuration` from `utils/format-duration.ts`, `getAppLocaleSnapshot` from `@/lib/locale`, `resolveMessage` from `@lcsp/i18n`.
- Produces: type `TechnicalEventRow` and `presentTechnicalEvent(event: TechnicalEvent): TechnicalEventRow` with
  `TechnicalEventRow = { eventId: string; time: string; activity: string; toolPhrase: string | null; outcome: AssessmentActivityOutcome | null; outcomeLabel: string | null; duration: string | null; resultCount: string | null; tokens: string | null; identifiers: Array<{ label: string; value: string; shortValue: string }> }` (`outcome` is non-null only for `FAILED`/`TRUNCATED`).
- i18n keys added under `pages.assessmentConversation.work` (resolved through `copy("work.<key>")`): `technicalTokens` (`{input}`, `{output}`), `technicalResultCount` (`{count}`), `technicalIdentifiers`, `technicalUnknownActivity`, `technicalCopyId` (`{label}`), `technicalCopied`, `technicalCopyFailed`, `technicalEventTypes.EVIDENCE_ACCEPTED`, `technicalOutcomes.{FAILED,TRUNCATED}`, `technicalToolCategories.{LIST_FILES,FIND_FILES,SEARCH_TEXT,READ_FILE,SEARCH_CODE_GRAPH,TRACE_CALL_PATH,REPOSITORY_ARCHITECTURE,OTHER}`.

- [ ] **Step 1: Add the message types**

In `packages/i18n/src/types.ts`, after `technicalNoEvents: string;` add:

```ts
      technicalTokens: string;
      technicalResultCount: string;
      technicalIdentifiers: string;
      technicalUnknownActivity: string;
      technicalCopyId: string;
      technicalCopied: string;
      technicalCopyFailed: string;
      technicalEventTypes: {
        EVIDENCE_ACCEPTED: string;
      };
      technicalOutcomes: {
        FAILED: string;
        TRUNCATED: string;
      };
      technicalToolCategories: {
        LIST_FILES: string;
        FIND_FILES: string;
        SEARCH_TEXT: string;
        READ_FILE: string;
        SEARCH_CODE_GRAPH: string;
        TRACE_CALL_PATH: string;
        REPOSITORY_ARCHITECTURE: string;
        OTHER: string;
      };
```

- [ ] **Step 2: Add Vietnamese copy** (`vi/pages.ts`, after `technicalNoEvents`)

```ts
      technicalTokens: "{input} token vào · {output} token ra",
      technicalResultCount: "{count} kết quả",
      technicalIdentifiers: "Mã định danh",
      technicalUnknownActivity: "Hoạt động",
      technicalCopyId: "Sao chép mã: {label}",
      technicalCopied: "Đã sao chép",
      technicalCopyFailed: "Không sao chép được",
      technicalEventTypes: {
        EVIDENCE_ACCEPTED: "Bằng chứng đã được chấp nhận",
      },
      technicalOutcomes: {
        FAILED: "Thất bại",
        TRUNCATED: "Kết quả bị cắt bớt",
      },
      technicalToolCategories: {
        LIST_FILES: "Liệt kê tệp",
        FIND_FILES: "Tìm tệp theo mẫu",
        SEARCH_TEXT: "Tìm kiếm văn bản",
        READ_FILE: "Đọc tệp",
        SEARCH_CODE_GRAPH: "Tìm trong đồ thị mã",
        TRACE_CALL_PATH: "Lần theo đường gọi hàm",
        REPOSITORY_ARCHITECTURE: "Xem kiến trúc kho mã",
        OTHER: "Dùng một công cụ",
      },
```

- [ ] **Step 3: Add English copy** (`en/pages.ts`, after `technicalNoEvents`)

```ts
      technicalTokens: "{input} tokens in · {output} tokens out",
      technicalResultCount: "{count} results",
      technicalIdentifiers: "Identifiers",
      technicalUnknownActivity: "Activity",
      technicalCopyId: "Copy ID: {label}",
      technicalCopied: "Copied",
      technicalCopyFailed: "Could not copy",
      technicalEventTypes: {
        EVIDENCE_ACCEPTED: "Evidence accepted",
      },
      technicalOutcomes: {
        FAILED: "Failed",
        TRUNCATED: "Results truncated",
      },
      technicalToolCategories: {
        LIST_FILES: "Listed files",
        FIND_FILES: "Found files by pattern",
        SEARCH_TEXT: "Searched text",
        READ_FILE: "Read file",
        SEARCH_CODE_GRAPH: "Searched code graph",
        TRACE_CALL_PATH: "Traced call path",
        REPOSITORY_ARCHITECTURE: "Reviewed repository architecture",
        OTHER: "Used a tool",
      },
```

- [ ] **Step 4: Write the failing presentation test**

Create `apps/web/tests/technical-event-presentation.test.ts`:

```ts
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
      usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120, invocations: 1 },
    }),
  );
  assert.match(row.time, /^\d{2}:\d{2}:\d{2}$/);
  assert.equal(row.activity, "Repository evidence inspected");
  assert.equal(row.toolPhrase, "Read file");
  assert.equal(row.duration, "2s");
  assert.equal(row.resultCount, "12 results");
  assert.equal(row.tokens, "100 tokens in · 20 tokens out");
  assert.equal(row.outcome, null);
  assert.equal(row.outcomeLabel, null);
});

test("a sub-second duration is shown in milliseconds", () => {
  setAppLocale("en");
  const row = presentTechnicalEvent(
    event({ detail: { durationMs: 30 } }),
  );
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
    presentTechnicalEvent(event({ labelKey: "assessment.activity.somethingNew" })).activity,
    "Activity",
  );
  assert.equal(
    presentTechnicalEvent(event({ labelKey: "pages.secret.key" })).activity,
    "Activity",
  );
  assert.equal(presentTechnicalEvent(event({ labelKey: null })).activity, "Activity");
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
```

- [ ] **Step 5: Run to verify failure**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/technical-event-presentation.test.ts`
Expected: FAIL (module `technical-event-presentation.ts` not found).

- [ ] **Step 6: Implement the helper**

Create `apps/web/src/features/assessment-runtime/utils/technical-event-presentation.ts`:

```ts
import {
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  ASSESSMENT_ACTIVITY_OUTCOMES,
  type AssessmentActivityOutcome,
} from "@lcsp/contracts/assessment";
import { resolveMessage, type MessageKey } from "@lcsp/i18n";
import { getAppLocaleSnapshot } from "@/lib/locale";
import type { TechnicalEvent } from "../types/conversation.types";
import { copy } from "./conversation-copy";
import { formatDuration } from "./format-duration";

const ACTIVITY_LABEL_PREFIX = "assessment.activity.";
const SHORT_ID_LENGTH = 8;

export type TechnicalEventRow = {
  eventId: string;
  time: string;
  activity: string;
  toolPhrase: string | null;
  /** Only FAILED and TRUNCATED are surfaced; a completed step needs no marker. */
  outcome: AssessmentActivityOutcome | null;
  outcomeLabel: string | null;
  duration: string | null;
  resultCount: string | null;
  tokens: string | null;
  identifiers: Array<{ label: string; value: string; shortValue: string }>;
};

function activityText(event: TechnicalEvent): string {
  if (event.eventType === AGENTIC_ASSESSMENT_EVENT_TYPES.EVIDENCE_ACCEPTED) {
    return copy("work.technicalEventTypes.EVIDENCE_ACCEPTED");
  }
  const key = event.labelKey;
  if (key?.startsWith(ACTIVITY_LABEL_PREFIX)) {
    const text = resolveMessage(getAppLocaleSnapshot(), key as MessageKey);
    if (text !== key) return text;
  }
  return copy("work.technicalUnknownActivity");
}

function durationText(durationMs: number): string {
  return durationMs < 1000 ? `${durationMs} ms` : formatDuration(durationMs);
}

/**
 * Business purpose: Turn one recorded technical event into the plain-language parts a customer reads in "Technical details".
 *
 * Business rules:
 * - Only catalog activity labels under assessment.activity.* are translated; any other or unknown key shows the generic activity text, never the raw key or event type.
 * - Only FAILED and TRUNCATED outcomes are labelled; identifiers are shortened for reading while the full value stays available for copying.
 * - Missing detail on legacy events simply omits those parts; nothing is invented.
 *
 * Execution flow:
 * 1. Format the local time and resolve the translated activity text.
 * 2. Resolve the tool phrase, outcome label, duration, result count and token usage from the recorded detail.
 * 3. List the tool call, task, execution and model invocation identifiers that are present.
 *
 * Failure cases:
 * - An unresolved label or unknown category degrades to generic wording and never throws.
 *
 * Side effects:
 * - Pure and read-only: it reads the active locale and returns a new row; nothing is stored or sent.
 */
export function presentTechnicalEvent(event: TechnicalEvent): TechnicalEventRow {
  const detail = event.detail;
  const outcome =
    detail?.outcome === ASSESSMENT_ACTIVITY_OUTCOMES.FAILED ||
    detail?.outcome === ASSESSMENT_ACTIVITY_OUTCOMES.TRUNCATED
      ? detail.outcome
      : null;
  const identifiers = [
    { label: copy("work.technicalTool"), value: event.toolCallId },
    { label: copy("work.technicalTask"), value: event.taskId },
    { label: copy("work.technicalExecution"), value: event.executionId },
    { label: copy("work.technicalInvocation"), value: event.invocationId },
  ].flatMap(({ label, value }) =>
    value
      ? [{ label, value, shortValue: value.slice(0, SHORT_ID_LENGTH) }]
      : [],
  );
  return {
    eventId: event.eventId,
    time: new Intl.DateTimeFormat(getAppLocaleSnapshot(), {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).format(new Date(event.timestamp)),
    activity: activityText(event),
    toolPhrase: detail?.toolCategory
      ? copy(`work.technicalToolCategories.${detail.toolCategory}`)
      : null,
    outcome,
    outcomeLabel: outcome ? copy(`work.technicalOutcomes.${outcome}`) : null,
    duration:
      detail?.durationMs === undefined ? null : durationText(detail.durationMs),
    resultCount:
      detail?.resultCount === undefined
        ? null
        : copy("work.technicalResultCount", { count: detail.resultCount }),
    tokens: event.usage
      ? copy("work.technicalTokens", {
          input: event.usage.inputTokens,
          output: event.usage.outputTokens,
        })
      : null,
    identifiers,
  };
}
```

Notes for the implementer: `Intl` `hourCycle: "h23"` yields `10:00:04` in both locales; the test only asserts the `HH:MM:SS` shape because the zone is the machine's local zone. If `getAppLocaleSnapshot()` returns a value `Intl` rejects, fall back to `undefined` for the locale argument.

- [ ] **Step 7: Run to verify success, then typecheck**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/technical-event-presentation.test.ts`
Expected: PASS.
Run: `cd apps/web && pnpm exec tsc -p tsconfig.json --noEmit` and `pnpm --dir packages/i18n build`
Expected: no errors (vi and en satisfy the same `types.ts` shape).

---

### Task 6: Rewrite the Technical details panel

**Files:**
- Create: `apps/web/src/features/assessment-runtime/components/molecules/conversation-technical-event-row.tsx`
- Modify: `apps/web/src/features/assessment-runtime/components/molecules/conversation-technical-details.tsx`
- Test: `apps/web/tests/conversation-technical-details.test.tsx` (create)

**Interfaces:**
- Consumes (Task 5): `presentTechnicalEvent`, `TechnicalEventRow`; `CopyTextButton` (`@/components/atoms/copy-text-button`, props `{ value, copyLabel, copiedLabel, failureLabel }`); `copy`.
- Produces: `ConversationTechnicalEventRow({ row }: { row: TechnicalEventRow })`; `ConversationTechnicalDetails({ events })` keeps its signature and `data-slot="technical-details"`.

- [ ] **Step 1: Write the failing render test**

Create `apps/web/tests/conversation-technical-details.test.tsx`:

```tsx
import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act } from "react";
import {
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  ASSESSMENT_ACTIVITY_OUTCOMES,
  ASSESSMENT_ACTIVITY_TOOL_CATEGORIES,
} from "@lcsp/contracts/assessment";
import { render } from "./support/dom.ts";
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
    usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120, invocations: 1 },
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
  assert.match(first, /12 results/);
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
  assert.equal(shown.getAttribute("title"), "call_0123456789abcdef");
  assert.equal(shown.textContent, "call_012");
});

test("a legacy event without detail renders its translated label only", () => {
  act(() => setAppLocale("en"));
  const view = render(<ConversationTechnicalDetails events={[event(6)]} />);
  const text = view.textContent ?? "";
  assert.match(text, /Repository evidence inspected/);
  assert.doesNotMatch(text, /undefined|null/);
  assert.doesNotMatch(text, /results/);
});

test("vi: copy is localized", () => {
  act(() => setAppLocale("vi"));
  try {
    const view = render(<ConversationTechnicalDetails events={EVENTS} />);
    const text = view.textContent ?? "";
    assert.match(text, /Chi tiết kỹ thuật/);
    assert.match(text, /Đọc tệp/);
    assert.match(text, /12 kết quả/);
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
```

- [ ] **Step 2: Run to verify failure**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/conversation-technical-details.test.tsx`
Expected: FAIL (no `data-slot="technical-event"` rows; raw codes still printed).

- [ ] **Step 3: Create the row molecule**

`conversation-technical-event-row.tsx`:

```tsx
import { CopyTextButton } from "@/components/atoms/copy-text-button";
import { ASSESSMENT_ACTIVITY_OUTCOMES } from "@lcsp/contracts/assessment";
import { copy } from "../../utils/conversation-copy";
import type { TechnicalEventRow } from "../../utils/technical-event-presentation";

/**
 * One technical event as a readable line: time, action, tool, duration, results and tokens, with
 * identifiers tucked behind a nested disclosure. A failed step is marked by text, not colour alone.
 */
export function ConversationTechnicalEventRow({
  row,
}: {
  row: TechnicalEventRow;
}) {
  const summary = [row.toolPhrase, row.duration, row.resultCount, row.tokens]
    .filter((part): part is string => part !== null)
    .join(" · ");
  const failed = row.outcome === ASSESSMENT_ACTIVITY_OUTCOMES.FAILED;
  return (
    <li
      data-slot="technical-event"
      data-outcome={row.outcome ?? undefined}
      className="flex flex-col gap-0.5 break-words"
    >
      <p>
        <span className="tabular-nums">{row.time}</span> · {row.activity}
        {summary ? ` · ${summary}` : ""}
        {row.outcomeLabel ? (
          <span
            className={
              failed ? "font-medium text-status-danger" : "font-medium"
            }
          >
            {" "}
            · {row.outcomeLabel}
          </span>
        ) : null}
      </p>
      {row.identifiers.length > 0 ? (
        <details className="ml-3">
          <summary className="cursor-pointer list-none rounded-md select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden">
            {copy("work.technicalIdentifiers")}
          </summary>
          <ul className="mt-1 flex flex-col gap-1">
            {row.identifiers.map((identifier) => (
              <li
                key={`${identifier.label}:${identifier.value}`}
                className="flex flex-wrap items-center gap-2"
              >
                <span>{identifier.label}</span>
                <code
                  data-slot="technical-event-identifier"
                  title={identifier.value}
                >
                  {identifier.shortValue}
                </code>
                <CopyTextButton
                  value={identifier.value}
                  copyLabel={copy("work.technicalCopyId", {
                    label: identifier.label,
                  })}
                  copiedLabel={copy("work.technicalCopied")}
                  failureLabel={copy("work.technicalCopyFailed")}
                />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </li>
  );
}
```

- [ ] **Step 4: Rewrite the panel**

Replace the body of `conversation-technical-details.tsx`:

```tsx
import type { TechnicalEvent } from "../../types/conversation.types";
import { copy } from "../../utils/conversation-copy";
import { presentTechnicalEvent } from "../../utils/technical-event-presentation";
import { ConversationTechnicalEventRow } from "./conversation-technical-event-row";

/**
 * Per-turn "Technical details": one readable line per recorded event with translated actions,
 * duration, result counts and token usage. Collapsed by default and local to the turn, never a
 * global feed. Raw event types, label keys and full identifiers are never printed.
 */
export function ConversationTechnicalDetails({
  events,
}: {
  events: readonly TechnicalEvent[];
}) {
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
          {events.map((event) => (
            <ConversationTechnicalEventRow
              key={event.eventId}
              row={presentTechnicalEvent(event)}
            />
          ))}
        </ol>
      )}
    </details>
  );
}
```

- [ ] **Step 5: Run to verify success**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/conversation-technical-details.test.tsx apps/web/tests/technical-event-presentation.test.ts apps/web/tests/assessment-conversation-ui.test.tsx apps/web/tests/assessment-conversation-projection.test.ts apps/web/tests/conversation-notice-turn.test.tsx`
Expected: PASS (the existing UI test that checks raw codes appear only inside technical details still holds because they no longer appear at all).
Run: `cd apps/web && pnpm exec tsc -p tsconfig.json --noEmit`
Expected: no errors.

---

### Task 7: Gates and cleanup

**Files:** none new; fix whatever the gates flag in the files touched by Tasks 1-6.

- [ ] **Step 1: Repository gates** (repo root)

Run each and read the tail:
- `pnpm run check:business-logic-docs` — expect 0 missing/invalid. A flagged function gets a real five-heading doc; never touch the baseline.
- `pnpm run check:contracts` — expect pass.
- `cd apps/web && pnpm exec tsc -p tsconfig.json --noEmit` and `cd apps/api && pnpm exec tsc -p tsconfig.json --noEmit` — expect no errors.
- `pnpm exec prettier --check` on every new file (`activity-detail.spec.ts`, `activity-detail.ts`, `config/activity-tool-category.ts`, `technical-event-presentation.ts`, `conversation-technical-event-row.tsx`, the new web and contracts tests). Run `--write` on **new** files only; do not reformat untouched legacy files.

- [ ] **Step 2: Policy searches on changed code**

- `rg 'type [A-Za-z0-9_]+\s*=\s*"[^"]+"\s*\||^\s*\|\s*"[^"]+"|\benum\b'` over the changed TS files → no new literal unions or enums.
- `rg -n '\-\[' apps/web/src/features/assessment-runtime/components/molecules/conversation-technical-details.tsx apps/web/src/features/assessment-runtime/components/molecules/conversation-technical-event-row.tsx` → only the `[&::-webkit-details-marker]:hidden` variant (no built-in equivalent) remains; the old `text-[11px]` is gone.
- Confirm no customer-facing string literal was added in `apps/web` (all copy via `copy(...)`).

- [ ] **Step 3: Full affected test runs**

- Contracts: `pnpm --dir packages/contracts test -- activity-detail runtime-failure-reasons`
- API: the two spec files from Task 3 plus `assessment-event-appender.service.spec.ts` (same jest command shape).
- Python: `cd deepagents && PYTHONUTF8=1 .venv/Scripts/python -m pytest tests/test_assessment_root_agent.py tests/test_failure_reasons.py tests/test_assessment_root_failure_reason.py -q` — only the known environment failures (`/bin/bash`, corpus digest, sqlite UNIQUE) may remain.
- Web: the five test files from Task 6 Step 5.

- [ ] **Step 4: Report**

Report to the user: what changed, the verification output above, that nothing is committed, and the rollout steps — restart the agent container (`pnpm run dev`) so the runner publishes durations and failed tool results; the API runs in watch mode. Note that events recorded before the restart show only the translated label, time and token usage.
