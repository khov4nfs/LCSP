"""Explicitly selected SQLite run-budget adapter for offline legacy tests and pilot scripts."""
from __future__ import annotations

from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import sqlite3
import time
from typing import Any

from middleware.failure_policy import PaidAdmissionError
from middleware.paid_admission import (
    ChargePolicy, RunBudget, TokenRunBudget, UnrestrictedRunBudget,
    fingerprint, parse_run_budget, request_identity, route_fingerprint,
)
from legacy_sqlite.usage_recovery import _connect


class RunAdmission:
    """Atomic reservations and reconciliation; all rows share the usage SQLite file."""

    def __init__(self, path: str | Path, budget: RunBudget | TokenRunBudget | UnrestrictedRunBudget, expected_fingerprint: str):
        self.path = Path(path)
        self.budget = parse_run_budget(budget.model_dump())
        self.identity = fingerprint(self.budget.model_dump(mode="json"))
        self.run_id = budget.run_id
        if self.identity != expected_fingerprint:
            raise PaidAdmissionError("BUDGET_IDENTITY", self.run_id)
        routes = [(p.route_id, p.credential_fingerprint) for p in budget.policies]
        if len(routes) != len(set(routes)):
            raise PaidAdmissionError("DUPLICATE_POLICY", self.run_id)
        with self._transaction() as db:
            db.execute("CREATE TABLE IF NOT EXISTS inference_budgets (run_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, envelope TEXT NOT NULL, stopped TEXT)")
            db.execute("""CREATE TABLE IF NOT EXISTS inference_attempts (
                run_id TEXT NOT NULL, attempt_id TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('ADMITTED','IN_FLIGHT','SETTLED','OUTCOME_UNKNOWN','DENIED')),
                identity TEXT NOT NULL, input_exposure INTEGER NOT NULL CHECK(input_exposure>=0), output_exposure INTEGER NOT NULL CHECK(output_exposure>=0),
                charge_exposure INTEGER NOT NULL CHECK(charge_exposure>=0), usage TEXT, actual_charge INTEGER, history TEXT NOT NULL,
                PRIMARY KEY(run_id,attempt_id), FOREIGN KEY(run_id) REFERENCES inference_budgets(run_id))""")
            old = db.execute("SELECT fingerprint FROM inference_budgets WHERE run_id=?", (self.run_id,)).fetchone()
            if old and old[0] != self.identity:
                raise PaidAdmissionError("BUDGET_CHANGED", self.run_id)
            db.execute("INSERT OR IGNORE INTO inference_budgets VALUES (?,?,?,NULL)",
                       (self.run_id, self.identity, json.dumps(budget.model_dump(mode="json"), sort_keys=True)))

    @contextmanager
    def _transaction(self):
        """Business purpose: Make admission and usage reconciliation atomic and durable in the existing usage journal.

        Business rules:
        - Use full synchronous durability, foreign keys and an immediate transaction before exposing mutable admission state.
        Execution flow:
        1. Open the journal and acquire its write transaction.
        2. Run the caller's operation and commit on success.
        3. Close the connection on every exit.
        Failure cases:
        - SQLite/filesystem failures become DURABILITY admission errors; an uncommitted operation is discarded when the connection closes.
        Side effects:
        - Creates a SQLite connection and commits authorized journal mutations; never calls a provider.
        """
        db = None
        try:
            db = _connect(self.path)
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA synchronous=FULL")
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("BEGIN IMMEDIATE")
            yield db
            db.commit()
        except (sqlite3.Error, OSError) as error:
            raise PaidAdmissionError("DURABILITY", self.run_id) from error
        finally:
            if db is not None:
                db.close()

    def _check_identity(self, db):
        """Business purpose: Reject mutable or substituted run envelopes during every admission operation.

        Business rules:
        - The current in-memory envelope, stored digest and stored envelope content must match the original immutable identity.
        Execution flow:
        1. Load the run's stored envelope.
        2. Compare all canonical fingerprints and return it only when consistent.
        Failure cases:
        - Absent or changed envelope raises BUDGET_CHANGED before the caller can reserve or settle an attempt.
        Side effects:
        - Read-only validation within the caller's journal transaction.
        """
        row = db.execute("SELECT * FROM inference_budgets WHERE run_id=?", (self.run_id,)).fetchone()
        if (fingerprint(self.budget.model_dump(mode="json")) != self.identity or not row
                or row["fingerprint"] != self.identity or fingerprint(json.loads(row["envelope"])) != self.identity):
            raise PaidAdmissionError("BUDGET_CHANGED", self.run_id)
        return row

    def admit(self, attempt_id: str, identity: dict, *, reason: str | None = None) -> ChargePolicy | TokenPolicy:
        """Commit admission or terminal denial before the caller may dispatch.

        Business purpose: Durably reserve or deny a physical provider attempt before it can be dispatched.

        Business rules:
        - Require a verified route/account/endpoint/SDK policy within its validity window and an unchanged run envelope.
        - Each attempt identity is unique; all non-denied run-wide exposure survives resume and counts against any declared aggregate ceilings.
        Execution flow:
        1. Resolve policy identity and expiry conditions.
        2. Lock the journal, validate the envelope and reject duplicate attempts.
        3. Compare cumulative reserved exposure with active ceilings and persist admission or terminal denial before returning.
        Failure cases:
        - Unrecognized/unverified policy, expiry, exhausted ceilings or prior stop persist DENIED and stop the run; duplicate attempts stop with DUPLICATE_ATTEMPT.
        Side effects:
        - Writes attempt identity/history/exposure and possibly the terminal run reason to the journal; performs no provider request.
        """
        policy = next((p for p in self.budget.policies if (p.route_id, p.credential_fingerprint)
                       == (identity.get("route_id"), identity.get("credential_fingerprint"))), None)
        if not isinstance(attempt_id, str) or not 1 <= len(attempt_id) <= 200:
            raise PaidAdmissionError("ATTEMPT_IDENTITY", self.run_id)
        failure = None
        with self._transaction() as db:
            envelope = self._check_identity(db)
            # Lock acquisition may wait behind another process. Evaluate both authorization
            # windows after that wait, at the serialized reservation boundary.
            now = time.time()
            if now < self.budget.valid_from or (self.budget.expires_at is not None and now >= self.budget.expires_at):
                reason = "BUDGET_EXPIRED"
            if policy is None:
                reason = reason or ("UNKNOWN_TOKEN_POLICY" if isinstance(self.budget, TokenRunBudget) else "UNKNOWN_TARIFF")
            elif any(identity.get(k) != getattr(policy, k) for k in (
                "route_id", "route_fingerprint", "credential_fingerprint", "endpoint_fingerprint", "sdk_fingerprint", "provider", "protocol", "model"
            )) or not policy.valid_from <= now < policy.expires_at:
                reason = reason or "UNVERIFIED_POLICY"
            if db.execute("SELECT 1 FROM inference_attempts WHERE run_id=? AND attempt_id=?", (self.run_id, attempt_id)).fetchone():
                db.execute("UPDATE inference_budgets SET stopped=coalesce(stopped,'DUPLICATE_ATTEMPT') WHERE run_id=?", (self.run_id,))
                db.commit()
                raise PaidAdmissionError("DUPLICATE_ATTEMPT", self.run_id, attempt_id)
            reason = envelope["stopped"] or reason
            exposure = (policy.input_upper_bound, policy.output_upper_bound, (policy.exposure() if isinstance(policy, ChargePolicy) else 0)) if policy else (0, 0, 0)
            # Why: A server-confirmed no-usage rejection clears exposure but remains a physical provider attempt.
            # How: Count its terminal history while summing exposure only from active reservations.
            # Invariant: Repeated no-usage responses cannot bypass the run's maximum call count.
            prior_attempts = db.execute(
                "SELECT state,history FROM inference_attempts WHERE run_id=?",
                (self.run_id,),
            ).fetchall()
            admitted_count = sum(
                row["state"] != "DENIED"
                or any(
                    item.get("reason") == "SERVER_CONFIRMED_PROVIDER_NO_USAGE"
                    for item in json.loads(row["history"])
                )
                for row in prior_attempts
            )
            exposure_totals = db.execute("""SELECT coalesce(sum(input_exposure),0),coalesce(sum(output_exposure),0),coalesce(sum(charge_exposure),0)
                FROM inference_attempts WHERE run_id=? AND state!='DENIED'""", (self.run_id,)).fetchone()
            totals = (admitted_count, *exposure_totals)
            for label, used, increment, limit in zip(
                ("CALL_LIMIT", "INPUT_LIMIT", "OUTPUT_LIMIT", "CHARGE_LIMIT"), totals,
                (1, *exposure), (self.budget.maximum_calls, self.budget.maximum_input_tokens,
                                 self.budget.maximum_output_tokens, getattr(self.budget, "maximum_charge_nano_usd", 0))
            ):
                if limit is not None and used + increment > limit:
                    reason = reason or label
            max_tot = getattr(self.budget, "maximum_total_tokens", None)
            if max_tot is not None and (totals[1] + totals[2] + exposure[0] + exposure[1]) > max_tot:
                reason = reason or "TOKEN_LIMIT"
            state = "DENIED" if reason else "ADMITTED"
            safe_identity = {k: identity[k] for k in (
                "route_id", "route_fingerprint", "credential_fingerprint", "endpoint_fingerprint", "sdk_fingerprint", "provider", "protocol", "model", "agent_role"
            ) if k in identity}
            db.execute("INSERT INTO inference_attempts VALUES (?,?,?,?,?,?,?,NULL,NULL,?)",
                       (self.run_id, attempt_id, state, json.dumps(safe_identity, sort_keys=True),
                        *(exposure if not reason else (0, 0, 0)), json.dumps([{
                            "state": state, "at": time.time(), "inputReserved": exposure[0] if not reason else 0,
                            "outputReserved": exposure[1] if not reason else 0, "chargeReservedNanoUSD": exposure[2] if not reason else 0}])))
            if reason:
                db.execute("UPDATE inference_budgets SET stopped=coalesce(stopped,?) WHERE run_id=?", (reason, self.run_id))
                failure = PaidAdmissionError(reason, self.run_id, attempt_id)
        if failure:
            raise failure
        return policy

    def transition(self, attempt_id: str, state: Literal["IN_FLIGHT", "OUTCOME_UNKNOWN"]):
        """Business purpose: Track an admitted physical attempt becoming in-flight or outcome-unknown without undoing settlement.

        Business rules:
        - Only ADMITTED can become IN_FLIGHT; ADMITTED/IN_FLIGHT may become OUTCOME_UNKNOWN.
        - A late durable settlement must never be reverted to unknown.
        Execution flow:
        1. Lock and verify the run envelope and attempt.
        2. Apply only an allowed transition and append its timestamped history.
        Failure cases:
        - Missing or denied attempts raise ATTEMPT_IDENTITY; already-ineligible transitions are ignored to preserve later state.
        Side effects:
        - Atomically updates journal attempt state/history; retains reserved exposure.
        """
        with self._transaction() as db:
            self._check_identity(db)
            row = db.execute("SELECT * FROM inference_attempts WHERE run_id=? AND attempt_id=?", (self.run_id, attempt_id)).fetchone()
            allowed = {"IN_FLIGHT": {"ADMITTED"}, "OUTCOME_UNKNOWN": {"ADMITTED", "IN_FLIGHT"}}
            if row is None or row["state"] == "DENIED":
                raise PaidAdmissionError("ATTEMPT_IDENTITY", self.run_id, attempt_id)
            if row["state"] not in allowed[state]:
                return  # Late settlement must never be reverted to unknown.
            if state == "IN_FLIGHT":
                now = time.time()
                identity = json.loads(row["identity"])
                policy = next((p for p in self.budget.policies if
                               (p.route_id, p.credential_fingerprint) ==
                               (identity.get("route_id"), identity.get("credential_fingerprint"))), None)
                # An already-reserved attempt owns its allowance even if another contender
                # exhausts the aggregate ceiling. Its time window must still be valid.
                reason = None
                if now < self.budget.valid_from or (self.budget.expires_at is not None and now >= self.budget.expires_at):
                    reason = reason or "BUDGET_EXPIRED"
                if policy is None or not policy.valid_from <= now < policy.expires_at:
                    reason = reason or "UNVERIFIED_POLICY"
                if reason:
                    db.execute("UPDATE inference_budgets SET stopped=coalesce(stopped,?) WHERE run_id=?", (reason, self.run_id))
                    db.commit()
                    raise PaidAdmissionError(reason, self.run_id, attempt_id)
            history = json.loads(row["history"]) + [{"state": state, "at": time.time()}]
            db.execute("UPDATE inference_attempts SET state=?,history=? WHERE run_id=? AND attempt_id=?",
                       (state, json.dumps(history), self.run_id, attempt_id))

    def cancel_pre_dispatch(self, attempt_id: str) -> None:
        """Business purpose: Release a local hard-ceiling reservation after server-confirmed no usage.

        Business rules:
        - The caller must first obtain terminal CONFIRMED_NO_USAGE from the server for this physical invocation.
        - Only a locally admitted or in-flight predispatch attempt can be closed; unknown or settled attempts retain evidence.
        Execution flow:
        1. Lock the local journal and verify the immutable run budget.
        2. Mark an eligible attempt DENIED with zero exposure and append the terminal history entry.
        Failure cases:
        - OUTCOME_UNKNOWN or SETTLED rejects cancellation; missing or already DENIED rows need no release.
        Side effects:
        - Commits the local terminal state and returns reserved capacity to the run ceiling.
        """
        # Why: Server cancellation can release a wallet slot while the local journal still counts the predispatch attempt.
        # How: Close only the matching local row after the caller verified the server's terminal response.
        # Invariant: Ambiguous consume outcomes never use this method to discard financial exposure.
        with self._transaction() as db:
            self._check_identity(db)
            row = db.execute("SELECT * FROM inference_attempts WHERE run_id=? AND attempt_id=?",
                             (self.run_id, attempt_id)).fetchone()
            if row is None or row["state"] == "DENIED":
                return
            if row["state"] not in {"ADMITTED", "IN_FLIGHT"}:
                raise PaidAdmissionError("ATTEMPT_IDENTITY", self.run_id, attempt_id)
            history = json.loads(row["history"]) + [{"state": "DENIED", "at": time.time(),
                                                       "reason": "SERVER_CONFIRMED_NO_USAGE"}]
            db.execute("UPDATE inference_attempts SET state='DENIED',input_exposure=0,output_exposure=0,"
                       "charge_exposure=0,history=? WHERE run_id=? AND attempt_id=?",
                       (json.dumps(history), self.run_id, attempt_id))

    def confirm_no_usage(self, attempt_id: str) -> None:
        """Business purpose: Release a local run-budget reservation after billing confirms a provider rejection consumed no usage.

        Business rules:
        - The caller must first receive server state CONFIRMED_NO_USAGE with slotReleased=true.
        - Only ADMITTED, IN_FLIGHT, or OUTCOME_UNKNOWN attempts can be closed; settled and denied records remain unchanged.

        Execution flow:
        1. Lock the local journal and verify its immutable run budget.
        2. Find the same physical invocation and close its reservation with zero exposure.
        3. Record the provider-call no-usage receipt separately from pre-dispatch cancellation.

        Failure cases:
        - Missing, denied or settled attempts raise ATTEMPT_IDENTITY rather than releasing another reservation.

        Side effects:
        - Atomically updates the local journal and returns this attempt's budget exposure to the run ceiling.
        """
        # Why: A server terminal receipt supersedes the worker's earlier OUTCOME_UNKNOWN reservation.
        # How: Release only the matching invocation after the caller supplies server-confirmed no-usage.
        # Invariant: The method has no authority to infer no-usage from provider text or status on its own.
        with self._transaction() as db:
            self._check_identity(db)
            row = db.execute(
                "SELECT * FROM inference_attempts WHERE run_id=? AND attempt_id=?",
                (self.run_id, attempt_id),
            ).fetchone()
            if row is None or row["state"] not in {"ADMITTED", "IN_FLIGHT", "OUTCOME_UNKNOWN"}:
                raise PaidAdmissionError("ATTEMPT_IDENTITY", self.run_id, attempt_id)
            history = json.loads(row["history"]) + [{
                "state": "DENIED",
                "at": time.time(),
                "reason": "SERVER_CONFIRMED_PROVIDER_NO_USAGE",
            }]
            db.execute(
                "UPDATE inference_attempts SET state='DENIED',input_exposure=0,output_exposure=0,"
                "charge_exposure=0,history=? WHERE run_id=? AND attempt_id=?",
                (json.dumps(history), self.run_id, attempt_id),
            )

    def settle(self, attempt_id: str, usage: dict | None):
        """Idempotent authoritative reconciliation; incomplete usage retains all exposure.

        Business purpose: Reconcile one physical attempt against authoritative provider usage without discarding unknown exposure.

        Business rules:
        - Identical settlement is idempotent; conflicting settled usage stops the run.
        - Token-only and financial envelopes require different complete buckets; incomplete usage retains full reserved exposure.
        Execution flow:
        1. Lock and verify envelope/attempt identity and normalize the required usage fields.
        2. Preserve unknown state or calculate actual usage/charge under the pinned policy.
        3. Persist settlement/history or retain increased exposure and stop on a provider-bound breach.
        Failure cases:
        - Missing/denied attempt, conflicting settlement or provider-bound breach raises PaidAdmissionError; contradictory reasoning/output cannot establish a charge.
        Side effects:
        - Atomically writes attempt usage, exposure, state/history and possibly the run's stop reason; never dispatches inference.
        """
        failure = None
        with self._transaction() as db:
            self._check_identity(db)
            row = db.execute("SELECT * FROM inference_attempts WHERE run_id=? AND attempt_id=?", (self.run_id, attempt_id)).fetchone()
            if row is None or row["state"] == "DENIED":
                raise PaidAdmissionError("ATTEMPT_IDENTITY", self.run_id, attempt_id)
            token_only = isinstance(self.budget, TokenRunBudget)
            fields = ("inputTokensIncludingCache", "outputTokens") if token_only else ("inputTokens", "cachedInputTokens", "cacheWriteTokens", "outputTokens", "reasoningTokens")
            if token_only and isinstance(usage, dict):
                in_tok = usage.get("inputTokensIncludingCache") if usage.get("inputTokensIncludingCache") is not None else usage.get("inputTokens")
                out_tok = usage.get("outputTokens")
                usage = {}
                if in_tok is not None:
                    usage["inputTokensIncludingCache"] = in_tok
                if out_tok is not None:
                    usage["outputTokens"] = out_tok
            else:
                usage = {k: usage[k] for k in fields if k in usage} if isinstance(usage, dict) else None
            raw = json.dumps(usage, sort_keys=True) if usage is not None else None
            if row["state"] == "SETTLED":
                if row["usage"] != raw:
                    db.execute("UPDATE inference_budgets SET stopped=coalesce(stopped,'CONFLICTING_SETTLEMENT') WHERE run_id=?", (self.run_id,))
                    db.commit()
                    raise PaidAdmissionError("CONFLICTING_SETTLEMENT", self.run_id, attempt_id)
                return
            if row["state"] == "OUTCOME_UNKNOWN" and row["usage"] == raw:
                if row["actual_charge"] is not None:
                    raise PaidAdmissionError("PROVIDER_BOUND_BREACH", self.run_id, attempt_id)
                return
            identity = json.loads(row["identity"])
            policy = next(p for p in self.budget.policies if (p.route_id, p.credential_fingerprint)
                          == (identity["route_id"], identity["credential_fingerprint"]))
            numbers = []
            for name in fields:
                value = (usage or {}).get(name)
                if isinstance(value, str) and value.isascii() and value.isdecimal():
                    value = int(value)
                if type(value) is not int or value < 0:
                    break
                numbers.append(value)
            state, exposure, charge = "OUTCOME_UNKNOWN", None, None
            if len(numbers) == len(fields):
                if token_only:
                    inputs, output = numbers
                    cached, written, reasoning, charge = 0, 0, 0, 0
                else:
                    inputs, cached, written, output, reasoning = numbers
                    charge = policy.charge(*numbers)
                if (inputs + cached + written > policy.input_upper_bound or output > policy.output_upper_bound
                        or reasoning > output or charge > row["charge_exposure"]):
                    failure = PaidAdmissionError("PROVIDER_BOUND_BREACH", self.run_id, attempt_id)
                    db.execute("UPDATE inference_budgets SET stopped=? WHERE run_id=?", (failure.reason, self.run_id))
                    if reasoning > output:
                        charge = None  # Contradictory buckets cannot establish an actual charge.
                    exposure = (max(row["input_exposure"], inputs + cached + written),
                                max(row["output_exposure"], output), max(row["charge_exposure"], charge or 0))
                else:
                    state, exposure = "SETTLED", (inputs + cached + written, output, charge)
            history = json.loads(row["history"]) + [{"state": state, "at": time.time()}]
            db.execute("UPDATE inference_attempts SET state=?,usage=?,actual_charge=?,history=? WHERE run_id=? AND attempt_id=?",
                       (state, raw, None if token_only else charge, json.dumps(history), self.run_id, attempt_id))
            if exposure:
                db.execute("UPDATE inference_attempts SET input_exposure=?,output_exposure=?,charge_exposure=? WHERE run_id=? AND attempt_id=?",
                           (*exposure, self.run_id, attempt_id))
            if state == "SETTLED" and not failure:
                db.execute("UPDATE inference_budgets SET stopped=NULL WHERE run_id=? AND stopped IN ('TOKEN_LIMIT', 'INPUT_LIMIT', 'OUTPUT_LIMIT')", (self.run_id,))
        if failure:
            raise failure

