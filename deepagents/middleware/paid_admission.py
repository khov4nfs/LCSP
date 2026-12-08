"""Shared fail-closed model policy and request admission rules.

Policies are trusted, independently reviewed configuration, pinned by digest in
the immutable run envelope. NestJS owns the durable run budget; isolated legacy
tests import their SQLite adapter from legacy_sqlite.run_admission explicitly.
"""
from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
import hashlib
import json
from pathlib import Path
from typing import Annotated, Any, Generator, Literal

from pydantic import BaseModel, ConfigDict, Field

from middleware.failure_policy import PaidAdmissionError

UInt = Annotated[int, Field(strict=True, ge=0, le=10**12)]
Positive = Annotated[int, Field(strict=True, gt=0, le=10**12)]
Digest = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


def fingerprint(value: dict) -> str:
    """Fingerprint canonical, secret-free configuration or usage evidence.

    Business purpose: Bind an evaluation envelope or usage identity to canonical secret-free content.

    Business rules:
    - Canonical JSON sorts keys and uses compact separators; the digest does not establish the truth of a provider charge policy.
    Execution flow:
    1. Serialize the supplied configuration or evidence and return SHA-256.
    Failure cases:
    - Non-serializable values propagate failure; no replacement envelope identity is generated.
    Side effects:
    - Pure hashing; no journal or provider interaction.
    """
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


class TokenPolicy(BaseModel):
    """Pinned technical token allowances; these do not guarantee a provider charge."""
    model_config = ConfigDict(extra="forbid", frozen=True)
    route_id: str = Field(min_length=1, max_length=100)
    route_fingerprint: Digest
    credential_fingerprint: Digest
    endpoint_fingerprint: Digest
    sdk_fingerprint: Digest
    provider: str = Field(min_length=1, max_length=40)
    protocol: Literal["anthropic", "openai", "google_genai"]
    model: str = Field(min_length=1, max_length=200)
    valid_from: Positive
    expires_at: Positive
    input_upper_bound: Positive
    output_upper_bound: Positive


