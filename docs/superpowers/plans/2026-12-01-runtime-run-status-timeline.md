# Runtime Run Status on the Assessment Timeline — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every terminal Root run shows on the assessment timeline: a failed run with a bounded, localized reason, and a succeeded run with a "Run completed" marker. Failures that a later success superseded read as history.

**Architecture:** A bounded `RUNTIME_FAILURE_REASONS` value set lives in `packages/contracts`, and the `/finish` contract only accepts those values for `FAILED`. The Python runner classifies the caught exception by type and sends the code. The API already copies `reason` into `EXECUTION_STATE_CHANGED`. The web projection turns `SUCCEEDED` into a `COMPLETED` notice, merges consecutive failures with their count and latest reason, and marks failures followed by a completion as superseded. The notice component renders this with vi/en copy.

**Tech Stack:** TypeScript + zod (`packages/contracts`, jest via apps/api config), Python 3.11 + pytest (`deepagents`), Next.js/React (`apps/web`, `node:test` + `tsx`), `@lcsp/i18n`.

**Spec:** `docs/superpowers/specs/2026-12-01-runtime-run-status-timeline-design.md`

## Global Constraints

- Value sets: no TS `enum`, no string-literal unions. Use an `as const` object plus a derived type. Domain/API values are `SCREAMING_SNAKE_CASE` and come from `packages/contracts`.
- No customer-visible raw reason code, message, traceback, path or identifier. A reason code is only ever rendered through an i18n key.
- All customer-facing copy comes from `@lcsp/i18n`, with both `vi` and `en`. `packages/i18n/src/types.ts` must be updated with every new key.
- Business functions (TS and Python) need a five-heading doc block: Business purpose / Business rules / Execution flow / Failure cases / Side effects. Run `pnpm run check:business-logic-docs`.
- Backward compatibility: `reason` stays optional. Historical events without `reason` must render as before, except for the superseded marking and the success marker.
- Commit steps are checkpoints. Do not run `git commit` unless the user has explicitly asked for commits in this session. Otherwise, leave the changes staged-ready and report them.
- Shell commands from the repo root unless a step says otherwise. Windows Git Bash: prefix Docker path args with `MSYS_NO_PATHCONV=1` if any.

---

### Task 1: Contract — bounded failure reasons

**Files:**
- Modify: `packages/contracts/src/assessment/agentic-runtime.ts` (add after the `AGENT_EXECUTION_STATES` object and its derived type, around line 24-40)
- Modify: `packages/contracts/src/assessment-domain/schemas.ts:538-585` (`finishAssessmentRootRequestSchema`) and its import from `../assessment/agentic-runtime.ts` (lines 14-29)
- Test: `packages/contracts/test/runtime-failure-reasons.spec.ts` (create)

**Interfaces:**
- Produces (exported from `@lcsp/contracts/assessment` via `assessment/index.ts`'s `export * from "./agentic-runtime.ts"`):
  - `RUNTIME_FAILURE_REASONS` (`as const` object, 9 keys listed below)
  - `type RuntimeFailureReason`
  - `function isRuntimeFailureReason(value: unknown): value is RuntimeFailureReason`

- [ ] **Step 1: Write the failing test**

Create `packages/contracts/test/runtime-failure-reasons.spec.ts`:

```ts
import { randomUUID } from "node:crypto";
import {
  AGENT_EXECUTION_STATES,
  RUNTIME_FAILURE_REASONS,
  isRuntimeFailureReason,
} from "../src/assessment/agentic-runtime.ts";
import { finishAssessmentRootRequestSchema } from "../src/assessment-domain/schemas.ts";

describe("runtime failure reasons", () => {
  it("defines the bounded customer-safe reason set", () => {
    expect(Object.values(RUNTIME_FAILURE_REASONS).sort()).toEqual([
      "CAPACITY_UNAVAILABLE",
      "CHECKPOINT_NOT_AUTHORIZED",
      "INTERNAL_ERROR",
      "MODEL_CALL_FAILED",
      "MODEL_PROVIDER_UNAVAILABLE",
      "PLATFORM_INTEGRITY_ERROR",
      "REPOSITORY_INDEX_FAILED",
      "REPOSITORY_SANDBOX_UNAVAILABLE",
      "USAGE_RECORDING_FAILED",
    ]);
  });

  it("accepts every bounded reason on a FAILED finish", () => {
    for (const reason of Object.values(RUNTIME_FAILURE_REASONS)) {
      expect(
        finishAssessmentRootRequestSchema.safeParse({
          state: AGENT_EXECUTION_STATES.FAILED,
          reason,
        }).success,
      ).toBe(true);
    }
  });

  it("rejects an unknown reason on a FAILED finish", () => {
    const result = finishAssessmentRootRequestSchema.safeParse({
      state: AGENT_EXECUTION_STATES.FAILED,
      reason: "Traceback (most recent call last)",
    });
    expect(result.success).toBe(false);
  });

  it("still accepts a FAILED finish without a reason", () => {
    expect(
      finishAssessmentRootRequestSchema.safeParse({
        state: AGENT_EXECUTION_STATES.FAILED,
      }).success,
    ).toBe(true);
  });

  it("keeps free-form pause reasons for PAUSED", () => {
    expect(
      finishAssessmentRootRequestSchema.safeParse({
        state: AGENT_EXECUTION_STATES.PAUSED,
        checkpointId: randomUUID(),
        reason: "PAYMENT_REQUIRED",
      }).success,
    ).toBe(true);
  });

  it("recognizes only bounded reasons", () => {
    expect(isRuntimeFailureReason(RUNTIME_FAILURE_REASONS.INTERNAL_ERROR)).toBe(true);
    expect(isRuntimeFailureReason("PAYMENT_REQUIRED")).toBe(false);
    expect(isRuntimeFailureReason(undefined)).toBe(false);
    expect(isRuntimeFailureReason(42)).toBe(false);
  });
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `pnpm --filter @lcsp/contracts test -- runtime-failure-reasons`
Expected: FAIL. The imports `RUNTIME_FAILURE_REASONS` / `isRuntimeFailureReason` do not exist.

- [ ] **Step 3: Add the value set and guard**

In `packages/contracts/src/assessment/agentic-runtime.ts`, after the `AGENT_EXECUTION_STATES` object and its derived type:

```ts
/** Customer-safe reason a Root run ended FAILED. Never carries messages, traces, paths or identifiers. */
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

/**
 * Business purpose: Decide whether a stored execution-state reason is one of the bounded customer-safe failure reasons, so only those are ever shown to a customer.
 * Business rules:
 * - Only exact RUNTIME_FAILURE_REASONS values qualify; pause/budget reasons and free text do not.
 * Execution flow:
 * 1. Reject non-string values.
 * 2. Return whether the string is a RUNTIME_FAILURE_REASONS value.
 * Failure cases:
 * - Unknown, legacy or malformed values return false; callers fall back to generic copy.
 * Side effects:
 * - Pure; no I/O.
 */
export function isRuntimeFailureReason(
  value: unknown,
): value is RuntimeFailureReason {
  return (
    typeof value === "string" &&
    (Object.values(RUNTIME_FAILURE_REASONS) as string[]).includes(value)
  );
}
```

- [ ] **Step 4: Bound the FAILED reason in the finish contract**

In `packages/contracts/src/assessment-domain/schemas.ts`, add `isRuntimeFailureReason` to the existing import list from `"../assessment/agentic-runtime.ts"`. Then, inside `finishAssessmentRootRequestSchema`'s `.superRefine((value, ctx) => { ... })`, after the `recoveryRequired` check, add:

```ts
    if (
      value.state === AGENT_EXECUTION_STATES.FAILED &&
      value.reason !== undefined &&
      !isRuntimeFailureReason(value.reason)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["reason"],
        message: "A failed run reason must be a bounded runtime failure reason",
      });
    }