def recover_admission(path: str | Path, run_id: str) -> dict:
    """Read-only recovery; unresolved ADMITTED/IN_FLIGHT rows keep their full bound.

    Business purpose: Reconstruct persisted run-wide admission and unresolved exposure after restart.

    Business rules:
    - Open SQLite read-only; unresolved ADMITTED, IN_FLIGHT and OUTCOME_UNKNOWN attempts retain exposure; server-confirmed no-usage is terminal and bill-free.
    - Token-only/unrestricted envelopes must not be presented as financially enforced.
    Execution flow:
    1. Read the original envelope and ordered attempt ledger.
    2. Aggregate admitted, unresolved and actual usage/exposure totals.
    3. Return its stopped/bounded/unrestricted state with explicit financial enforcement status.
    Failure cases:
    - No envelope yields LEGACY_UNBOUNDED; missing/corrupt journal data propagates instead of inventing budget approval.
    Side effects:
    - Read-only journal access; neither repairs state nor sends model requests.
    """
    db = sqlite3.connect(f"{Path(path).resolve().as_uri()}?mode=ro", uri=True, timeout=10)
    db.row_factory = sqlite3.Row
    try:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='inference_budgets'").fetchone():
            return {"state": "LEGACY_UNBOUNDED", "runId": run_id}
        budget = db.execute("SELECT * FROM inference_budgets WHERE run_id=?", (run_id,)).fetchone()
        if not budget:
            return {"state": "LEGACY_UNBOUNDED", "runId": run_id}
        rows = [dict(r) for r in db.execute("SELECT * FROM inference_attempts WHERE run_id=? ORDER BY rowid", (run_id,))]
        schema_version = json.loads(budget["envelope"])["schema_version"]
        token_only = schema_version in {3, 4}
        # Why: Confirmed no-usage clears exposure but still counts the physical provider dispatch against the call cap.
        # How: Distinguish provider-rejection history from pre-dispatch cancellation while retaining the existing SQLite state constraint.
        # Invariant: Unknown outcomes remain unresolved and keep their full reservation.
        result = {"state": "STOPPED" if budget["stopped"] else ("UNRESTRICTED" if schema_version == 4 else "BOUNDED"), "runId": run_id,
                "schemaVersion": json.loads(budget["envelope"])["schema_version"],
                "budgetFingerprint": budget["fingerprint"], "terminalReason": budget["stopped"],
                "attempts": rows, "admittedAttempts": sum(
                    r["state"] != "DENIED" or any(
                        item.get("reason") == "SERVER_CONFIRMED_PROVIDER_NO_USAGE"
                        for item in json.loads(r["history"])
                    )
                    for r in rows
                ),
                "inputExposure": sum(r["input_exposure"] for r in rows),
                "outputExposure": sum(r["output_exposure"] for r in rows),
                "chargeExposureNanoUSD": sum(r["charge_exposure"] for r in rows),
                "knownActualChargeNanoUSD": sum(r["actual_charge"] or 0 for r in rows),
                "actualChargeNanoUSD": (None if any(r["state"] in {"ADMITTED", "IN_FLIGHT", "OUTCOME_UNKNOWN"} for r in rows)
                                        else sum(r["actual_charge"] or 0 for r in rows)),
                "unresolvedChargeExposureNanoUSD": sum(r["charge_exposure"] for r in rows if r["state"] != "SETTLED"),
                "unresolvedAttempts": sum(r["state"] in {"ADMITTED", "IN_FLIGHT", "OUTCOME_UNKNOWN"} for r in rows)}
        result["financialEnforcement"] = "DISABLED" if token_only else "STRICT_ACCOUNT_CONTRACT"
        if token_only:
            for key in ("chargeExposureNanoUSD", "knownActualChargeNanoUSD", "actualChargeNanoUSD", "unresolvedChargeExposureNanoUSD"):
                result[key] = None
        return result
    finally:
        db.close()

