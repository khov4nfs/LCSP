"""Server-backed recovery orchestration for paid model invocations.

Business purpose:
Recover encrypted capability envelopes from NestJS after worker crashes and settle through
POST /internal/billing/usage/settle without redispatching the provider.

Business rules:
- The recovery adapter supplies authenticated ciphertext bound to admission, invocation, and run IDs.
- Settled usage or explicit completed PRICING_PENDING/USAGE_PENDING acknowledgement removes capability recovery; the server retains financial evidence.
- OUTCOME_UNKNOWN responses retain the envelope even when physical capacity is released; slot release is not financial settlement.
- Structured quota refusal evidence replays the exact nonbillable callback; absent usage/refusal evidence reports OUTCOME_UNKNOWN.

Execution flow:
1. Resolve the server-backed recovery adapter.
2. Read pending admissions and verified usage evidence after worker restart.
3. Settle or cancel each invocation through the internal billing API without provider redispatch.
4. Remove admission recovery material only after terminal server confirmation.

Failure cases:
- Missing API authority, invalid evidence, or transport errors fail closed.
- Corrupted ciphertext fails closed through the selected recovery adapter.

Side effects:
- Calls internal billing APIs and never opens a worker-local recovery database.
"""
from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from middleware.envelope_encryption import EnvelopeCryptoStartupError, WorkerEnvelopeKeyring




def response_replay_ready(response: Any) -> bool:
    """Business purpose: Recognize the server's acknowledgement that completed provider work may be replayed.

    Business rules:
    - A released slot alone is insufficient; only settlement or explicit PRICING_PENDING/USAGE_PENDING qualifies.
    - Pricing pending is physical completion, not financial settlement or a zero-price assertion.
    Execution flow:
    1. Validate the acknowledgement object. 2. Require released concurrency and an approved completed outcome.
    Failure cases:
    - Missing, unknown or contradictory acknowledgement returns false and retains recovery evidence.
    Side effects:
    - Pure classification without provider requests or persistence.
    """
    # The server retains pricing evidence; the worker may checkpoint the existing answer without redispatch.
    return isinstance(response, dict) and response.get("slotReleased") is True and (
        response.get("settled") is True or (
            response.get("state") in {"PRICING_PENDING", "USAGE_PENDING"} and response.get("settled") is False
        )
    )