```

The API controller already validates `/finish` with this schema (`apps/api/src/modules/assessment/presentation/http/assessment-domain.controller.ts:195`), so an unknown FAILED reason is rejected with the existing 422 validation problem. No API code change is needed.

- [ ] **Step 5: Run the test and confirm it passes**

Run: `pnpm --filter @lcsp/contracts test -- runtime-failure-reasons`
Expected: PASS (6 tests).

- [ ] **Step 6: Rebuild contracts and check literal policy**

Run: `pnpm --filter @lcsp/contracts build && pnpm run check:contracts`
Expected: the build succeeds and "Contract literal policy passed."

- [ ] **Step 7: Commit checkpoint**

```bash
git add packages/contracts/src/assessment/agentic-runtime.ts packages/contracts/src/assessment-domain/schemas.ts packages/contracts/test/runtime-failure-reasons.spec.ts
git commit -m "feat(contracts): bounded runtime failure reasons for FAILED Root runs"
```

---

### Task 2: Python — typed errors and the failure classifier

**Files:**
- Create: `deepagents/assessment_root/failure_reasons.py`
- Modify: `deepagents/tools/common/capabilities/platform/docker_sandbox.py`: add `DockerSandboxError`, and change its 5 `raise RuntimeError(` (lines ~510, 544, 547, 565, 599) to `raise DockerSandboxError(`
- Modify: `deepagents/middleware/usage_metering.py`: add `DurableUsageCommitError(ModelError)` and raise it at line ~264
- Test: `deepagents/tests/test_failure_reasons.py` (create)

**Interfaces:**
- Consumes: the contract values from Task 1, mirrored as Python constants and checked by a drift test.
- Produces:
  - `assessment_root.failure_reasons.RUNTIME_FAILURE_REASONS: dict[str, str]`
  - `assessment_root.failure_reasons.NativeCheckpointAuthorizationError(RuntimeError)`
  - `assessment_root.failure_reasons.classify_runtime_failure(error: BaseException) -> str`
  - `tools.common.capabilities.platform.docker_sandbox.DockerSandboxError(RuntimeError)`
  - `middleware.usage_metering.DurableUsageCommitError(ModelError)`

- [ ] **Step 1: Write the failing tests**

Create `deepagents/tests/test_failure_reasons.py`:

```python
"""Bounded, customer-safe classification of failed Assessment Root runs."""

from __future__ import annotations

import re
from pathlib import Path

import httpx
import pytest
from anthropic import APIConnectionError
from langchain_core.exceptions import ModelError

from assessment_root.client import AssessmentApiError
from assessment_root.failure_reasons import (
    RUNTIME_FAILURE_REASONS,
    NativeCheckpointAuthorizationError,
    classify_runtime_failure,
)
from middleware.usage_metering import DurableUsageCommitError
from tools.common.capabilities.agent_runtime.root_capacity import RootCapacityUnavailable
from tools.common.capabilities.platform.api_client import WorkerCallbackError
from tools.common.capabilities.platform.codebase_memory import CodebaseMemoryIndexError
from tools.common.capabilities.platform.docker_sandbox import DockerSandboxError

CONTRACT = Path(__file__).resolve().parents[2] / "packages/contracts/src/assessment/agentic-runtime.ts"


def test_python_reasons_match_the_contract() -> None:
    source = CONTRACT.read_text(encoding="utf-8")
    match = re.search(r"export const RUNTIME_FAILURE_REASONS = \{(.*?)\} as const;", source, re.S)
    assert match, "RUNTIME_FAILURE_REASONS not found in the contract"
    assert set(re.findall(r'"([A-Z_]+)"', match.group(1))) == set(RUNTIME_FAILURE_REASONS.values())


@pytest.mark.parametrize(
    ("error", "reason"),
    [
        (RootCapacityUnavailable(), "CAPACITY_UNAVAILABLE"),
        (CodebaseMemoryIndexError("ancestry component validation failed"), "REPOSITORY_INDEX_FAILED"),
        (DockerSandboxError("docker run failed"), "REPOSITORY_SANDBOX_UNAVAILABLE"),
        (NativeCheckpointAuthorizationError("native Root checkpoint has no server checkpoint authorization"), "CHECKPOINT_NOT_AUTHORIZED"),
        (DurableUsageCommitError("Durable usage commit failed"), "USAGE_RECORDING_FAILED"),
        (AssessmentApiError(500, "ASSESSMENT_PROVENANCE_INTEGRITY_MISMATCH"), "PLATFORM_INTEGRITY_ERROR"),
        (AssessmentApiError(422, "ASSESSMENT_EVIDENCE_PIN_MISMATCH"), "PLATFORM_INTEGRITY_ERROR"),
        (APIConnectionError(request=httpx.Request("POST", "https://provider.invalid/v1/messages")), "MODEL_PROVIDER_UNAVAILABLE"),
        (ModelError("provider rejected the request"), "MODEL_CALL_FAILED"),
        (AssessmentApiError(409, "ASSESSMENT_NOT_ACTIVE"), "INTERNAL_ERROR"),
        (WorkerCallbackError("callback failed", status_code=500, error_code="X"), "INTERNAL_ERROR"),
        (ValueError("unexpected"), "INTERNAL_ERROR"),
    ],
)
def test_classifies_known_failures(error: BaseException, reason: str) -> None:
    assert classify_runtime_failure(error) == reason


def test_classifies_through_the_cause_chain() -> None:
    try:
        try:
            raise CodebaseMemoryIndexError("inner")
        except CodebaseMemoryIndexError as inner:
            raise RuntimeError("wrapper") from inner
    except RuntimeError as outer:
        assert classify_runtime_failure(outer) == "REPOSITORY_INDEX_FAILED"


def test_usage_commit_error_is_still_a_model_error() -> None:
    assert issubclass(DurableUsageCommitError, ModelError)
    assert issubclass(NativeCheckpointAuthorizationError, RuntimeError)
    assert issubclass(DockerSandboxError, RuntimeError)
```

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `cd deepagents && uv run pytest tests/test_failure_reasons.py -q`
Expected: FAIL with `ModuleNotFoundError: assessment_root.failure_reasons` (or an `ImportError` for `DockerSandboxError` / `DurableUsageCommitError`).

- [ ] **Step 3: Add the typed sandbox error**

In `deepagents/tools/common/capabilities/platform/docker_sandbox.py`, after the module imports and constants:

```python
class DockerSandboxError(RuntimeError):
    """The repository sandbox container could not be created, listed, verified or erased."""
```

Replace each of the 5 `raise RuntimeError(` in that module with `raise DockerSandboxError(` and keep the messages unchanged. Find them with:

Run: `cd deepagents && rg -n "raise RuntimeError\(" tools/common/capabilities/platform/docker_sandbox.py`
Expected after the edit: no matches.

- [ ] **Step 4: Add the typed usage-commit error**

In `deepagents/middleware/usage_metering.py`, below `from langchain_core.exceptions import ModelError` and the other imports:

```python
class DurableUsageCommitError(ModelError):
    """Usage evidence could not be committed before a provider call, so the model is not dispatched."""
```

At line ~264 replace
`raise ModelError("Durable usage commit failed; stop without replaying the model") from commit_error`
with
`raise DurableUsageCommitError("Durable usage commit failed; stop without replaying the model") from commit_error`.

- [ ] **Step 5: Create the classifier**

Create `deepagents/assessment_root/failure_reasons.py`:

```python
"""Customer-safe classification of a failed Assessment Root run.

The values mirror ``RUNTIME_FAILURE_REASONS`` in
``packages/contracts/src/assessment/agentic-runtime.ts``; ``tests/test_failure_reasons.py``
fails if the two sets drift.
"""

from __future__ import annotations

from anthropic import APIConnectionError
from langchain_core.exceptions import ModelError

from assessment_root.client import AssessmentApiError
from middleware.failure_policy import (
    ProviderFirstOutputTimeout,
    TerminalCredentialError,
    TerminalSchemaError,
    error_status,
    is_auth_failure,
    is_provider_model_unavailable,
)
from middleware.usage_metering import DurableUsageCommitError
from tools.common.capabilities.agent_runtime.root_capacity import RootCapacityUnavailable
from tools.common.capabilities.platform.api_client import WorkerCallbackError
from tools.common.capabilities.platform.codebase_memory import CodebaseMemoryIndexError
from tools.common.capabilities.platform.docker_sandbox import DockerSandboxError

RUNTIME_FAILURE_REASONS: dict[str, str] = {
    "MODEL_PROVIDER_UNAVAILABLE": "MODEL_PROVIDER_UNAVAILABLE",
    "MODEL_CALL_FAILED": "MODEL_CALL_FAILED",
    "REPOSITORY_INDEX_FAILED": "REPOSITORY_INDEX_FAILED",
    "REPOSITORY_SANDBOX_UNAVAILABLE": "REPOSITORY_SANDBOX_UNAVAILABLE",
    "USAGE_RECORDING_FAILED": "USAGE_RECORDING_FAILED",
    "PLATFORM_INTEGRITY_ERROR": "PLATFORM_INTEGRITY_ERROR",
    "CHECKPOINT_NOT_AUTHORIZED": "CHECKPOINT_NOT_AUTHORIZED",
    "CAPACITY_UNAVAILABLE": "CAPACITY_UNAVAILABLE",
    "INTERNAL_ERROR": "INTERNAL_ERROR",
}

_INTEGRITY_CODE_MARKERS = ("INTEGRITY", "PIN_MISMATCH")
_MAX_CHAIN_DEPTH = 8


class NativeCheckpointAuthorizationError(RuntimeError):
    """A native Root checkpoint is not bound to the server's authorization, so the run must not resume it."""


def _classify_one(error: BaseException) -> str | None:
    if isinstance(error, RootCapacityUnavailable):
        return RUNTIME_FAILURE_REASONS["CAPACITY_UNAVAILABLE"]
    if isinstance(error, CodebaseMemoryIndexError):
        return RUNTIME_FAILURE_REASONS["REPOSITORY_INDEX_FAILED"]
    if isinstance(error, DockerSandboxError):
        return RUNTIME_FAILURE_REASONS["REPOSITORY_SANDBOX_UNAVAILABLE"]
    if isinstance(error, NativeCheckpointAuthorizationError):
        return RUNTIME_FAILURE_REASONS["CHECKPOINT_NOT_AUTHORIZED"]
    if isinstance(error, DurableUsageCommitError):
        return RUNTIME_FAILURE_REASONS["USAGE_RECORDING_FAILED"]
    # Platform callbacks carry HTTP-like statuses; they must never be mistaken for model errors.
    if isinstance(error, AssessmentApiError):
        if any(marker in error.code for marker in _INTEGRITY_CODE_MARKERS):
            return RUNTIME_FAILURE_REASONS["PLATFORM_INTEGRITY_ERROR"]
        return None
    if isinstance(error, WorkerCallbackError):
        return None
    if (
        isinstance(error, (TerminalCredentialError, APIConnectionError))
        or is_auth_failure(error)
        or is_provider_model_unavailable(error)
    ):
        return RUNTIME_FAILURE_REASONS["MODEL_PROVIDER_UNAVAILABLE"]
    if isinstance(error, (ModelError, ProviderFirstOutputTimeout, TerminalSchemaError)) or error_status(error) is not None:
        return RUNTIME_FAILURE_REASONS["MODEL_CALL_FAILED"]
    return None


def classify_runtime_failure(error: BaseException) -> str:
    """Business purpose: Turn the exception that ended a Root run into one bounded, customer-safe failure reason the timeline can explain.

    Business rules:
    - Classification uses exception types and stable problem codes only, never message text.
    - Platform callback errors are never reported as model failures; only integrity/pin codes are named.
    - Unrecognized failures are reported as INTERNAL_ERROR; no message, trace, path or identifier leaves the runner.

    Execution flow:
    1. Classify the error itself.
    2. If unrecognized, follow its __cause__/__context__ chain (bounded depth) and classify each link.
    3. Return the first recognized reason, otherwise INTERNAL_ERROR.

    Failure cases:
    - Any exception raised while classifying is swallowed and INTERNAL_ERROR is returned, so finishing a run never fails because of classification.

    Side effects:
    - Pure; no I/O and no logging.
    """
    try:
        current: BaseException | None = error
        depth = 0
        while current is not None and depth < _MAX_CHAIN_DEPTH:
            reason = _classify_one(current)
            if reason is not None:
                return reason
            current = current.__cause__ or current.__context__
            depth += 1
    except Exception:  # noqa: BLE001 - classification must never break run settlement
        pass
    return RUNTIME_FAILURE_REASONS["INTERNAL_ERROR"]
```

If importing `middleware.usage_metering` or `docker_sandbox` from this module creates an import cycle with `assessment_root.runner`, move the failing import inside `_classify_one` (local import) and re-run the tests.

- [ ] **Step 6: Run the tests and confirm they pass**

Run: `cd deepagents && uv run pytest tests/test_failure_reasons.py -q`
Expected: PASS (15 tests).

- [ ] **Step 7: Make sure the typed errors broke nothing**

Run: `cd deepagents && uv run pytest tests -q -k "sandbox or usage or metering or admission" -p no:cacheprovider`
Expected: PASS. The new classes subclass the old ones, so `pytest.raises(RuntimeError)` / `except ModelError` keep matching.

- [ ] **Step 8: Commit checkpoint**

```bash
git add deepagents/assessment_root/failure_reasons.py deepagents/tests/test_failure_reasons.py deepagents/tools/common/capabilities/platform/docker_sandbox.py deepagents/middleware/usage_metering.py
git commit -m "feat(deepagents): classify failed Root runs into bounded reasons"
```

---

### Task 3: Runner — send the reason on FAILED

**Files:**
- Modify: `deepagents/assessment_root/runner.py`
  - import `NativeCheckpointAuthorizationError` and `classify_runtime_failure` from `assessment_root.failure_reasons`;
  - change checkpoint/claim authorization guards from `raise RuntimeError(` to `raise NativeCheckpointAuthorizationError(`;
  - add `failure_reason` to the settlement path (around lines 525, 812-850, 862-877).
- Test: `deepagents/tests/test_assessment_root_failure_reason.py` (create)

**Interfaces:**
- Consumes: `classify_runtime_failure(error) -> str` and `NativeCheckpointAuthorizationError` from Task 2; `AssessmentRuntimeClient.finish(state, ..., reason=...)` (already exists, `assessment_root/client.py:266`).

- [ ] **Step 1: Write the failing test**

Create `deepagents/tests/test_assessment_root_failure_reason.py`:

```python
"""A failed Root run reports a bounded, customer-safe reason to the API."""

from assessment_root.runner import run_assessment_root
from test_assessment_root_agent import ASSESSMENT, FakeClient, RootScriptedModel, complete_root_messages
from tools.common.capabilities.platform.codebase_memory import CodebaseMemoryIndexError


class CapturingClient(FakeClient):
    def __init__(self) -> None:
        super().__init__()
        self.finishes: list[tuple[str, dict]] = []

    def finish(self, state, **metadata):
        self.finishes.append((state, metadata))
        return super().finish(state, **metadata)


def test_failed_run_reports_a_bounded_reason() -> None:
    def failing_backend_factory(*_):
        raise CodebaseMemoryIndexError(
            "codebase-memory-mcp: /workspace/runtime/codebase-memory: ancestry component validation failed"
        )

    client = CapturingClient()
    result = run_assessment_root(
        client,
        ASSESSMENT,
        backend_factory=failing_backend_factory,
        model=RootScriptedModel(responses=complete_root_messages()),
    )

    assert result["state"] == "FAILED"
    state, metadata = client.finishes[-1]
    assert state == "FAILED"
    assert metadata["reason"] == "REPOSITORY_INDEX_FAILED"
    assert "workspace" not in repr(metadata)


def test_successful_run_sends_no_reason() -> None:
    client = CapturingClient()
    run_assessment_root(
        client,
        ASSESSMENT,
        backend_factory=lambda *_: (None, None),
        model=RootScriptedModel(responses=complete_root_messages()),
    )
    state, metadata = client.finishes[-1]
    assert metadata.get("reason") is None
```

If `backend_factory` returning `(None, None)` is rejected by the runner in the second test, reuse the `FilesystemBackend(root_dir=tmp_path, virtual_mode=True)` pattern from `tests/test_assessment_payment_required.py:45` (add a `tmp_path` parameter).

- [ ] **Step 2: Run the tests and confirm the first fails**

Run: `cd deepagents && uv run pytest tests/test_assessment_root_failure_reason.py -q`
Expected: `test_failed_run_reports_a_bounded_reason` FAILS with `KeyError: 'reason'` (finish is called without a reason today).

- [ ] **Step 3: Type the checkpoint authorization guards**

In `deepagents/assessment_root/runner.py` add to the imports:

```python
from assessment_root.failure_reasons import NativeCheckpointAuthorizationError, classify_runtime_failure
```

List the guards:

Run: `cd deepagents && rg -n -U 'raise RuntimeError\(\s*f?"(native Root checkpoint|server claim|server checkpoint binding|review recovery checkpoint|native pending work)' assessment_root/runner.py`

Replace `raise RuntimeError(` with `raise NativeCheckpointAuthorizationError(` on every listed line, including the multi-line one around line 421 ("native Root checkpoint messages contain foreign scope contamination"). Keep every message string unchanged. Do not change any other `RuntimeError` in the file.
Expected after the edit: the same `rg` command prints no matches.

- [ ] **Step 4: Carry the reason through settlement**

In `run_assessment_root`, next to `error_type: str | None = None` (around line 526), add:

```python
    failure_reason: str | None = None
```

In `except Exception as error:` (around line 812), right after `error_type = type(error).__name__`:

```python
        failure_reason = classify_runtime_failure(error)
```

In the payment-required branch, where `error_type = None` is set (around line 850), also set:

```python
            failure_reason = None
```

Replace the three FAILED-capable finish calls (around lines 871-877) with:

```python
    elif error_type == NativeRootRecoveryRequired.__name__:
        client.finish(EXECUTION_FAILED, checkpoint_id=checkpoint_id, recovery_required=True, reason=failure_reason)
    elif final_state == EXECUTION_FAILED and checkpoint_id:
        client.finish(final_state, checkpoint_id=checkpoint_id, reason=failure_reason)
    else:
        client.finish(final_state, reason=failure_reason)
```

`AssessmentRuntimeClient.finish` already omits `reason` when it is `None` (`client.py:288-289`), so a successful run's request body is unchanged.

- [ ] **Step 5: Run the tests and confirm they pass**

Run: `cd deepagents && uv run pytest tests/test_assessment_root_failure_reason.py tests/test_failure_reasons.py tests/test_assessment_payment_required.py -q`
Expected: PASS.

- [ ] **Step 6: Run the Root runner suites**

Run: `cd deepagents && uv run pytest tests -q -k "assessment_root or checkpoint or runner" -p no:cacheprovider`
Expected: PASS. Checkpoint guard tests using `pytest.raises(RuntimeError, match=...)` keep passing because `NativeCheckpointAuthorizationError` subclasses `RuntimeError`.

- [ ] **Step 7: Commit checkpoint**

```bash
git add deepagents/assessment_root/runner.py deepagents/tests/test_assessment_root_failure_reason.py
git commit -m "feat(deepagents): report bounded failure reasons when a Root run fails"
```

---

### Task 4: i18n — completion, merged failure and reason copy

**Files:**
- Modify: `packages/i18n/src/types.ts` (the `notice` block, around lines 1024-1060)
- Modify: `packages/i18n/src/locales/vi/pages.ts` (`pages.assessmentConversation.notice`, around line 1112)
- Modify: `packages/i18n/src/locales/en/pages.ts` (`pages.assessmentConversation.notice`, around line 1106)

**Interfaces:**
- Produces these keys under `pages.assessmentConversation.notice` (resolved through the feature `copy()` helper as `notice.*`):
  - `completed`
  - `titles.COMPLETED`
  - `titles.FAILED_MANY` (uses `{count}`)
  - `hints.FAILED_SUPERSEDED`
  - `failureReasons.<each RUNTIME_FAILURE_REASONS key>`

- [ ] **Step 1: Extend the message type**

In `packages/i18n/src/types.ts`, inside `notice: { ... }`:
- add `completed: string;` beside `cancelled: string;`
- in `titles`, add `COMPLETED: string;` and `FAILED_MANY: string;`
- in `hints`, add `FAILED_SUPERSEDED: string;`
- after `blockedReasons: { ... };`, add:

```ts
      failureReasons: {
        MODEL_PROVIDER_UNAVAILABLE: string;
        MODEL_CALL_FAILED: string;
        REPOSITORY_INDEX_FAILED: string;
        REPOSITORY_SANDBOX_UNAVAILABLE: string;
        USAGE_RECORDING_FAILED: string;
        PLATFORM_INTEGRITY_ERROR: string;
        CHECKPOINT_NOT_AUTHORIZED: string;
        CAPACITY_UNAVAILABLE: string;
        INTERNAL_ERROR: string;
      };
```

- [ ] **Step 2: Add the Vietnamese copy**

In `packages/i18n/src/locales/vi/pages.ts`, in `notice`:
- `completed: "Lượt chạy đã hoàn tất và lưu kết quả.",`
- `titles`: `COMPLETED: "Lượt chạy đã hoàn tất",` and `FAILED_MANY: "{count} lượt chạy thất bại",`
- `hints`: `FAILED_SUPERSEDED: "Một lượt chạy sau đó đã hoàn tất.",`
- after `blockedReasons`:

```ts
      failureReasons: {
        MODEL_PROVIDER_UNAVAILABLE: "Không kết nối được dịch vụ mô hình AI.",
        MODEL_CALL_FAILED: "Lời gọi mô hình AI không thành công.",
        REPOSITORY_INDEX_FAILED: "Không lập chỉ mục được kho mã.",
        REPOSITORY_SANDBOX_UNAVAILABLE: "Không khởi tạo được môi trường đọc kho mã.",
        USAGE_RECORDING_FAILED:
          "Không ghi nhận được mức sử dụng, nên lượt chạy đã dừng để tránh tính phí sai.",
        PLATFORM_INTEGRITY_ERROR: "Dữ liệu đã lưu không qua được kiểm tra toàn vẹn.",
        CHECKPOINT_NOT_AUTHORIZED: "Không tiếp tục được từ điểm lưu trước đó.",
        CAPACITY_UNAVAILABLE: "Hệ thống đang hết năng lực xử lý.",
        INTERNAL_ERROR: "Đã xảy ra lỗi nội bộ.",
      },
```

- [ ] **Step 3: Add the English copy**

In `packages/i18n/src/locales/en/pages.ts`, in `notice`:
- `completed: "The run finished and its results were saved.",`
- `titles`: `COMPLETED: "Run completed",` and `FAILED_MANY: "{count} runs failed",`
- `hints`: `FAILED_SUPERSEDED: "A later run completed.",`
- after `blockedReasons`:

```ts
      failureReasons: {
        MODEL_PROVIDER_UNAVAILABLE: "The AI model service could not be reached.",
        MODEL_CALL_FAILED: "An AI model call did not succeed.",
        REPOSITORY_INDEX_FAILED: "The repository could not be indexed.",
        REPOSITORY_SANDBOX_UNAVAILABLE: "The repository reading environment could not start.",
        USAGE_RECORDING_FAILED:
          "Usage could not be recorded, so the run stopped to avoid incorrect billing.",
        PLATFORM_INTEGRITY_ERROR: "Stored data did not pass an integrity check.",
        CHECKPOINT_NOT_AUTHORIZED: "The run could not continue from its previous checkpoint.",
        CAPACITY_UNAVAILABLE: "The system is out of processing capacity.",
        INTERNAL_ERROR: "An internal error occurred.",
      },
```

- [ ] **Step 4: Build i18n**

Run: `pnpm --filter @lcsp/i18n build`
Expected: success. A missing key in either locale fails the type check.

- [ ] **Step 5: Commit checkpoint**

```bash
git add packages/i18n/src/types.ts packages/i18n/src/locales/vi/pages.ts packages/i18n/src/locales/en/pages.ts
git commit -m "feat(i18n): run completion and failure reason copy"
```

---

### Task 5: Web projection — completion marker, merged failures, superseded history

**Files:**
- Modify: `apps/web/src/features/assessment-runtime/types/conversation.types.ts` (`CONVERSATION_NOTICE_KINDS` line 23; `NoticeTurn` line ~132)
- Modify: `apps/web/src/features/assessment-runtime/utils/conversation-projection.ts` (`pushNotice` lines 232-252; `EXECUTION_STATE_CHANGED` case lines 361-379; JSDoc lines 137-159; before the final `return {` of `projectConversation`)
- Modify: `apps/web/tests/support/assessment-conversation-fixtures.ts:72-89` (`events.execution` gains an optional `reason`)
- Test: `apps/web/tests/assessment-conversation-projection.test.ts` (append)

**Interfaces:**
- Consumes: `isRuntimeFailureReason`, `RUNTIME_FAILURE_REASONS`, `type RuntimeFailureReason` from `@lcsp/contracts/assessment` (Task 1).
- Produces:
  - `CONVERSATION_NOTICE_KINDS.COMPLETED = "COMPLETED"`
  - `NoticeTurn` gains `failureReason: RuntimeFailureReason | null`, `failedRuns: number` and `superseded: boolean`

- [ ] **Step 1: Let the fixture carry a reason**

In `apps/web/tests/support/assessment-conversation-fixtures.ts`, change `execution(...)` to:

```ts
  execution(
    sequence: number,
    seconds: number,
    fromState: AgentExecutionState,
    toState: AgentExecutionState,
    reason?: string,
  ): AssessmentEvent {
    return assessmentEventSchema.parse({
      eventId: uuid(sequence),
      assessmentId: ASSESSMENT_ID,
      threadId: THREAD_ID,
      sequence,
      timestamp: at(seconds),
      actorType: ASSESSMENT_EVENT_ACTOR_TYPES.RUNTIME,
      executionId: EXECUTION_ID,
      eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.EXECUTION_STATE_CHANGED,
      payload: { fromState, toState, ...(reason ? { reason } : {}) },
    });
  },
```

- [ ] **Step 2: Write the failing projection test**

Append to `apps/web/tests/assessment-conversation-projection.test.ts` (add `RUNTIME_FAILURE_REASONS` to the existing `@lcsp/contracts/assessment` import, and `type NoticeTurn` to the types import):

```ts
test("five failed runs then a successful one read as superseded history followed by a completion marker", () => {
  const reasons = [
    RUNTIME_FAILURE_REASONS.CAPACITY_UNAVAILABLE,
    RUNTIME_FAILURE_REASONS.REPOSITORY_INDEX_FAILED,
    RUNTIME_FAILURE_REASONS.USAGE_RECORDING_FAILED,
    RUNTIME_FAILURE_REASONS.PLATFORM_INTEGRITY_ERROR,
    RUNTIME_FAILURE_REASONS.CHECKPOINT_NOT_AUTHORIZED,
  ];
  const failures = reasons.flatMap((reason, index) => [
    events.execution(3 + index * 2, 10 + index * 2, EXEC.QUEUED, EXEC.RUNNING),
    events.execution(4 + index * 2, 11 + index * 2, EXEC.RUNNING, EXEC.FAILED, reason),
  ]);
  const projection = projectConversation({
    assessmentId: ASSESSMENT_ID,
    events: [
      events.lifecycle(1, 0, LIFE.PREPARING, LIFE.ACTIVE),
      ...failures,
      events.execution(13, 30, EXEC.QUEUED, EXEC.RUNNING),
      events.activity(14, 31, LABEL.MODEL_STEP_COMPLETED),
      events.activity(15, 32, LABEL.REPOSITORY_INSPECTED),
      events.execution(16, 40, EXEC.RUNNING, EXEC.SUCCEEDED),
    ],
    detail: detail({ lifecycle: LIFE.ACTIVE, execution: EXEC.SUCCEEDED }),
    requests: [],
    repository: REPOSITORY,
  });

  assert.deepEqual(kinds(projection.turns), [KIND.OPENING, KIND.NOTICE, KIND.WORK, KIND.NOTICE]);
  const [failed, completed] = projection.turns.filter(
    (turn): turn is NoticeTurn => turn.kind === KIND.NOTICE,
  );
  assert.equal(failed.notice, CONVERSATION_NOTICE_KINDS.FAILED);
  assert.equal(failed.failedRuns, 5);
  assert.equal(failed.failureReason, RUNTIME_FAILURE_REASONS.CHECKPOINT_NOT_AUTHORIZED);
  assert.equal(failed.superseded, true);
  assert.equal(completed.notice, CONVERSATION_NOTICE_KINDS.COMPLETED);
});

test("a failure without a later success stays actionable and an unknown reason is dropped", () => {
  const projection = projectConversation({
    assessmentId: ASSESSMENT_ID,
    events: [
      events.lifecycle(1, 0, LIFE.PREPARING, LIFE.ACTIVE),
      events.execution(2, 1, EXEC.QUEUED, EXEC.RUNNING),
      events.execution(3, 2, EXEC.RUNNING, EXEC.FAILED, "PAYMENT_REQUIRED"),
    ],
    detail: detail({ lifecycle: LIFE.ACTIVE, execution: EXEC.FAILED }),
    requests: [],
    repository: REPOSITORY,
  });
  const failed = projection.turns.find(
    (turn): turn is NoticeTurn => turn.kind === KIND.NOTICE,
  );
  assert.ok(failed);
  assert.equal(failed.failedRuns, 1);
  assert.equal(failed.failureReason, null);
  assert.equal(failed.superseded, false);
});
```

- [ ] **Step 3: Run the test and confirm it fails**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/assessment-conversation-projection.test.ts`
Expected: the two new tests FAIL. There is no `COMPLETED` notice and no `failedRuns`/`superseded`/`failureReason` fields.

- [ ] **Step 4: Extend the turn types**

In `apps/web/src/features/assessment-runtime/types/conversation.types.ts`:

```ts
export const CONVERSATION_NOTICE_KINDS = {
  PAUSED: ASSESSMENT_LIFECYCLE_STATES.PAUSED,
  RESUMED: "RESUMED",
  FINALIZING: ASSESSMENT_LIFECYCLE_STATES.FINALIZING,
  BLOCKED: ASSESSMENT_LIFECYCLE_STATES.BLOCKED,
  FAILED: ASSESSMENT_LIFECYCLE_STATES.FAILED,
  CANCELLED: ASSESSMENT_LIFECYCLE_STATES.CANCELLED,
  // UI-only marker for a Root run that finished; not an assessment lifecycle state.
  COMPLETED: "COMPLETED",
} as const;
```

and

```ts
export type NoticeTurn = TurnBase & {
  kind: typeof CONVERSATION_TURN_KINDS.NOTICE;
  notice: ConversationNoticeKind;
  blockerReason: string | null;
  /** Bounded failure reason of the latest merged FAILED run; null when absent or unknown. */
  failureReason: RuntimeFailureReason | null;
  /** How many consecutive failed runs this notice stands for (0 for non-FAILED notices). */
  failedRuns: number;
  /** A FAILED notice that a later completed run made historical. */
  superseded: boolean;
};
```

Add `type RuntimeFailureReason` to the file's `@lcsp/contracts/assessment` import (or add that import).

- [ ] **Step 5: Merge failures and emit the completion marker**

In `conversation-projection.ts`, import `isRuntimeFailureReason` and `type RuntimeFailureReason` from `@lcsp/contracts/assessment`. Replace `pushNotice` with:

```ts
  const pushNotice = (
    notice: ConversationNoticeKind,
    event: AssessmentEvent,
    blockerReason: string | null = null,
    failureReason: RuntimeFailureReason | null = null,
  ) => {
    const previous = turns.at(-1);
    if (
      previous?.kind === CONVERSATION_TURN_KINDS.NOTICE &&
      previous.notice === notice
    ) {
      // Consecutive failed runs read as one notice that counts them and keeps the latest reason.
      if (notice === CONVERSATION_NOTICE_KINDS.FAILED) {
        previous.failedRuns += 1;
        if (failureReason) previous.failureReason = failureReason;
      }
      return;
    }
    closeWork(event.timestamp);
    turns.push({
      kind: CONVERSATION_TURN_KINDS.NOTICE,
      id: `notice:${event.sequence}`,
      sequence: event.sequence,
      at: event.timestamp,
      notice,
      blockerReason,
      failureReason,
      failedRuns: notice === CONVERSATION_NOTICE_KINDS.FAILED ? 1 : 0,
      superseded: false,
    });
  };
```

In the `EXECUTION_STATE_CHANGED` case, replace

```ts
        else if (toState === AGENT_EXECUTION_STATES.FAILED)
          pushNotice(CONVERSATION_NOTICE_KINDS.FAILED, event);
```

with

```ts
        else if (toState === AGENT_EXECUTION_STATES.FAILED)
          pushNotice(
            CONVERSATION_NOTICE_KINDS.FAILED,
            event,
            null,
            isRuntimeFailureReason(event.payload.reason)
              ? event.payload.reason
              : null,
          );
        else if (toState === AGENT_EXECUTION_STATES.SUCCEEDED)
          pushNotice(CONVERSATION_NOTICE_KINDS.COMPLETED, event);
```

Immediately before the final `return {` of `projectConversation` (the one returning the projection with `turns`), add:

```ts
  // A failed run followed later by a completed run is history, not an action item.
  let completedLater = false;
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (turn.kind !== CONVERSATION_TURN_KINDS.NOTICE) continue;
    if (turn.notice === CONVERSATION_NOTICE_KINDS.COMPLETED) completedLater = true;
    else if (turn.notice === CONVERSATION_NOTICE_KINDS.FAILED && completedLater)
      turn.superseded = true;
  }
```

Update the `projectConversation` JSDoc "Business rules" with:
- ` * - A succeeded run adds a completion marker; consecutive failed runs merge into one notice with their count and latest bounded reason.`
- ` * - A failed-run notice followed by a later completion is marked superseded.`

- [ ] **Step 6: Run the projection tests**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/assessment-conversation-projection.test.ts`
Expected: PASS, both new tests and all existing ones. If an existing test deep-compares a `NoticeTurn`, add `failureReason: null, failedRuns: <0|1>, superseded: false` to its expected value. Do not change the behaviour under test.

- [ ] **Step 7: Commit checkpoint**

```bash
git add apps/web/src/features/assessment-runtime/types/conversation.types.ts apps/web/src/features/assessment-runtime/utils/conversation-projection.ts apps/web/tests/support/assessment-conversation-fixtures.ts apps/web/tests/assessment-conversation-projection.test.ts
git commit -m "feat(web): timeline marks completed runs and merges superseded failures"
```

---

### Task 6: Web rendering — notice copy and tone

**Files:**
- Modify: `apps/web/src/features/assessment-runtime/config/runtime-notice-presentation.ts`
- Modify: `apps/web/src/features/assessment-runtime/components/molecules/conversation-notice-turn.tsx`
- Test: `apps/web/tests/conversation-notice-turn.test.tsx` (create)

**Interfaces:**
- Consumes: the `NoticeTurn` fields from Task 5 and the i18n keys from Task 4.

- [ ] **Step 1: Write the failing render test**

Create `apps/web/tests/conversation-notice-turn.test.tsx`:

```tsx
import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { act } from "react";
import { RUNTIME_FAILURE_REASONS } from "@lcsp/contracts/assessment";
import { render } from "./support/dom.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { ConversationNoticeTurn } from "../src/features/assessment-runtime/components/molecules/conversation-notice-turn.tsx";
import {
  CONVERSATION_NOTICE_KINDS,
  CONVERSATION_TURN_KINDS,
  type NoticeTurn,
} from "../src/features/assessment-runtime/types/conversation.types.ts";

const notice = (overrides: Partial<NoticeTurn> = {}): NoticeTurn => ({
  kind: CONVERSATION_TURN_KINDS.NOTICE,
  id: "notice:4",
  sequence: 4,
  at: "2026-11-30T18:04:54.000Z",
  notice: CONVERSATION_NOTICE_KINDS.FAILED,
  blockerReason: null,
  failureReason: null,
  failedRuns: 1,
  superseded: false,
  ...overrides,
});

test("vi: merged superseded failures show count, localized reason and history hint without raw codes", () => {
  act(() => setAppLocale("vi"));
  try {
    const view = render(
      <ConversationNoticeTurn
        turn={notice({
          failedRuns: 5,
          failureReason: RUNTIME_FAILURE_REASONS.CHECKPOINT_NOT_AUTHORIZED,
          superseded: true,
        })}
      />,
    );
    const text = view.textContent ?? "";
    assert.match(text, /5 lượt chạy thất bại/);
    assert.match(text, /Không tiếp tục được từ điểm lưu trước đó\./);
    assert.match(text, /Một lượt chạy sau đó đã hoàn tất\./);
    assert.doesNotMatch(text, /CHECKPOINT_NOT_AUTHORIZED/);
    assert.doesNotMatch(text, /làm mới/);
  } finally {
    act(() => setAppLocale("en"));
  }
});

test("en: an unsuperseded single failure keeps the refresh hint and generic copy", () => {
  act(() => setAppLocale("en"));
  const view = render(<ConversationNoticeTurn turn={notice()} />);
  const text = view.textContent ?? "";
  assert.match(text, /Run failed/);
  assert.match(text, /The assessment could not complete the current step\./);
  assert.match(text, /refresh/);
});

test("en: a completed run shows its marker without a pill", () => {
  act(() => setAppLocale("en"));
  const view = render(
    <ConversationNoticeTurn
      turn={notice({ notice: CONVERSATION_NOTICE_KINDS.COMPLETED, failedRuns: 0 })}
    />,
  );
  assert.match(view.textContent ?? "", /Run completed/);
  assert.equal(view.querySelector('[data-slot="conversation-notice-pill"]'), null);
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/conversation-notice-turn.test.tsx`
Expected: FAIL. The component has no `COMPLETED` presentation (it throws or renders the raw key), no count title and no superseded hint.

- [ ] **Step 3: Add the presentation entry**

In `runtime-notice-presentation.ts`, add to `RUNTIME_NOTICE_PRESENTATION`:

```ts
  [CONVERSATION_NOTICE_KINDS.COMPLETED]: { pill: false, tone: "neutral" },
```

- [ ] **Step 4: Render count, reason and superseded state**

In `conversation-notice-turn.tsx`:
- Add `[CONVERSATION_NOTICE_KINDS.COMPLETED]: "notice.completed",` to `NOTICE_BODY_COPY`.
- Replace the component body with:

```tsx
export function ConversationNoticeTurn({ turn }: { turn: NoticeTurn }) {
  const presentation = RUNTIME_NOTICE_PRESENTATION[turn.notice];
  const failed = turn.notice === CONVERSATION_NOTICE_KINDS.FAILED;
  const title =
    failed && turn.failedRuns > 1
      ? copy("notice.titles.FAILED_MANY", { count: turn.failedRuns })
      : copy(`notice.titles.${turn.notice}`);
  const body =
    failed && turn.failureReason
      ? copy(`notice.failureReasons.${turn.failureReason}`)
      : copy(NOTICE_BODY_COPY[turn.notice]);
  const hint =
    failed && turn.superseded
      ? copy("notice.hints.FAILED_SUPERSEDED")
      : copy(`notice.hints.${turn.notice}`);
  // A failure a later run superseded is history, so it loses the danger tone.
  const tone = failed && turn.superseded ? "neutral" : presentation.tone;
  return (
    <div
      data-slot="conversation-notice"
      data-notice={turn.notice}
      data-superseded={turn.superseded ? "true" : undefined}
      role="status"
      className="flex flex-col items-start gap-2"
    >
      <p className="text-xs font-semibold text-foreground">{title}</p>
      <p className="text-sm text-foreground">
        {body}
        {turn.blockerReason
          ? ` ${copy(`notice.blockedReasons.${turn.blockerReason}`)}`
          : ""}
      </p>
      {presentation.pill ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
      {presentation.pill ? (
        <Badge
          variant="outline"
          data-slot="conversation-notice-pill"
          className={cn(
            "h-7 px-3 text-xs tracking-wide uppercase",
            RUNTIME_NOTICE_PILL_CLASSES[tone],
          )}
        >
          {copy(`notice.pills.${turn.notice}`)}
        </Badge>
      ) : null}
    </div>
  );
}
```

Update the component's doc comment so it also mentions the completed marker and merged/superseded failures.

- [ ] **Step 5: Run the render and conversation UI tests**

Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/conversation-notice-turn.test.tsx apps/web/tests/assessment-conversation-ui.test.tsx apps/web/tests/assessment-conversation-projection.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit checkpoint**

```bash
git add apps/web/src/features/assessment-runtime/config/runtime-notice-presentation.ts apps/web/src/features/assessment-runtime/components/molecules/conversation-notice-turn.tsx apps/web/tests/conversation-notice-turn.test.tsx
git commit -m "feat(web): render completed runs and bounded failure reasons on the timeline"
```

---

### Task 7: Verification gates

**Files:** none (verification only)

- [ ] **Step 1: Typecheck the changed projects**

Run: `cd apps/web && pnpm exec tsc -p tsconfig.json --noEmit && cd ../api && pnpm exec tsc -p tsconfig.json --noEmit`
Expected: no output (success).

- [ ] **Step 2: Lint the changed TS files**

Run: `cd apps/web && pnpm exec eslint src/features/assessment-runtime/types/conversation.types.ts src/features/assessment-runtime/utils/conversation-projection.ts src/features/assessment-runtime/components/molecules/conversation-notice-turn.tsx src/features/assessment-runtime/config/runtime-notice-presentation.ts tests/conversation-notice-turn.test.tsx`
Expected: no errors.

- [ ] **Step 3: Repository policy gates**

Run: `pnpm run check:business-logic-docs && pnpm run check:contracts && git diff -U0 | grep -E '^\+' | grep -E 'type [A-Za-z0-9_]+\s*=\s*"[^"]+"\s*\||^\+\s*\|\s*"[^"]+"|\benum\b' || echo "no literal unions"`
Expected: "0 missing/invalid", "Contract literal policy passed.", "no literal unions".

- [ ] **Step 4: Python lint for the touched modules**

Run: `cd deepagents && uv run ruff check assessment_root/failure_reasons.py assessment_root/runner.py middleware/usage_metering.py tools/common/capabilities/platform/docker_sandbox.py tests/test_failure_reasons.py tests/test_assessment_root_failure_reason.py`
Expected: "All checks passed!" (skip this step if `ruff` is not configured in `deepagents/pyproject.toml`).

- [ ] **Step 5: Manual check on the running stack**

After restarting the dev stack (`pnpm run dev`), open `/assessments/3710e33c-7758-4b30-9662-ab2ce182c101` and the live output sheet. Expected:
- the five historical failures merge into "5 lượt chạy thất bại" with the generic body (historical events have no reason), a neutral pill and the hint "Một lượt chạy sau đó đã hoàn tất.";
- after the work group, "Lượt chạy đã hoàn tất" appears.
