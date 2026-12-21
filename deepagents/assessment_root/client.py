"""Worker HTTP adapter for the Assessment Root tool plane (``/internal/assessment-runtime``).

Identity is never supplied by the agent: the API issues ``threadId``/``executionId`` and a
lease at claim time, and every later call presents only that lease. Problem metadata is kept
(unlike the generic callback client) because DecisionValidator failures are the model's
correction feedback.
"""

from __future__ import annotations

import time
import uuid
from typing import Any
from urllib.parse import quote

import httpx

WORKER_KEY_HEADER = "x-worker-api-key"
LEASE_HEADER = "x-assessment-lease"
CORRELATION_HEADER = "x-correlation-id"

_SENSITIVE_PROBLEM_META_KEYS = frozenset(
    {
        "assessmentlease",
        "leasetoken",
        "workerapikey",
        "workerkey",
        "xassessmentlease",
        "xworkerapikey",
    }
)


def _safe_problem_meta(
    meta: dict[str, Any],
    *,
    sensitive_values: tuple[str | None, ...],
) -> dict[str, Any]:
    """Business purpose: Preserve safe correction feedback without reflecting worker credentials to callers.

    Business rules:
    - Retain only scalar metadata used by governed validation feedback.
    - Reject authentication-shaped keys and values equal to this client's worker key or lease token.

    Execution flow:
    1. Normalize each metadata key for a format-independent sensitive-name comparison.
    2. Keep safe scalar entries whose value is not one of the active client credentials.

    Failure cases:
    - Nested values and secret-shaped entries are omitted instead of serialized or partially exposed.

    Side effects:
    - Pure filtering only; it does not mutate the upstream problem payload or client credentials.
    """
    secrets = {value for value in sensitive_values if value}
    safe: dict[str, Any] = {}
    for key, value in meta.items():
        normalized_key = "".join(character for character in key.lower() if character.isalnum())
        if any(secret in key for secret in secrets) or normalized_key in _SENSITIVE_PROBLEM_META_KEYS:
            continue
        if not isinstance(value, (str, int, float, bool, type(None))):
            continue
        # Exact checks are insufficient when an upstream error embeds a credential
        # inside diagnostic text; omit the complete field rather than partially expose it.
        if value in secrets or (
            isinstance(value, str) and any(secret in value for secret in secrets)
        ):
            continue
        safe[key] = value
    return safe


class AssessmentApiError(Exception):
    """A rejected governed call. ``code`` is the stable problem code; ``meta`` is scalar-only."""

    def __init__(self, status: int, code: str, meta: dict[str, Any] | None = None) -> None:
        super().__init__(f"{code} ({status})")
        self.status = status
        self.code = code
        self.meta = dict(meta or {})

    @property
    def retryable(self) -> bool:
        return self.status >= 500 or self.status == 429


