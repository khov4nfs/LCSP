"""Model identity is configuration, not code.

Single authority: one YAML file (default ``config/model_routes.yaml`` next to this module,
override with ``LCSP_MODEL_ROUTES_FILE``; no env-JSON path). Shape and validation live in
``model_routes_config``::

    version: 1
    routes:    {<routeId>: {provider: <canonical id>, protocol: <API family>, model: <any string>, options: {...}}}
    roles:     {default: <routeId>, <role>: <routeId>}
    fallbacks: {<routeId>: [<routeId>, ...]}

The file is read and validated once per resolved path (``load_model_routes.cache_clear()``
for tests); nothing is resolved at import time. Public API: ``load_model_routes``,
``resolve_role``, ``resolve_agent_model`` / ``build_model``, ``fallback_routes``,
``route_for_model``, ``resolved_policy_snapshot`` / ``config_snapshot``,
``effective_model_configs``, ``distinct_runtime_identities``, ``canonical_provider``,
``provider_client``, ``provider_init_kwargs``.

Providers own credential identity; route protocol selects the native LangChain API family.
Routes accept arbitrary case-preserved model strings; no model catalog or alias table exists.
``options`` are trusted inference options passed to
``init_chat_model``; unknown options are not interpreted (LangChain/the provider fails closed).
Protected keys (credentials, base_url, headers, endpoint, transport, client, ...) are rejected
at load time, and adapter transport kwargs win over options at construction time.
``context_window_tokens`` / ``max_output_tokens`` build the ModelProfile for context management.
"""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any

from langsmith_bootstrap import disable_langsmith_tracing_by_default

disable_langsmith_tracing_by_default()

from anthropic_stream_usage import init_chat_model

from model_routes_config import DUAL_PROTOCOL_PROVIDERS, DUAL_PROTOCOLS, PROTOCOLS, read_model_routes, parse_model_routes
from provider_credentials import (
    apx_base_url,
    credential_init_kwargs,
    inception_base_url,
    llm_provider_timeout_seconds,
    mirai_base_url,
)

ROUTES_FILE_ENV = "LCSP_MODEL_ROUTES_FILE"
DEFAULT_ROUTES_FILE = Path(__file__).resolve().parent / "config" / "model_routes.yaml"
RESPONSES_OUTPUT_VERSION = "responses/v1"
SNAPSHOT_EFFECTIVE_AT = "1970-01-01T00:00:00.000Z"
PROFILE_OPTIONS = ("context_window_tokens", "max_output_tokens")

# canonical provider -> (default protocol, client label, transport kwargs)
_PROVIDERS: dict[str, tuple[str, str, Any]] = {
    "openai": (
        "openai",
        "responses_api",
        lambda: {
            "use_responses_api": True,
            "output_version": RESPONSES_OUTPUT_VERSION,
            "timeout": llm_provider_timeout_seconds(),
        },
    ),
    "anthropic": (
        "anthropic", "anthropic",
        lambda: {"timeout": llm_provider_timeout_seconds()},
    ),
    "google_genai": (
        "google_genai",
        "google_genai",
        lambda: {"request_timeout": llm_provider_timeout_seconds()},
    ),
    "inception": (
        "openai",
        "openai_compatible_chat_completions",
        lambda: {
            "base_url": inception_base_url(),
            "use_responses_api": False,
            # Inception supports OpenAI stream_options.include_usage. LangChain
            # disables stream usage by default for custom base URLs, so opt in
            # explicitly or successful streamed completions lose provider usage.
            "stream_usage": True,
            "timeout": llm_provider_timeout_seconds(),
        },
    ),
    "apx": (
        "anthropic",
        "anthropic_compatible_messages",
        lambda: {
            "base_url": apx_base_url(),
            "timeout": llm_provider_timeout_seconds(),
        },
    ),
    "miraiapi": (
        "openai",
        "openai_compatible_chat_completions",
        lambda: {
            "base_url": mirai_base_url(),
            "use_responses_api": False,
            "stream_usage": True,
            "timeout": llm_provider_timeout_seconds(),
        },
    ),
}


@dataclass(frozen=True)
class ResolvedModelConfig:
    role: str
    route_id: str
    provider: str
    protocol: str
    model: str
    options: dict[str, Any] = field(default_factory=dict)
    fallback_route_ids: tuple[str, ...] = ()
    # Provider credentials stay in memory and are excluded from repr and audit snapshots.
    managed_transport: dict[str, Any] | None = field(default=None, repr=False, compare=False)


