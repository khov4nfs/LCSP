"""Response localization and lightweight output normalization for LCSP Deep Agents.

Enforces user/system selected language authority (e.g. en, vi) on final user-visible
agent responses via dynamic prompt guidance and a configurable lightweight post-processing
transform model.
"""

from __future__ import annotations

from runtime_instruction_bundle import runtime_instruction

import asyncio
from collections import Counter
import copy
import json
import os
import re
import time
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeoutError
from dataclasses import dataclass, field
from typing import Any, Callable, Mapping, Sequence
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage
from pydantic import BaseModel

from orchestration.context import (
    DEFAULT_RESPONSE_LANGUAGE,
    SUPPORTED_RESPONSE_LANGUAGES,
    resolve_response_language,
)
from tools.common.capabilities.platform.logging import get_logger

logger = get_logger(__name__)


@dataclass(frozen=True)
class LocaleDefinition:
    """Metadata and prompt directive for one supported response locale."""

    code: str
    name: str
    english_name: str
    instruction: str


# Canonical registry of supported locales for deep agent response localization.
# Adding a new locale here immediately enables dynamic prompting and transform routing.
SUPPORTED_LOCALES: dict[str, LocaleDefinition] = {
    "en": LocaleDefinition(
        code="en",
        name="English",
        english_name="English",
        instruction="Produce your final user-visible response in English.",
    ),
    "vi": LocaleDefinition(
        code="vi",
        name="Tiếng Việt",
        english_name="Vietnamese",
        instruction="Produce your final user-visible response in Vietnamese (Tiếng Việt).",
    ),
}


@dataclass(frozen=True)
class ResponseLocalizationConfig:
    """Configuration for the post-processing lightweight transform model."""

    enabled: bool = True
    role: str = "response-transform"
    timeout_seconds: float = 10.0
    max_output_tokens: int = 4096
    supported_locales: tuple[str, ...] = SUPPORTED_RESPONSE_LANGUAGES


def load_localization_config() -> ResponseLocalizationConfig:
    """Load localization configuration from environment / defaults."""
    raw_enabled = os.environ.get("LCSP_RESPONSE_LOCALIZATION_ENABLED", "1").strip().lower()
    enabled = raw_enabled not in {"0", "false", "no", "off"}
    raw_timeout = os.environ.get("LCSP_LOCALIZATION_TIMEOUT_SECONDS", "10.0").strip()
    try:
        timeout = float(raw_timeout)
    except ValueError:
        timeout = 10.0
    raw_max_tokens = os.environ.get("LCSP_LOCALIZATION_MAX_OUTPUT_TOKENS", "4096").strip()
    try:
        max_tokens = int(raw_max_tokens)
    except ValueError:
        max_tokens = 4096
    role = os.environ.get("LCSP_LOCALIZATION_ROLE", "response-transform").strip() or "response-transform"
    return ResponseLocalizationConfig(
        enabled=enabled,
        role=role,
        timeout_seconds=timeout,
        max_output_tokens=max_tokens,
    )


def get_language_prompt_instruction(locale: str) -> str:
    """Business purpose: Resolve the approved presentation policy for the primary model.

    Business rules:
    - Customer locale must not select system instruction language.
    Execution flow:
    1. Return the runtime response-language entry from the verified English bundle.
    Failure cases:
    - Unavailable or unapproved instruction assets reject construction.
    Side effects:
    - Read approved instruction assets only.
    """
    if str(locale).strip().lower() not in SUPPORTED_RESPONSE_LANGUAGES:
        raise ValueError("unsupported response language")
    return runtime_instruction("runtime.response-language")


TRANSFORM_SYSTEM_PROMPT_TEMPLATE = """You are a specialized output localization and normalization engine for the LCSP compliance platform.
Your ONLY task is to normalize/translate the user-visible final response into the target language: {target_language} ({target_locale}).

PRESERVATION INVARIANTS (MUST PRESERVE EXACTLY WITHOUT MODIFICATION):
1. Facts, conclusions, caveats, reasoning outcomes, and recommendations.
2. Numbers, arithmetic calculations, percentages, and metrics.
3. URLs, web links, domain names, and anchors.
4. Citations and source references (e.g. [1], [file.py#L10-L20], article numbers).
5. Jira/GitHub identifiers, issue/PR numbers (e.g. LCSP-123, #456).
6. File paths, directory paths, package paths, and filenames (e.g. /workspace/repo/src/index.ts).
7. Code blocks and inline code (`...`) verbatim, including code logic, syntax, and variable names.
8. JSON keys, API field names, HTTP status codes, and SCREAMING_SNAKE_CASE enum/constant values.
9. Command names, CLI syntax, and error codes.
10. Markdown structure, formatting, tables, lists, and headings.

TRANSLATION RULES:
- Translate ONLY the natural-language explanations and user-facing descriptive text into {target_language}.
- Do NOT add any preamble, greeting, commentary, or conversational filler (e.g. do NOT say "Here is the translated response:").
- Output ONLY the final normalized response.
- If the text is already completely in {target_language}, return it unchanged.
- Never alter facts, remove warnings, or invent new information.
"""