class AssessmentRuntimeClient:
    def __init__(
        self,
        base_url: str,
        worker_key: str,
        *,
        timeout: float = 30.0,
        correlation_id: str | None = None,
    ) -> None:
        self._base = base_url.rstrip("/")
        self._worker_key = worker_key
        self._timeout = timeout
        if correlation_id is not None and (
            not isinstance(correlation_id, str)
            or not correlation_id.strip()
            or correlation_id != correlation_id.strip()
            or len(correlation_id) > 256
            or any(not 0x21 <= ord(character) <= 0x7E for character in correlation_id)
        ):
            # Reject producer-controlled values before httpx turns malformed trace data
            # into an opaque transport failure during claim.
            raise ValueError("correlation_id must be a non-empty HTTP-safe string of at most 256 characters")
        # A runtime client is execution-scoped. Keeping this value immutable lets the main
        # Root flow and heartbeat thread share one trace without a mutable global or lock.
        self._correlation_id = correlation_id or str(uuid.uuid4())
        self._claim_started = False
        self.assessment_id: str | None = None
        self.lease_token: str | None = None

    # ---- transport -----------------------------------------------------------------------------

    def _headers(self, *, with_lease: bool) -> dict[str, str]:
        """Business purpose: Authenticate one governed worker request while preserving its Root trace identity.

        Business rules:
        - Every request carries the configured worker key and this execution's immutable correlation ID.
        - The API-issued lease is included only for operations that require an established claim.

        Execution flow:
        1. Build worker-authentication and correlation headers from execution-scoped client state.
        2. Add the current lease when the caller requests it and a lease has been issued.

        Failure cases:
        - A missing optional lease is not fabricated; the authoritative API rejects calls that require one.

        Side effects:
        - Returns a new header dictionary without logging or mutating worker, lease, or correlation state.
        """
        headers = {
            WORKER_KEY_HEADER: self._worker_key,
            # Transport retries are attempts within the same execution, not new traces.
            CORRELATION_HEADER: self._correlation_id,
        }
        if with_lease and self.lease_token:
            headers[LEASE_HEADER] = self.lease_token
        return headers

    def _call(
        self,
        method: str,
        path: str,
        body: Any = None,
        *,
        with_lease: bool = True,
        params: dict[str, str] | None = None,
    ) -> Any:
        """Business purpose: Transport an Assessment Root operation through the server-governed worker API and return its envelope data.

        Business rules:
        - Use the client's Assessment identity and worker authentication; include its execution lease only when requested.
        - Retry read-only GET/HEAD failures (HTTP 5xx, 429, timeouts and network errors) up to three attempts with exponential backoff.
        - Only a pre-dispatch connection failure can retry a leased finish. Ambiguous writes and all other mutations must not replay.

        Execution flow:
        1. Send the method, body and query with governed headers and the configured timeout.
        2. Back off on transient reads or a refused finish connection. Propagate ambiguous mutations for authoritative recovery.
        3. Parse the JSON envelope, raise AssessmentApiError for non-retryable failures or exhausted retries, then return data.

        Failure cases:
        - A missing acknowledgement preserves the lease. HTTP responses and post-dispatch failures never retry a mutation.
        - Invalid response JSON becomes an empty payload; reported API failures preserve safe scalar correction metadata while removing worker and lease credentials.

        Side effects:
        - Performs an HTTP request whose domain effects are determined by the selected endpoint; reuses the execution correlation header on every attempt.
        """
        url = f"{self._base}/internal/assessment-runtime/{self.assessment_id}{path}"
        # A refused connection cannot have committed /finish. Freeze the lease and
        # correlation ID so reconnecting cannot accidentally settle a newer execution.
        read_only = method.upper() in {"GET", "HEAD"}
        request_headers = self._headers(with_lease=with_lease)
        finishing = method == "POST" and path == "/finish" and bool(request_headers.get(LEASE_HEADER))
        max_attempts = 3 if read_only or finishing else 1
        for attempt in range(max_attempts):
            try:
                response = httpx.request(
                    method,
                    url,
                    json=body,
                    params=params,
                    headers=request_headers,
                    timeout=self._timeout,
                )
                try:
                    payload = response.json()
                except ValueError:
                    payload = {}
                if response.status_code >= 400 or not isinstance(payload, dict) or payload.get("ok") is False:
                    problem = payload.get("problem", {}) if isinstance(payload, dict) else {}
                    raw_meta = problem.get("meta") if isinstance(problem.get("meta"), dict) else {}
                    # Problem metadata is an untrusted reflection surface. Filter both known
                    # credential keys and the live secret values before model-facing handling.
                    safe_meta = _safe_problem_meta(
                        raw_meta,
                        sensitive_values=(self._worker_key, request_headers.get(LEASE_HEADER)),
                    )
                    raw_code = str(problem.get("code") or f"HTTP_{response.status_code}")
                    request_secrets = {
                        value
                        for value in (self._worker_key, request_headers.get(LEASE_HEADER))
                        if value
                    }
                    # Problem codes are reflected in exception strings. Replace an invalid
                    # code that embeds request credentials with the safe HTTP fallback.
                    safe_code = (
                        f"HTTP_{response.status_code}"
                        if any(secret in raw_code for secret in request_secrets)
                        else raw_code
                    )
                    err = AssessmentApiError(
                        response.status_code,
                        safe_code,
                        safe_meta,
                    )
                    if read_only and attempt < max_attempts - 1 and err.retryable:
                        time.sleep(1.0 * (2 ** attempt))
                        continue
                    raise err
                return payload.get("data")
            except (httpx.TimeoutException, httpx.NetworkError) as error:
                # Read/write timeouts may follow a successful commit. Never send those writes twice.
                if not read_only and not (finishing and isinstance(error, (httpx.ConnectError, httpx.ConnectTimeout))):
                    raise
                if attempt < max_attempts - 1:
                    time.sleep(1.0 * (2 ** attempt))
                    continue
                raise

    # ---- lifecycle of one Root execution -------------------------------------------------------

    def claim(self, assessment_id: str) -> dict[str, Any]:
        """Business purpose: Claim the canonical Root only within this native server's physical authority.

        Business rules:
        - The API validates both physical run and incarnation; an old or missing owner cannot reclaim a replacement lease.
        - One client can begin only one claim because its trace identity is immutable and execution-scoped.
        Execution flow:
        1. Bind this client to the Assessment and transmit the native execution context.
        2. Retain only the API-issued lease for subsequent Root operations.
        Failure cases:
        - API ownership, capacity and lifecycle problems propagate without starting investigation.
        - A second claim attempt on the same client fails locally before sending another request.
        Side effects:
        - Requests the existing transactional lease; creates no model call or decision.
        """
        from orchestration.runtime_control import active_runtime_run_id, active_runtime_incarnation_id

        if self._claim_started:
            # Reusing the instance would carry its immutable correlation ID into a distinct
            # execution and could also race with heartbeat state from the first claim.
            raise RuntimeError("AssessmentRuntimeClient is execution-scoped and cannot claim twice")
        self._claim_started = True
        self.assessment_id = assessment_id
        runtime_run_id = active_runtime_run_id.get()
        body = {"runtimeRunId": runtime_run_id} if runtime_run_id else {}
        incarnation_id = active_runtime_incarnation_id.get()
        if incarnation_id:
            body["runtimeIncarnationId"] = incarnation_id
        claim = self._call("POST", "/claim", body, with_lease=False)
        self.lease_token = claim["leaseToken"]
        return claim

    def heartbeat(self) -> dict[str, Any]:
        return self._call("POST", "/heartbeat")

    def finish(self, state: str, *, checkpoint_id: str | None = None, request_ids: list[str] | None = None, control_request_id: str | None = None, recovery_required: bool = False, reason: str | None = None, retry_from_checkpoint: bool = False) -> dict[str, Any]:
        """Business purpose: Settle one leased Root segment, retaining uncertain work for operator recovery.

        Business rules:
        - The API owns transitions and native checkpoint validation; recovery quarantine is permitted only for FAILED.
        - Retry eligibility is advisory and must pass the API billing and checkpoint checks.
        Execution flow:
        1. Submit the terminal state and any checkpoint/control/human bindings with the current lease.
        2. Clear the local token only after the API accepts settlement.
        Failure cases:
        - Stale leases and invalid state/checkpoint combinations propagate without local success.
        Side effects:
        - Settles runtime/event records and optional durable DLQ quarantine; never releases physical occupancy itself.
        """
        body: dict[str, Any] = {"state": state}
        if recovery_required:
            body["recoveryRequired"] = True
        # The API owns the scheduling and rechecks the durable billing receipt.
        if retry_from_checkpoint:
            body["retryFromCheckpoint"] = True
        if checkpoint_id is not None:
            body["checkpointId"] = checkpoint_id
        if request_ids is not None:
            body["requestIds"] = request_ids
        if control_request_id is not None:
            body["controlRequestId"] = control_request_id
        if reason is not None:
            body["reason"] = reason
        result = self._call("POST", "/finish", body)
        self.lease_token = None
        return result

    # ---- reads ---------------------------------------------------------------------------------

    def context(self) -> dict[str, Any]:
        return self._call("GET", "/context")

    def root_control(self) -> dict[str, Any] | None:
        return self._call("GET", "/control")

    def rule_set(self) -> dict[str, Any]:
        return self._call("GET", "/rule-set")

    def rule_decisions(self, rule_id: str, revision: int | None = None) -> dict[str, Any]:
        """Business purpose: Reload one model-authored decision packet for investigation or revision review.

        Business rules:
        - The worker lease scopes the read to this Assessment and pinned Rule Set; omitted revision selects the newest record.
        - Historical states and packet content remain server-owned and are never changed by this read.

        Execution flow:
        1. Encode the rule identifier and, when provided, request its exact decision revision.
        2. Return the bounded server result through the shared authenticated request path.

        Failure cases:
        - Invalid queries, stale leases, API failures and transport errors use the existing request failure behavior.

        Side effects:
        - Read-only HTTP retrieval; no decisions, evidence, facts or revision caches are changed.
        """
        return self._call("GET", f"/decisions/{quote(rule_id, safe='')}",
                          params={"revision": str(revision)} if revision is not None else None)

    def legal_source_text(self, document_id: str, locator: str) -> dict[str, Any]:
        """One provision of the Legal Source Version the pinned rule set was prepared from.

        Business purpose: Retrieve a provision from the Legal Source Version pinned by this Assessment's Rule Set.

        Business rules:
        - Send document identity and locator to the leased server endpoint; the server owns pin and authorization validation.

        Execution flow:
        1. Issue the governed GET request for the specified document and locator and return its legal-source payload.

        Failure cases:
        - Missing provisions, stale leases and other HTTP or transport failures propagate through the shared client.

        Side effects:
        - Read-only HTTP retrieval; no legal interpretation or source mutation occurs.
        """
        return self._call("GET", "/legal-source/text", params={"documentId": document_id, "locator": locator})

    def legal_source_search(self, query: str) -> dict[str, Any]:
        """Keyword search over that same pinned Legal Source Version.

        Business purpose: Search legal text within the Legal Source Version pinned to this Assessment.

        Business rules:
        - The server constrains the search to the Assessment pins; a search result does not establish legal applicability.

        Execution flow:
        1. Send the query to the governed pinned-source search endpoint and return its result.

        Failure cases:
        - API validation, authentication and transport failures propagate through the shared request path.

        Side effects:
        - Read-only HTTP search without changing legal sources, facts or decisions.
        """
        return self._call("GET", "/legal-source/search", params={"query": query})

    # ---- governed writes -----------------------------------------------------------------------

    def post_evidence(self, body: dict[str, Any]) -> dict[str, Any]:
        return self._call("POST", "/evidence", body)

    def post_fact(self, body: dict[str, Any]) -> dict[str, Any]:
        return self._call("POST", "/facts", body)

    def start_investigation(self, assessment_rule_id: str) -> dict[str, Any]:
        return self._call("POST", "/investigations", {"assessmentRuleId": assessment_rule_id})

    def post_decision(self, body: dict[str, Any]) -> dict[str, Any]:
        return self._call("POST", "/decisions", body)

    def post_human_request(self, body: dict[str, Any]) -> dict[str, Any]:
        return self._call("POST", "/human-requests", body)

    def post_human_requests_batch(self, body: dict[str, Any]) -> dict[str, Any]:
        """Business purpose: Transport an atomic batch of human resolution requests to the governed API.

        Business rules:
        - The batch must contain between 1 and 20 requests anchored to valid criteria or conditions.
        - The request is a mutation sent with current execution lease and case revision authority.

        Execution flow:
        1. Dispatch POST /human-requests/batch with worker auth and lease headers.
        2. Unmarshal the server response envelope and return created or replayed request records.

        Failure cases:
        - Validation errors, revision conflicts, or lease expiration raise AssessmentApiError.

        Side effects:
        - Persists human requests in the API database and triggers state transitions.
        """
        return self._call("POST", "/human-requests/batch", body)

    def report_unresolvable_human_fact(self, body: dict[str, Any]) -> dict[str, Any]:
        return self._call("POST", "/human-fact-unresolvable", body)

    def request_finalization(self, body: dict[str, Any] | None = None) -> dict[str, Any]:
        """Business purpose: Initiate or complete the authoritative risk phase and enter finalization on the API.

        Business rules:
        - Sends an empty body to start or reload a phase token, or submits the full reasoned risk packet with its token.

        Execution flow:
        1. Forward the optional risk assessment payload via POST `/finalization` to the API server.
        2. Return the server response containing phase token state or finalization transition status.

        Failure cases:
        - Raises `AssessmentApiError` when the server rejects stale tokens, missing findings, or unauthorized transitions.

        Side effects:
        - Calls the API finalization endpoint, which persists server-owned risk phase state in PostgreSQL.
        """
        return self._call("POST", "/finalization", body or {})

    def post_final_report(self, body: dict[str, Any]) -> dict[str, Any]:
        return self._call("POST", "/final-report", body)

    def post_activity(self, body: dict[str, Any]) -> dict[str, Any]:
        return self._call("POST", "/activity", body)
