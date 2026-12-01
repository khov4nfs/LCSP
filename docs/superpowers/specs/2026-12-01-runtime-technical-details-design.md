# Customer-Readable Technical Details on the Assessment Timeline — Design

**Date:** 2026-12-01
**Scope:** Sub-project A of the runtime-output improvements (C run-status timeline → **A technical event log** → B finding output). Audience: the customer.
**Status:** Approach approved (extend the `ACTIVITY_RECORDED` payload with a bounded `detail` block; FE + BE). Awaiting spec review.

## Problem

The per-turn "Chi tiết kỹ thuật" panel
(`apps/web/src/features/assessment-runtime/components/molecules/conversation-technical-details.tsx`) is unreadable
to a customer and carries little information:

1. It prints raw machine values: `ACTIVITY_RECORDED`, `assessment.activity.modelStepCompleted`, and full UUIDs for
   tool, task, execution and invocation. Timestamps and durations exist in the data but are not shown.
2. Every repository read or search is stored with the same generic label (`assessment.activity.repositoryInspected`).
   `publish-agent-stream-event.handler.ts:187-207` drops the tool name, the outcome and the duration it already
   receives, so thirty different operations look identical.
3. Failed tool calls leave no trace. `SearchTrace.on_tool_error` (`deepagents/assessment_root/tools.py:204`) records
   the failure only in the in-process trace, and `on_tool_end` skips the stream event when the result text signals a
   failure (`tools.py:196`).

## Goals

- Each row reads as one plain sentence: time, what the agent did, how long it took, how many results, token usage.
- A customer can tell a file read from a search from a directory listing, and can see which steps failed.
- Everything shown is bounded and customer-safe: no tool arguments, no file paths or contents, no model text.
- Events written before this change still render (with the translated label and no extra detail).

## Non-goals

- A global chronological log of every event type (lifecycle, execution state, decisions, artifacts).
- Per-model-call failure rows (`MODEL_CALL_FAILED` is not recorded as an activity today).
- A separate persisted details record behind `technicalDetailsRef` (stays unused).
- Surfacing run failure reasons here; sub-project C already shows them on the timeline.

## Design

### 1. Contract (`packages/contracts`)

In `packages/contracts/src/assessment/agentic-runtime.ts`, beside `ASSESSMENT_ACTIVITY_KINDS`:

```ts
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

export const ASSESSMENT_ACTIVITY_OUTCOMES = {
  COMPLETED: "COMPLETED",
  TRUNCATED: "TRUNCATED",
  FAILED: "FAILED",
} as const;
```

with the derived `AssessmentActivityToolCategory` and `AssessmentActivityOutcome` types, and one new schema:

```ts
export const assessmentActivityDetailSchema = z.strictObject({
  toolCategory: z.enum(ASSESSMENT_ACTIVITY_TOOL_CATEGORIES).optional(),
  outcome: z.enum(ASSESSMENT_ACTIVITY_OUTCOMES).optional(),
  durationMs: z.number().int().min(0).max(86_400_000).optional(),
  resultCount: z.number().int().min(0).max(1_000_000).optional(),
});
```

`assessmentActivityPayloadSchema` gains `detail: assessmentActivityDetailSchema.optional()`. Every field is
optional and the outer object stays strict, so persisted events without `detail` remain valid and an unknown key is
still rejected.

### 2. Runner (`deepagents/assessment_root/tools.py`)

`SearchTrace` already sees every search/read tool call. Changes:

- Record a monotonic start time per tool call in a separate map keyed by `run_id`. The trace `entries` (used for
  coverage and expansion audits) are not changed.
- `on_tool_end` publishes `TOOL_RESULT` with `data={"duration_ms": …, "result_count": …}` in every case:
  - `status="COMPLETED"` for a normal result;
  - `status="TRUNCATED"` when `entry["truncated"]` is true;
  - `status="FAILED"` when `entry["failed"]` is true (this path publishes nothing today).
- `on_tool_error` publishes `TOOL_RESULT` with `status="FAILED"` and the duration.
- `MODEL_CALL_COMPLETED` already carries `duration_ms` (`usage_metering.py:945-962`); no model-side change.

Publishing stays best-effort through `publish_agent_stream_event`, which already swallows a missing stream session.

### 3. API (`publish-agent-stream-event.handler.ts`)

When a `MODEL_CALL_COMPLETED` or `TOOL_RESULT` stream event becomes an `ACTIVITY_RECORDED` event, the handler adds
`payload.detail`:

- **Tool:** `toolCategory` comes from a fixed table in a new `activity-tool-category.ts` (sibling `config/`), keyed
  by the runtime tool name: `ls → LIST_FILES`, `glob → FIND_FILES`, `grep` and `search_code_text → SEARCH_TEXT`,
  `read_file → READ_FILE`, `search_code_graph → SEARCH_CODE_GRAPH`, `trace_call_path → TRACE_CALL_PATH`,
  `get_repository_architecture → REPOSITORY_ARCHITECTURE`. Any other name maps to `OTHER`. The tool name itself is
  never stored. `outcome` comes from the stream status (`FAILED` → `FAILED`, `TRUNCATED` → `TRUNCATED`, anything
  else → `COMPLETED`). `durationMs` and `resultCount` come from `data.duration_ms` and `data.result_count`.