STRUCTURED_SYSTEM_PROMPT_TEMPLATE = """You are a specialized output localization engine for the LCSP compliance platform.
Your task is to translate ONLY the string field values inside the provided JSON object into {target_language} ({target_locale}).

PRESERVATION INVARIANTS:
- Preserve all JSON keys, structure, and non-string types exactly.
- Preserve all code snippets, URLs, file paths, IDs (e.g. LCSP-123), citations ([1]), numbers, and SCREAMING_SNAKE_CASE enum constants verbatim.
- Return ONLY valid JSON matching the exact key structure of the input, with no surrounding commentary or markdown code fences unless requested.
"""


def extract_technical_invariants(text: str) -> dict[str, list[str]]:
    """Extract deterministic technical invariants as lists (multisets) that must be preserved verbatim."""
    if not text or not isinstance(text, str):
        return {}

    raw_urls = re.findall(r"https?://[^\s\"'>]+", text)
    cleaned_urls = [u.rstrip(".,;:)>]") for u in raw_urls if u.strip()]

    raw_paths = re.findall(
        r"(?:/(?:workspace|[\w.-]+/\w+)|(?:\b(?:src|apps|packages|deepagents|\.lcsp)/))[\w./-]+[a-zA-Z0-9_-](?::\d+|#L\d+(?:-L\d+)?)?",
        text,
    )
    cleaned_paths = [p.rstrip(".,;:)>]") for p in raw_paths if p.strip()]

    invariants: dict[str, list[str]] = {
        "code_blocks": re.findall(r"```[\w-]*\n?[\s\S]*?```", text),
        "inline_code": re.findall(r"`[^`\n]+`", text),
        "urls": cleaned_urls,
        "citations": re.findall(r"\[(?:\d+|[^\]\n]+#L\d+(?:-L\d+)?)\]", text),
        "jira_issues": re.findall(r"\b[A-Z]{2,}-\d+\b", text),
        "github_issues": re.findall(r"(?<!\w)#\d+\b", text),
        "screaming_enums": re.findall(r"\b[A-Z][A-Z0-9_]*_[A-Z0-9_]+\b", text),
        "file_paths": cleaned_paths,
        "numbers": re.findall(r"\b\d+(?:\.\d+)?%?\b", text),
    }
    return invariants


def validate_invariant_preservation(original_text: str, transformed_text: str) -> tuple[bool, str | None]:
    """Deterministically verify that transformed_text preserves all technical invariants from original_text
    in an exact bidirectional multiset (no missing and no injected/extra values).

    Returns:
        (is_valid, failure_reason)
    """
    if not original_text or not transformed_text:
        return True, None

    orig_invariants = extract_technical_invariants(original_text)
    trans_invariants = extract_technical_invariants(transformed_text)

    categories = (
        "code_blocks",
        "inline_code",
        "urls",
        "citations",
        "jira_issues",
        "github_issues",
        "screaming_enums",
        "file_paths",
        "numbers",
    )

    for category in categories:
        orig_counts = Counter(orig_invariants.get(category, []))
        trans_counts = Counter(trans_invariants.get(category, []))

        # Check for missing invariants (original had more than transformed)
        for item, orig_count in orig_counts.items():
            trans_count = trans_counts.get(item, 0)
            if trans_count < orig_count:
                return False, f"MISSING_{category.upper()}: {item}"

        # Check for injected/extra invariants (transformed has more than original)
        for item, trans_count in trans_counts.items():
            orig_count = orig_counts.get(item, 0)
            if trans_count > orig_count:
                return False, f"EXTRA_INJECTED_{category.upper()}: {item}"

    return True, None


def _get_transform_model(config: ResponseLocalizationConfig) -> Any:
    """Business purpose: Resolve and wrap the lightweight chat model configured for response transformation in LCSP governance.

    Business rules:
    - Return a governed transform runnable backed by MODEL_GOVERNANCE_MIDDLEWARE for production models.
    - Test mock instances (MockChatModel, MagicMock) bypass governance wrapping for unit test compatibility.

    Execution flow:
    1. Resolve raw model for the configured role via model_policy.
    2. Return None if model resolution fails.
    3. Return raw model as-is if it is a mock instance.
    4. Wrap model in _GovernedTransformModelRunnable and return.

    Failure cases:
    - Logs warning and returns None if model resolution encounters an exception.

    Side effects:
    - Instantiates a compiled LangGraph agent graph on success; logs warning on failure.
    """
    try:
        from model_policy import resolve_agent_model
        raw_model = resolve_agent_model(config.role)
        if raw_model is None:
            return None
        if raw_model.__class__.__name__ in ("MagicMock", "Mock", "AsyncMock", "NonCallableMagicMock", "MockChatModel"):
            return raw_model
        from middleware.model_governance import _GovernedTransformModelRunnable
        return _GovernedTransformModelRunnable(
            raw_model,
            role=config.role,
            operation_type="RESPONSE_TRANSFORM",
        )
    except Exception as error:
        logger.warning(
            "RESPONSE_LOCALIZATION_MODEL_RESOLUTION_FAILED",
            role=config.role,
            error=str(error),
        )
        return None


