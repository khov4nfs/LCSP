"""Run safety budget must survive worker replacement without a local journal."""


def test_runtime_budget_policy_module_has_no_sqlite_admission_store():
    # Why: Worker runtime needs policy types but must never import a local budget journal.
    # How: Assert the shared policy module no longer exposes SQLite storage symbols.
    # Invariant: Legacy budget tests import their adapter explicitly from legacy_sqlite.
    import middleware.paid_admission as policy_module

    assert "sqlite3" not in vars(policy_module)
    assert "RunAdmission" not in vars(policy_module)

from pathlib import Path

import pytest

from middleware.failure_policy import PaidAdmissionError
from middleware.paid_admission import TokenPolicy, TokenRunBudget, fingerprint


class FakeRunBudgetApi:
    def __init__(self):
        self.rows = {}
        self.available = True

    def operate_run_budget(self, payload):
        if not self.available:
            raise ConnectionError("API unavailable")
        key = payload["runId"]
        if payload["operation"] == "SNAPSHOT":
            return self.rows.get(key)
        if payload["operation"] == "INIT":
            prior = self.rows.setdefault(key, {"budgetFingerprint": payload["budgetFingerprint"], "attempts": {}})
            if prior["budgetFingerprint"] != payload["budgetFingerprint"]:
                raise PaidAdmissionError("BUDGET_CHANGED", key)
            return prior
        if payload["operation"] == "ADMIT":
            row = self.rows[key]
            if len(row["attempts"]) >= 1:
                raise PaidAdmissionError("CALL_LIMIT", key)
            row["attempts"][payload["attemptId"]] = "ADMITTED"
            return row
        raise AssertionError(payload)


def _budget(run_id="run-m2"):
    policy = TokenPolicy(
        route_id="r", route_fingerprint="a" * 64, credential_fingerprint="b" * 64,
        endpoint_fingerprint="c" * 64, sdk_fingerprint="d" * 64,
        provider="anthropic", protocol="anthropic", model="model",
        valid_from=1, expires_at=9999999999, input_upper_bound=100,
        output_upper_bound=100,
    )
    return TokenRunBudget(
        schema_version=3, run_id=run_id, candidate_sha="0" * 40,
        model_routes_sha256="e" * 64, credential_salt="f" * 64,
        valid_from=1, maximum_calls=1, maximum_input_tokens=100,
        maximum_output_tokens=100, maximum_total_tokens=200, policies=(policy,),
    )


def test_api_run_admission_does_not_create_sqlite_and_new_worker_sees_last_slot(tmp_path: Path):
    from middleware.api_run_admission import ApiRunAdmission

    api = FakeRunBudgetApi()
    budget = _budget()
    first = ApiRunAdmission(api, budget, fingerprint(budget.model_dump(mode="json")))
    first.admit("attempt-1", {"route_id": "r", "credential_fingerprint": "b" * 64})
    replacement = ApiRunAdmission(api, budget, first.identity)
    with pytest.raises(PaidAdmissionError, match="CALL_LIMIT"):
        replacement.admit("attempt-2", {"route_id": "r", "credential_fingerprint": "b" * 64})
    assert list(tmp_path.iterdir()) == []


def test_api_unavailable_before_admit_fails_closed():
    from middleware.api_run_admission import ApiRunAdmission

    api = FakeRunBudgetApi()
    budget = _budget("run-down")
    admission = ApiRunAdmission(api, budget, fingerprint(budget.model_dump(mode="json")))
    api.available = False
    with pytest.raises(PaidAdmissionError, match="DURABILITY"):
        admission.admit("attempt-1", {"route_id": "r", "credential_fingerprint": "b" * 64})
