"""Internal NestJS adapter for Admin-managed model configuration; never caches secrets on disk."""
from __future__ import annotations
import os
import asyncio
import logging
from typing import Any
from urllib.parse import urlparse
import httpx
import yaml
from provider_credentials import NO_SDK_RETRY_MAX_RETRIES
from model_routes_config import parse_model_routes
from tools.common.capabilities.platform.correlation import get_correlationId



class ManagedAiConfigurationPending(RuntimeError):
    """The authenticated configuration endpoint is temporarily unavailable."""


def load_managed_model_routes(providers: tuple[str, ...]) -> Any:
    """Business purpose: Load one consistent model/credential bundle from the system configuration API.
    Business rules:
    - Only the infrastructure worker key authenticates this call; missing settings never fall back to YAML or provider env keys.
    Execution flow: 1. Validate API target and worker identity. 2. Fetch no-cache bundle. 3. Validate routes and bind each enabled model to its connection.
    Failure cases:
    - Invalid credentials, malformed routes or missing connection keys raise a generic error without response contents.
    Side effects:
    - Makes one internal HTTP read; retains provider keys only in the resolved in-memory model configuration.
    """
    # Lazy import avoids a model_policy/module adapter cycle at startup.
    from model_policy import ModelRoutes
    base = (os.getenv("LCSP_API_BASE_URL") or os.getenv("NESTJS_API_BASE_URL", "")).rstrip("/")
    worker_key = os.getenv("LCSP_WORKER_API_KEY") or os.getenv("WORKER_API_KEY", "")
    target = urlparse(base)
    if not worker_key or target.username or target.password or target.query or target.fragment or not (target.scheme == "https" or (target.scheme == "http" and target.hostname in {"localhost", "127.0.0.1", "::1", "host.docker.internal"})):
        raise RuntimeError("Managed AI configuration is unavailable")
    try:
        response = httpx.get(base + "/internal/ai-configuration", headers={"X-Worker-Api-Key": worker_key, "X-Correlation-Id": get_correlationId()}, timeout=10, follow_redirects=False, trust_env=False)
        # Only availability failures permit waiting; invalid authentication remains fatal.
        if response.status_code == 503:
            raise ManagedAiConfigurationPending("Managed AI configuration is not ready")
        response.raise_for_status()
        body = response.json()
        if body.get("ok") is not True:
            raise ValueError()
        data = body["data"]
        routes, roles, fallbacks = parse_model_routes(yaml.safe_dump(data["routes"]), providers)
        connections = {c["id"]: c for c in data["connections"] if c["enabled"]}
        models = {m["id"]: m for m in data["models"] if m["enabled"]}
        transports: dict[str, dict[str, Any]] = {}
        for route_id, route in routes.items():
            connection = connections[models[route_id]["connectionId"]]
            if not isinstance(connection["apiKey"], str) or not connection["apiKey"]:
                raise ValueError()
            if connection["protocol"].lower() != route["protocol"]:
                raise ValueError()
            # Native constructors take a per-instance key and base URL; no process-wide env mutation is used.
            transport: dict[str, Any] = {"api_key": connection["apiKey"], "max_retries": NO_SDK_RETRY_MAX_RETRIES[route["provider"]]}
            # All installed native clients expose base_url; deprecated Gemini client_options would silently lose endpoint binding.
            transport["base_url"] = connection["baseUrl"]
            transports[route_id] = transport
        return ModelRoutes(routes, roles, fallbacks, transports)
    except (ManagedAiConfigurationPending, httpx.TransportError):
        # Never retain HTTP exception chains containing credential-bearing request objects.
        raise ManagedAiConfigurationPending("Managed AI configuration is not ready") from None
    except Exception:
        # Exception chains may contain HTTP headers or response fragments: do not expose them to logs.
        raise RuntimeError("Managed AI configuration is unavailable") from None


async def wait_for_managed_ai_configuration() -> None:
    """Business purpose: Keep a newly deployed runtime alive until Admin configuration is available.

    Business rules:
    - Only SERVER mode waits; authentication, malformed bundles and other failures remain fatal.
    - Waiting makes internal configuration reads only, with no model calls or wallet changes.
    Execution flow:
    1. Read the managed routes before importing the agent or starting execution recovery.
    2. Retry explicit availability failures every fifteen seconds, stopping immediately on success.
    Failure cases:
    - Non-availability errors propagate; cancellation interrupts the asynchronous wait.
    Side effects:
    - Reads the internal API and emits credential-free waiting/ready logs.
    """
    if os.getenv("AI_CONFIGURATION_SOURCE", "FILE").strip().upper() != "SERVER":
        return
    from model_policy import _PROVIDERS

    log = logging.getLogger(__name__)
    while True:
        try:
            # Offload the bounded HTTP read so startup cancellation remains responsive.
            await asyncio.to_thread(load_managed_model_routes, tuple(_PROVIDERS))
            log.info("AI_CONFIGURATION_READY")
            return
        except ManagedAiConfigurationPending:
            log.warning("AI_CONFIGURATION_WAITING retry_in_seconds=15")
            await asyncio.sleep(15)