def _bind_model_limits(model: Any, config: ResponseLocalizationConfig) -> Any:
    """Bind token limits to the transform model if supported."""
    if model is None:
        return None
    if model.__class__.__name__ in ("MagicMock", "Mock", "AsyncMock", "NonCallableMagicMock"):
        return model
    if hasattr(model, "bind") and callable(model.bind):
        try:
            return model.bind(max_tokens=config.max_output_tokens)
        except Exception:
            try:
                return model.bind(max_output_tokens=config.max_output_tokens)
            except Exception:
                return model
    return model



_TRANSFORM_EXECUTOR = ThreadPoolExecutor(max_workers=8, thread_name_prefix="lcsp-response-transform")


def _dispatch_governed_transform(runnable: Any, messages: Sequence[BaseMessage]) -> Any:
    """Business purpose: Dispatch transform messages through governed runnable.

    Business rules:
    - Governed runnable enforces admission and token metering.
    Execution flow:
    1. Check for invoke callable on runnable.
    2. Dispatch messages and return result.
    Failure cases:
    - Raises TypeError if runnable lacks invoke capability.
    Side effects:
    - Meters invocation through LCSP middleware.
    """
    # Why: Eliminates unmediated raw provider invocations in localization.
    # How: Dispatches through runnable boundary rather than direct model methods.
    # Invariants: Model calls must be governed by usage metering and server admission.
    fn = getattr(runnable, "invoke", None)
    if callable(fn):
        return fn(messages)
    raise TypeError("Transform runnable must be callable via invoke")


async def _adispatch_governed_transform(runnable: Any, messages: Sequence[BaseMessage]) -> Any:
    """Business purpose: Asynchronously dispatch transform messages through governed runnable.

    Business rules:
    - Governed runnable enforces admission and token metering.
    Execution flow:
    1. Check for ainvoke callable on runnable.
    2. Await messages dispatch or offload to thread executor.
    Failure cases:
    - Raises TypeError if runnable lacks callable dispatch.
    Side effects:
    - Meters invocation through LCSP middleware.
    """
    fn = getattr(runnable, "ainvoke", None)
    if callable(fn):
        return await fn(messages)
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(None, _dispatch_governed_transform, runnable, messages)


def _invoke_with_timeout(
    runnable: Any,
    messages: Sequence[BaseMessage],
    timeout_seconds: float,
) -> Any:
    """Business purpose: Execute governed transform runnable synchronously with deadline enforcement.

    Business rules:
    - Invocations must respect configured timeout deadline.
    - Transform execution runs in isolated thread pool.

    Execution flow:
    1. Submit _dispatch_governed_transform to ThreadPoolExecutor.
    2. Wait for result within timeout_seconds.
    3. Return model output.

    Failure cases:
    - Raises TimeoutError if deadline is exceeded and cancels future.

    Side effects:
    - Pure computational thread offload; no persistent storage writes.
    """
    from contextvars import copy_context
    ctx = copy_context()
    future = _TRANSFORM_EXECUTOR.submit(ctx.run, _dispatch_governed_transform, runnable, messages)
    try:
        return future.result(timeout=timeout_seconds)
    except FutureTimeoutError as exc:
        future.cancel()
        raise TimeoutError(f"Transform model exceeded {timeout_seconds:.1f}s deadline") from exc


async def _ainvoke_with_timeout(
    runnable: Any,
    messages: Sequence[BaseMessage],
    timeout_seconds: float,
) -> Any:
    """Business purpose: Execute governed transform runnable asynchronously with deadline enforcement.

    Business rules:
    - Invocations must respect configured timeout deadline.
    - Async execution avoids event loop blocking.

    Execution flow:
    1. Await _adispatch_governed_transform wrapped in asyncio.wait_for.
    2. Return model output.

    Failure cases:
    - Raises asyncio.TimeoutError if deadline is exceeded.

    Side effects:
    - Pure async invocation; no persistent storage writes.
    """
    return await asyncio.wait_for(
        _adispatch_governed_transform(runnable, messages),
        timeout=timeout_seconds,
    )


def _extract_response_content(response: Any) -> tuple[str, dict[str, Any] | None]:
    """Business purpose: Extract the visible translation and separately reported token usage.

    Business rules:
    - Reasoning and tool blocks cannot supply user-visible output or JSON values.
    Execution flow:
    1. Read native message text or normalize the legacy response content.
    2. Return trimmed text and the provider's usage metadata when present.
    Failure cases:
    - Missing usage stays unknown. Empty text remains subject to caller validation.
    Side effects:
    - Read-only projection leaves the conversation unchanged.
    """
    # Keep signed thinking available for model history without including it in translations.
    content = response.text if isinstance(response, BaseMessage) else getattr(response, "content", response)
    if isinstance(content, list):
        content = "".join(
            b if isinstance(b, str) else b.get("text", "")
            for b in content if isinstance(b, str) or isinstance(b, dict) and b.get("type", "text") == "text"
        )
    text = str(content).strip()

    token_usage = None
    if hasattr(response, "response_metadata") and isinstance(response.response_metadata, dict):
        token_usage = response.response_metadata.get("token_usage") or response.response_metadata.get("usage")
    return text, token_usage


