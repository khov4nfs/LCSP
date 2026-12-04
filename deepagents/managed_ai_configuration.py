"""Internal NestJS adapter for Admin-managed model configuration; never caches secrets on disk."""
from __future__ import annotations
import os
from typing import Any
from urllib.parse import urlparse
import httpx
import yaml
from provider_credentials import NO_SDK_RETRY_MAX_RETRIES
from model_routes_config import parse_model_routes
from tools.common.capabilities.platform.correlation import get_correlationId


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
    except Exception:
        # Exception chains may contain HTTP headers or response fragments: do not expose them to logs.
        raise RuntimeError("Managed AI configuration is unavailable") from None