- **Model:** `outcome: COMPLETED` and `durationMs` from `data.duration_ms`.

The detail object is validated with `assessmentActivityDetailSchema.safeParse`. When validation fails the handler
omits `detail` and still records the event, so telemetry can never block the run. `labelKey` is unchanged
(`REPOSITORY_INSPECTED` / `MODEL_STEP_COMPLETED`), so existing consumers keep working.

### 4. Web — projection

- `TechnicalEvent` (`types/conversation.types.ts`) gains `detail: AssessmentActivityDetail | null`, read from
  `event.payload.detail` for `ACTIVITY_RECORDED` events and `null` otherwise.
- A tool event whose `detail.outcome` is `FAILED` is added to `technical` but does not increment the "repository
  inspected" work step, so failures do not inflate the evidence counts.

### 5. Web — rendering

`conversation-technical-details.tsx` is rewritten as a list of one-line rows built from small existing-pattern
parts. Each row shows:

1. the local time (`HH:mm:ss`, active locale);
2. the translated activity: the `assessment.activity.*` label resolved through `@lcsp/i18n` (an unresolved key
   shows the generic "Hoạt động" text, never the raw key), followed by the tool-category phrase when present
   ("Đọc tệp", "Tìm kiếm văn bản", …);
3. the duration through the existing `formatDuration` (`utils/format-duration.ts`);
4. the result count ("12 kết quả") when present;
5. input/output/total tokens when the event has usage.

A `FAILED` outcome renders the word "Thất bại" with the danger status tone (text plus colour, never colour alone). A
`TRUNCATED` outcome renders "Kết quả bị cắt bớt".

Identifiers (tool call, task, execution, invocation) move into a nested collapsed "Mã định danh" disclosure on the
row. Each is shortened to its first 8 characters, with the full value in a `title` and a `CopyTextButton`
(`components/atoms/copy-text-button.tsx`). The raw `eventType` and `labelKey` are never printed.

The panel's summary line keeps the event count. Layout classes use canonical Tailwind v4.3 utilities.

### 6. i18n (`packages/i18n`, vi + en)

Under `pages.assessmentConversation.work`:

- `technicalToolCategories.<ASSESSMENT_ACTIVITY_TOOL_CATEGORY>`, one short phrase each;
- `technicalOutcomes.FAILED` and `technicalOutcomes.TRUNCATED`;
- `technicalEventTypes.EVIDENCE_ACCEPTED`, so an accepted-evidence event is translated instead of printing its event type;
- `technicalTokens` (`{input}`, `{output}`), `technicalResultCount` (`{count}`), `technicalIdentifiers`,
  `technicalUnknownActivity`, and the copy-button labels `technicalCopyId` (`{label}`), `technicalCopied`,
  `technicalCopyFailed`.

A duration under one second is shown in milliseconds ("30 ms"); longer durations use `formatDuration`. The runner
sends the activity-outcome values (`COMPLETED`, `TRUNCATED`, `FAILED`) as the `TOOL_RESULT` stream status, so the API
needs no separate status table.

Existing keys `technicalTool`, `technicalTask`, `technicalExecution`, `technicalInvocation` stay and label the
identifier rows. The `assessment.activity.*` catalog already exists in both locales and is reused unchanged.

## Error handling

- An unknown `toolCategory`, an unknown activity `labelKey`, or a missing `detail` renders a safe fallback and never
  throws.
- A malformed `detail` from the runner is dropped by the API (event kept); a malformed persisted `detail` cannot occur
  because the schema is validated before write.
- A failed tool event never changes run state; it is informational.

## Testing

- **Contract** (`packages/contracts/test`): a payload with a valid `detail` parses; an unknown `toolCategory`,
  `outcome` or extra key is rejected; a payload without `detail` still parses; a negative duration is rejected.
- **API** (`publish-agent-stream-event` spec): each mapped tool name yields its category, an unmapped name yields
  `OTHER`, `FAILED`/`TRUNCATED` statuses map to the outcome, an invalid `duration_ms` is dropped while the event is
  still recorded, and the stored payload never contains the tool name.
- **Python** (`deepagents/tests`): `SearchTrace` publishes `TOOL_RESULT` with `duration_ms` and `result_count` on
  success, `TRUNCATED` when truncated, and `FAILED` from both `on_tool_error` and a failure-text result; `entries`
  are unchanged.
- **Web** (`apps/web/tests`): a projection test covers `detail` mapping and the failed-tool exclusion from the
  inspection step count. A render test checks vi and en output for a read, a search, a failed step and a legacy event
  without `detail`, and asserts that no raw `eventType`, `labelKey` or full UUID appears in the row text.

## Rollout notes

No migration. Deploy web and contracts together with the API, or before it: the activity payload is a strict object,
so once the new API records `detail` (every new model or tool activity gets one, even before the agent container is
restarted), a web build or API that predates this change rejects those events and the timeline page fails to load. Do
not roll the API back past this change without also keeping the `detail` schema in the readers.

Historical events have no `detail` and render as a translated label with time and token usage only. A failed tool
step omits the result count, since the runner always reports zero for it.
Events recorded by a runner that predates this change also lack `detail`. The agent container must be restarted to
publish durations and failed tool results.