def transform_response_text(
    text: str,
    target_locale: str,
    *,
    model: Any | None = None,
    config: ResponseLocalizationConfig | None = None,
) -> tuple[str, dict[str, Any]]:
    """Business purpose: Localize final customer prose while preserving technical invariants.

    Business rules:
    - Tool calls and canonical identifiers are protected; transformation uses approved instructions and bounded model configuration.
    Execution flow:
    1. Resolve the selected presentation language, invoke the transform model and validate invariant preservation.
    Failure cases:
    - Unavailable, timed-out or invalid transforms retain original response data with explicit fallback telemetry; instruction approval errors remain failures.
    Side effects:
    - May perform a metered transform call and emit localization telemetry.
    """
    if config is None:
        config = load_localization_config()

    normalized_locale = str(target_locale).strip().lower() if target_locale else DEFAULT_RESPONSE_LANGUAGE
    telemetry: dict[str, Any] = {
        "locale": normalized_locale,
        "status": "SKIPPED",
        "model": None,
        "latency_ms": 0.0,
        "token_usage": None,
        "fallback_used": False,
        "reason": None,
    }

    if not config.enabled:
        telemetry["reason"] = "LOCALIZATION_DISABLED"
        return text, telemetry

    if not text or not text.strip():
        telemetry["reason"] = "EMPTY_TEXT"
        return text, telemetry

    if normalized_locale not in config.supported_locales and normalized_locale not in SUPPORTED_LOCALES:
        telemetry["reason"] = f"UNSUPPORTED_LOCALE_{normalized_locale}"
        return text, telemetry

    definition = SUPPORTED_LOCALES.get(normalized_locale, SUPPORTED_LOCALES["en"])
    active_model = model or _get_transform_model(config)
    from middleware.usage_metering import active_agent_run_state
    if active_model is not None and active_agent_run_state() is not None and not getattr(active_model, "_is_governed_runnable", False):
        from middleware.model_governance import _GovernedTransformModelRunnable
        active_model = _GovernedTransformModelRunnable(
            active_model,
            role=config.role,
            operation_type="RESPONSE_TRANSFORM",
        )
    if active_model is None:
        telemetry["status"] = "FALLBACK"
        telemetry["fallback_used"] = True
        telemetry["reason"] = "MODEL_UNAVAILABLE"
        logger.warning(
            "RESPONSE_LOCALIZATION_FALLBACK",
            locale=normalized_locale,
            reason="MODEL_UNAVAILABLE",
        )
        return text, telemetry

    model_name = getattr(active_model, "model_name", None) or getattr(active_model, "model", "lightweight-transform")
    telemetry["model"] = str(model_name)

    bound_model = _bind_model_limits(active_model, config)
    system_prompt = runtime_instruction("runtime.response-transform")
    messages = [
        SystemMessage(content=system_prompt),
        HumanMessage(content=json.dumps({"responseLanguage": definition.code}, sort_keys=True)),
        HumanMessage(content=text),
    ]

    start_time = time.monotonic()
    try:
        response = _invoke_with_timeout(bound_model, messages, timeout_seconds=config.timeout_seconds)
        duration_ms = (time.monotonic() - start_time) * 1000.0
        telemetry["latency_ms"] = round(duration_ms, 2)

        transformed, token_usage = _extract_response_content(response)
        if token_usage:
            telemetry["token_usage"] = token_usage

        if not transformed:
            telemetry["status"] = "FALLBACK"
            telemetry["fallback_used"] = True
            telemetry["reason"] = "EMPTY_MODEL_OUTPUT"
            logger.warning(
                "RESPONSE_LOCALIZATION_FALLBACK",
                locale=normalized_locale,
                reason="EMPTY_MODEL_OUTPUT",
                latency_ms=telemetry["latency_ms"],
            )
            return text, telemetry

        # Deterministic fail-closed technical invariant validation
        is_valid, violation_reason = validate_invariant_preservation(text, transformed)
        if not is_valid:
            telemetry["status"] = "FALLBACK"
            telemetry["fallback_used"] = True
            telemetry["reason"] = f"INVARIANT_VIOLATION: {violation_reason}"
            logger.warning(
                "RESPONSE_LOCALIZATION_INVARIANT_VIOLATION",
                locale=normalized_locale,
                violation=violation_reason,
                latency_ms=telemetry["latency_ms"],
                fallback_used=True,
            )
            return text, telemetry

        telemetry["status"] = "APPLIED"
        logger.info(
            "RESPONSE_LOCALIZATION_APPLIED",
            locale=normalized_locale,
            model=telemetry["model"],
            latency_ms=telemetry["latency_ms"],
            fallback_used=False,
        )
        return transformed, telemetry

    except TimeoutError as exc:
        duration_ms = (time.monotonic() - start_time) * 1000.0
        telemetry["latency_ms"] = round(duration_ms, 2)
        telemetry["status"] = "FALLBACK"
        telemetry["fallback_used"] = True
        telemetry["reason"] = "TIMEOUT"
        logger.warning(
            "RESPONSE_LOCALIZATION_TIMEOUT",
            locale=normalized_locale,
            timeout_seconds=config.timeout_seconds,
            latency_ms=telemetry["latency_ms"],
            fallback_used=True,
        )
        return text, telemetry
    except Exception as exc:
        duration_ms = (time.monotonic() - start_time) * 1000.0
        telemetry["latency_ms"] = round(duration_ms, 2)
        telemetry["status"] = "FALLBACK"
        telemetry["fallback_used"] = True
        telemetry["reason"] = type(exc).__name__
        logger.warning(
            "RESPONSE_LOCALIZATION_FAILED",
            locale=normalized_locale,
            error_type=type(exc).__name__,
            latency_ms=telemetry["latency_ms"],
            fallback_used=True,
        )
        return text, telemetry