@dataclass(frozen=True)
class ModelRoutes:
    routes: dict[str, dict[str, Any]]
    roles: dict[str, str]
    fallbacks: dict[str, tuple[str, ...]]
    managed_transports: dict[str, dict[str, Any]] = field(default_factory=dict, repr=False)

    def config(self, route_id: str, role: str = "") -> ResolvedModelConfig:
        """Business purpose: Pin model identity and managed transport for one agent role.
        Business rules:
        - Credentials are kept in a repr-hidden field, not in route options or policy snapshots.
        Execution flow:
        1. Resolve the route. 2. Apply only the active role's effort. 3. Bind the matching managed transport.
        Failure cases:
        - A route id missing from the validated map raises KeyError before model dispatch.
        Side effects:
        - Returns an in-memory configuration; performs no HTTP request or database write.
        """
        route = self.routes[route_id]
        # Do not mutate the shared snapshot or send a role map to the SDK.
        options = dict(route["options"])
        effort = options.pop("role_efforts", {}).get(role)
        if effort and effort != "default":
            options["output_config"] = {"effort": effort}
        return ResolvedModelConfig(
            role=role,
            route_id=route_id,
            provider=route["provider"],
            protocol=route["protocol"],
            model=route["model"],
            options=options,
            fallback_route_ids=self.fallbacks.get(route_id, ()),
            managed_transport=self.managed_transports.get(route_id),
        )


def canonical_provider(provider: str) -> str:
    """Exact-match a supported transport id; no aliasing or normalization."""
    if provider not in _PROVIDERS:
        raise RuntimeError(f"unsupported model provider {provider!r}; supported: {', '.join(_PROVIDERS)}")
    return provider


def provider_client(provider: str, protocol: str | None = None) -> str:
    """Return non-secret telemetry describing the provider client.

    Business purpose: Describe the native/compatible transport selected for a validated provider and protocol without exposing secrets.

    Business rules:
    - Provider identity remains distinct from wire protocol; dual-protocol providers accept only their supported transports.

    Execution flow:
    1. Validate the provider, choose its default or explicit protocol, then return the matching non-secret client descriptor.

    Failure cases:
    - Unsupported providers, protocols or provider/protocol combinations raise RuntimeError.

    Side effects:
    - None: returns telemetry metadata without credentials, client initialization or inference.
    """
    provider = canonical_provider(provider)
    protocol = _PROVIDERS[provider][0] if protocol is None else protocol
    if protocol not in PROTOCOLS:
        raise RuntimeError(
            f"unsupported model protocol {protocol!r}; supported: {', '.join(sorted(PROTOCOLS))}"
        )
    if provider in DUAL_PROTOCOL_PROVIDERS:
        if protocol not in DUAL_PROTOCOLS:
            raise RuntimeError(
                f"unsupported {provider.upper()} protocol {protocol!r}; supported: {', '.join(sorted(DUAL_PROTOCOLS))}"
            )
        return "openai_compatible_chat_completions" if protocol == "openai" else "anthropic_compatible_messages"
    elif protocol != _PROVIDERS[provider][0]:
        raise RuntimeError(
            f"unsupported protocol {protocol!r} for provider {provider!r}"
        )
    return _PROVIDERS[provider][1]


def provider_init_kwargs(
    provider: str, protocol: str | None = None
) -> dict[str, object]:
    """Return transport-only constructor kwargs for one provider (no model facts).

    Business purpose: Build transport options for the chosen provider/protocol without inventing model capabilities.

    Business rules:
    - Validate provider/protocol compatibility; proxy URLs, timeouts and streaming options follow the existing transport policy.

    Execution flow:
    1. Resolve the default/explicit protocol, validate compatibility, then assemble proxy options or copy the native provider's constructor options.

    Failure cases:
    - Unsupported providers/protocols raise RuntimeError; endpoint or timeout configuration failures propagate.

    Side effects:
    - Reads transport configuration and returns constructor options; makes no model request or credential rotation.
    """
    provider = canonical_provider(provider)
    protocol = _PROVIDERS[provider][0] if protocol is None else protocol
    if protocol not in PROTOCOLS:
        raise RuntimeError(
            f"unsupported model protocol {protocol!r}; supported: {', '.join(sorted(PROTOCOLS))}"
        )
    if provider in DUAL_PROTOCOL_PROVIDERS:
        if protocol not in DUAL_PROTOCOLS:
            raise RuntimeError(
                f"unsupported {provider.upper()} protocol {protocol!r}; supported: {', '.join(sorted(DUAL_PROTOCOLS))}"
            )
        kwargs: dict[str, object] = {
            "base_url": apx_base_url(protocol) if provider == "apx" else mirai_base_url(protocol),
            "timeout": llm_provider_timeout_seconds(),
        }
        if protocol == "openai":
            kwargs["use_responses_api"] = False
            if provider == "miraiapi":
                kwargs["stream_usage"] = True
        return kwargs
    if protocol != _PROVIDERS[provider][0]:
        raise RuntimeError(
            f"unsupported protocol {protocol!r} for provider {provider!r}"
        )
    return dict(_PROVIDERS[provider][2]())


