"""Worker-encrypted recovery material persisted through the NestJS API in PostgreSQL."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any

from langchain_core.messages import AIMessage

from middleware.envelope_encryption import CorruptedEnvelopeError, WorkerEnvelopeKeyring, compute_recovery_aad


class ApiCapabilityRecoveryStore:
    """Keep only ciphertext on the server; a replacement worker uses the same keyring to recover."""

    def __init__(self, api_client: Any, keyring: WorkerEnvelopeKeyring) -> None:
        self.api_client = api_client
        self.keyring = keyring

    def _call(self, operation: str, kind: str, **fields: Any) -> dict[str, Any]:
        """Business purpose: Send one typed recovery operation to the authoritative API.

        Business rules:
        - Server failures are fatal and no local fallback may hide them.
        Execution flow: 1. Drop absent optional fields. 2. Send through WorkerApiClient. 3. Validate result shape.
        Failure cases:
        - Transport or malformed response raises before model dispatch.
        Side effects:
        - May read or mutate PostgreSQL via NestJS; never opens worker SQLite.
        """
        # Why: Silent fallback to a local file would reintroduce container-specific recovery.
        # How: Require the API result envelope to decode into an object.
        # Invariant: Every write acknowledgment precedes the next paid operation.
        payload = {"operation": operation, "kind": kind, **{key: value for key, value in fields.items() if value is not None}}
        result = self.api_client.recovery_operation(payload)
        if not isinstance(result, dict):
            raise RuntimeError("Recovery API returned an invalid result")
        return result

    def _records(self, kind: str, **filters: Any) -> list[dict[str, Any]]:
        """Business purpose: Enumerate all recovery rows across bounded API pages.

        Business rules:
        - A missing page or malformed cursor fails closed rather than skipping paid work.
        Execution flow: 1. Request page. 2. Validate records. 3. Follow cursor until exhausted.
        Failure cases:
        - Invalid records/cursors raise; no partial sweep is treated as complete.
        Side effects:
        - Read-only NestJS calls.
        """
        # Why: Startup must not miss a pending admission when more than one server page exists.
        # How: Follow immutable ID cursors until the server returns no next cursor.
        # Invariant: This method never dispatches a provider call.
        records: list[dict[str, Any]] = []
        after_id = None
        while True:
            result = self._call("LIST", kind, afterId=after_id, **filters)
            page = result.get("records")
            if not isinstance(page, list) or any(not isinstance(row, dict) for row in page):
                raise RuntimeError("Recovery API returned malformed records")
            records.extend(page)
            next_id = result.get("nextAfterId")
            if next_id is None:
                return records
            if not isinstance(next_id, str) or not next_id or next_id == after_id:
                raise RuntimeError("Recovery API returned invalid page cursor")
            after_id = next_id

    def record_in_flight_admission(self, admission: dict[str, Any]) -> None:
        """Business purpose: Preserve capability authority before consume and provider dispatch.

        Business rules:
        - Encrypt token with admission/invocation/run AAD; require server write acknowledgment.
        Execution flow: 1. Encrypt admission. 2. PUT ciphertext. 3. Return only after PostgreSQL commit.
        Failure cases:
        - Encryption or API failure aborts dispatch.
        Side effects:
        - Writes one server recovery artifact.
        """
        # Why: Losing the worker container must not lose the token needed to reconcile a paid call.
        # How: Encrypt locally and persist opaque ciphertext before the consume CAS.
        # Invariant: Raw capabilityToken never appears in the API payload.
        admission_id, invocation_id, run_id = admission["admissionId"], admission["invocationId"], admission["runId"]
        aad = compute_recovery_aad("CAPABILITY_RECOVERY", admission_id, invocation_id, run_id)
        ciphertext = self.keyring.encrypt_payload(json.dumps(admission, sort_keys=True).encode(), aad)
        self._call("PUT", "CAPABILITY", admissionId=admission_id, invocationId=invocation_id,
                   runId=run_id, ciphertext=ciphertext,
                   expiresAt=(datetime.now(timezone.utc) + timedelta(days=30)).isoformat().replace("+00:00", "Z"))

    def get_in_flight_admission(self, admission_id: str) -> dict[str, Any] | None:
        """Business purpose: Recover an exact admission without a local database.

        Business rules:
        - Authenticate ciphertext against server row identities and requested admission ID.
        Execution flow: 1. GET row. 2. Verify IDs and AEAD tag. 3. Decode admission.
        Failure cases:
        - Missing row returns None; tampering fails closed.
        Side effects:
        - Read-only API call.
        """
        # Why: Database row swaps must not let one invocation use another's capability.
        # How: Decrypt with the row-bound AAD and compare the payload identity after decoding.
        # Invariant: No provider call occurs here.
        record = self._call("GET", "CAPABILITY", admissionId=admission_id).get("record")
        if record is None:
            return None
        aad = compute_recovery_aad("CAPABILITY_RECOVERY", record["admissionId"], record["invocationId"], record["runId"])
        admission = json.loads(self.keyring.decrypt_payload(record["ciphertext"], aad))
        if not isinstance(admission, dict) or any(admission.get(key) != record.get(key) for key in ("admissionId", "invocationId", "runId")) or record["admissionId"] != admission_id:
            raise CorruptedEnvelopeError("Recovery admission identity mismatch")
        return admission

    def list_all_admission_ids(self) -> list[str]:
        """Business purpose: Find unfinished admissions after a worker replacement.

        Business rules:
        - Only unexpired capability artifacts are eligible for recovery.
        Execution flow: 1. Read all pages. 2. Extract admission IDs.
        Failure cases:
        - Malformed API rows fail closed.
        Side effects:
        - Read-only API calls.
        """
        return [record["admissionId"] for record in self._records("CAPABILITY")]

    def remove_admission_recovery(self, admission_id: str) -> None:
        """Business purpose: Remove an envelope after server confirms terminal resolution.

        Business rules:
        - Caller must already have authoritative terminal or pre-consume cancel acknowledgment.
        Execution flow: 1. Delete exact capability artifact through API.
        Failure cases:
        - API failure retains the record for idempotent retry.
        Side effects:
        - Deletes one PostgreSQL artifact.
        """
        self._call("DELETE", "CAPABILITY", admissionId=admission_id)

    def re_encrypt_envelope(self, admission_id: str) -> None:
        """Business purpose: Rewrap a historical capability with the active worker key.

        Business rules:
        - Old key must remain available until its ciphertext is successfully replaced.
        Execution flow: 1. Decrypt old record. 2. Persist under active key.
        Failure cases:
        - Missing record is a no-op; failed replacement keeps old ciphertext.
        Side effects:
        - May update one PostgreSQL recovery artifact.
        """
        admission = self.get_in_flight_admission(admission_id)
        if admission is not None:
            self.record_in_flight_admission(admission)

    def _admission_for_invocation(self, invocation_id: str) -> dict[str, Any]:
        """Business purpose: Bind usage evidence to the physical invocation's admission.

        Business rules:
        - Exactly one authoritative capability row must match the invocation.
        Execution flow: 1. Query capability rows by invocation. 2. Require one match.
        Failure cases:
        - Missing or duplicate matches fail closed.
        Side effects:
        - Read-only API call.
        """
        rows = self._records("CAPABILITY", invocationId=invocation_id)
        if len(rows) != 1:
            raise RuntimeError("No unique admission for invocation usage")
        return rows[0]

    def record_usage_evidence(self, invocation_id: str, evidence: dict[str, Any]) -> None:
        """Business purpose: Commit provider usage before asking NestJS to settle a billable call.

        Business rules:
        - Usage is encrypted and bound to the same admission and invocation.
        Execution flow: 1. Resolve admission. 2. Encrypt evidence. 3. PUT and await acknowledgment.
        Failure cases:
        - Missing admission, encryption or API error blocks terminal settlement.
        Side effects:
        - Writes one PostgreSQL recovery artifact.
        """
        # Why: A crash after provider completion must not lose the token counts used by settlement.
        # How: Persist encrypted evidence through NestJS before calling /usage/settle.
        # Invariant: No second provider call is needed to reconstruct usage.
        admission = self._admission_for_invocation(invocation_id)
        aad = compute_recovery_aad("USAGE_EVIDENCE", admission["admissionId"], invocation_id, admission["runId"])
        ciphertext = self.keyring.encrypt_payload(json.dumps(evidence, sort_keys=True).encode(), aad)
        self._call("PUT", "USAGE", admissionId=admission["admissionId"], invocationId=invocation_id,
                   runId=admission["runId"], ciphertext=ciphertext,
                   expiresAt=(datetime.now(timezone.utc) + timedelta(days=30)).isoformat().replace("+00:00", "Z"))

    def get_usage_evidence(self, invocation_id: str) -> dict[str, Any] | None:
        """Business purpose: Restore paid usage after worker process loss.

        Business rules:
        - Only an exact invocation row can supply usage evidence.
        Execution flow: 1. GET usage by invocation. 2. Authenticate AAD. 3. Decode JSON.
        Failure cases:
        - Missing row returns None; corrupt content fails closed.
        Side effects:
        - Read-only API call.
        """
        rows = self._records("USAGE", invocationId=invocation_id)
        if not rows:
            return None
        if len(rows) != 1:
            raise CorruptedEnvelopeError("Duplicate usage evidence")
        row = rows[0]
        aad = compute_recovery_aad("USAGE_EVIDENCE", row["admissionId"], invocation_id, row["runId"])
        evidence = json.loads(self.keyring.decrypt_payload(row["ciphertext"], aad))
        if not isinstance(evidence, dict):
            raise CorruptedEnvelopeError("Recovered usage is not an object")
        return evidence

    def record_model_response(self, admission_id: str, invocation_id: str, run_id: str, step_id: str,
                              response: dict[str, Any], expires_at: datetime) -> None:
        """Business purpose: Save a paid answer until the matching LangGraph checkpoint is durable.

        Business rules:
        - Encrypt under all physical and graph-step identities; require timezone-aware TTL.
        Execution flow: 1. Validate expiry. 2. Encrypt response. 3. PUT and await DB acknowledgment.
        Failure cases:
        - Invalid expiry, encryption or API error blocks replay.
        Side effects:
        - Writes one PostgreSQL recovery artifact.
        """
        # Why: The provider may have billed before the checkpoint was written.
        # How: Store only authenticated ciphertext on the server before settlement proceeds.
        # Invariant: Customer content is never sent in plaintext to the recovery endpoint.
        if expires_at.tzinfo is None or not isinstance(response, dict):
            raise ValueError("Response expiry must be timezone-aware and response must be an object")
        aad = compute_recovery_aad("MODEL_RESPONSE", admission_id, invocation_id, f"{run_id}:{step_id}")
        ciphertext = self.keyring.encrypt_payload(json.dumps(response, sort_keys=True).encode(), aad)
        try:
            self._call("PUT", "MODEL_RESPONSE", admissionId=admission_id, invocationId=invocation_id,
                       runId=run_id, stepId=step_id, ciphertext=ciphertext,
                       expiresAt=expires_at.astimezone(timezone.utc).isoformat().replace("+00:00", "Z"))
        except Exception as error:
            # Why: AEAD generates a new nonce on a lost-response retry of an otherwise identical answer.
            # How: Accept the server's first write only when it decrypts to this exact response.
            # Invariant: A different paid answer can never overwrite the original ciphertext.
            if (getattr(error, "status_code", None) != 409 or
                    getattr(error, "error_code", None) != "BILLING_CONCURRENCY_CONFLICT" or
                    self.get_model_response(admission_id, invocation_id, run_id, step_id) != response):
                raise

    def get_model_response(self, admission_id: str, invocation_id: str, run_id: str, step_id: str) -> dict[str, Any] | None:
        """Business purpose: Recover the original paid answer for one graph step.

        Business rules:
        - All four identifiers and live expiry must match before decryption.
        Execution flow: 1. GET scoped row. 2. Authenticate ciphertext. 3. Return decoded response.
        Failure cases:
        - Missing row returns None; mismatched or corrupt row fails closed.
        Side effects:
        - Read-only API call.
        """
        row = self._call("GET", "MODEL_RESPONSE", admissionId=admission_id, invocationId=invocation_id,
                         runId=run_id, stepId=step_id).get("record")
        if row is None:
            return None
        if any(row.get(key) != value for key, value in (("admissionId", admission_id), ("invocationId", invocation_id), ("runId", run_id), ("stepId", step_id))):
            raise CorruptedEnvelopeError("Recovered response identity mismatch")
        aad = compute_recovery_aad("MODEL_RESPONSE", admission_id, invocation_id, f"{run_id}:{step_id}")
        response = json.loads(self.keyring.decrypt_payload(row["ciphertext"], aad))
        if not isinstance(response, dict):
            raise CorruptedEnvelopeError("Recovered response is not an object")
        return response

    def get_terminal_model_response_record(self, run_id: str, step_id: str) -> dict[str, Any] | None:
        """Business purpose: Offer a settled paid answer to the exact graph step on a new worker.

        Business rules:
        - Only server-acknowledged terminal rows are eligible; ciphertext remains AEAD-bound.
        Execution flow: 1. List matching terminal row. 2. Authenticate and return response plus IDs.
        Failure cases:
        - Missing row returns None; duplicate or corrupt rows fail closed.
        Side effects:
        - Read-only API calls.
        """
        rows = [row for row in self._records("MODEL_RESPONSE", runId=run_id, stepId=step_id, terminalAck=True)
                if row.get("runId") == run_id and row.get("stepId") == step_id and row.get("terminalAck") is True]
        if not rows:
            return None
        if len(rows) != 1:
            raise CorruptedEnvelopeError("Multiple terminal responses for graph step")
        row = rows[0]
        response = self.get_model_response(row["admissionId"], row["invocationId"], run_id, step_id)
        return {"admissionId": row["admissionId"], "invocationId": row["invocationId"], "response": response} if response is not None else None

    def get_terminal_model_response(self, run_id: str, step_id: str) -> dict[str, Any] | None:
        """Business purpose: Return the paid answer only after terminal settlement acknowledgment.

        Business rules:
        - Missing terminal material cannot authorize a new physical call automatically.
        Execution flow: 1. Resolve terminal record. 2. Return its response.
        Failure cases:
        - Missing record returns None; corrupt ciphertext raises.
        Side effects:
        - Read-only API calls.
        """
        record = self.get_terminal_model_response_record(run_id, step_id)
        return record["response"] if record else None

    def get_pending_model_response_record(self, admission_id: str, invocation_id: str, run_id: str) -> dict[str, Any] | None:
        """Business purpose: Find a paid answer pending settlement after worker replacement.

        Business rules:
        - Exact admission/invocation/run binding and non-terminal state are required.
        Execution flow: 1. GET pending row. 2. Authenticate and decode response.
        Failure cases:
        - Missing row returns None; corrupt content fails closed.
        Side effects:
        - Read-only API calls.
        """
        row = self._call("GET", "MODEL_RESPONSE", admissionId=admission_id, invocationId=invocation_id, runId=run_id).get("record")
        if row is None or row.get("terminalAck") is True:
            return None
        step_id = row["stepId"]
        response = self.get_model_response(admission_id, invocation_id, run_id, step_id)
        return {"stepId": step_id, "response": response} if response is not None else None

    def update_model_response_before_terminal(self, admission_id: str, invocation_id: str, run_id: str,
                                              step_id: str, response: dict[str, Any]) -> None:
        """Business purpose: Add a server-owned payment decision to a still-pending answer.

        Business rules:
        - Only the exact non-terminal row may be rewritten, retaining its original expiry.
        Execution flow: 1. GET pending row. 2. Authenticate identity. 3. PUT newly encrypted response.
        Failure cases:
        - Missing/terminal/mismatched row raises; concurrent terminal write is rejected by API.
        Side effects:
        - Replaces one PostgreSQL ciphertext row.
        """
        row = self._call("GET", "MODEL_RESPONSE", admissionId=admission_id, invocationId=invocation_id,
                         runId=run_id, stepId=step_id).get("record")
        if row is None or row.get("terminalAck") is True:
            raise ValueError("Pending model response identity mismatch")
        aad = compute_recovery_aad("MODEL_RESPONSE", admission_id, invocation_id, f"{run_id}:{step_id}")
        ciphertext = self.keyring.encrypt_payload(json.dumps(response, sort_keys=True).encode(), aad)
        try:
            self._call("REPLACE_PENDING", "MODEL_RESPONSE", admissionId=admission_id,
                       invocationId=invocation_id, runId=run_id, stepId=step_id,
                       ciphertext=ciphertext, expectedVersion=row["version"])
        except Exception as error:
            # Why: A lost CAS response may be retried after PostgreSQL already committed the payment marker.
            # How: Treat a version conflict as success only if the persisted authenticated answer matches.
            # Invariant: A concurrent different answer remains a hard conflict.
            if (getattr(error, "status_code", None) != 409 or
                    getattr(error, "error_code", None) != "BILLING_CONCURRENCY_CONFLICT" or
                    self.get_model_response(admission_id, invocation_id, run_id, step_id) != response):
                raise

    def mark_model_response_terminal(self, admission_id: str) -> None:
        """Business purpose: Make a paid answer replayable after NestJS confirms settlement.

        Business rules:
        - Server validates admission state and receipt before setting terminal marker.
        Execution flow: 1. Ask API to mark the identified response terminal.
        Failure cases:
        - Missing response or unsettled admission raises.
        Side effects:
        - Updates one PostgreSQL recovery artifact.
        """
        self._call("MARK_TERMINAL", "MODEL_RESPONSE", admissionId=admission_id)

    def delete_model_response(self, admission_id: str) -> None:
        """Business purpose: Remove paid answer ciphertext after exact checkpoint acknowledgment.

        Business rules:
        - Caller must already have verified the matching native checkpoint write.
        Execution flow: 1. Delete the identified response artifact.
        Failure cases:
        - API failure keeps ciphertext for later cleanup.
        Side effects:
        - Deletes one PostgreSQL artifact.
        """
        self._call("DELETE", "MODEL_RESPONSE", admissionId=admission_id)

    def purge_expired_model_responses(self) -> int:
        """Business purpose: Apply bounded retention to orphaned encrypted model output.

        Business rules:
        - Expiry does not delete capability or usage evidence.
        Execution flow: 1. Ask API to purge expired response rows. 2. Return count.
        Failure cases:
        - API failure propagates without pretending cleanup succeeded.
        Side effects:
        - Deletes expired PostgreSQL response artifacts.
        """
        result = self._call("PURGE_EXPIRED", "MODEL_RESPONSE")
        return int(result["deletedCount"])

    def record_physical_tool_call_causation(self, run_id: str, invocation_id: str, response: Any) -> int:
        """Business purpose: Preserve physical model origin for downstream rule-authoring rejections.

        Business rules:
        - Tool IDs must be unique within one response; provider reuse across calls remains ambiguous.
        Execution flow: 1. Extract actual AIMessage tool IDs. 2. Resolve admission. 3. Persist minimal IDs through NestJS.
        Failure cases:
        - Missing identity, duplicate IDs or API failure stops the response handoff.
        Side effects:
        - Writes identifier-only PostgreSQL causation rows.
        """
        # Why: Moving recovery off SQLite must not erase the evidence used by output evaluation.
        # How: Send only tool-call IDs and server-issued invocation identity to the API.
        # Invariant: No model response content or verdict is persisted in this index.
        if not run_id or not invocation_id:
            raise ValueError("Run and invocation IDs are required")
        messages = response.result if hasattr(response, "result") else [response]
        tool_ids: list[str] = []
        for message in messages:
            if isinstance(message, AIMessage):
                for call in message.tool_calls:
                    call_id = call.get("id")
                    if not isinstance(call_id, str) or not call_id:
                        raise ValueError("Model tool call has no stable ID")
                    tool_ids.append(call_id)
        if len(tool_ids) != len(set(tool_ids)):
            raise ValueError("Duplicate model tool-call ID in one response")
        if not tool_ids:
            return 0
        admission = self._admission_for_invocation(invocation_id)
        if admission["runId"] != run_id:
            raise ValueError("Physical tool-call run mismatch")
        self._call("PUT_CAUSATION", "TOOL_CAUSATION", admissionId=admission["admissionId"],
                   invocationId=invocation_id, runId=run_id, toolCallIds=tool_ids)
        return len(tool_ids)

    def find_physical_invocation_for_tool_call(self, run_id: str, tool_call_id: str) -> str | None:
        """Business purpose: Resolve a unique physical origin for a rejected tool call.

        Business rules:
        - Ambiguous or missing origin yields no physical verdict authority.
        Execution flow: 1. Query run and tool identity. 2. Return a unique physical invocation only.
        Failure cases:
        - API failure propagates; malformed result fails closed.
        Side effects:
        - Read-only API call.
        """
        if not run_id or not tool_call_id:
            return None
        result = self._call("FIND_CAUSATION", "TOOL_CAUSATION", runId=run_id, toolCallId=tool_call_id)
        invocation_id = result.get("invocationId")
        if invocation_id is not None and not isinstance(invocation_id, str):
            raise RuntimeError("Recovery API returned invalid physical causation")
        return invocation_id
