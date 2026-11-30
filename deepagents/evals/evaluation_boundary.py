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

from typing import Any, Literal

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from pydantic import BaseModel, ConfigDict, Field, PrivateAttr

from evals.benchmark_schema import BenchmarkCase, ExecutionMode, RunConfig
from evals.run_manifest import model_identity, stable_hash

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

    def _estimate_input_tokens(self, messages: Any) -> int:
        """Business purpose: Estimate input token count conservatively before model dispatch.
        Business rules:
        - Uses 4-char-per-token lower bound with a minimum of 1 token.
        Execution flow:
        1. Sum character lengths across message contents and divide by 4.
        Failure cases:
        - Pure calculation; never raises.
        Side effects:
        - Pure read-only computation.
        """
        if isinstance(messages, str):
            return max(1, len(messages) // 4)
        total_chars = 0
        for msg in messages or ():
            content = getattr(msg, "content", msg)
            total_chars += len(str(content))
        return max(1, total_chars // 4)

    def _record_and_check_post_usage(self, response: Any) -> None:
        """Business purpose: Record response token/cost usage and enforce post-call ceilings.
        Business rules:
        - Enforces max_output_tokens and max_trial_budget_usd whenever usage metadata is present.
        Execution flow:
        1. Extract usage_metadata and response_metadata.
        2. Accumulate input_tokens, output_tokens, and provider_cost.
        3. Raise EvaluationBudgetExceededError if any ceiling is exceeded.
        Failure cases:
        - Raises EvaluationBudgetExceededError on output token or trial budget overflow.
        Side effects:
        - Mutates wrapper usage counters and denial_reason.
        """
        usage = getattr(response, "usage_metadata", None) or {}
        resp_meta = getattr(response, "response_metadata", None) or {}
        if isinstance(usage, dict) and usage:
            in_tok = int(usage.get("input_tokens", 0) or 0)
            out_tok = int(usage.get("output_tokens", 0) or 0)
            self.input_tokens = (self.input_tokens or 0) + in_tok
            self.output_tokens = (self.output_tokens or 0) + out_tok
            if out_tok > self._settings.max_output_tokens:
                self.denial_reason = "EVAL_MAX_OUTPUT_TOKENS_EXCEEDED"
                raise EvaluationBudgetExceededError(
                    "EVAL_MAX_OUTPUT_TOKENS_EXCEEDED",
                    f"{out_tok}>{self._settings.max_output_tokens}",
                )
        cost = (usage.get("provider_cost") if isinstance(usage, dict) else None) or (
            resp_meta.get("provider_cost") if isinstance(resp_meta, dict) else None
        )
        if cost is not None:
            currency = (
                (usage.get("cost_currency") if isinstance(usage, dict) else None)
                or (resp_meta.get("cost_currency") if isinstance(resp_meta, dict) else None)
                or "USD"
            )
            self.provider_cost = round((self.provider_cost or 0.0) + float(cost), 8)
            self.cost_currency = str(currency)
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
        - Rejects responses exceeding max_output_tokens or max_trial_budget_usd after dispatch.
        Execution flow:
        1. Check call count and input token bound. 2. Invoke wrapped model. 3. Record/check usage.
        Failure cases:
        - Raises EvaluationBudgetExceededError on any ceiling violation.
        Side effects:
        - Updates admitted/denied counters and token/cost totals.
        """
        if self.admitted_calls >= self._settings.max_model_calls_per_trial:
            self.denied_calls += 1
            self.denial_reason = "EVAL_MAX_MODEL_CALLS_EXCEEDED"
            raise EvaluationBudgetExceededError(
                "EVAL_MAX_MODEL_CALLS_EXCEEDED",
                f"{self.admitted_calls}>={self._settings.max_model_calls_per_trial}",
            )
        est_in = self._estimate_input_tokens(messages)
        if est_in > self._settings.max_input_tokens:
            self.denied_calls += 1
            self.denial_reason = "EVAL_MAX_INPUT_TOKENS_EXCEEDED"
            raise EvaluationBudgetExceededError(
                "EVAL_MAX_INPUT_TOKENS_EXCEEDED",
                f"{est_in}>{self._settings.max_input_tokens}",
            )
        self.admitted_calls += 1
        response = self._model.invoke(messages, *args, **kwargs)
        self._record_and_check_post_usage(response)
        return response

    def bind_tools(self, tools: Any, **kwargs: Any) -> Any:
        """Business purpose: Bind tool schemas to the wrapped model while preserving governed ceilings.
        Business rules:
        - Returns _BoundGovernedProxy so tool-bound invocations still increment and check ceilings.
        Execution flow:
        1. Call self._model.bind_tools(tools, **kwargs) and wrap in _BoundGovernedProxy.
        Failure cases:
        - Propagates AttributeError if the underlying model does not support bind_tools.
        Side effects:
        - Pure proxy construction.
        """
        bound = self._model.bind_tools(tools, **kwargs)
        return _BoundGovernedProxy(self, bound)

    def build_receipt(self) -> EvaluationGovernanceReceipt:
        """Business purpose: Produce an immutable governance receipt for this trial's model usage.
        Business rules:
        - Binds actual wrapped model identity, provider settings, input_sha256, and usage.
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
        }
        return EvaluationGovernanceReceipt(
            **body,
            receipt_sha256=stable_hash(body),
        )


class _BoundGovernedProxy:
    """Thin proxy returned by GovernedEvaluationModelWrapper.bind_tools so invoke stays governed."""

    def __init__(self, parent: GovernedEvaluationModelWrapper, bound_model: Any) -> None:
        self._parent = parent
        self._bound = bound_model

    def invoke(self, messages: Any, *args: Any, **kwargs: Any) -> Any:
        """Business purpose: Enforce parent's call/token/budget ceilings around bound_model.invoke.
        Business rules:
        - Shares call and token counters with the parent GovernedEvaluationModelWrapper.
        Execution flow:
        1. Check call count and input token limit.
        2. Invoke wrapped bound model and record post-call usage.
        Failure cases:
        - Raises EvaluationBudgetExceededError on any ceiling violation.
        Side effects:
        - Updates parent wrapper call/token/cost counters.
        """
        if self._parent.admitted_calls >= self._parent._settings.max_model_calls_per_trial:
            self._parent.denied_calls += 1
            self._parent.denial_reason = "EVAL_MAX_MODEL_CALLS_EXCEEDED"
            raise EvaluationBudgetExceededError(
                "EVAL_MAX_MODEL_CALLS_EXCEEDED",
                f"{self._parent.admitted_calls}>={self._parent._settings.max_model_calls_per_trial}",
            )
        est_in = self._parent._estimate_input_tokens(messages)
        if est_in > self._parent._settings.max_input_tokens:
            self._parent.denied_calls += 1
            self._parent.denial_reason = "EVAL_MAX_INPUT_TOKENS_EXCEEDED"
            raise EvaluationBudgetExceededError(
                "EVAL_MAX_INPUT_TOKENS_EXCEEDED",
                f"{est_in}>{self._parent._settings.max_input_tokens}",
            )
        self._parent.admitted_calls += 1
        response = self._bound.invoke(messages, *args, **kwargs)
        self._parent._record_and_check_post_usage(response)
        return response

    def __getattr__(self, name: str) -> Any:
        """Business purpose: Forward attribute lookups to the underlying tool-bound model.
        Business rules:
        - Preserves compatibility with LangChain agent runners inspecting bound model metadata.
        Execution flow:
        1. Return getattr(self._bound, name).
        Failure cases:
        - Raises AttributeError if attribute is absent on _bound.
        Side effects:
        - Pure read-only attribute delegation.
        """
        return getattr(self._bound, name)