def reconcile_admission_evidence(path: str | Path, run_id: str, records: list[dict]) -> dict:
    """Finish a crash-interrupted settlement from already committed usage; never dispatch.

    Business purpose: Finish crash-interrupted settlement from already committed provider evidence.

    Business rules:
    - Only original supported schema-2/3 policy versions may reconcile; every receipt must match a reserved attempt and provider/model identity.
    Execution flow:
    1. Recover the persisted admission snapshot and original envelope.
    2. Validate each receipt against its reserved identity and settle it.
    3. Return a fresh persisted accounting snapshot.
    Failure cases:
    - Unreserved usage raises UNRESERVED_USAGE; provider/model mismatch raises SETTLEMENT_IDENTITY; unsupported original policy versions retain reservations for review.
    Side effects:
    - May persist usage settlement under the original envelope; never retries or dispatches a provider request.
    """
    snapshot = recover_admission(path, run_id)
    if snapshot["state"] == "LEGACY_UNBOUNDED":
        return snapshot
    if snapshot["schemaVersion"] not in (2, 3):
        return {**snapshot, "state": "LEGACY_RESERVATIONS_RETAINED", "reconciliation": "REQUIRES_ORIGINAL_POLICY_VERSION"}
    db = sqlite3.connect(f"{Path(path).resolve().as_uri()}?mode=ro", uri=True, timeout=10)
    try:
        raw, digest = db.execute("SELECT envelope,fingerprint FROM inference_budgets WHERE run_id=?", (run_id,)).fetchone()
    finally:
        db.close()
    admission = RunAdmission(path, parse_run_budget(json.loads(raw)), digest)
    attempts = {r["attempt_id"]: r for r in snapshot["attempts"]}
    for record in records:
        attempt_id = record["invocationId"]
        if attempt_id not in attempts:
            raise PaidAdmissionError("UNRESERVED_USAGE", run_id, attempt_id)
        identity = json.loads(attempts[attempt_id]["identity"])
        if record["provider"].lower() != identity["provider"] or record["model"] != identity["model"]:
            raise PaidAdmissionError("SETTLEMENT_IDENTITY", run_id, attempt_id)
        admission.settle(attempt_id, record["usage"])
    return recover_admission(path, run_id)