async def atransform_response_text(
    text: str,
    target_locale: str,
    *,
    model: Any | None = None,
    config: ResponseLocalizationConfig | None = None,
) -> tuple[str, dict[str, Any]]:
    """Business purpose: Localize final prose asynchronously through the approved transform contract.

    Business rules:
    - Preserve the same technical invariants and output-language authority as synchronous transformation.
    Execution flow:
    1. Resolve approved guidance, await the bounded transform and validate its output.
    Failure cases:
    - Provider timeout or invalid output records explicit fallback; bundle errors do not select legacy instructions.
    Side effects:
    - May invoke a transform model asynchronously and emit telemetry.
    """
    if config is None:
        config = load_localization_config()

    normalized_locale = str(target_locale).strip().lower() if target_locale else DEFAULT_RESPONSE_LANGUAGE
    telemetry: dict[str, Any] = {
        "locale": normalized_locale,
        "status": "SKIPPED",
        "model": None,
        "latency_ms": 0.0,
        "token_usage": None,
        "fallback_used": False,
        "reason": None,
    }

    if not config.enabled:
        telemetry["reason"] = "LOCALIZATION_DISABLED"
        return text, telemetry

    if not text or not text.strip():
        telemetry["reason"] = "EMPTY_TEXT"
        return text, telemetry

    if normalized_locale not in config.supported_locales and normalized_locale not in SUPPORTED_LOCALES:
        telemetry["reason"] = f"UNSUPPORTED_LOCALE_{normalized_locale}"
        return text, telemetry

    definition = SUPPORTED_LOCALES.get(normalized_locale, SUPPORTED_LOCALES["en"])
    active_model = model or _get_transform_model(config)
    from middleware.usage_metering import active_agent_run_state
    if active_model is not None and active_agent_run_state() is not None and not getattr(active_model, "_is_governed_runnable", False):
        from middleware.model_governance import _GovernedTransformModelRunnable
        active_model = _GovernedTransformModelRunnable(
            active_model,
            role=config.role,
            operation_type="RESPONSE_TRANSFORM",
        )
    if active_model is None:
        telemetry["status"] = "FALLBACK"
        telemetry["fallback_used"] = True
        telemetry["reason"] = "MODEL_UNAVAILABLE"
        return text, telemetry

    model_name = getattr(active_model, "model_name", None) or getattr(active_model, "model", "lightweight-transform")
    telemetry["model"] = str(model_name)

    bound_model = _bind_model_limits(active_model, config)
    system_prompt = runtime_instruction("runtime.response-transform")
    messages = [
        SystemMessage(content=system_prompt),
        HumanMessage(content=json.dumps({"responseLanguage": definition.code}, sort_keys=True)),
        HumanMessage(content=text),
    ]

    start_time = time.monotonic()
    try:
        response = await _ainvoke_with_timeout(bound_model, messages, timeout_seconds=config.timeout_seconds)
        duration_ms = (time.monotonic() - start_time) * 1000.0
        telemetry["latency_ms"] = round(duration_ms, 2)

        transformed, token_usage = _extract_response_content(response)
        if token_usage:
            telemetry["token_usage"] = token_usage

        if not transformed:
            telemetry["status"] = "FALLBACK"
            telemetry["fallback_used"] = True
            telemetry["reason"] = "EMPTY_MODEL_OUTPUT"
            return text, telemetry

        is_valid, violation_reason = validate_invariant_preservation(text, transformed)
        if not is_valid:
            telemetry["status"] = "FALLBACK"
            telemetry["fallback_used"] = True
            telemetry["reason"] = f"INVARIANT_VIOLATION: {violation_reason}"
            return text, telemetry

        telemetry["status"] = "APPLIED"
        return transformed, telemetry

    except (TimeoutError, asyncio.TimeoutError):
        duration_ms = (time.monotonic() - start_time) * 1000.0
        telemetry["latency_ms"] = round(duration_ms, 2)
        telemetry["status"] = "FALLBACK"
        telemetry["fallback_used"] = True
        telemetry["reason"] = "TIMEOUT"
        return text, telemetry
    except Exception as exc:
        duration_ms = (time.monotonic() - start_time) * 1000.0
        telemetry["latency_ms"] = round(duration_ms, 2)
        telemetry["status"] = "FALLBACK"
        telemetry["fallback_used"] = True
        telemetry["reason"] = type(exc).__name__
        return text, telemetry