def extract_verified_token_evidence(usage_source: Any) -> dict[str, int] | None:
    """Business purpose: Extract and validate complete provider token usage evidence across normal and recovery paths.

    Business rules:
    - Both inputTokens (or input_tokens) and outputTokens (or output_tokens) must be explicitly present.
    - Token counts must be non-negative integers or numeric strings.
    - At least one token count must be strictly greater than 0.
    - Missing or malformed buckets return None so they cannot become a billable receipt. Explicit completed answers may await usage; unknown outcomes remain held.

    Execution flow:
    1. Inspect dict or response object for input and output token keys.
    2. Validate types and value constraints (non-negative integers).
    3. Calculate total tokens as sum or provided total.
    4. Flatten nested containers and extract priced cache and reasoning token buckets.
    5. Return normalized dictionary or None if incomplete.

    Failure cases:
    - Missing fields, None values, negative numbers, or non-integer types return None.

    Side effects:
    - Pure computation; no database or network side effects.
    """
    # Why: Prevent underbilling where omitted provider tokens default to 0 and get settled as COMPLETED.
    # How: Require explicit presence of both input and output buckets as non-negative ints with total > 0.
    # Invariants & Constraints: Incomplete evidence never fabricates a receipt; only a separate durable completion marker can release a missing-usage slot.
    if not isinstance(usage_source, dict):
        if hasattr(usage_source, "usage_metadata") or hasattr(usage_source, "response_metadata"):
            usage_dict = getattr(usage_source, "usage_metadata", None)
            resp_meta = getattr(usage_source, "response_metadata", None)
            combined: dict[str, Any] = {}
            if isinstance(usage_dict, dict):
                combined.update(usage_dict)
            if isinstance(resp_meta, dict):
                tok_usage = resp_meta.get("token_usage") or resp_meta.get("usage")
                if isinstance(tok_usage, dict):
                    combined.update(tok_usage)
                else:
                    combined.update(resp_meta)
            usage_source = combined
        else:
            return None

    raw_input = usage_source.get("input_tokens") if "input_tokens" in usage_source else usage_source.get("inputTokens")
    raw_output = usage_source.get("output_tokens") if "output_tokens" in usage_source else usage_source.get("outputTokens")

    if raw_input is None or raw_output is None:
        return None
    if isinstance(raw_input, bool) or isinstance(raw_output, bool):
        return None

    parsed_input: int | None = None
    if isinstance(raw_input, int) and raw_input >= 0:
        parsed_input = raw_input
    elif isinstance(raw_input, str) and raw_input.strip().isdigit():
        parsed_input = int(raw_input.strip())
    else:
        return None

    parsed_output: int | None = None
    if isinstance(raw_output, int) and raw_output >= 0:
        parsed_output = raw_output
    elif isinstance(raw_output, str) and raw_output.strip().isdigit():
        parsed_output = int(raw_output.strip())
    else:
        return None

    if parsed_input == 0 and parsed_output == 0:
        return None

    raw_total = usage_source.get("total_tokens") if "total_tokens" in usage_source else usage_source.get("totalTokens")
    parsed_total: int | None = None
    if raw_total is not None and not isinstance(raw_total, bool):
        if isinstance(raw_total, int) and raw_total >= 0:
            parsed_total = raw_total
        elif isinstance(raw_total, str) and raw_total.strip().isdigit():
            parsed_total = int(raw_total.strip())

    if parsed_total is not None and parsed_total >= (parsed_input + parsed_output):
        total_tokens = parsed_total
    else:
        total_tokens = parsed_input + parsed_output

    evidence: dict[str, int] = {
        "inputTokens": parsed_input,
        "outputTokens": parsed_output,
        "totalTokens": total_tokens,
    }

    # Rationale ("Why"): Unpack all nested token detail containers so priced buckets are not silently dropped.
    # Mechanism ("How"): Flatten response_metadata, token_usage, details, and nested input/output token detail dicts.
    # Invariants & Constraints: Keeps only non-negative numeric bucket values.
    flat_meta = dict(usage_source)
    for container_key in (
        "response_metadata",
        "token_usage",
        "usage",
        "usage_metadata",
        "details",
        "input_token_details",
        "output_token_details",
        "prompt_tokens_details",
        "completion_tokens_details",
        "cache_creation",
    ):
        sub = flat_meta.get(container_key)
        if isinstance(sub, dict):
            flat_meta.update(sub)
            for inner_k in (
                "token_usage",
                "usage",
                "details",
                "prompt_tokens_details",
                "completion_tokens_details",
                "input_token_details",
                "output_token_details",
            ):
                inner_sub = sub.get(inner_k)
                if isinstance(inner_sub, dict):
                    flat_meta.update(inner_sub)

    # Extract priced token buckets from flattened metadata
    bucket_definitions = (
        (
            "cachedInputTokens",
            (
                "cachedInputTokens",
                "cached_input_tokens",
                "cache_read_input_tokens",
                "cache_read",
                "cached_tokens",
                "cache_read_tokens",
                "cached_content_token_count",
                "cachedContentTokenCount",
            ),
        ),
        (
            "cacheWriteTokens",
            (
                "cacheWriteTokens",
                "cache_creation_input_tokens",
                "cache_write_input_tokens",
                "cache_creation",
                "cache_creation_tokens",
                "cache_write_tokens",
                "cacheWriteTokenCount",
            ),
        ),
        (
            "reasoningTokens",
            (
                "reasoningTokens",
                "reasoning_tokens",
                "reasoning",
                "thoughts_token_count",
                "thoughtsTokenCount",
                "reasoningTokenCount",
            ),
        ),
    )
    for target_key, candidate_keys in bucket_definitions:
        for k in candidate_keys:
            if k in flat_meta:
                v = flat_meta[k]
                if v is not None and not isinstance(v, bool):
                    v_int: int | None = None
                    if isinstance(v, int) and v >= 0:
                        v_int = v
                    elif isinstance(v, str) and v.strip().isdigit():
                        v_int = int(v.strip())
                    if v_int is not None:
                        evidence[target_key] = v_int
                        break

    # Invariant: Priced cache tokens cannot exceed total tokens in verified evidence
    if evidence.get("cachedInputTokens", 0) > evidence["totalTokens"]:
        return None

    return evidence