@lru_cache(maxsize=8)
def _load(path: Path) -> ModelRoutes:
    routes, roles, fallbacks = read_model_routes(path, tuple(_PROVIDERS), ROUTES_FILE_ENV)
    return ModelRoutes(routes, roles, fallbacks)


def load_model_routes() -> ModelRoutes:
    """Business purpose: Resolve the active model authority without silently mixing Admin and file configuration.
    Business rules:
    - SERVER source must succeed through NestJS; YAML is used only by the explicit FILE bootstrap source.
    Execution flow: 1. Check source. 2. Fetch managed configuration or validate the selected file.
    Failure cases:
    - An unsupported authority source or failed internal HTTP read raises RuntimeError without trying file or environment credentials.
    Side effects:
    - May read routing metadata and credentials from the authenticated internal API.
    """
    # Worker infrastructure selects the authority once; provider/model/key values themselves come from Admin.
    source = os.getenv("AI_CONFIGURATION_SOURCE", "FILE").strip().upper()
    if source == "SERVER":
        from managed_ai_configuration import load_managed_model_routes
        return load_managed_model_routes(tuple(_PROVIDERS))
    if source != "FILE":
        raise RuntimeError("Invalid AI configuration source")
    override = (os.environ.get(ROUTES_FILE_ENV) or "").strip()
    return _load(Path(override).resolve() if override else DEFAULT_ROUTES_FILE)


load_model_routes.cache_clear = _load.cache_clear  # type: ignore[attr-defined]


def resolve_role(role: str) -> ResolvedModelConfig:
    routes = load_model_routes()
    return routes.config(routes.roles.get(role, routes.roles["default"]), role)


def fallback_routes(route_id_or_role: str) -> tuple[ResolvedModelConfig, ...]:
    """Return the ordered configured fallback chain of a route id (or role)."""
    routes = load_model_routes()
    route_id = (
        route_id_or_role
        if route_id_or_role in routes.routes
        else routes.roles.get(route_id_or_role, routes.roles["default"])
    )
    return tuple(routes.config(item) for item in routes.fallbacks.get(route_id, ()))


def route_for_model(
    provider: str, model: str, protocol: str | None = None
) -> ResolvedModelConfig | None:
    """Map a runtime identity to its uniquely configured route."""
    routes = load_model_routes()
    matches = [
        route_id
        for route_id, route in routes.routes.items()
        if route["provider"] == provider
        and route["model"] == model
        and (protocol is None or route["protocol"] == protocol)
    ]
    return routes.config(matches[0]) if len(matches) == 1 else None


def _init_kwargs(config: ResolvedModelConfig) -> dict[str, object]:
    """Business purpose: Align client generation limits with the selected route's context profile.

    Business rules:
    - Anthropic Messages needs a native output limit even for calls outside the metering middleware.
    - Transport settings retain precedence over model options.
    Execution flow:
    1. Separate declared limits from inference options and resolve the provider transport.
    2. Build the profile and apply the declared output limit as the Messages client default.
    Failure cases:
    - Invalid provider or protocol fails during transport resolution.
    Side effects:
    - Reads transport settings and returns new options without mutating the route or invoking a model.
    """
    options = dict(config.options)
    # Compaction is governed by the worker and is not an inference parameter.
    options.pop("compaction_trigger_tokens", None)
    context = options.pop("context_window_tokens", None)
    output = options.pop("max_output_tokens", None)
    kwargs = provider_init_kwargs(config.provider, config.protocol)
    # Each declared limit stands alone: an output cap must not be dropped for lack of a context window.
    profile: dict[str, object] = {"name": config.model}
    if context is not None:
        profile["max_input_tokens"] = context
    if output is not None:
        profile["max_output_tokens"] = output
        # The SDK does not read the profile and otherwise sends 4096. Per-call
        # settings can still ask for less, and metered requests retain their clamp.
        if config.protocol == "anthropic":
            options.setdefault("max_tokens", output)
    if len(profile) > 1:
        kwargs["profile"] = profile
    return {**options, **kwargs}  # precedence: options < adapter transport (< credentials, see build_model)