class ChargePolicy(TokenPolicy):
    """Optional independently verified all-charge contract; unchanged schema-2 semantics."""
    evidence_url: str = Field(pattern=r"^https://", max_length=1000)
    evidence_sha256: Digest
    verified_by: str = Field(min_length=1, max_length=100)
    valid_from: Positive
    expires_at: Positive
    coverage: Literal["ALL_CHARGES_AND_PROVIDER_HARD_TOKEN_LIMITS"]
    currency: Literal["USD"] = "USD"
    input_upper_bound: Positive
    output_upper_bound: Positive
    input_rate: UInt
    cache_read_rate: UInt
    cache_write_rate: UInt
    output_rate: UInt
    reasoning_rate: UInt
    fixed_charge: UInt
    minimum_charge: UInt
    rounding_quantum: Positive

    def charge(self, input_tokens, cached, written, output, reasoning):
        """Business purpose: Calculate a provider charge under an independently verified pinned tariff.

        Business rules:
        - Charge disjoint input/cache buckets and split output into visible and reasoning parts; apply the tariff's minimum and rounding quantum.
        Execution flow:
        1. Sum fixed and token charges.
        2. Apply the minimum charge and round upward to the required quantum.
        Failure cases:
        - The caller validates usage completeness and bucket consistency; invalid arithmetic inputs propagate instead of assuming zero.
        Side effects:
        - Pure tariff calculation; does not settle or bill an attempt.
        """
        subtotal = (self.fixed_charge + input_tokens * self.input_rate
                    + cached * self.cache_read_rate + written * self.cache_write_rate
                    + (output - reasoning) * self.output_rate + reasoning * self.reasoning_rate)
        subtotal = max(subtotal, self.minimum_charge)
        return ((subtotal + self.rounding_quantum - 1) // self.rounding_quantum) * self.rounding_quantum

    def exposure(self):
        """Business purpose: Reserve a conservative maximum charge for a permitted physical provider attempt.

        Business rules:
        - Use the largest allowed input and output category rates, declared token bounds, fixed/minimum charge and upward rounding.
        Execution flow:
        1. Calculate worst-case input/output charge from verified policy bounds.
        2. Apply the minimum and rounding quantum.
        Failure cases:
        - This calculation relies on the pinned policy's verification; it cannot prove the provider honors those bounds.
        Side effects:
        - Pure exposure calculation; creates no admission or provider call.
        """
        input_rate = max(self.input_rate, self.cache_read_rate, self.cache_write_rate)
        output_rate = max(self.output_rate, self.reasoning_rate)
        subtotal = max(self.fixed_charge + self.input_upper_bound * input_rate
                       + self.output_upper_bound * output_rate, self.minimum_charge)
        return ((subtotal + self.rounding_quantum - 1) // self.rounding_quantum) * self.rounding_quantum


class RunBudget(BaseModel):
    """One immutable run envelope. Constructing one does not authorize inference."""
    model_config = ConfigDict(extra="forbid", frozen=True)
    schema_version: Literal[2]
    run_id: str = Field(min_length=1, max_length=200)
    candidate_sha: Annotated[str, Field(pattern=r"^[a-f0-9]{40}$")]
    model_routes_sha256: Digest
    credential_salt: Digest
    valid_from: Positive
    expires_at: Positive
    maximum_calls: UInt
    maximum_input_tokens: UInt
    maximum_output_tokens: UInt
    maximum_charge_nano_usd: UInt
    policies: tuple[ChargePolicy, ...]


class TokenRunBudget(BaseModel):
    """Call/token governance independent of reference pricing or private billing."""
    model_config = ConfigDict(extra="forbid", frozen=True)
    schema_version: Literal[3]
    run_id: str = Field(min_length=1, max_length=200)
    candidate_sha: Annotated[str, Field(pattern=r"^[a-f0-9]{40}$")]
    model_routes_sha256: Digest
    credential_salt: Digest
    valid_from: Positive
    expires_at: Positive | None = None
    maximum_calls: UInt | None = None
    maximum_input_tokens: UInt | None = None
    maximum_output_tokens: UInt | None = None
    maximum_total_tokens: UInt | None = None
    policies: tuple[TokenPolicy, ...]


class UnrestrictedRunBudget(TokenRunBudget):
    """Explicit paid-evaluation authorization with accounting and provider constraints, without aggregate ceilings."""
    schema_version: Literal[4]
    mode: Literal["UNRESTRICTED"]
    paid_inference_approved: Literal[True]
    approval_reference: str = Field(min_length=1, max_length=2000)
    expires_at: None = None
    maximum_calls: None = None
    maximum_input_tokens: None = None
    maximum_output_tokens: None = None
    maximum_total_tokens: None = None


def parse_run_budget(value: dict) -> RunBudget | TokenRunBudget | UnrestrictedRunBudget:
    """Business purpose: Validate an immutable evaluation envelope using its declared governance schema.

    Business rules:
    - Schema 3 is token-only and schema 4 explicitly unrestricted; other schema values are validated against the schema-2 financial envelope.
    Execution flow:
    1. Select the declared envelope model and validate all fields through its frozen schema.
    Failure cases:
    - Unrecognized versions, malformed fields or unsupported properties fail model validation; construction never authorizes inference by itself.
    Side effects:
    - Pure envelope parsing; no journal writes or model dispatch.
    """
    model = {3: TokenRunBudget, 4: UnrestrictedRunBudget}.get(value.get("schema_version"), RunBudget)
    return model.model_validate(value)








def route_fingerprint(route) -> str:
    """Business purpose: Bind admission policy to one configured provider route and its options.

    Business rules:
    - Route identity includes provider, protocol, physical model and options; model name alone cannot identify the policy.
    Execution flow:
    1. Build the route identity payload and return its canonical fingerprint.
    Failure cases:
    - Malformed or non-serializable route configuration propagates; no fallback route is selected here.
    Side effects:
    - Pure route hashing; no credentials are exposed or provider contacted.
    """
    return fingerprint({"routeId": route.route_id, "provider": route.provider, "protocol": route.protocol,
                        "model": route.model, "options": route.options})


_TEST_SCRIPTED_MODEL_REGISTRY: ContextVar[dict[int, dict[str, Any]] | None] = ContextVar(
    "test_scripted_model_registry", default=None
)


@contextmanager
def isolated_test_scripted_models() -> Generator[None, None, None]:
    """Test fixture context: enables registration of verified test scripted models.

    In production, this context is never entered and the registry remains None,
    making it impossible for any production model to be treated as a test double.

    Business purpose: Isolate scripted model test doubles so test-only identity cannot leak into production.

    Business rules:
    - Activate an in-memory dictionary scoped to the current context.
    - Reset the context on exit so subsequent calls or concurrent turns remain strictly production-governed.

    Execution flow:
    1. Set a new empty dictionary into the registry ContextVar.
    2. Yield control to the caller/test.
    3. Reset the ContextVar back to its previous value.

    Failure cases:
    - Context cleanup always restores the previous token even if an exception occurs.

    Side effects:
    - Mutates the thread/async ContextVar for the duration of the context.
    """
    token = _TEST_SCRIPTED_MODEL_REGISTRY.set({})
    try:
        yield
    finally:
        _TEST_SCRIPTED_MODEL_REGISTRY.reset(token)


def register_test_scripted_model(
    model: Any,
    route_id: str,
    *,
    credential_salt: str,
    credential_token: str = "test-scripted-credential-token",
    endpoint: str = "http://localhost:test-endpoint",
) -> dict[str, Any]:
    """Register an explicitly verified test-only scripted model within an active test context.

    Business purpose: Allow legitimate offline test doubles to participate in admission integration tests without trusting arbitrary object attributes in production.

    Business rules:
    - Can only be called when isolated_test_scripted_models() is active in the current context.
    - The route_id must be registered in model_routes.yaml with verified positive integer token bounds.

    Execution flow:
    1. Verify that the test registry ContextVar is active; fail closed otherwise.
    2. Load model_routes.yaml and verify route_id is registered.
    3. Validate route options (context_window_tokens, max_output_tokens) as positive integers.
    4. Compute salted credential fingerprint and endpoint hash.
    5. Store the verified identity in the registry keyed by id(model) and return it.

    Failure cases:
    - Inactive test registry raises PaidAdmissionError('TEST_REGISTRY_INACTIVE').
    - Unregistered route raises PaidAdmissionError('UNBOUND_MODEL_ROUTE').
    - Missing or non-positive bounds raise PaidAdmissionError('UNVERIFIED_PROVIDER_BOUNDS').

    Side effects:
    - Adds an entry to the test registry in the current ContextVar scope; does not perform network or disk writes.
    """
    registry = _TEST_SCRIPTED_MODEL_REGISTRY.get()
    if registry is None:
        raise PaidAdmissionError("TEST_REGISTRY_INACTIVE", "test registry not active in this context")
    from model_policy import load_model_routes
    routes_obj = load_model_routes()
    if route_id not in routes_obj.routes:
        raise PaidAdmissionError("UNBOUND_MODEL_ROUTE", route_id)
    cfg = routes_obj.config(route_id)
    prof = getattr(model, "profile", None)
    in_b = cfg.options.get("context_window_tokens")
    out_b = cfg.options.get("max_output_tokens")
    if in_b is None and isinstance(prof, dict):
        in_b = prof.get("max_input_tokens")
    if out_b is None and isinstance(prof, dict):
        out_b = prof.get("max_output_tokens")
    if not isinstance(in_b, int) or in_b <= 0 or not isinstance(out_b, int) or out_b <= 0:
        raise PaidAdmissionError("UNVERIFIED_PROVIDER_BOUNDS", route_id)

    ident = {
        "route_id": cfg.route_id,
        "route_fingerprint": route_fingerprint(cfg),
        "credential_fingerprint": hashlib.pbkdf2_hmac(
            "sha256", credential_token.encode(), bytes.fromhex(credential_salt), 600000
        ).hex(),
        "endpoint_fingerprint": hashlib.sha256(endpoint.encode()).hexdigest(),
        "sdk_fingerprint": "0" * 64,
        "provider": cfg.provider,
        "protocol": cfg.protocol,
        "model": cfg.model,
        "input_upper_bound": in_b,
        "output_upper_bound": out_b,
    }
    registry[id(model)] = ident
    return ident


def request_identity(model, credential_salt: str) -> dict:
    """Bind billing policy to the actual native client, endpoint and credential.

    Business purpose: Bind admission to the actual native client, account credential, endpoint and SDK versions.

    Business rules:
    - The model must carry a configured route and match its native protocol/model; sync and async clients must share the observable account endpoint.
    - Arbitrary synthetic attributes on the model are never trusted in production.
    - Test doubles are accepted only when explicitly registered within an active isolated_test_scripted_models() context.
    - Credentials remain salted fingerprints and never appear in the returned identity.

    Execution flow:
    1. Check if an isolated test double registry is active and holds this exact model instance.
    2. Inspect the supported native client and verify transport/account consistency against registered routes.
    3. Derive route, credential, endpoint and installed SDK fingerprints.
    4. Return the observable provider/protocol/model identity.

    Failure cases:
    - Unbound route/account, unobservable transport or inconsistent client identity raises PaidAdmissionError before admission; missing package metadata propagates.

    Side effects:
    - Reads in-process client configuration and package versions; performs no network request or persistent write.
    """
    registry = _TEST_SCRIPTED_MODEL_REGISTRY.get()
    if registry is not None and id(model) in registry:
        return dict(registry[id(model)])

    from langchain_anthropic import ChatAnthropic
    from langchain_openai import ChatOpenAI
    from langchain_google_genai import ChatGoogleGenerativeAI
    from model_policy import model_route_config, load_model_routes
    from importlib.metadata import version
    import anthropic._base_client as anthropic_client

    route = model_route_config(model)
    if route is None:
        raise PaidAdmissionError("UNBOUND_MODEL_ROUTE", "unknown")

    routes_obj = load_model_routes()
    if route.route_id not in routes_obj.routes:
        raise PaidAdmissionError("UNBOUND_MODEL_ROUTE", route.route_id)
    reg_cfg = routes_obj.config(route.route_id)
    if route_fingerprint(route) != route_fingerprint(reg_cfg):
        raise PaidAdmissionError("FORGED_ROUTE_IDENTITY", route.route_id)

    if isinstance(model, ChatAnthropic) and route.protocol == "anthropic":
        key, endpoint = model._client.api_key, str(model._client.base_url).rstrip("/")
        if model.model != route.model or model._async_client.api_key != key or str(model._async_client.base_url).rstrip("/") != endpoint:
            raise PaidAdmissionError("UNBOUND_ACCOUNT", "unknown")
        single = model.max_retries == 0 and model._client.max_retries == 0 and model._async_client.max_retries == 0
    elif isinstance(model, ChatOpenAI) and route.protocol == "openai":
        key, endpoint = model.root_client.api_key, str(model.root_client.base_url).rstrip("/")
        if model.model_name != route.model or model.root_async_client.api_key != key or str(model.root_async_client.base_url).rstrip("/") != endpoint:
            raise PaidAdmissionError("UNBOUND_ACCOUNT", "unknown")
        single = model.max_retries == 0 and model.root_client.max_retries == 0 and model.root_async_client.max_retries == 0
    elif isinstance(model, ChatGoogleGenerativeAI) and route.protocol == "google_genai":
        key = model.client._api_client.api_key
        endpoint = str(model.client._api_client._http_options.base_url).rstrip("/")
        if model.model != route.model:
            raise PaidAdmissionError("UNBOUND_MODEL_ROUTE", "unknown")
        single = model.max_retries == 1 and not model.client.vertexai
    else:
        raise PaidAdmissionError("UNOBSERVABLE_TRANSPORT", "unknown")
    if not single:
        raise PaidAdmissionError("SDK_RETRIES_UNBOUNDED", "unknown")
    raw = key.get_secret_value() if hasattr(key, "get_secret_value") else key
    if not isinstance(raw, str) or not raw or endpoint == "None":
        raise PaidAdmissionError("UNBOUND_ACCOUNT", "unknown")
    anthropic_http = getattr(anthropic_client, "httpx2", None) or getattr(anthropic_client, "httpx")
    packages = {"anthropic": ("langchain-anthropic", "anthropic", anthropic_http.__name__),
                "openai": ("langchain-openai", "openai", "httpx"),
                "google_genai": ("langchain-google-genai", "google-genai", "httpx")}
    return {"route_id": route.route_id, "route_fingerprint": route_fingerprint(route),
            "provider": route.provider, "protocol": route.protocol, "model": route.model,
            "credential_fingerprint": hashlib.pbkdf2_hmac("sha256", raw.encode(), bytes.fromhex(credential_salt), 600000).hex(),
            "endpoint_fingerprint": hashlib.sha256(endpoint.encode()).hexdigest(),
            "sdk_fingerprint": fingerprint({name: version(name) for name in packages[route.protocol]})}


def prepare_admitted_request(admission: Any, request, attempt_id: str, agent_role: str):
    """Pin native caps/retry settings and reserve the full verified provider bounds.

    Business purpose: Pin the observable request options and reserve its verified provider bounds before bounded dispatch.

    Business rules:
    - The routes file must match the immutable envelope and the native transport/options must remain observable.
    - Route input/output bounds are operator declarations that are trustworthy only when backed by documented provider capabilities and verified at transport.
    - The active output cap cannot exceed its verified policy; bounded Google transport allows one physical request and disables automatic function calls.
    - Arbitrary synthetic identity attributes are ignored; test doubles are admitted only through the isolated test registry.

    Execution flow:
    1. Derive the native request identity and detect changed routes or unbounded options.
    2. Validate that the model matches a pre-authorized policy and that request options do not exceed verified upper bounds.
    3. Persist admission or denial for this physical attempt.
    4. Apply protocol-specific native options and return the admitted request.

    Failure cases:
    - Identity, configuration, credential mismatch or option failures persist a denial through admission; no request is dispatched on rejection.

    Side effects:
    - Writes the admission ledger and returns a native request override; does not invoke the model.
    """
    from model_policy import DEFAULT_ROUTES_FILE, ROUTES_FILE_ENV
    import os

    identity, reason = {}, None
    try:
        identity = request_identity(request.model, admission.budget.credential_salt)
    except PaidAdmissionError as error:
        reason = error.reason
    except (AttributeError, TypeError, ValueError):
        reason = "UNOBSERVABLE_TRANSPORT"
    identity["agent_role"] = agent_role
    config = Path(os.environ.get(ROUTES_FILE_ENV) or DEFAULT_ROUTES_FILE)
    try:
        if hashlib.sha256(config.read_bytes()).hexdigest() != admission.budget.model_routes_sha256:
            reason = "ROUTES_CHANGED"
    except OSError:
        reason = "ROUTES_UNAVAILABLE"
    if any(getattr(request.model, name, None) for name in ("model_kwargs", "extra_body", "http_options")):
        reason = reason or "UNOBSERVABLE_TRANSPORT"
    if getattr(request.model, "n", 1) not in (None, 1):
        reason = reason or "UNBOUNDED_REQUEST_OPTIONS"
    protocol = identity.get("protocol")
    parameter = "max_output_tokens" if protocol == "google_genai" else "max_tokens"
    settings = getattr(request, "model_settings", None) or {}

    # Strict request-options validation:
    # No transport, alternative cap, reasoning or call-time HTTP override can
    # replace the frozen route's charging/retry contract in bounded mode.
    registry = _TEST_SCRIPTED_MODEL_REGISTRY.get()
    is_test_double = registry is not None and id(request.model) in registry
    if not is_test_double:
        if set(settings) - {parameter} or type(settings.get(parameter)) is not int or settings.get(parameter, 0) <= 0:
            reason = reason or "UNBOUNDED_REQUEST_OPTIONS"

    policy = next((p for p in admission.budget.policies if (p.route_id, p.credential_fingerprint)
                   == (identity.get("route_id"), identity.get("credential_fingerprint"))), None)
    if policy is None:
        reason = reason or ("UNKNOWN_TOKEN_POLICY" if isinstance(admission.budget, TokenRunBudget) else "UNKNOWN_TARIFF")
    elif settings.get(parameter, 0) > policy.output_upper_bound:
        reason = reason or "OUTPUT_BOUND_UNVERIFIED"
    if not hasattr(request, "override"):
        reason = reason or "UNBOUNDED_REQUEST_OPTIONS"
    admission.admit(attempt_id, identity, reason=reason)
    if protocol == "google_genai":
        # Google uses total attempts, not retry count: 1 means one physical request.
        request = request.override(model_settings={**settings, "max_retries": 1,
                                                   "candidate_count": 1,
                                                   "automatic_function_calling": {"disable": True}})
    elif protocol == "openai":
        request = request.override(model_settings={**settings, "n": 1})
    return request