def recover_in_flight_capabilities(
    db_path: str | Path, keyring: WorkerEnvelopeKeyring, api_client: Any,
    recovery_store: Any | None = None,
) -> list[dict]:
    """Business purpose: Recover in-flight capabilities after crash and settle with authoritative billing API without model redispatch.

    Business rules:
    - Iterates over pending admissions in the injected store; production uses NestJS/PostgreSQL.
    - If durable usage evidence is verified complete, reports providerCompletionState: COMPLETED with exact token counts.
    - If crash occurred between envelope write and consume (ADMITTED state, no usage evidence), safely cancels admission via /internal/billing/admission/cancel.
    - If cancellation succeeds (CONFIRMED_NO_USAGE), deletes the envelope from the selected store.
    - If cancellation returns 409 Conflict (consume already executed), reports providerCompletionState: OUTCOME_UNKNOWN and retains envelope.
    - If crash occurred after consume or evidence is partial, reports providerCompletionState: OUTCOME_UNKNOWN.
    - Guarantees zero redispatch of downstream provider model.
    - Deletes capability recovery only after settlement or completed PRICING_PENDING/USAGE_PENDING releases the slot, or safe cancellation succeeds.
    - If server returns a held, non-replayable acknowledgement, retain the envelope; settled=false alone is not a physical hold.

    Execution flow:
    1. Require a caller-selected recovery store; production startup supplies the API store.
    2. Enumerate all pending admission IDs.
    3. For each admission, decrypt capability envelope.
    4. Check for verified complete token usage evidence via extract_verified_token_evidence().
    5. If evidence verified: call settle_invocation_usage(COMPLETED).
    6. Accept completed PRICING_PENDING/USAGE_PENDING as response-replay authority without calling it financially settled. Replay durable quota refusals without inference; if no usage evidence exists: attempt cancel_invocation_admission(). If 200 OK, delete envelope; if 409 Conflict, fall back to settle_invocation_usage(OUTCOME_UNKNOWN) and retain envelope.
    7. Return list of settlement and cancellation responses.

    Failure cases:
    - Missing explicit store, transport or non-conflict API errors propagate to caller (fail closed).
    - Corrupted envelope fails closed via CorruptedEnvelopeError.

    Side effects:
    - Calls POST /internal/billing/admission/cancel or POST /internal/billing/usage/settle on authoritative API.
    - Deletes settled/cancelled envelopes from the selected recovery store.
    """
    # Why: Resolve leaked admission slots and record accurate billable usage after worker crash.
    # How: Sweep the selected store, decrypt capabilities, inspect usage evidence, and invoke cancel or settlement API.
    # Invariants: 0 provider redispatches; never fabricates usage tokens for unknown outcomes.
    # Why: A direct call must not silently select a container-local recovery file as authority.
    # How: Require the API store at startup, or an explicitly injected adapter in isolated legacy tests.
    # Invariant: No recovery path opens SQLite by default or redispatches the provider.
    if recovery_store is None:
        raise RuntimeError("An explicit recovery store is required before sweeping paid invocations")
    store = recovery_store
    results = []
    admission_ids = store.list_all_admission_ids()

    for adm_id in admission_ids:
        admission = store.get_in_flight_admission(adm_id)
        if not admission:
            continue

        inv_id = admission["invocationId"]
        cap_token = admission["capabilityToken"]
        attempt_ordinal = admission.get("attemptOrdinal", 1)

        raw_usage = store.get_usage_evidence(inv_id)
        # Replay only adapter-verified refusal evidence; never redispatch a paid model during recovery.
        from middleware.provider_rejection import verified_quota_rejection
        rejection = verified_quota_rejection(raw_usage)
        if rejection is not None:
            response = api_client.settle_invocation_usage({
                "admissionId": adm_id, "invocationId": inv_id, "capabilityToken": cap_token,
                "attemptOrdinal": attempt_ordinal, **rejection,
            })
            results.append(response)
            if response.get("state") == "CONFIRMED_NO_USAGE" and response.get("slotReleased") is True:
                store.remove_admission_recovery(adm_id)
            continue
        verified_evidence = extract_verified_token_evidence(raw_usage)
        # Why: A crash must not drop the exact tool-call causation IDs pinned by live settlement.
        # How: Preserve only bounded canonical IDs from the durable usage record.
        # Invariant: Invalid IDs cannot be silently omitted from an otherwise COMPLETED receipt.
        if verified_evidence is not None and isinstance(raw_usage, dict) and "toolCallIds" in raw_usage:
            tool_ids = raw_usage["toolCallIds"]
            if (
                not isinstance(tool_ids, list)
                or len(tool_ids) > 64
                or any(not isinstance(value, str) or not 1 <= len(value) <= 200 or re.fullmatch(r"[!-~]+", value) is None for value in tool_ids)
                or tool_ids != sorted(set(tool_ids))
            ):
                verified_evidence = None
            else:
                verified_evidence["toolCallIds"] = tool_ids
        # Only the live completion path writes this exact marker. Partial legacy evidence alone remains unknown.
        # Require the authenticated saved answer as well; a timeout/crash without completion never frees its slot.
        # Stop reason is advisory metadata, but must survive replay unchanged because it participates in callback identity.
        finish_reason = raw_usage.get("finishReason") if isinstance(raw_usage, dict) else None
        completion_metadata = {"finishReason": finish_reason} if isinstance(finish_reason, str) and 0 < len(finish_reason.strip()) <= 100 else {}
        completed_without_usage = (
            isinstance(raw_usage, dict)
            and set(raw_usage) <= {"providerCompletionState", "finishReason"}
            and raw_usage.get("providerCompletionState") == "COMPLETED"
            and store.get_pending_model_response_record(adm_id, inv_id, admission["runId"]) is not None
        )
        if verified_evidence is not None or completed_without_usage:
            # Complete verified usage evidence: report COMPLETED with all priced token buckets
            settle_payload = {
                "admissionId": adm_id,
                "invocationId": inv_id,
                "capabilityToken": cap_token,
                "attemptOrdinal": attempt_ordinal,
                "providerCompletionState": "COMPLETED",
                **(verified_evidence or {}),
                **completion_metadata,
            }
            response = api_client.settle_invocation_usage(settle_payload)
            results.append(response)

            # Invariant: Only remove from recovery store on terminal confirmation
            if response_replay_ready(response):
                # Why: The worker may have crashed after writing the answer but before receiving settlement.
                # How: Promote only this admission's authenticated response after the server confirms terminal.
                # Invariant: Unknown outcomes retain the slot and cannot make a response replayable.
                pending = store.get_pending_model_response_record(adm_id, inv_id, admission["runId"])
                if pending is not None:
                    if response.get("debitMode") == "ON" and response.get("paymentRequired") is True:
                        from middleware.usage_metering import stamp_server_payment_decision_in_recovery_payload

                        stamped = stamp_server_payment_decision_in_recovery_payload(pending["response"], True)
                        store.update_model_response_before_terminal(
                            adm_id, inv_id, admission["runId"], pending["stepId"], stamped,
                        )
                    store.mark_model_response_terminal(adm_id)
                store.remove_admission_recovery(adm_id)
        else:
            # Absence of verified usage evidence:
            # Could the crash have occurred between writing envelope and atomic CAS consume?
            # If so, server state is still ADMITTED. Attempt safe cancellation first.
            cancel_success = False
            if raw_usage is None and hasattr(api_client, "cancel_invocation_admission"):
                cancel_payload = {
                    "admissionId": adm_id,
                    "invocationId": inv_id,
                    "capabilityToken": cap_token,
                    "cancellationReason": "WORKER_CRASH_RECOVERY_NO_USAGE",
                }
                try:
                    cancel_resp = api_client.cancel_invocation_admission(cancel_payload)
                    if isinstance(cancel_resp, dict) and cancel_resp.get("state") == "CONFIRMED_NO_USAGE" and cancel_resp.get("slotReleased") is True:
                        results.append(cancel_resp)
                        store.remove_admission_recovery(adm_id)
                        cancel_success = True
                except Exception as exc:
                    # Rationale ("Why"): Only treat HTTP 409 as an in-flight race when error_code confirms
                    # the admission has already transitioned to IN_FLIGHT.
                    # Mechanism ("How"): Sweeper checks status_code == 409 and error_code against BILLING_ADMISSION_ALREADY_IN_FLIGHT.
                    # Invariants & Constraints: All other 409 codes (e.g. BILLING_CONCURRENCY_LIMIT_REACHED) or non-409 errors
                    # must fail closed and re-raise.
                    status = getattr(exc, "status_code", None)
                    code = getattr(exc, "error_code", None)
                    is_already_in_flight = (
                        status == 409
                        and code in {
                            "BILLING_ADMISSION_ALREADY_IN_FLIGHT",
                            "admissionAlreadyInFlight",
                        }
                    )
                    if not is_already_in_flight:
                        # Non-in-flight error (e.g. concurrency limit, network failure, auth error) must fail closed
                        raise

            if not cancel_success:
                # Consume already occurred (IN_FLIGHT on server) or evidence was partial/corrupted:
                # Report OUTCOME_UNKNOWN and retain envelope in store for admin reconciliation
                settle_payload = {
                    "admissionId": adm_id,
                    "invocationId": inv_id,
                    "capabilityToken": cap_token,
                    "attemptOrdinal": attempt_ordinal,
                    "providerCompletionState": "OUTCOME_UNKNOWN",
                }
                response = api_client.settle_invocation_usage(settle_payload)
                results.append(response)

                # OUTCOME_UNKNOWN stays financially unresolved even with slotReleased=true; retain the envelope.
                if response.get("settled") is True and response.get("slotReleased") is True:
                    store.remove_admission_recovery(adm_id)

    return results