USER_FACING_KEYS: set[str] = {
    "summary",
    "message",
    "explanation",
    "detail",
    "description",
    "label",
    "notes",
    "question",
    "unresolved_fact",
    "unresolvedFact",
    "decision_impact",
    "decisionImpact",
    "resolution_attempts",
    "resolutionAttempts",
    "rationale",
    "unavailability_rationale",
    "unavailabilityRationale",
    "statement",
    "recommendations",
    "recommendation",
    "texts",
}


def _extract_user_facing_fields(
    node: Any,
    current_key: str | None = None,
    current_path: tuple[Any, ...] = (),
) -> tuple[Any, list[tuple[tuple[Any, ...], str]]]:
    """Recursively extract user-facing natural language fields from dicts, lists, or primitives.

    Returns:
        (skeleton, extracted_paths)
        where skeleton is a pruned JSON-compatible structure containing only user-facing string leaves,
        and extracted_paths is a list of (path_tuple, original_str).
    """
    if isinstance(node, str):
        if (current_key in USER_FACING_KEYS) and node.strip():
            return node, [(current_path, node)]
        return None, []

    if isinstance(node, dict):
        skeleton_dict: dict[str, Any] = {}
        paths: list[tuple[tuple[Any, ...], str]] = []
        for k, v in node.items():
            child_path = (*current_path, k)
            child_skeleton, child_paths = _extract_user_facing_fields(v, current_key=k, current_path=child_path)
            if child_skeleton is not None and (child_paths or (isinstance(child_skeleton, str) and child_skeleton.strip())):
                skeleton_dict[k] = child_skeleton
                paths.extend(child_paths)
        return skeleton_dict if skeleton_dict else None, paths

    if isinstance(node, list):
        skeleton_list: list[Any] = []
        paths: list[tuple[tuple[Any, ...], str]] = []
        for idx, item in enumerate(node):
            child_path = (*current_path, idx)
            child_skeleton, child_paths = _extract_user_facing_fields(item, current_key=current_key, current_path=child_path)
            if child_skeleton is not None:
                skeleton_list.append(child_skeleton)
                paths.extend(child_paths)
        return skeleton_list if skeleton_list else None, paths

    return None, []


def _get_value_at_path(parsed: Any, path: tuple[Any, ...]) -> str | None:
    """Retrieve string value from parsed model JSON output via nested path or flattened key."""
    curr = parsed
    found_nested = True
    for segment in path:
        if isinstance(curr, dict) and isinstance(segment, str) and segment in curr:
            curr = curr[segment]
        elif isinstance(curr, list) and isinstance(segment, int) and 0 <= segment < len(curr):
            curr = curr[segment]
        else:
            found_nested = False
            break
    if found_nested and isinstance(curr, str):
        return curr

    if isinstance(parsed, dict):
        if len(path) == 1 and str(path[0]) in parsed and isinstance(parsed[str(path[0])], str):
            return parsed[str(path[0])]
        dot_key = ".".join(str(s) for s in path)
        if dot_key in parsed and isinstance(parsed[dot_key], str):
            return parsed[dot_key]
        bracket_key = ""
        for i, s in enumerate(path):
            if isinstance(s, int):
                bracket_key += f"[{s}]"
            else:
                bracket_key += f".{s}" if i > 0 else str(s)
        if bracket_key in parsed and isinstance(parsed[bracket_key], str):
            return parsed[bracket_key]
    return None


def _set_value_at_path(target: Any, path: tuple[Any, ...], value: Any) -> None:
    """Write transformed value into target dict/list at given path."""
    curr = target
    for segment in path[:-1]:
        if isinstance(curr, dict):
            curr = curr[segment]
        elif isinstance(curr, list):
            curr = curr[segment]
    last_segment = path[-1]
    curr[last_segment] = value


