"""Shared evaluation-only model-input and resource-governance boundary for P12 comparative arms.

Enforces three experimental-integrity invariants across B1, B2, B4, and B5:
1. Model-input isolation: models/factories receive only sanitized legal provisions,
   rule definitions, and retrieved evidence/prompts — never gold_rubric, expected
   verdicts, task_category, title, or label-bearing fixture metadata.
2. Common governed provider settings and physical resource ceilings (temperature,
   max_input_tokens, max_output_tokens, max_model_calls_per_trial, max_trial_budget_usd).
3. Immutable per-trial governance receipts binding actual model identity, input
   digest, admitted/denied call counts, and token/cost usage.
"""
from __future__ import annotations

import inspect
from typing import Any, Literal

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from pydantic import BaseModel, ConfigDict, Field, PrivateAttr

from evals.benchmark_schema import BenchmarkCase, ExecutionMode, RunConfig
from evals.run_manifest import model_identity, stable_hash
from middleware.usage_metering import (
    _estimate_input_tokens as _metering_estimate_input_tokens,
    _message_estimation_payload,
    _safe_json_bytes,
    _tools_estimation_payload,
)

# Fields that must NEVER cross the model-input boundary into any arm's model or factory.
FORBIDDEN_MODEL_INPUT_KEYS: frozenset[str] = frozenset({
    "gold_rubric",
    "goldRubric",
    "expected_verdict",
    "expectedVerdict",
    "expected_lifecycle_state",
    "expectedLifecycleState",
    "title",
    "task_category",
    "taskCategory",
    "is_negative_control",
    "isNegativeControl",
    "is_fault_injection",
    "isFaultInjection",
    "offline_fixture_output",
    "offlineFixtureOutput",
    "hitl_answers",
    "hitlAnswers",
    "reviewer",
    "reviewed_at",
    "reviewedAt",
})


class EvaluationBudgetExceededError(RuntimeError):
    """Fail-closed exception raised when an evaluation trial exceeds a governed resource ceiling."""

    def __init__(self, code: str, detail: str = "") -> None:
        """Business purpose: Construct a typed resource-ceiling violation error.
        Business rules: Preserves stable error code prefix for TrialOutcome.error_code.
        Execution flow: 1. Format message with code and optional detail.
        Failure cases: Always constructs cleanly.
        Side effects: None.
        """
        self.code = code
        super().__init__(f"{code}:{detail}" if detail else code)


class EvaluationProviderSettings(BaseModel):
    """Canonical governed provider settings and resource ceilings shared across arms."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    model_route: str = Field(min_length=1)
    temperature: float = Field(ge=0.0, le=2.0, default=0.0)
    max_input_tokens: int = Field(ge=1, default=32768)
    max_output_tokens: int = Field(ge=1, default=4096)
    max_model_calls_per_trial: int = Field(ge=1, default=12)
    max_trial_budget_usd: float | None = Field(ge=0.0, default=None)
    estimated_cost_per_call_usd: float | None = Field(ge=0.0, default=None)
    timeout_seconds: float = Field(ge=1.0, default=120.0)


class EvaluationModelInput(BaseModel):
    """Sanitized evaluation-only model input; excludes all rubrics and label-bearing metadata."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    arm: Literal["B1", "B2", "B4", "B5"]
    mode: ExecutionMode
    locale: Literal["en", "vi"]
    trial_index: int = Field(ge=0)
    provider_settings: EvaluationProviderSettings
    rule_definitions: tuple[dict[str, Any], ...]
    legal_provisions: tuple[dict[str, Any], ...]
    prompt: str | None = None
    retrieval_status: str | None = None
    retrieved_evidence_ids: tuple[str, ...] = ()
    is_resume: bool = False
    confirmed_fact_ids: tuple[str, ...] = ()
    input_sha256: str = Field(min_length=64, max_length=64)


