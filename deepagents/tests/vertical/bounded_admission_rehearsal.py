"""Real configured governance with offline handlers; never real billing or semantic acceptance.

usage: PYTHONPATH=deepagents:deepagents/tests python this_file.py <new-output-directory>
"""
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import threading

import httpx
import pytest
from langchain.agents import create_agent
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import HumanMessage
from langchain_core.outputs import ChatGeneration, ChatResult

from middleware.failure_policy import PaidAdmissionError
from middleware.model_governance import MODEL_GOVERNANCE_MIDDLEWARE, _GovernedInternalModelRunnable
from middleware import token_fallback
from middleware.usage_metering import AgentRoleMiddleware, UsageMeteringMiddleware, activate_agent_run_state, active_agent_role
from middleware.paid_admission import TokenRunBudget, TokenPolicy, fingerprint, request_identity
from legacy_sqlite.run_admission import recover_admission
from model_policy import load_model_routes
from conftest import use_model_routes
from test_paid_admission import native, answer, budget_for, offline_server_state
from vertical.live_preparation import LiveUsage, recover_usage


REHEARSAL_MODEL_ROUTES = {
    "routes": {
        "primary": {"provider": "miraiapi", "model": "model-gamma", "options": {"max_output_tokens": 65536}},
        "fallback": {"provider": "inception", "model": "model-delta", "options": {"max_output_tokens": 65536}},
        "fallback-01": {"provider": "google_genai", "model": "gemini-3.5-flash-lite", "options": {"max_output_tokens": 65536}},
        "fallback-02": {
            "provider": "apx",
            "protocol": "anthropic",
            "model": "claude-sonnet-4-6-free",
            "options": {"max_output_tokens": 65536},
        },
    },
    "roles": {
        "default": "primary",
        "rule-set-preparation": "primary",
        "claim-author": "primary",
    },
    "fallbacks": {"primary": ["fallback", "fallback-01", "fallback-02"]},
}