def transform_structured_response(
    structured: Any,
    target_locale: str,
    *,
    model: Any | None = None,
    config: ResponseLocalizationConfig | None = None,
) -> tuple[Any, dict[str, Any]]:
    """Business purpose: Localize authored JSON values without changing schema identities.

    Business rules:
    - JSON keys, enums, numeric values and canonical technical content are invariant.
    Execution flow:
    1. Serialize the structured payload, invoke the approved transform and validate its shape and protected values.
    Failure cases:
    - Invalid JSON, invariant drift or transform failure retains original data with explicit telemetry.
    Side effects:
    - May perform a transform inference; does not persist canonical records.
    """
    if config is None:
        config = load_localization_config()

    normalized_locale = resolve_response_language(target_locale)
    telemetry: dict[str, Any] = {
        "locale": normalized_locale,
        "status": "SKIPPED",
        "fallback_used": False,
    }

    if structured is None or not config.enabled:
        return structured, telemetry

    is_pydantic = isinstance(structured, BaseModel)
    data = structured.model_dump() if is_pydantic else (dict(structured) if isinstance(structured, dict) else None)
    if data is None:
        return structured, telemetry

    skeleton, extracted_paths = _extract_user_facing_fields(data)
    if not extracted_paths:
        return structured, telemetry

    definition = SUPPORTED_LOCALES.get(normalized_locale, SUPPORTED_LOCALES["en"])
    active_model = model or _get_transform_model(config)
    from middleware.usage_metering import active_agent_run_state
    if active_model is not None and active_agent_run_state() is not None and not getattr(active_model, "_is_governed_runnable", False):
        from middleware.model_governance import _GovernedTransformModelRunnable
        active_model = _GovernedTransformModelRunnable(
            active_model,
            role=config.role,
            operation_type="RESPONSE_TRANSFORM",
        )
    if active_model is None:
        telemetry["status"] = "FALLBACK"
        telemetry["fallback_used"] = True
        telemetry["reason"] = "MODEL_UNAVAILABLE"
        return structured, telemetry

    # Single-field optimization: 1 model call via transform_response_text
    if len(extracted_paths) == 1:
        path, original_val = extracted_paths[0]
        transformed_val, t = transform_response_text(original_val, target_locale, model=active_model, config=config)
        if t["status"] == "APPLIED":
            updated = copy.deepcopy(data)
            _set_value_at_path(updated, path, transformed_val)
            telemetry.update(t)
            if is_pydantic:
                try:
                    reconstructed = structured.__class__.model_validate(updated)
                    return reconstructed, telemetry
                except Exception:
                    telemetry["status"] = "FALLBACK"
                    telemetry["fallback_used"] = True
                    telemetry["reason"] = "STRUCTURED_VALIDATION_FAILED"
                    return structured, telemetry
            return updated, telemetry
        return structured, t

    # Multi-field schema-aware single transform (1 model invocation for all fields)
    bound_model = _bind_model_limits(active_model, config)
    system_prompt = runtime_instruction("runtime.structured-transform")
    json_payload = json.dumps(skeleton, ensure_ascii=False)
    messages = [
        SystemMessage(content=system_prompt),
        HumanMessage(content=json.dumps({"responseLanguage": definition.code}, sort_keys=True)),
        HumanMessage(content=json_payload),
    ]

    start_time = time.monotonic()
    try:
        response = _invoke_with_timeout(bound_model, messages, timeout_seconds=config.timeout_seconds)
        duration_ms = (time.monotonic() - start_time) * 1000.0
        telemetry["latency_ms"] = round(duration_ms, 2)

        raw_output, token_usage = _extract_response_content(response)
        if token_usage:
            telemetry["token_usage"] = token_usage

        # Strip optional markdown code fences from JSON output
        clean_json = raw_output.strip()
        if clean_json.startswith("```json"):
            clean_json = clean_json.removeprefix("```json").removesuffix("```").strip()
        elif clean_json.startswith("```"):
            clean_json = clean_json.removeprefix("```").removesuffix("```").strip()

        parsed = json.loads(clean_json)
        if not isinstance(parsed, (dict, list)):
            raise ValueError("Structured transform output is not a JSON object or list")

        updated = copy.deepcopy(data)
        applied_count = 0
        for path, orig_v in extracted_paths:
            trans_v = _get_value_at_path(parsed, path)
            if isinstance(trans_v, str) and trans_v.strip():
                is_valid, violation = validate_invariant_preservation(orig_v, trans_v)
                if not is_valid:
                    raise ValueError(f"Invariant violation in field '{path}': {violation}")
                _set_value_at_path(updated, path, trans_v)
                applied_count += 1

        if applied_count == 0:
            raise ValueError("No fields were updated by structured transform output")

        telemetry["status"] = "APPLIED"
        if is_pydantic:
            try:
                reconstructed = structured.__class__.model_validate(updated)
                return reconstructed, telemetry
            except Exception:
                telemetry["status"] = "FALLBACK"
                telemetry["fallback_used"] = True
                telemetry["reason"] = "STRUCTURED_VALIDATION_FAILED"
                return structured, telemetry
        return updated, telemetry

    except Exception as exc:
        duration_ms = (time.monotonic() - start_time) * 1000.0
        telemetry["latency_ms"] = round(duration_ms, 2)
        telemetry["status"] = "FALLBACK"
        telemetry["fallback_used"] = True
        telemetry["reason"] = type(exc).__name__ if not isinstance(exc, TimeoutError) else "TIMEOUT"
        logger.warning(
            "STRUCTURED_LOCALIZATION_FALLBACK",
            locale=normalized_locale,
            reason=telemetry["reason"],
            latency_ms=telemetry["latency_ms"],
            fallback_used=True,
        )
        return structured, telemetry