def sweep_and_recover_capabilities_on_startup(
    api_client: Any | None = None,
    db_path: str | Path | None = None,
    keyring: WorkerEnvelopeKeyring | None = None,
    recovery_store: Any | None = None,
) -> list[dict]:
    """Business purpose: Sweep and settle all in-flight capability recovery envelopes upon worker process startup.

    Business rules:
    - Executed before worker accepts or processes new incoming tasks.
    - Resolves keyring from environment or injected parameter; fails closed if missing or corrupt.
    - Resolves worker API client from environment if not provided; fails closed if unconfigured.
    - Calls recover_in_flight_capabilities() to settle in-flight envelopes and clear orphaned locks.

    Execution flow:
    1. Resolve keyring from parameter or WorkerEnvelopeKeyring.from_env().
    2. Select API recovery, or an explicitly injected isolated test store.
    3. Resolve api_client from parameter or WorkerApiClient.
    4. Invoke recover_in_flight_capabilities().
    5. Return list of recovery settlement results.

    Failure cases:
    - Missing or unconfigured key raises EnvelopeCryptoStartupError.
    - Missing API client credentials raises RuntimeError.
    - Corrupted envelope or API/database failure stops startup before paid work.

    Side effects:
    - Calls /internal/billing/usage/settle and updates the API or injected test store.
    """
    # Why: Recover capability envelopes leaked by worker crash before accepting new jobs.
    # How: Sweeps the server recovery store, or an explicit isolated test adapter, and settles with server.
    # Invariants: Model is never redispatched; zero new tasks processed until recovery finishes.
    import os

    if keyring is None:
        key = os.environ.get("WORKER_ENVELOPE_ENCRYPTION_KEY")
        if not key or not key.strip():
            raise EnvelopeCryptoStartupError("Missing required WORKER_ENVELOPE_ENCRYPTION_KEY for startup capability recovery")
        keyring = WorkerEnvelopeKeyring.from_env()

    if api_client is None:
        from tools.common.capabilities.platform.api_client import WorkerApiClient
        base_url = os.environ.get("LCSP_API_BASE_URL", "http://127.0.0.1:3000")
        api_key = os.environ.get("LCSP_WORKER_API_KEY", "")
        if not api_key or not api_key.strip():
            raise RuntimeError("Missing required LCSP_WORKER_API_KEY for startup capability recovery")
        api_client = WorkerApiClient(base_url, api_key)

    # Why: Production recovery must survive container and host replacement without a worker volume.
    # How: Always select the server store unless a test explicitly injects an isolated adapter.
    # Invariant: A legacy environment switch or local path never changes startup recovery authority.
    from middleware.api_capability_recovery import ApiCapabilityRecoveryStore
    store = recovery_store if recovery_store is not None else ApiCapabilityRecoveryStore(api_client, keyring)
    return recover_in_flight_capabilities(db_path or "", keyring, api_client, store)
