# Runtime Run Status on the Assessment Timeline — Design

**Date:** 2026-12-01
**Scope:** Sub-project C of the runtime-output improvements (C → A technical event log → B finding output).
**Status:** Approved approach (option 2: FE + BE bounded failure reasons). Awaiting spec review.

## Problem

On `/assessments/:id` (conversation / live-output sheet) the timeline misrepresents run outcomes:

1. A successful run leaves no marker. `projectConversation`
   (`apps/web/src/features/assessment-runtime/utils/conversation-projection.ts:361-379`) handles
   `EXECUTION_STATE_CHANGED` only for `PAUSED`, `INTERRUPTED`, `RUNNING` (resume) and `FAILED`; `SUCCEEDED` is
   ignored.
2. Failed runs carry no reason. The runner calls `client.finish(EXECUTION_FAILED)` without `reason`
   (`deepagents/assessment_root/runner.py:871-877`), so every `EXECUTION_STATE_CHANGED → FAILED` event payload is
   `{fromState, toState}` only.
3. Consecutive failures collapse into one notice (`pushNotice` dedupes the same kind,
   `conversation-projection.ts:232-252`) that still says "check the run details, then refresh", even when a later
   run succeeded.

Observed on assessment `3710e33c…` (event sequences 3–69): five `RUNNING → FAILED` pairs (capacity 429, codebase
memory index, usage commit, discovery integrity, checkpoint authorization), then `RUNNING → SUCCEEDED` at sequence
69 with an accepted `COMPLIANT` decision. The UI shows "Lượt chạy đã thất bại / THẤT BẠI" directly above the
successful run's work group, and nothing marks the success.

## Goals

- The timeline marks every terminal run outcome: failed (with a reason) and succeeded.
- A customer sees *why* a run failed in plain, localized language, without internal details.
- Failures superseded by a later successful run read as history, not as an action item.

## Non-goals

- Grouping the timeline by audit request (deferred; overlaps sub-projects A/B).
- Richer per-activity technical details (sub-project A).
- Fixing the retry/checkpoint-authorization defect itself (tracked separately).

## Design

### 1. Contract — bounded failure reasons (`packages/contracts`)

Add to `packages/contracts/src/assessment/agentic-runtime.ts` (beside the execution-state constants):

```ts
export const RUNTIME_FAILURE_REASONS = {
  MODEL_PROVIDER_UNAVAILABLE: "MODEL_PROVIDER_UNAVAILABLE",
  MODEL_CALL_FAILED: "MODEL_CALL_FAILED",
  REPOSITORY_INDEX_FAILED: "REPOSITORY_INDEX_FAILED",
  REPOSITORY_SANDBOX_UNAVAILABLE: "REPOSITORY_SANDBOX_UNAVAILABLE",
  USAGE_RECORDING_FAILED: "USAGE_RECORDING_FAILED",
  PLATFORM_INTEGRITY_ERROR: "PLATFORM_INTEGRITY_ERROR",
  CHECKPOINT_NOT_AUTHORIZED: "CHECKPOINT_NOT_AUTHORIZED",
  CAPACITY_UNAVAILABLE: "CAPACITY_UNAVAILABLE",
  INTERNAL_ERROR: "INTERNAL_ERROR",
} as const;
export type RuntimeFailureReason =
  (typeof RUNTIME_FAILURE_REASONS)[keyof typeof RUNTIME_FAILURE_REASONS];
```

`finishAssessmentRootRequestSchema` (`packages/contracts/src/assessment-domain/schemas.ts:538`) gains one
`superRefine` rule: when `state === FAILED` and `reason` is present, `reason` must be a `RUNTIME_FAILURE_REASONS`
value. `reason` stays optional (old runners keep working) and keeps its existing meaning for `PAUSED` (budget /
payment reasons). `executionStateChangedPayloadSchema.reason` is unchanged (`z.string().max(100).optional()`), so
historical events stay valid.

### 2. Runner — classify the failure (`deepagents`)

New pure function `classify_runtime_failure(error: BaseException) -> str` in
`deepagents/assessment_root/failure_reasons.py`, mirroring the contract values as Python constants. A test asserts
that the Python set equals the TypeScript `RUNTIME_FAILURE_REASONS` values, so the two cannot drift. Rules, first
match wins:

| Error | Reason |
|---|---|
| `RootCapacityUnavailable` | `CAPACITY_UNAVAILABLE` |
| `CodebaseMemoryIndexError` | `REPOSITORY_INDEX_FAILED` |
| sandbox / Docker errors from `docker_sandbox` (`DockerSandboxError` or the module's error type) | `REPOSITORY_SANDBOX_UNAVAILABLE` |
| `ModelError` raised by `usage_metering.record_attempt` ("Durable usage commit failed") | `USAGE_RECORDING_FAILED` |
| provider unreachable / connection refused / 401–403 / credential errors / unavailable model route | `MODEL_PROVIDER_UNAVAILABLE` |
| other `langchain_core` `ModelError` / provider first-output timeout / schema rejection / any other status-carrying provider error | `MODEL_CALL_FAILED` |
| `AssessmentApiError` with an integrity/provenance code (`*_INTEGRITY_*`, `*_PIN_MISMATCH`) | `PLATFORM_INTEGRITY_ERROR` |
| `RuntimeError` from the checkpoint-authorization guards in `run_assessment_root` | `CHECKPOINT_NOT_AUTHORIZED` |
| anything else | `INTERNAL_ERROR` |

Matching uses exception types and stable error codes only, never message text. Three backward-compatible
subclasses make that possible, and every existing `except`/`pytest.raises` still matches through the base class:
- `DurableUsageCommitError(ModelError)`, raised by `usage_metering.record_attempt`;
- `DockerSandboxError(RuntimeError)`, raised by `docker_sandbox`;
- `NativeCheckpointAuthorizationError(RuntimeError)`, raised by the checkpoint/claim authorization guards in the
  runner.

Existing message strings stay unchanged. Classification follows the `__cause__`/`__context__` chain, so a wrapped
error is still recognized. Platform callback errors (`AssessmentApiError`, `WorkerCallbackError`) are never
classified as model failures.

`runner.py:871-877`: every `client.finish(EXECUTION_FAILED, …)` call passes
`reason=classify_runtime_failure(error)`. The `recovery_required=True` branch keeps its behaviour and also sends
the reason. No message, traceback, path or identifier is sent.

### 3. API

There is no handler logic change. `/finish` already forwards `input.reason` into the `EXECUTION_STATE_CHANGED`
payload (`assessment-runtime-authority.service.ts:1162-1173`). The controller validates the body with
`finishAssessmentRootRequestSchema` (`assessment-domain.controller.ts:195`), so the stricter contract rejects an
unknown FAILED reason with the existing 422 validation problem. Coverage is at the contract level.

### 4. Web — projection (`conversation-projection.ts`)

- New notice kind `COMPLETED` in `CONVERSATION_NOTICE_KINDS` (`types/conversation.types.ts:23`), emitted for
  `EXECUTION_STATE_CHANGED → SUCCEEDED`. It closes the open work group first, like other notices. It does not
  replace the assessment-level completion turn, which stays tied to lifecycle `COMPLETE`.
- The `NOTICE` turn type gains `failureReason: RuntimeFailureReason | null` and `failedRuns: number`.
  - A FAILED notice records `payload.reason` when it is a known `RUNTIME_FAILURE_REASONS` value, otherwise `null`.
  - The existing dedupe of consecutive same-kind notices becomes a merge for FAILED: increment `failedRuns` and
    keep the latest reason. Other kinds keep the current dedupe.
- After projection, any FAILED notice followed later by a `COMPLETED` notice is marked `superseded: true`.

### 5. Web — rendering (`components/molecules/conversation-notice-turn.tsx`)

- `COMPLETED` notice: a plain marker with neutral tone and no pill or hint (it needs no action), title "Lượt chạy đã hoàn tất" / "Run completed". Its notice kind takes the contract value `AGENT_EXECUTION_STATES.SUCCEEDED`, so its i18n title key is `titles.SUCCEEDED`.
- FAILED notice:
  - title shows the count when `failedRuns > 1` ("3 lượt chạy thất bại" / "3 runs failed");
  - body shows the localized reason when present, otherwise the existing generic text;
  - when `superseded`, the "refresh" hint is replaced by "Một lượt chạy sau đó đã hoàn tất." and the pill uses a
    neutral tone instead of destructive.

### 6. i18n (`packages/i18n`, vi + en)

Under `pages.assessmentConversation.notice`:

- `titles.SUCCEEDED` (the completed-run marker), no pill
- `titles.FAILED_MANY` with `{count}`
- `hints.FAILED_SUPERSEDED`
- `failureReasons.<RUNTIME_FAILURE_REASON>`, one plain sentence each. Vietnamese examples:
  - `CAPACITY_UNAVAILABLE`: "Hệ thống đang hết năng lực xử lý."
  - `REPOSITORY_INDEX_FAILED`: "Không lập chỉ mục được kho mã."
  - `USAGE_RECORDING_FAILED`: "Không ghi nhận được mức sử dụng, nên đã dừng để tránh tính phí sai."
  - `INTERNAL_ERROR`: "Đã xảy ra lỗi nội bộ."

## Error handling

- An unknown or legacy reason renders the existing generic failed text, and the projection never throws.
- A runner that cannot classify the error sends `INTERNAL_ERROR`. The finish call must not fail because of
  classification: the classifier catches its own errors and falls back to `INTERNAL_ERROR`.

## Testing

- **Contract** (`packages/contracts/test`): FAILED with each valid reason is accepted, FAILED with an unknown reason
  is rejected, PAUSED budget reasons are still accepted, FAILED without a reason is accepted.
- **Python** (`deepagents/tests/test_failure_reasons.py`): one case per table row, using today's real error types,
  and an unknown exception that maps to `INTERNAL_ERROR`. A runner test checks that `finish` receives the reason on
  failure.
- **API**: covered by the contract tests, because the controller validates with the contract schema and the
  handler forwards `reason` unchanged.
- **Web** (`apps/web/tests`): a projection test replays the real 3710e33c event sequence (five `RUNNING → FAILED`
  then `RUNNING → SUCCEEDED`). It expects one merged FAILED notice with `failedRuns: 5` marked `superseded`, then
  the work group, then a `COMPLETED` notice. A render test checks the vi/en copy and that no raw reason code is
  shown.

## Rollout notes

Historical events have no reason and render as today, except for the superseded marking and the success marker.
No migration is needed.