def build_model(config: ResolvedModelConfig):
    """Business purpose: Construct a model with the credential and endpoint bound to its resolved route.
    Business rules:
    - A managed route never reads provider credentials from environment or token pools.
    Execution flow: 1. Build inference options. 2. Apply pinned managed transport or explicit legacy credentials. 3. Attach safe route identity.
    Failure cases:
    - Invalid configuration propagates before provider dispatch.
    Side effects:
    - Creates SDK clients in memory; performs no inference or persistence.
    """
    model = init_chat_model(
        f"{config.protocol}:{config.model}",
        **{
            **_init_kwargs(config),
            **(config.managed_transport if config.managed_transport is not None else credential_init_kwargs(config.provider)),
        },  # one merge: no duplicate-kwarg TypeError
    )
    return attach_model_route(model, config)


_MODEL_ROUTE_ATTRIBUTE = "_lcsp_resolved_model_route"


def attach_model_route(model: Any, config: ResolvedModelConfig) -> Any:
    """Keep trusted route identity alongside the native model instance."""
    namespace = getattr(model, "__dict__", None)
    if isinstance(namespace, dict):
        namespace[_MODEL_ROUTE_ATTRIBUTE] = config
    return model


def model_route_config(model: Any) -> ResolvedModelConfig | None:
    """Return LCSP route metadata attached when the model was built."""
    config = getattr(model, _MODEL_ROUTE_ATTRIBUTE, None)
    return config if isinstance(config, ResolvedModelConfig) else None


def resolve_agent_model(role: str):
    """Build the chat model for one role."""
    return build_model(resolve_role(role))


def config_snapshot(config: ResolvedModelConfig, role: str) -> dict[str, str]:
    """Deterministic, secret-free audit identity of one route config as used by ``role``."""
    canonical = json.dumps(
        {
            "role": role,
            "routeId": config.route_id,
            "provider": config.provider,
            "protocol": config.protocol,
            "model": config.model,
            "options": config.options,
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    return {
        "role": role,
        "provider": config.provider.upper(),
        "protocol": config.protocol,
        "model": config.model,
        "policyVersion": "cfg-" + hashlib.sha256(canonical.encode()).hexdigest()[:16],
        "effectiveAt": SNAPSHOT_EFFECTIVE_AT,
    }


def resolved_policy_snapshot(role: str) -> dict[str, str]:
    """Audit identity of the config a role resolves to."""
    return config_snapshot(resolve_role(role), role)


def effective_model_configs() -> tuple[dict[str, Any], ...]:
    """Safe startup telemetry: option keys only, never values."""
    routes = load_model_routes()
    return tuple(
        {
            "role": role,
            "routeId": config.route_id,
            "provider": config.provider,
            "protocol": config.protocol,
            "model": config.model,
            "client": provider_client(config.provider, config.protocol),
            "optionKeys": tuple(sorted(config.options)),
            "fallbackRouteIds": config.fallback_route_ids,
        }
        for role in routes.roles
        for config in (routes.config(routes.roles[role], role),)
    )


def distinct_runtime_identities() -> frozenset[tuple[str, str, str]]:
    """(PROVIDER_UPPER, protocol, model) for every reachable route."""
    routes = load_model_routes()
    reachable: set[str] = set()
    pending = list(routes.roles.values())
    while pending:
        route_id = pending.pop()
        if route_id not in reachable:
            reachable.add(route_id)
            pending.extend(routes.fallbacks.get(route_id, ()))
    return frozenset(
        (
            routes.routes[i]["provider"].upper(),
            routes.routes[i]["protocol"],
            routes.routes[i]["model"],
        )
        for i in reachable
    )