async def atransform_structured_response(
    structured: Any,
    target_locale: str,
    *,
    model: Any | None = None,
    config: ResponseLocalizationConfig | None = None,
) -> tuple[Any, dict[str, Any]]:
    """Business purpose: Localize structured output asynchronously while preserving its contract.

    Business rules:
    - The approved English instruction graph governs transformation; schema and technical values remain authoritative.
    Execution flow:
    1. Serialize input, await transformation and validate the returned JSON structure.
    Failure cases:
    - Timeouts, invalid JSON or protected-value drift produce explicit fallback telemetry.
    Side effects:
    - May perform asynchronous transform inference without changing canonical data.
    """
    if config is None:
        config = load_localization_config()

    normalized_locale = resolve_response_language(target_locale)
    telemetry: dict[str, Any] = {
        "locale": normalized_locale,
        "status": "SKIPPED",
        "fallback_used": False,
    }

    if structured is None or not config.enabled:
        return structured, telemetry

    is_pydantic = isinstance(structured, BaseModel)
    data = structured.model_dump() if is_pydantic else (dict(structured) if isinstance(structured, dict) else None)
    if data is None:
        return structured, telemetry

    skeleton, extracted_paths = _extract_user_facing_fields(data)
    if not extracted_paths:
        return structured, telemetry

    definition = SUPPORTED_LOCALES.get(normalized_locale, SUPPORTED_LOCALES["en"])
    active_model = model or _get_transform_model(config)
    from middleware.usage_metering import active_agent_run_state
    if active_model is not None and active_agent_run_state() is not None and not getattr(active_model, "_is_governed_runnable", False):
        from middleware.model_governance import _GovernedTransformModelRunnable
        active_model = _GovernedTransformModelRunnable(
            active_model,
            role=config.role,
            operation_type="RESPONSE_TRANSFORM",
        )
    if active_model is None:
        telemetry["status"] = "FALLBACK"
        telemetry["fallback_used"] = True
        telemetry["reason"] = "MODEL_UNAVAILABLE"
        return structured, telemetry

    # Single-field optimization: 1 model call via atransform_response_text
    if len(extracted_paths) == 1:
        path, original_val = extracted_paths[0]
        transformed_val, t = await atransform_response_text(original_val, target_locale, model=active_model, config=config)
        if t["status"] == "APPLIED":
            updated = copy.deepcopy(data)
            _set_value_at_path(updated, path, transformed_val)
            telemetry.update(t)
            if is_pydantic:
                try:
                    reconstructed = structured.__class__.model_validate(updated)
                    return reconstructed, telemetry
                except Exception:
                    telemetry["status"] = "FALLBACK"
                    telemetry["fallback_used"] = True
                    telemetry["reason"] = "STRUCTURED_VALIDATION_FAILED"
                    return structured, telemetry
            return updated, telemetry
        return structured, t

    # Multi-field schema-aware single transform (1 async model invocation for all fields)
    bound_model = _bind_model_limits(active_model, config)
    system_prompt = runtime_instruction("runtime.structured-transform")
    json_payload = json.dumps(skeleton, ensure_ascii=False)
    messages = [
        SystemMessage(content=system_prompt),
        HumanMessage(content=json.dumps({"responseLanguage": definition.code}, sort_keys=True)),
        HumanMessage(content=json_payload),
    ]

    start_time = time.monotonic()
    try:
        response = await _ainvoke_with_timeout(bound_model, messages, timeout_seconds=config.timeout_seconds)
        duration_ms = (time.monotonic() - start_time) * 1000.0
        telemetry["latency_ms"] = round(duration_ms, 2)

        raw_output, token_usage = _extract_response_content(response)
        if token_usage:
            telemetry["token_usage"] = token_usage

        clean_json = raw_output.strip()
        if clean_json.startswith("```json"):
            clean_json = clean_json.removeprefix("```json").removesuffix("```").strip()
        elif clean_json.startswith("```"):
            clean_json = clean_json.removeprefix("```").removesuffix("```").strip()

        parsed = json.loads(clean_json)
        if not isinstance(parsed, (dict, list)):
            raise ValueError("Structured transform output is not a JSON object or list")

        updated = copy.deepcopy(data)
        applied_count = 0
        for path, orig_v in extracted_paths:
            trans_v = _get_value_at_path(parsed, path)
            if isinstance(trans_v, str) and trans_v.strip():
                is_valid, violation = validate_invariant_preservation(orig_v, trans_v)
                if not is_valid:
                    raise ValueError(f"Invariant violation in field '{path}': {violation}")
                _set_value_at_path(updated, path, trans_v)
                applied_count += 1

        if applied_count == 0:
            raise ValueError("No fields were updated by structured transform output")

        telemetry["status"] = "APPLIED"
        if is_pydantic:
            try:
                reconstructed = structured.__class__.model_validate(updated)
                return reconstructed, telemetry
            except Exception:
                telemetry["status"] = "FALLBACK"
                telemetry["fallback_used"] = True
                telemetry["reason"] = "STRUCTURED_VALIDATION_FAILED"
                return structured, telemetry
        return updated, telemetry

    except Exception as exc:
        duration_ms = (time.monotonic() - start_time) * 1000.0
        telemetry["latency_ms"] = round(duration_ms, 2)
        telemetry["status"] = "FALLBACK"
        telemetry["fallback_used"] = True
        telemetry["reason"] = type(exc).__name__ if not isinstance(exc, (TimeoutError, asyncio.TimeoutError)) else "TIMEOUT"
        logger.warning(
            "STRUCTURED_LOCALIZATION_FALLBACK",
            locale=normalized_locale,
            reason=telemetry["reason"],
            latency_ms=telemetry["latency_ms"],
            fallback_used=True,
        )
        return structured, telemetry