class EvaluationGovernanceReceipt(BaseModel):
    """Per-trial governance receipt recording admitted/denied calls, model identity, and usage."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    arm: Literal["B1", "B2", "B4", "B5"]
    mode: ExecutionMode
    model_identity: dict[str, str | None]
    provider_settings: EvaluationProviderSettings
    input_sha256: str = Field(min_length=64, max_length=64)
    admitted_calls: int = Field(ge=0, default=0)
    denied_calls: int = Field(ge=0, default=0)
    denial_reason: str | None = None
    input_tokens: int | None = Field(ge=0, default=None)
    output_tokens: int | None = Field(ge=0, default=None)
    provider_cost: float | None = Field(ge=0.0, default=None)
    cost_currency: str | None = None
    dispatched_provider_options: dict[str, Any] = Field(default_factory=dict)
    receipt_sha256: str = Field(min_length=64, max_length=64)


def provider_settings_from_config(config: RunConfig) -> EvaluationProviderSettings:
    """Business purpose: Derive shared governed provider settings from RunConfig across all arms.
    Business rules:
    - Uses explicit RunConfig limits when provided, otherwise canonical shared defaults.
    - Guarantees B1, B2, B4, and B5 receive identical ceilings for the same RunConfig.
    Execution flow:
    1. Resolve each limit with fallback to EvaluationProviderSettings defaults.
    2. Return frozen EvaluationProviderSettings.
    Failure cases:
    - Invalid numeric bounds fail Pydantic validation.
    Side effects:
    - Pure configuration mapping.
    """
    return EvaluationProviderSettings(
        model_route=config.model_route,
        temperature=0.0 if config.temperature is None else config.temperature,
        max_input_tokens=32768 if config.max_input_tokens is None else config.max_input_tokens,
        max_output_tokens=4096 if config.max_output_tokens is None else config.max_output_tokens,
        max_model_calls_per_trial=12 if config.max_model_calls_per_trial is None else config.max_model_calls_per_trial,
        max_trial_budget_usd=config.max_trial_budget_usd,
        estimated_cost_per_call_usd=config.estimated_cost_per_call_usd,
    )


def build_evaluation_model_input(
    *,
    arm: Literal["B1", "B2", "B4", "B5"],
    case: BenchmarkCase,
    config: RunConfig,
    trial_index: int,
    prompt: str | None = None,
    retrieval_status: str | None = None,
    retrieved_evidence_ids: tuple[str, ...] = (),
    is_resume: bool = False,
    confirmed_fact_ids: tuple[str, ...] = (),
) -> EvaluationModelInput:
    """Business purpose: Construct a sanitized model-input object stripped of all rubrics and label-bearing metadata.
    Business rules:
    - Strips gold_rubric, expected verdicts, title, task_category, control/fault flags,
      offline_fixture_output, hitl_answers, and reviewer provenance.
    - Computes a canonical input_sha256 over the sanitized payload.
    Execution flow:
    1. Extract only rule_definitions and legal_provisions from case.
    2. Compute stable_hash of sanitized fields and construct EvaluationModelInput.
    Failure cases:
    - Any forbidden key in the sanitized payload raises ValueError.
    Side effects:
    - Pure object construction.
    """
    settings = provider_settings_from_config(config)
    rules = tuple(r.model_dump() for r in case.rule_definitions)
    provisions = tuple(p.model_dump() for p in case.legal_provisions)
    body = {
        "arm": arm,
        "mode": config.mode,
        "locale": config.locale,
        "trial_index": trial_index,
        "provider_settings": settings.model_dump(),
        "rule_definitions": list(rules),
        "legal_provisions": list(provisions),
        "prompt": prompt,
        "retrieval_status": retrieval_status,
        "retrieved_evidence_ids": list(retrieved_evidence_ids),
        "is_resume": is_resume,
        "confirmed_fact_ids": list(confirmed_fact_ids),
    }
    if any(k in body for k in FORBIDDEN_MODEL_INPUT_KEYS):
        raise ValueError("EVAL_BOUNDARY_FORBIDDEN_KEY_LEAK")
    return EvaluationModelInput(
        arm=arm,
        mode=config.mode,
        locale=config.locale,
        trial_index=trial_index,
        provider_settings=settings,
        rule_definitions=rules,
        legal_provisions=provisions,
        prompt=prompt,
        retrieval_status=retrieval_status,
        retrieved_evidence_ids=retrieved_evidence_ids,
        is_resume=is_resume,
        confirmed_fact_ids=confirmed_fact_ids,
        input_sha256=stable_hash(body),
    )


class GovernedEvaluationModelWrapper(BaseChatModel):
    """BaseChatModel wrapper enforcing shared evaluation ceilings and collecting governance receipts."""

    model_config = ConfigDict(arbitrary_types_allowed=True)

    model_name: str | None = None
    _model: Any = PrivateAttr()
    _arm: Literal["B1", "B2", "B4", "B5"] = PrivateAttr()
    _mode: ExecutionMode = PrivateAttr()
    _settings: EvaluationProviderSettings = PrivateAttr()
    _input_sha256: str = PrivateAttr()
    _wrapped_adapter_class: str | None = PrivateAttr()
    _dispatched_provider_options: dict[str, Any] = PrivateAttr(default_factory=dict)
    _last_call_cost: float | None = PrivateAttr(default=None)
    admitted_calls: int = 0
    denied_calls: int = 0
    denial_reason: str | None = None
    input_tokens: int | None = None
    output_tokens: int | None = None
    provider_cost: float | None = None
    cost_currency: str | None = None

    def __init__(
        self,
        model: Any,
        *,
        arm: Literal["B1", "B2", "B4", "B5"],
        mode: ExecutionMode,
        settings: EvaluationProviderSettings,
        input_sha256: str,
    ) -> None:
        """Business purpose: Initialize a governed BaseChatModel wrapper around an evaluation model.
        Business rules:
        - Preserves underlying model identity attributes for manifest/receipt recording.
        Execution flow:
        1. Store model, settings, and zeroed usage counters.
        Failure cases:
        - None.
        Side effects:
        - In-memory wrapper state initialization.
        """
        ident = model_identity(model)
        super().__init__(model_name=ident.get("configuredModelId"))
        self._model = model
        self._arm = arm
        self._mode = mode
        self._settings = settings
        self._input_sha256 = input_sha256
        self._wrapped_adapter_class = ident.get("adapterClass")

    @property
    def _llm_type(self) -> str:
        """Business purpose: Expose the wrapped adapter class name as the LangChain LLM type.
        Business rules:
        - Returns the wrapped adapter class name or a default governed identifier.
        Execution flow:
        1. Return _wrapped_adapter_class if set, else 'governed-evaluation-model'.
        Failure cases:
        - Pure property; never raises.
        Side effects:
        - Pure read-only property access.
        """
        return self._wrapped_adapter_class or "governed-evaluation-model"

    def _generate(self, messages: Any, stop: Any = None, run_manager: Any = None, **kwargs: Any) -> ChatResult:
        """Business purpose: Route BaseChatModel._generate through governed invoke ceilings.
        Business rules:
        - Every generation enforces the same call, token, and budget ceilings as invoke().
        Execution flow:
        1. Call self.invoke(messages, stop=stop, **kwargs).
        2. Wrap non-AIMessage outputs in AIMessage and return ChatResult.
        Failure cases:
        - Propagates EvaluationBudgetExceededError when ceilings are exceeded.
        Side effects:
        - Updates admitted/denied call counters and token/cost totals.
        """
        response = self.invoke(messages, stop=stop, **kwargs)
        if not isinstance(response, AIMessage):
            response = AIMessage(content=str(getattr(response, "content", response)))
        return ChatResult(generations=[ChatGeneration(message=response)])

    def _estimate_input_tokens(self, messages: Any, *, tools: Any = None) -> int:
        """Business purpose: Estimate input tokens using the shared usage_metering payload estimator.
        Business rules:
        - Includes message contents, tool calls, and any bound tool schemas in the token estimate.
        Execution flow:
        1. Normalize messages and optional tool schemas via middleware.usage_metering helpers.
        2. Return _estimate_input_tokens over the canonical JSON bytes.
        Failure cases:
        - Falls back to serialized string length if non-standard objects are supplied.
        Side effects:
        - Pure read-only computation.
        """
        msg_list = [messages] if isinstance(messages, str) else list(messages or ())
        payload = {
            "messages": [_message_estimation_payload(m) for m in msg_list],
            "tools": _tools_estimation_payload(tools) if tools else [],
        }
        return max(1, _metering_estimate_input_tokens(_safe_json_bytes(payload)))

    def _provider_dispatch_kwargs(self, target_fn: Any, caller_kwargs: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
        """Business purpose: Validate and prepare governed provider options (temperature, max_output_tokens, timeout).
        Business rules:
        - Rejects caller kwargs that override governed temperature, max_output_tokens, or timeout.
        - Fails closed when governed budget/LIVE is active and target_fn rejects required options.
        - Returns (merged_kwargs, applied_options) without mutating wrapper state prior to admission.
        Execution flow:
        1. Reject conflicting caller overrides.
        2. Inspect target_fn signature and collect supported governed options.
        3. Return (merged_kwargs, applied_options) for post-admission recording.
        Failure cases:
        - Raises EvaluationBudgetExceededError on caller override or unsupported required options.
        Side effects:
        - Pure validation and kwargs preparation; caller records applied_options after _pre_call_check.
        """
        governed = {
            "temperature": self._settings.temperature,
            "max_output_tokens": self._settings.max_output_tokens,
            "timeout": self._settings.timeout_seconds,
        }
        merged = dict(caller_kwargs)
        for key, val in governed.items():
            if key in caller_kwargs and caller_kwargs[key] != val:
                self.denied_calls += 1
                self.denial_reason = "EVAL_PROVIDER_OPTION_OVERRIDE_REJECTED"
                raise EvaluationBudgetExceededError(
                    "EVAL_PROVIDER_OPTION_OVERRIDE_REJECTED",
                    f"{key}={caller_kwargs[key]}!={val}",
                )
        applied: dict[str, Any] = {}
        try:
            sig = inspect.signature(target_fn)
            has_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())
            for key, val in governed.items():
                if has_var_kw or key in sig.parameters:
                    merged[key] = val
                    applied[key] = val
                elif self._settings.max_trial_budget_usd is not None or self._mode == "LIVE":
                    self.denied_calls += 1
                    self.denial_reason = "EVAL_UNSUPPORTED_PROVIDER_OPTION"
                    raise EvaluationBudgetExceededError(
                        "EVAL_UNSUPPORTED_PROVIDER_OPTION",
                        key,
                    )
        except (TypeError, ValueError):
            if self._settings.max_trial_budget_usd is not None or self._mode == "LIVE":
                self.denied_calls += 1
                self.denial_reason = "EVAL_UNSUPPORTED_PROVIDER_OPTION"
                raise EvaluationBudgetExceededError("EVAL_UNSUPPORTED_PROVIDER_OPTION", "uninspectable")
        return merged, applied

    def _pre_call_check(self, messages: Any, *, tools: Any = None) -> int:
        """Business purpose: Enforce pre-dispatch call, input-token, and budget reservation ceilings.
        Business rules:
        - Rejects calls exceeding max_model_calls_per_trial, max_input_tokens, zero budget, or
          accrued + reserved next-call cost > max_trial_budget_usd BEFORE any provider dispatch.
        Execution flow:
        1. Check call count, zero/remaining budget with reservation, and estimated input tokens.
        2. Increment admitted_calls only after all pre-call checks pass.
        Failure cases:
        - Raises EvaluationBudgetExceededError with zero provider dispatch on denial.
        Side effects:
        - Increments denied_calls on failure or admitted_calls on admission.
        """
        if self.admitted_calls >= self._settings.max_model_calls_per_trial:
            self.denied_calls += 1
            self.denial_reason = "EVAL_MAX_MODEL_CALLS_EXCEEDED"
            raise EvaluationBudgetExceededError(
                "EVAL_MAX_MODEL_CALLS_EXCEEDED",
                f"{self.admitted_calls}>={self._settings.max_model_calls_per_trial}",
            )
        if self._settings.max_trial_budget_usd is not None:
            accrued = self.provider_cost or 0.0
            reserved = (
                self._settings.estimated_cost_per_call_usd
                if self._settings.estimated_cost_per_call_usd is not None
                else (self._last_call_cost or 0.0)
            )
            if (
                self._settings.max_trial_budget_usd <= 0.0
                or accrued >= self._settings.max_trial_budget_usd
                or accrued + reserved > self._settings.max_trial_budget_usd
            ):
                self.denied_calls += 1
                self.denial_reason = "EVAL_MAX_TRIAL_BUDGET_EXCEEDED"
                raise EvaluationBudgetExceededError(
                    "EVAL_MAX_TRIAL_BUDGET_EXCEEDED",
                    f"{accrued}+{reserved}>{self._settings.max_trial_budget_usd}",
                )
        est_in = self._estimate_input_tokens(messages, tools=tools)
        if est_in > self._settings.max_input_tokens:
            self.denied_calls += 1
            self.denial_reason = "EVAL_MAX_INPUT_TOKENS_EXCEEDED"
            raise EvaluationBudgetExceededError(
                "EVAL_MAX_INPUT_TOKENS_EXCEEDED",
                f"{est_in}>{self._settings.max_input_tokens}",
            )
        self.admitted_calls += 1
        return est_in

    def _record_and_check_post_usage(self, response: Any) -> None:
        """Business purpose: Record response token/cost usage and enforce post-call ceilings and currency integrity.
        Business rules:
        - Enforces max_input_tokens (actual), max_output_tokens, and max_trial_budget_usd.
        - Rejects missing usage/cost when max_trial_budget_usd is active, and rejects non-USD or mixed currencies.
        Execution flow:
        1. Extract usage_metadata and response_metadata.
        2. Validate token bounds, currency consistency, and trial budget.
        Failure cases:
        - Raises EvaluationBudgetExceededError on ceiling, currency, or missing cost/usage violation.
        Side effects:
        - Mutates wrapper usage counters and denial_reason.
        """
        usage = getattr(response, "usage_metadata", None) or {}
        resp_meta = getattr(response, "response_metadata", None) or {}
        if not (isinstance(usage, dict) and usage):
            if self._settings.max_trial_budget_usd is not None:
                self.denial_reason = "EVAL_USAGE_METADATA_UNAVAILABLE"
                raise EvaluationBudgetExceededError("EVAL_USAGE_METADATA_UNAVAILABLE")
        else:
            in_tok = int(usage.get("input_tokens", 0) or 0)
            out_tok = int(usage.get("output_tokens", 0) or 0)
            self.input_tokens = (self.input_tokens or 0) + in_tok
            self.output_tokens = (self.output_tokens or 0) + out_tok
            if in_tok > self._settings.max_input_tokens:
                self.denial_reason = "EVAL_MAX_INPUT_TOKENS_EXCEEDED"
                raise EvaluationBudgetExceededError(
                    "EVAL_MAX_INPUT_TOKENS_EXCEEDED",
                    f"{in_tok}>{self._settings.max_input_tokens}",
                )
            if out_tok > self._settings.max_output_tokens:
                self.denial_reason = "EVAL_MAX_OUTPUT_TOKENS_EXCEEDED"
                raise EvaluationBudgetExceededError(
                    "EVAL_MAX_OUTPUT_TOKENS_EXCEEDED",
                    f"{out_tok}>{self._settings.max_output_tokens}",
                )
        cost = (usage.get("provider_cost") if isinstance(usage, dict) else None)
        if cost is None and isinstance(resp_meta, dict):
            cost = resp_meta.get("provider_cost")
        if cost is None:
            if self._settings.max_trial_budget_usd is not None:
                self.denial_reason = "EVAL_COST_DATA_UNAVAILABLE"
                raise EvaluationBudgetExceededError("EVAL_COST_DATA_UNAVAILABLE")
            return
        raw_currency = (
            (usage.get("cost_currency") if isinstance(usage, dict) else None)
            or (resp_meta.get("cost_currency") if isinstance(resp_meta, dict) else None)
        )
        currency = str(raw_currency).upper() if raw_currency else None
        if self._settings.max_trial_budget_usd is not None and currency != "USD":
            self.denial_reason = "EVAL_CURRENCY_MISMATCH"
            raise EvaluationBudgetExceededError(
                "EVAL_CURRENCY_MISMATCH",
                f"expected=USD,got={currency}",
            )
        if self.cost_currency is not None and currency is not None and self.cost_currency != currency:
            self.denial_reason = "EVAL_CURRENCY_MISMATCH"
            raise EvaluationBudgetExceededError(
                "EVAL_CURRENCY_MISMATCH",
                f"mixed={self.cost_currency}!={currency}",
            )
        self._last_call_cost = float(cost)
        self.provider_cost = round((self.provider_cost or 0.0) + float(cost), 8)
        self.cost_currency = currency or self.cost_currency or "USD"
        if (
            self._settings.max_trial_budget_usd is not None
            and self.provider_cost > self._settings.max_trial_budget_usd
        ):
            self.denial_reason = "EVAL_MAX_TRIAL_BUDGET_EXCEEDED"
            raise EvaluationBudgetExceededError(
                "EVAL_MAX_TRIAL_BUDGET_EXCEEDED",
                f"{self.provider_cost}>{self._settings.max_trial_budget_usd}",
            )

    def invoke(self, messages: Any, *args: Any, **kwargs: Any) -> Any:
        """Business purpose: Enforce pre-call and post-call evaluation ceilings around model.invoke.
        Business rules:
        - Rejects calls exceeding max_model_calls_per_trial or max_input_tokens before dispatch.
        - Forwards governed provider options and validates post-call usage/currency/budget.
        Execution flow:
        1. Run _pre_call_check. 2. Invoke wrapped model with governed options. 3. Record/check usage.
        Failure cases:
        - Raises EvaluationBudgetExceededError on any ceiling or currency violation.
        Side effects:
        - Updates admitted/denied counters and token/cost totals.
        """
        dispatch_kwargs, applied_opts = self._provider_dispatch_kwargs(self._model.invoke, kwargs)
        self._pre_call_check(messages)
        self._dispatched_provider_options = applied_opts
        response = self._model.invoke(messages, *args, **dispatch_kwargs)
        self._record_and_check_post_usage(response)
        return response

    async def ainvoke(self, messages: Any, *args: Any, **kwargs: Any) -> Any:
        """Business purpose: Enforce identical evaluation ceilings around async model.ainvoke.
        Business rules:
        - Prevents async callers from bypassing pre-call and post-call governance.
        Execution flow:
        1. Run _pre_call_check. 2. Await wrapped model.ainvoke. 3. Record/check usage.
        Failure cases:
        - Raises EvaluationBudgetExceededError on any ceiling or currency violation.
        Side effects:
        - Updates admitted/denied counters and token/cost totals.
        """
        dispatch_kwargs, applied_opts = self._provider_dispatch_kwargs(self._model.ainvoke, kwargs)
        self._pre_call_check(messages)
        self._dispatched_provider_options = applied_opts
        response = await self._model.ainvoke(messages, *args, **dispatch_kwargs)
        self._record_and_check_post_usage(response)
        return response

    def batch(self, inputs: Any, *args: Any, **kwargs: Any) -> list[Any]:
        """Business purpose: Enforce per-item evaluation ceilings for batch calls.
        Business rules:
        - Executes each batch item through governed invoke so limits cannot be bypassed via batching.
        Execution flow:
        1. Iterate inputs and invoke self.invoke for each item.
        Failure cases:
        - Propagates EvaluationBudgetExceededError on the first item exceeding limits.
        Side effects:
        - Updates admitted/denied counters and token/cost totals.
        """
        return [self.invoke(item, *args, **kwargs) for item in inputs]

    async def abatch(self, inputs: Any, *args: Any, **kwargs: Any) -> list[Any]:
        """Business purpose: Enforce per-item evaluation ceilings for async abatch calls.
        Business rules:
        - Executes each batch item sequentially through governed ainvoke.
        Execution flow:
        1. Iterate inputs and await self.ainvoke for each item.
        Failure cases:
        - Propagates EvaluationBudgetExceededError on the first item exceeding limits.
        Side effects:
        - Updates admitted/denied counters and token/cost totals.
        """
        return [await self.ainvoke(item, *args, **kwargs) for item in inputs]

    def bind_tools(self, tools: Any, **kwargs: Any) -> Any:
        """Business purpose: Bind tool schemas to the wrapped model while preserving governed ceilings.
        Business rules:
        - Returns _BoundGovernedProxy carrying tools so tool schemas count toward max_input_tokens.
        Execution flow:
        1. Call self._model.bind_tools(tools, **kwargs) and wrap in _BoundGovernedProxy.
        Failure cases:
        - Propagates AttributeError if the underlying model does not support bind_tools.
        Side effects:
        - Pure proxy construction.
        """
        bound = self._model.bind_tools(tools, **kwargs)
        return _BoundGovernedProxy(self, bound, tools=tools)

    def build_receipt(self) -> EvaluationGovernanceReceipt:
        """Business purpose: Produce an immutable governance receipt for this trial's model usage.
        Business rules:
        - Binds actual wrapped model identity, provider settings, dispatched options, input_sha256, and usage.
        Execution flow:
        1. Assemble receipt fields and compute canonical receipt_sha256.
        Failure cases:
        - Raises ValidationError if receipt fields violate schema bounds.
        Side effects:
        - Pure receipt construction with no external I/O.
        """
        ident = {
            "configuredModelId": self.model_name,
            "adapterClass": self._wrapped_adapter_class or type(self._model).__name__,
        }
        dispatched_opts = dict(self._dispatched_provider_options) if self.admitted_calls > 0 else {}
        body = {
            "arm": self._arm,
            "mode": self._mode,
            "model_identity": ident,
            "provider_settings": self._settings.model_dump(),
            "input_sha256": self._input_sha256,
            "admitted_calls": self.admitted_calls,
            "denied_calls": self.denied_calls,
            "denial_reason": self.denial_reason,
            "input_tokens": self.input_tokens,
            "output_tokens": self.output_tokens,
            "provider_cost": self.provider_cost,
            "cost_currency": self.cost_currency,
            "dispatched_provider_options": dispatched_opts,
        }
        return EvaluationGovernanceReceipt(
            **body,
            receipt_sha256=stable_hash(body),
        )


class _BoundGovernedProxy:
    """Thin proxy returned by GovernedEvaluationModelWrapper.bind_tools so sync/async calls stay governed."""

    def __init__(self, parent: GovernedEvaluationModelWrapper, bound_model: Any, *, tools: Any = None) -> None:
        self._parent = parent
        self._bound = bound_model
        self._tools = tools

    def invoke(self, messages: Any, *args: Any, **kwargs: Any) -> Any:
        """Business purpose: Enforce parent's call/token/budget ceilings around bound_model.invoke.
        Business rules:
        - Includes bound tool schemas in pre-call input token estimation.
        Execution flow:
        1. Run _pre_call_check with bound tools.
        2. Invoke wrapped bound model with governed options and record post-call usage.
        Failure cases:
        - Raises EvaluationBudgetExceededError on any ceiling or currency violation.
        Side effects:
        - Updates parent wrapper call/token/cost counters.
        """
        dispatch_kwargs, applied_opts = self._parent._provider_dispatch_kwargs(self._bound.invoke, kwargs)
        self._parent._pre_call_check(messages, tools=self._tools)
        self._parent._dispatched_provider_options = applied_opts
        response = self._bound.invoke(messages, *args, **dispatch_kwargs)
        self._parent._record_and_check_post_usage(response)
        return response

    async def ainvoke(self, messages: Any, *args: Any, **kwargs: Any) -> Any:
        """Business purpose: Enforce parent's call/token/budget ceilings around async bound_model.ainvoke.
        Business rules:
        - Includes bound tool schemas in pre-call input token estimation.
        Execution flow:
        1. Run _pre_call_check with bound tools.
        2. Await wrapped bound model with governed options and record post-call usage.
        Failure cases:
        - Raises EvaluationBudgetExceededError on any ceiling or currency violation.
        Side effects:
        - Updates parent wrapper call/token/cost counters.
        """
        dispatch_kwargs, applied_opts = self._parent._provider_dispatch_kwargs(self._bound.ainvoke, kwargs)
        self._parent._pre_call_check(messages, tools=self._tools)
        self._parent._dispatched_provider_options = applied_opts
        response = await self._bound.ainvoke(messages, *args, **dispatch_kwargs)
        self._parent._record_and_check_post_usage(response)
        return response

    def batch(self, inputs: Any, *args: Any, **kwargs: Any) -> list[Any]:
        """Business purpose: Enforce governed invoke per item for bound batch calls.
        Business rules:
        - Routes each batch item through governed invoke.
        Execution flow:
        1. Call self.invoke for each item.
        Failure cases:
        - Propagates EvaluationBudgetExceededError on denial.
        Side effects:
        - Updates parent wrapper counters.
        """
        return [self.invoke(item, *args, **kwargs) for item in inputs]

    async def abatch(self, inputs: Any, *args: Any, **kwargs: Any) -> list[Any]:
        """Business purpose: Enforce governed ainvoke per item for bound async abatch calls.
        Business rules:
        - Routes each batch item through governed ainvoke.
        Execution flow:
        1. Await self.ainvoke for each item.
        Failure cases:
        - Propagates EvaluationBudgetExceededError on denial.
        Side effects:
        - Updates parent wrapper counters.
        """
        return [await self.ainvoke(item, *args, **kwargs) for item in inputs]

    def __getattr__(self, name: str) -> Any:
        """Business purpose: Forward non-invocation metadata lookups to the underlying tool-bound model.
        Business rules:
        - Blocks unwrapped streaming/async bypasses by rejecting unmediated stream/astream access.
        Execution flow:
        1. Reject unmediated stream/astream or delegate attribute lookup to _bound.
        Failure cases:
        - Raises NotImplementedError on unmediated stream/astream; AttributeError if absent.
        Side effects:
        - Pure read-only attribute delegation.
        """
        if name in {"stream", "astream"}:
            raise NotImplementedError("GOVERNED_EVAL_STREAM_NOT_SUPPORTED")
        return getattr(self._bound, name)
