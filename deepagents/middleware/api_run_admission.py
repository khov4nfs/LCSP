"""Server-backed run safety budget adapter for bounded model calls."""

from __future__ import annotations

from middleware.failure_policy import PaidAdmissionError
from middleware.paid_admission import (
    RunBudget,
    TokenRunBudget,
    UnrestrictedRunBudget,
    fingerprint,
    parse_run_budget,
)


class ApiRunAdmission:
    """Keep the existing physical-call interface while NestJS owns durable run state."""

    def __init__(self, api, budget: RunBudget | TokenRunBudget | UnrestrictedRunBudget, expected_fingerprint: str):
        """Business purpose: Bind a worker to the one immutable safety budget stored by NestJS.

        Business rules:
        - The worker's local envelope must match its declared fingerprint; the server rejects a changed envelope for the same run.
        Execution flow:
        1. Validate the local envelope. 2. Ask the API to initialize or return the durable run budget.
        Failure cases:
        - A missing API, changed fingerprint, or timeout fails closed before a model call.
        Side effects:
        - May create a PostgreSQL run budget through the internal API; never opens SQLite.
        """
        self.api = api
        self.budget = parse_run_budget(budget.model_dump(mode="json"))
        self.identity = fingerprint(self.budget.model_dump(mode="json"))
        self.run_id = self.budget.run_id
        if self.identity != expected_fingerprint:
            raise PaidAdmissionError("BUDGET_IDENTITY", self.run_id)
        # Why: Worker replacement must see the same run-wide counters and immutable envelope.
        # How: Initialization is an idempotent server operation keyed by run ID and fingerprint.
        # Invariant: No local journal can silently become a second authority.
        self._operate("INIT", budget=self.budget.model_dump(mode="json"), budgetFingerprint=self.identity)

    def _operate(self, operation: str, **fields):
        """Business purpose: Send one run-budget operation to the durable server authority.

        Business rules:
        - Every request carries the same run identity and budget fingerprint.
        Execution flow:
        1. Send the operation. 2. Require a dictionary result or propagate a denial.
        Failure cases:
        - Transport or malformed response fails closed as DURABILITY; an explicit budget rejection keeps its reason.
        Side effects:
        - Depending on operation, may mutate PostgreSQL run safety state; never dispatches a provider.
        """
        try:
            result = self.api.operate_run_budget({"operation": operation, "runId": self.run_id,
                                                  "budgetFingerprint": self.identity, **fields})
        except PaidAdmissionError:
            raise
        except Exception as error:
            code = getattr(error, "error_code", None)
            raise PaidAdmissionError(code or "DURABILITY", self.run_id, fields.get("attemptId")) from error
        if not isinstance(result, dict):
            raise PaidAdmissionError("DURABILITY", self.run_id, fields.get("attemptId"))
        return result

    def admit(self, attempt_id: str, identity: dict, *, reason: str | None = None):
        """Business purpose: Reserve one physical call against server-held run ceilings.

        Business rules:
        - The server serializes attempts and checks immutable policy identity and cumulative exposure.
        Execution flow:
        1. Send route identity and local preflight rejection. 2. Return the pinned policy after server acknowledgement.
        Failure cases:
        - Any server denial or timeout prevents provider dispatch.
        Side effects:
        - May reserve one run-budget attempt in PostgreSQL.
        """
        self._operate("ADMIT", attemptId=attempt_id, identity=identity, reason=reason)
        return next((p for p in self.budget.policies if
                     (p.route_id, p.credential_fingerprint) ==
                     (identity.get("route_id"), identity.get("credential_fingerprint"))), None)

    def transition(self, attempt_id: str, state: str):
        """Business purpose: Record physical dispatch or uncertain outcome in the durable run ledger.

        Business rules:
        - Only IN_FLIGHT and OUTCOME_UNKNOWN are worker-requested transitions; the server guards state order.
        Execution flow:
        1. Send the physical attempt and target state. 2. Require acknowledgement before continuing.
        Failure cases:
        - Invalid state or API failure prevents an untracked provider dispatch.
        Side effects:
        - Updates the server-held attempt state without changing financial admission.
        """
        if state not in {"IN_FLIGHT", "OUTCOME_UNKNOWN"}:
            raise PaidAdmissionError("ATTEMPT_IDENTITY", self.run_id, attempt_id)
        self._operate("TRANSITION", attemptId=attempt_id, state=state)

    def settle(self, attempt_id: str, usage: dict | None):
        """Business purpose: Reconcile reported usage without releasing unknown exposure.

        Business rules:
        - Only the server may decide terminal run-budget usage; missing evidence remains unresolved.
        Execution flow:
        1. Send measured usage under the original attempt. 2. Require server acknowledgement.
        Failure cases:
        - Conflicting or incomplete evidence fails closed or remains unknown on the server.
        Side effects:
        - Updates run safety counters in PostgreSQL; does not debit a wallet.
        """
        self._operate("SETTLE", attemptId=attempt_id, usage=usage)

    def cancel_pre_dispatch(self, attempt_id: str):
        """Business purpose: Return a safety-budget reservation after server-confirmed no usage.

        Business rules:
        - The caller first verifies terminal financial admission cancellation; unknown attempts retain exposure.
        Execution flow:
        1. Identify the attempt. 2. Ask the server to zero only its predispatch reservation.
        Failure cases:
        - A settled or unknown attempt cannot be cancelled.
        Side effects:
        - May return run-budget capacity in PostgreSQL.
        """
        self._operate("CANCEL", attemptId=attempt_id)

    def snapshot(self):
        """Business purpose: Let a replacement worker inspect durable run limits and exposure.

        Business rules:
        - The projection is scoped to the immutable budget fingerprint.
        Execution flow:
        1. Request the server snapshot. 2. Return it unchanged to the caller.
        Failure cases:
        - API outage fails closed instead of inventing zero usage.
        Side effects:
        - Read-only API request.
        """
        return self._operate("SNAPSHOT")