def main(output: str, *, token_only: bool = False) -> dict:
    target = Path(output)
    target.mkdir(parents=True, exist_ok=False)
    dispatches, lock = [], threading.Lock()
    class OfflineQuotaError(Exception):
        status_code = 429
        error_code = "rate_limit_exceeded"
    with pytest.MonkeyPatch.context() as patch:
        # Why: The offline rehearsal must exercise the current server-issued gate before each model call.
        # How: Provide a test-only admission authority and durable-envelope seam alongside the local budget.
        # Invariant: This fixture never weakens production MISSING_EXECUTION_CONTEXT checks or calls a live provider.
        rehearsal_routes = json.loads(json.dumps(REHEARSAL_MODEL_ROUTES))
        for route in rehearsal_routes["routes"].values():
            route["options"].setdefault("context_window_tokens", 1000000)
        use_model_routes(patch, rehearsal_routes)
        for key in ["MIRAI_API_KEY", "INCEPTION_API_KEY", "GOOGLE_API_KEY", "APX_API_KEY"]:
            patch.setenv(key, "offline-admission-key")
        load_model_routes.cache_clear()
        def no_network(*args, **kwargs):
            raise AssertionError("Rehearsal cannot reach a provider endpoint")
        import anthropic._base_client as anthropic_client
        sdk_httpx = getattr(anthropic_client, "httpx2", None) or getattr(anthropic_client, "httpx")
        for family in {httpx, sdk_httpx}:
            patch.setattr(family.HTTPTransport, "handle_request", no_network)
            patch.setattr(family.AsyncHTTPTransport, "handle_async_request", no_network)
        primary, rotated, author = native(), native(key="offline-rotated-key"), native()
        models = [primary, rotated, native("fallback"), native("fallback-01"), native("fallback-02")]
        candidate = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
        budget = budget_for(*models, run_id="offline-admission-rehearsal", maximum_calls=7, candidate_sha=candidate)
        if token_only:
            values = {k: v for k, v in budget.model_dump().items() if k in TokenRunBudget.model_fields}
            values.update(schema_version=3, policies=tuple(TokenPolicy.model_validate({k: v for k, v in p.model_dump().items() if k in TokenPolicy.model_fields}) for p in budget.policies))
            budget = TokenRunBudget.model_validate(values)
        budget_file = target / "offline-budget.json"
        budget_file.write_text(budget.model_dump_json(indent=2) + "\n")
        state = LiveUsage(budget.run_id, str(target / "usage.json"), budget=budget,
                          budget_fingerprint=fingerprint(budget.model_dump(mode="json")), bounded=True)
        # Why: A three-method stand-in fails after admission, causing framework retries to exhaust the local ceiling.
        # How: Use the test-only encrypted API recovery store supplied by the offline server fixture.
        # Invariant: Every physical dispatch still passes admission, consume, durable evidence, and settlement.
        recovery_store = offline_server_state(state)
        patch.setattr(UsageMeteringMiddleware, "_get_recovery_store", lambda _self: recovery_store)
        patch.setattr(token_fallback, "provider_token_source", lambda p:
            ("MIRAI_API_KEY", ("offline-admission-key", "offline-rotated-key")) if p == "miraiapi" else None)
        token_fallback._DEAD_CREDENTIAL_SLOTS.clear()
        def dispatch(model, *args, **kwargs):
            with lock:
                number = len(dispatches) + 1
                dispatches.append({"number": number, "role": active_agent_role(), **request_identity(model, budget.credential_salt)})
            if number == 1: raise OfflineQuotaError("offline rate limit")
            return ChatResult(generations=[ChatGeneration(message=answer().result[0])])
        # Provider edge only. LangChain's actual middleware composer, model retry,
        # credential rotation, route fallback and innermost metering remain real.
        patch.setattr(BaseChatModel, "_generate_with_cache", dispatch)
        with activate_agent_run_state(state):
            for role, model in [("rule-set-preparation", primary), ("claim-author", author)]:
                create_agent(model, tools=[], middleware=[AgentRoleMiddleware(role), *MODEL_GOVERNANCE_MIDDLEWARE]).invoke({"messages": [HumanMessage("offline fixture")]})
            summary = _GovernedInternalModelRunnable(primary, role="rule-set-preparation", operation_type="SUMMARIZATION")
            from runtime_instruction_bundle import runtime_instruction
            summary_prompt = runtime_instruction("framework.injected-policy", "summary_prompt").format(messages="offline summary")
            summary.invoke(summary_prompt)
            # Why: This rehearsal is a sequential budget proof; shared-step parallel admission has its own focused test.
            # How: Exercise three additional governed author calls to reach the exact cap after one safe retry.
            # Invariant: The approved summary template remains single-use and no ambiguous failure is replayed.
            for _ in range(3):
                create_agent(author, tools=[], middleware=[AgentRoleMiddleware("claim-author"), *MODEL_GOVERNANCE_MIDDLEWARE]).invoke({"messages": [HumanMessage("offline fixture")]})
            before = len(dispatches)
            try: summary.invoke("offline denied")
            except PaidAdmissionError as error: denial = error.reason
            else: raise AssertionError("Exhaustion must terminate")
            assert len(dispatches) == before == 7 and denial == "CALL_LIMIT"
        recovered = recover_usage(str(target / "usage.json"), budget.run_id)
        ledger = recover_admission(state.store, budget.run_id)
        assert ledger == recovered["admission"]
        assert ledger["admittedAttempts"] == 7 and ledger["unresolvedAttempts"] == 0, ledger
        assert recovered["modelCalls"] == 6
        assert {r["role"] for r in dispatches} == {"rule-set-preparation", "claim-author"}
        with sqlite3.connect(state.store) as db:
            assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert ledger["inputExposure"] <= budget.maximum_input_tokens
        assert ledger["outputExposure"] <= budget.maximum_output_tokens
        if token_only:
            assert ledger["chargeExposureNanoUSD"] is None and ledger["financialEnforcement"] == "DISABLED"
        else:
            assert ledger["chargeExposureNanoUSD"] <= budget.maximum_charge_nano_usd
        result = {"status": "OFFLINE_ADMISSION_PASS", "candidateSha": candidate,
                  "runId": budget.run_id, "budgetFingerprint": state.admission.identity,
                  "tariffAuthority": "NOT_REQUIRED_TOKEN_ONLY" if token_only else "SYNTHETIC_OFFLINE_ONLY; no real provider charging contract",
                  "dispatches": dispatches, "physicalOfflineHandlerCalls": len(dispatches),
                  "admission": ledger, "recoveredCompletedResponses": recovered["modelCalls"],
                  "denial": denial, "noDispatchAfterDenial": True, "sqliteIntegrity": "ok",
                  "paidModelCalls": 0, "paidTokens": 0, "paidCostUSD": 0,
                  "realProviderBilling": "NOT_VERIFIED", "semanticAcceptance": "NOT_EVALUATED"}
        (target / "rehearsal.json").write_text(json.dumps(result, indent=2) + "\n")
        return result


if __name__ == "__main__":
    from approved_bundle_fixture import offline_instruction_bundle
    with offline_instruction_bundle():
        result = main(sys.argv[1], token_only="--tokens" in sys.argv[2:])
    print(json.dumps({k: result[k] for k in ["status", "candidateSha", "physicalOfflineHandlerCalls", "recoveredCompletedResponses", "denial", "paidModelCalls"]}))
