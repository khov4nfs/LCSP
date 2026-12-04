"""Provider-free native graph proof for selected Preparation execution and instruction refresh."""
import asyncio
import json
from types import SimpleNamespace

import pytest
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, SystemMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from pydantic import Field

import instruction_source_inventory
import runtime_instruction_bundle as instructions
from rule_set_preparation import selected_rule
from tools.common.capabilities.platform.api_client import (
    SELECTED_RULE_INVALID_CALLBACK,
    SELECTED_RULE_INVALID_RESULT,
    SELECTED_RULE_SCOPE_REVIEW_REQUIRED,
    WorkerCallbackError,
)
from tools.common.capabilities.platform.correlation import get_correlationId

pytestmark = pytest.mark.production_instruction_bundle


class SelectedFixtureModel(BaseChatModel):
    calls: list = Field(default_factory=list)
    profile: dict[str, int] = {"max_output_tokens": 65536}

    @property
    def _llm_type(self):
        return "selected-preparation-provider-free-fixture"

    def bind_tools(self, tools, **kwargs):
        return self

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        self.calls.append(messages)
        return ChatResult(generations=[ChatGeneration(message=AIMessage(content="", tool_calls=[{
            "name": "SelectedPreparationRuleResult", "id": "fixture-result",
            "args": {"analysis": "Fixture result for only the selected canonical rule", "legalRequirements": [], "assessmentRules": []},
        }]))])


class SelectedFixtureApi:
    def __init__(self):
        self.claims = []
        self.receipts = []
        self.completions = []
        self.duplicate = False
        self.reject_output = None
        self.validations = []
        self.draft_rejections = []

    def validate_selected_rule_output(self, run_id, output):
        self.validations.append((run_id, output))
        if self.draft_rejections:
            raise self.draft_rejections.pop(0)
        return {"valid": True}

    def claim_selected_rule_preparation(self, run_id):
        self.claims.append(run_id)
        if self.duplicate:
            raise WorkerCallbackError("duplicate claim", status_code=409)
        return {"preparationRunId": run_id, "resultId": f"result-{run_id}", "revision": 2,
                "input": {"ruleId": "selected-canonical-rule", "title": "Only the selected fixture rule", "citations": []}}

    def record_selected_rule_instructions(self, run_id, receipt):
        self.receipts.append((run_id, receipt))
        return {"recorded": True}

    def complete_selected_rule_preparation(self, run_id, state, output, failure_code):
        self.completions.append((run_id, state, output, failure_code))
        if self.reject_output and state == "SUCCEEDED":
            raise self.reject_output
        return {"resultId": f"result-{run_id}"}


@pytest.fixture
def runtime_assets(tmp_path, monkeypatch):
    monkeypatch.setattr(instruction_source_inventory, "ROOT", tmp_path)
    monkeypatch.setattr(selected_rule, "MODEL_GOVERNANCE_MIDDLEWARE", [])
    monkeypatch.setattr(selected_rule, "publish_agent_stream_event", lambda *args, **kwargs: None)
    candidate = tmp_path / "instructions/candidates/r1"
    candidate.mkdir(parents=True)
    asset = candidate / "preparation.selected.txt"
    asset.write_text("Instruction snapshot one", encoding="utf-8")
    source = tmp_path / "instructions/vi"
    source.mkdir(parents=True)
    (source / "preparation-selected.md").write_text("Hướng dẫn gốc", encoding="utf-8")
    (source / "preparation-semantic-review.md").write_text("Kiểm chứng độc lập", encoding="utf-8")
    (candidate / "preparation.semantic-review.txt").write_text("Independent reviewer fixture", encoding="utf-8")
    (tmp_path / "instructions/inventory.json").write_text(json.dumps({
        "schemaVersion": "LCSP_EN_RUNTIME_BUNDLE_V1",
        "bundleId": "test-live-instructions",
        "requiredSourceIds": ["preparation.selected", "preparation.semantic-review"],
        "entries": [{
            "sourceId": "preparation.selected",
            "vietnameseSourcePath": "instructions/vi/preparation-selected.md",
            "englishCandidatePath": "instructions/candidates/r1/preparation.selected.txt",
        }, {
            "sourceId": "preparation.semantic-review",
            "vietnameseSourcePath": "instructions/vi/preparation-semantic-review.md",
            "englishCandidatePath": "instructions/candidates/r1/preparation.semantic-review.txt",
        }],
    }), encoding="utf-8")
    instructions.clear_runtime_bundle_cache()
    yield asset
    instructions.clear_runtime_bundle_cache()


def test_selected_preparation_does_not_install_account_call_quota(runtime_assets, monkeypatch):
    # A stale account allowance must not be passed into the Admin selected-rule graph.
    monkeypatch.setenv("LCSP_RSP_MAX_MODEL_CALLS", "1")
    real_create_agent = selected_rule.create_agent
    captured = {}
    def capture(**kwargs):
        captured.update(kwargs)
        return real_create_agent(**kwargs)
    monkeypatch.setattr(selected_rule, "create_agent", capture)
    result = selected_rule.run_selected_rule_preparation(SelectedFixtureApi(), "admin-selected", model=SelectedFixtureModel())
    assert result["state"] == "SUCCEEDED"
    middleware = next(m for m in captured["middleware"] if isinstance(m, selected_rule.AgentRunBudgetMiddleware))
    assert middleware.run_quotas == {}


def test_native_selected_graph_refreshes_instruction_cache_and_processes_only_one_rule(runtime_assets):
    old_process_view = instructions.production_runtime_bundle()
    runtime_assets.write_text("Instruction snapshot two", encoding="utf-8")
    api, model = SelectedFixtureApi(), SelectedFixtureModel()
    result = selected_rule.run_selected_rule_preparation(api, "run-selected", model=model)
    assert result == {"state": "SUCCEEDED", "resultId": "result-run-selected"}
    assert api.claims == ["run-selected"]
    assert len(model.calls) == 1
    assert [message.content for message in model.calls[0] if isinstance(message, SystemMessage)] == ["Instruction snapshot two"]
    assert "selected-canonical-rule" in model.calls[0][-1].content
    assert "fingerprint" not in api.receipts[0][1]
    assert "bundleFingerprint" not in api.receipts[0][1]
    assert api.receipts[0][1]["content"] == "Instruction snapshot two"
    assert api.completions[0][0:2] == ("run-selected", "SUCCEEDED")
    # Fresh selected snapshots do not replace another invocation's process-cached view.
    assert instructions.production_runtime_bundle() is old_process_view
    assert old_process_view.instruction("preparation.selected") == "Instruction snapshot one"


def test_each_regeneration_picks_up_new_instruction_bytes(runtime_assets):
    api, model = SelectedFixtureApi(), SelectedFixtureModel()
    selected_rule.run_selected_rule_preparation(api, "run-one", model=model)
    runtime_assets.write_text("Changed instruction for regeneration", encoding="utf-8")
    selected_rule.run_selected_rule_preparation(api, "run-two", model=model)
    assert len(model.calls) == 2
    assert api.receipts[0][1]["content"] != api.receipts[1][1]["content"]
    assert api.receipts[0][1]["revision"] != api.receipts[1][1]["revision"]


def test_duplicate_delivery_never_constructs_or_invokes_another_model(runtime_assets):
    api, model = SelectedFixtureApi(), SelectedFixtureModel()
    api.duplicate = True
    assert selected_rule.run_selected_rule_preparation(api, "already-claimed", model=model) == {"state": "ALREADY_CLAIMED"}
    assert not model.calls and not api.receipts and not api.completions


def test_missing_instruction_fails_only_claimed_item_before_model_work(runtime_assets):
    runtime_assets.unlink()
    api, model = SelectedFixtureApi(), SelectedFixtureModel()
    assert selected_rule.run_selected_rule_preparation(api, "missing-instruction", model=model)["state"] == "FAILED"
    assert not model.calls
    assert api.completions[0][0:2] == ("missing-instruction", "FAILED")


@pytest.mark.parametrize("status,code", [(422, SELECTED_RULE_INVALID_RESULT), (400, SELECTED_RULE_INVALID_CALLBACK)])
def test_rejected_result_settles_item_failure_without_a_second_model_call(runtime_assets, status, code):
    api, model = SelectedFixtureApi(), SelectedFixtureModel()
    api.reject_output = WorkerCallbackError("invalid output", status_code=status, error_code=code)
    assert selected_rule.run_selected_rule_preparation(api, "rejected-result", model=model)["state"] == "FAILED"
    assert len(model.calls) == 1
    assert [entry[1] for entry in api.completions] == ["SUCCEEDED", "FAILED"]
    assert api.completions[-1][2:] == (None, code)


@pytest.mark.parametrize("status,code", [(None, None), (503, None), (409, None), (400, None), (422, None)])
def test_unconfirmed_completion_never_rewrites_success_or_reruns_the_model(runtime_assets, status, code):
    api, model = SelectedFixtureApi(), SelectedFixtureModel()
    api.reject_output = WorkerCallbackError("unconfirmed callback", status_code=status, error_code=code)
    with pytest.raises(WorkerCallbackError) as raised:
        selected_rule.run_selected_rule_preparation(api, "uncertain-callback", model=model)
    assert raised.value is api.reject_output
    assert len(model.calls) == 1
    assert len(api.completions) == 1 and api.completions[0][1] == "SUCCEEDED"


def test_selected_snapshot_is_fixed_for_the_entire_invocation(runtime_assets):
    with instructions.runtime_instruction_snapshot() as pinned:
        first = pinned.instruction("preparation.selected")
        runtime_assets.write_text("Concurrent instruction edit", encoding="utf-8")
        assert instructions.production_runtime_bundle().instruction("preparation.selected") == first
    with instructions.runtime_instruction_snapshot() as new:
        assert new.instruction("preparation.selected") == "Concurrent instruction edit"


def test_invalid_source_claim_stops_before_instruction_load_or_model_work(runtime_assets, monkeypatch):
    api, model = SelectedFixtureApi(), SelectedFixtureModel()
    monkeypatch.setattr(api, "claim_selected_rule_preparation", lambda run_id: {"refused": True, "resultId": "refused-result", "failureCode": "LEGAL_RULE_SOURCE_INELIGIBLE"})
    result = selected_rule.run_selected_rule_preparation(api, "invalid-source", model=model)
    assert result["state"] == "FAILED"
    assert not model.calls and not api.receipts and not api.completions


def test_existing_boundary_routes_selected_identity_without_running_whole_source(runtime_assets, monkeypatch):
    from types import SimpleNamespace
    from rule_set_preparation.boundary import RuleSetPreparationBoundary

    calls = []
    previous_correlation = get_correlationId()

    def run(api, run_id):
        calls.append((api, run_id, get_correlationId()))
        return {"state": "SUCCEEDED"}

    monkeypatch.setattr(selected_rule, "run_selected_rule_preparation", run)
    config = SimpleNamespace(nestjs_api_base_url="http://api.invalid", worker_api_key="fixture")
    boundary = RuleSetPreparationBoundary(config, api_client="selected-api", runner=lambda *_: pytest.fail("unselected whole-source work must not run"))
    result = boundary.handle({"preparationRunId": "selected-run", "preparationRuleResultId": "selected-result"}, "correlation")
    assert result["state"] == "SUCCEEDED"
    assert calls == [("selected-api", "selected-run", "correlation")]
    assert get_correlationId() == previous_correlation


def test_deadline_cancels_active_stream_and_settles_failure_once(runtime_assets, monkeypatch):
    cancelled = []
    events = []

    async def waiting_stream(*args, **kwargs):
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.append(True)

    monkeypatch.setattr(selected_rule, "create_agent", lambda **kwargs: SimpleNamespace(ainvoke=waiting_stream))
    monkeypatch.setattr(selected_rule, "llm_provider_timeout_seconds", lambda: 0.2)
    monkeypatch.setattr(selected_rule, "publish_agent_stream_event", lambda *args, **kwargs: events.append(kwargs))
    api = SelectedFixtureApi()
    result = selected_rule.run_selected_rule_preparation(api, "slow-stream", model=SelectedFixtureModel())
    assert cancelled == [True]
    assert result["state"] == "FAILED"
    assert api.completions == [("slow-stream", "FAILED", None, "MODEL_TIMEOUT")]
    assert events[-1]["data"]["error_type"] == "TimeoutError"


def test_provider_failure_preserves_safe_code_without_logging_body(runtime_assets, monkeypatch, caplog):
    class OverloadedError(Exception):
        body = {"error": {"type": "overloaded_error", "message": "secret-provider-body"}}

    async def overloaded_stream(*args, **kwargs):
        try:
            raise OverloadedError("secret-provider-body")
        except OverloadedError as cause:
            raise RuntimeError("secret-wrapper-message") from cause

    events = []
    monkeypatch.setattr(selected_rule, "create_agent", lambda **kwargs: SimpleNamespace(ainvoke=overloaded_stream))
    monkeypatch.setattr(selected_rule, "publish_agent_stream_event", lambda *args, **kwargs: events.append(kwargs))
    api = SelectedFixtureApi()
    result = selected_rule.run_selected_rule_preparation(api, "overloaded", model=SelectedFixtureModel())
    assert result["state"] == "FAILED"
    assert len(api.completions) == 1
    assert events[-1]["data"]["provider_error_code"] == "overloaded_error"
    assert "overloaded_error" in caplog.text
    assert "cause_types=OverloadedError" in caplog.text
    assert "secret-provider-body" not in caplog.text
    assert "secret-wrapper-message" not in caplog.text


class GovernedSelectedFixtureModel(BaseChatModel):
    calls: list = Field(default_factory=list)
    provider: str = "anthropic"
    protocol: str = "anthropic"
    # The API billing integration also instantiates this fixture against the default route.
    model_name: str = "nghi/claude-sonnet-4.6"
    profile: dict[str, int] = {"max_output_tokens": 4096, "context_window_tokens": 1000000}

    @property
    def _llm_type(self):
        return "governed-selected-fixture"

    def bind_tools(self, tools, **kwargs):
        return self

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        self.calls.append(messages)
        return ChatResult(generations=[ChatGeneration(message=AIMessage(content="", tool_calls=[{
            "name": "SelectedPreparationRuleResult", "id": "fixture-result",
            "args": {"analysis": "Governed fixture result", "legalRequirements": [], "assessmentRules": []},
        }]))])


class GovernedSelectedFixtureApi(SelectedFixtureApi):
    def __init__(self, *, admission_error: Exception | None = None):
        super().__init__()
        self.admissions: list[dict] = []
        self.consumes: list[dict] = []
        self.usage: list[object] = []
        self.admission_error = admission_error

    def post_settled_usage(self, payload: object) -> dict:
        # Why: STARTED telemetry must be acknowledged before a governed fixture dispatches its model.
        # How: Record the synthetic event through the same API-client method used by the runtime.
        # Invariant: The fixture has no external provider or wallet side effect.
        self.usage.append(payload)
        return {"accepted": True}

    def request_invocation_admission(self, payload: dict) -> dict:
        self.admissions.append(payload)
        if self.admission_error:
            raise self.admission_error
        return {
            "admissionId": "adm-selected-001",
            "invocationId": "inv-selected-001",
            "capabilityToken": "cap-selected-001",
            "state": "ADMITTED",
        }

    def consume_invocation_admission(self, payload: dict) -> dict:
        self.consumes.append(payload)
        return {"consumed": True}

    def settle_invocation_usage(self, payload: dict) -> dict:
        # Why: governed model calls now close through the server settlement contract.
        # How: Return a terminal fixture acknowledgement after the existing admission and consume spies.
        # Invariant: this offline test never sends billable usage to a real wallet or provider.
        return {"settled": True, "slotReleased": True, "debitMode": "OFF"}


@pytest.fixture
def governed_runtime_assets(runtime_assets, tmp_path, monkeypatch):
    """Reuse complete instruction assets while preserving real model governance."""
    from middleware.model_governance import MODEL_GOVERNANCE_MIDDLEWARE
    from middleware.usage_metering import UsageMeteringMiddleware
    from tests.conftest import use_model_routes

    # Why: The production middleware tuple is a process singleton across pytest cases.
    # How: Clear only its cached recovery-store handle so this case uses its fresh test SQLite path.
    # Invariant: Distinct tests never reuse prior capability rows or physical invocation IDs.
    for middleware in selected_rule.MODEL_GOVERNANCE_MIDDLEWARE:
        if isinstance(middleware, UsageMeteringMiddleware):
            monkeypatch.setattr(middleware, "_recovery_store", None)
    use_model_routes(
        monkeypatch,
        {
            "routes": {
                "primary": {
                    "provider": "anthropic",
                    "protocol": "anthropic",
                    "model": "nghi/claude-sonnet-4.6",
                    "options": {"context_window_tokens": 1000000, "max_output_tokens": 4096},
                },
            },
            "roles": {"default": "primary", "rule-set-preparation": "primary"},
        },
    )
    # Why: The governed fixture needs the same inventory and source files as the
    # ordinary fixture; changing ROOT to an empty directory fails before admission.
    # The metering middleware caches its recovery store, so a fresh instance must
    # accompany each test's own SQLite path while all governance layers stay active.
    from legacy_sqlite.capability_recovery import CapabilityRecoveryStore
    from middleware.envelope_encryption import WorkerEnvelopeKeyring

    # Why: this offline fixture has no NestJS recovery API, while production recovery is API-backed.
    # How: inject the isolated legacy adapter explicitly for its synthetic physical call.
    # Invariant: no production backend selection or fail-closed admission guard is changed.
    test_store = CapabilityRecoveryStore(tmp_path / "worker_recovery.db", WorkerEnvelopeKeyring("test", b"a" * 32))
    governed_middleware = (*MODEL_GOVERNANCE_MIDDLEWARE[:-1], UsageMeteringMiddleware(recovery_store=test_store))
    monkeypatch.setattr(selected_rule, "MODEL_GOVERNANCE_MIDDLEWARE", governed_middleware)
    # Each physical admission needs its own durable recovery database so reused
    # fixture IDs cannot collide across otherwise independent tests.
    monkeypatch.setenv("WORKER_RECOVERY_DB_PATH", str(tmp_path / "worker_recovery.db"))
    runtime_assets.write_text("Governed instruction snapshot", encoding="utf-8")
    instructions.clear_runtime_bundle_cache()
    yield runtime_assets
    instructions.clear_runtime_bundle_cache()


def test_selected_rule_fails_closed_zero_provider_calls_when_admission_denied(governed_runtime_assets, caplog):
    """Proves RED/Fail-closed: when server admission fails (402/409/403), zero provider calls occur."""
    api = GovernedSelectedFixtureApi(
        admission_error=WorkerCallbackError("concurrency limit exceeded", status_code=409)
    )
    model = GovernedSelectedFixtureModel()
    result = selected_rule.run_selected_rule_preparation(api, "run-denied-01", model=model)
    assert result["state"] == "FAILED"
    assert len(model.calls) == 0, "Provider model must NEVER be called when admission fails"
    assert len(api.admissions) == 1, "Admission must be requested before provider dispatch"
    assert api.admissions[0]["preparationRunId"] == "run-denied-01"
    assert len(api.consumes) == 0, "Consume CAS must not run when admission request failed"


def test_selected_rule_governed_admission_succeeds_with_server_context(governed_runtime_assets):
    """Proves G-06: Selected rule preparation dispatches provider call ONLY after server admission & consume."""
    api = GovernedSelectedFixtureApi()
    model = GovernedSelectedFixtureModel()
    result = selected_rule.run_selected_rule_preparation(api, "run-success-01", model=model)
    assert result["state"] == "SUCCEEDED"
    assert len(api.admissions) == 1, "Must request server admission"
    assert api.admissions[0]["preparationRunId"] == "run-success-01"
    assert api.admissions[0]["agentRole"] == "rule-set-preparation"
    assert len(api.consumes) == 1, "Must commit capability token to IN_FLIGHT via CAS"
    assert api.consumes[0]["admissionId"] == "adm-selected-001"
    assert api.consumes[0]["invocationId"] == "inv-selected-001"
    assert len(model.calls) == 1, "Provider model called exactly once after CAS consume"
    assert api.completions[0][0:2] == ("run-success-01", "SUCCEEDED")


def test_selected_rule_boundary_e2e_governed_admission_and_completion(governed_runtime_assets, monkeypatch):
    """Proves G-06 End-to-End: RuleSetPreparationBoundary.handle() -> run_selected_rule_preparation() -> admission -> consume -> completion."""
    from types import SimpleNamespace
    from rule_set_preparation.boundary import RuleSetPreparationBoundary

    api = GovernedSelectedFixtureApi()
    model = GovernedSelectedFixtureModel()
    monkeypatch.setattr(selected_rule, "resolve_agent_model", lambda role: model)

    config = SimpleNamespace(nestjs_api_base_url="http://api.test", worker_api_key="key")
    boundary = RuleSetPreparationBoundary(
        config,
        api_client=api,
        runner=lambda *_: pytest.fail("Must not run whole-source runner"),
    )

    message = {
        "preparationRunId": "run-bnd-01",
        "preparationRuleResultId": "res-bnd-01",
    }
    result = boundary.handle(message, "corr-bnd-01")

    assert result["state"] == "SUCCEEDED"
    assert result["resultId"] == "result-run-bnd-01"

    # Step 1: Claim initiated by boundary
    assert api.claims == ["run-bnd-01"]
    # Step 2: Instructions recorded
    assert len(api.receipts) == 1
    assert api.receipts[0][0] == "run-bnd-01"
    # Step 3: Admission requested BEFORE provider dispatch
    assert len(api.admissions) == 1
    assert api.admissions[0]["preparationRunId"] == "run-bnd-01"
    assert api.admissions[0]["agentRole"] == "rule-set-preparation"
    # Step 4: CAS Consume committed BEFORE model generates output
    assert len(api.consumes) == 1
    assert api.consumes[0]["admissionId"] == "adm-selected-001"
    # Step 5: Model executed exactly once
    assert len(model.calls) == 1
    # Step 6: Completion persisted to API
    assert len(api.completions) == 1
    assert api.completions[0][0:2] == ("run-bnd-01", "SUCCEEDED")


def test_selected_rule_boundary_fails_closed_zero_provider_calls_on_admission_error(
    governed_runtime_assets, monkeypatch
):
    """Proves G-06 Fail-Closed: Boundary halts before model call when server admission is denied."""
    from types import SimpleNamespace
    from rule_set_preparation.boundary import RuleSetPreparationBoundary

    api = GovernedSelectedFixtureApi(
        admission_error=WorkerCallbackError("concurrency limit exceeded", status_code=409)
    )
    model = GovernedSelectedFixtureModel()
    monkeypatch.setattr(selected_rule, "resolve_agent_model", lambda role: model)

    config = SimpleNamespace(nestjs_api_base_url="http://api.test", worker_api_key="key")
    boundary = RuleSetPreparationBoundary(
        config,
        api_client=api,
        runner=lambda *_: pytest.fail("Must not run whole-source runner"),
    )

    message = {
        "preparationRunId": "run-bnd-denied",
        "preparationRuleResultId": "res-bnd-denied",
    }
    result = boundary.handle(message, "corr-bnd-denied")

    assert result["state"] == "FAILED"
    assert len(model.calls) == 0, "Provider model must NEVER be called when admission fails"
    assert len(api.admissions) == 1
    assert api.admissions[0]["preparationRunId"] == "run-bnd-denied"
    assert len(api.consumes) == 0, "Consume CAS must not run when admission failed"
    assert len(api.completions) == 1
    assert api.completions[0][0:2] == ("run-bnd-denied", "FAILED")
class RepairingFixtureModel(SelectedFixtureModel):
    """Returns an invalid draft first and a corrected draft once the rejection feedback arrives."""

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        self.calls.append(messages)
        repaired = any("rejected by structural validation" in str(getattr(m, "content", "")) for m in messages)
        analysis = "corrected" if repaired else "draft"
        return ChatResult(generations=[ChatGeneration(message=AIMessage(content="", tool_calls=[{
            "name": "SelectedPreparationRuleResult", "id": f"fixture-{analysis}",
            "args": {"analysis": analysis, "legalRequirements": [], "assessmentRules": []},
        }]))])


def _rejection(paths=("output.legalRequirements.0.legalRequirementId",)):
    return WorkerCallbackError("invalid output", status_code=422, error_code=SELECTED_RULE_INVALID_RESULT, issue_paths=tuple(paths))


def test_structurally_invalid_draft_is_repaired_once_before_settlement(runtime_assets, monkeypatch):
    events = []
    monkeypatch.setattr(selected_rule, "publish_agent_stream_event", lambda *args, **kwargs: events.append(kwargs["data"]))
    api, model = SelectedFixtureApi(), RepairingFixtureModel()
    api.draft_rejections = [_rejection()]
    assert selected_rule.run_selected_rule_preparation(api, "repairable", model=model)["state"] == "SUCCEEDED"
    assert len(model.calls) == 2
    feedback = model.calls[1][-1].content
    assert "output.legalRequirements.0.legalRequirementId" in feedback
    assert "selected-canonical-rule:" in feedback
    assert "applicabilityMode is UNCONDITIONAL" in feedback
    assert "requires an empty condition list and source support" in feedback
    # Only the corrected draft is persisted; the invalid draft never settles as FAILED.
    assert [(entry[1], entry[2]["analysis"]) for entry in api.completions] == [("SUCCEEDED", "corrected")]
    assert [row["activity_kind"] for row in events] == [
        "SELECTED_RULE_PREPARATION", "SELECTED_RULE_DRAFT_RETURNED", "SELECTED_RULE_VALIDATION",
        "SELECTED_RULE_REPAIR", "SELECTED_RULE_DRAFT_RETURNED", "SELECTED_RULE_VALIDATION",
        "SELECTED_RULE_PREPARED",
    ]
    assert events[2]["outcome"] == "REJECTED"
    previews = [row for row in events if row["activity_kind"] == "SELECTED_RULE_DRAFT_RETURNED"]
    assert [row["selected_attempt"] for row in previews] == [1, 2]
    assert [row["draft_preview"]["summary"] for row in previews] == ["draft", "corrected"]
    assert all(row["draft_preview"]["requirement_count"] == 0 for row in previews)
    assert [(row["selected_attempt"], row["outcome"]) for row in events
            if row["activity_kind"] == "SELECTED_RULE_VALIDATION"] == [(1, "REJECTED"), (2, "PASSED")]


def test_valid_draft_costs_no_extra_model_call(runtime_assets):
    api, model = SelectedFixtureApi(), SelectedFixtureModel()
    assert selected_rule.run_selected_rule_preparation(api, "valid-draft", model=model)["state"] == "SUCCEEDED"
    assert len(model.calls) == 1 and len(api.validations) == 1


def test_repair_is_bounded_and_final_rejection_still_fails_the_item(runtime_assets):
    api, model = SelectedFixtureApi(), RepairingFixtureModel()
    api.draft_rejections = [_rejection(), _rejection()]
    api.reject_output = WorkerCallbackError("invalid output", status_code=422, error_code=SELECTED_RULE_INVALID_RESULT)
    assert selected_rule.run_selected_rule_preparation(api, "still-invalid", model=model)["state"] == "FAILED"
    assert len(model.calls) == 2
    assert [entry[1] for entry in api.completions] == ["SUCCEEDED", "FAILED"]


def test_inconclusive_dry_run_settles_without_repair(runtime_assets):
    api, model = SelectedFixtureApi(), SelectedFixtureModel()
    api.draft_rejections = [WorkerCallbackError("unavailable", status_code=503)]
    assert selected_rule.run_selected_rule_preparation(api, "dry-run-down", model=model)["state"] == "SUCCEEDED"
    assert len(model.calls) == 1


def test_repair_can_be_disabled(runtime_assets, monkeypatch):
    monkeypatch.setenv("LCSP_SELECTED_RULE_MAX_REPAIRS", "0")
    api, model = SelectedFixtureApi(), SelectedFixtureModel()
    api.draft_rejections = [_rejection()]
    selected_rule.run_selected_rule_preparation(api, "no-repair", model=model)
    assert len(model.calls) == 1 and not api.validations


def test_no_repair_when_too_little_deadline_remains(runtime_assets, monkeypatch):
    monkeypatch.setattr(selected_rule, "llm_provider_timeout_seconds", lambda: 5)
    api, model = SelectedFixtureApi(), SelectedFixtureModel()
    api.draft_rejections = [_rejection()]
    selected_rule.run_selected_rule_preparation(api, "short-deadline", model=model)
    assert len(model.calls) == 1


@pytest.mark.parametrize("phase", ["draft", "completion", "marker"])
def test_unresolved_scope_never_repairs_and_retains_failed_draft(runtime_assets, monkeypatch, phase):
    api, model = SelectedFixtureApi(), RepairingFixtureModel()
    error = WorkerCallbackError(
        "review required", status_code=422, error_code=SELECTED_RULE_SCOPE_REVIEW_REQUIRED,
    )
    if phase == "draft":
        api.draft_rejections = [error]
    elif phase == "completion":
        api.reject_output = error
    else:
        original = selected_rule._structured_output

        def with_marker(response):
            output = original(response)
            output["legalRequirements"] = [{
                "coverage": {"nonAssessableReason": "LEGAL_REVIEW_REQUIRED: actor unresolved"},
            }]
            return output

        monkeypatch.setattr(selected_rule, "_structured_output", with_marker)
    result = selected_rule.run_selected_rule_preparation(api, "review-required", model=model)
    assert result["state"] == "FAILED"
    assert len(model.calls) == 1
    assert api.completions[-1][1] == "FAILED"
    assert api.completions[-1][2] is not None
    assert api.completions[-1][3] == SELECTED_RULE_SCOPE_REVIEW_REQUIRED
    if phase == "marker":
        assert not api.validations
        assert api.completions[-1][2]["legalRequirements"][0]["coverage"]["nonAssessableReason"] == "LEGAL_REVIEW_REQUIRED: actor unresolved"
    elif phase == "draft":
        assert len(api.completions) == 1


def test_selected_draft_preview_projects_only_business_fields(monkeypatch):
    events = []
    monkeypatch.setattr(selected_rule, "publish_agent_stream_event", lambda *args, **kwargs: events.append(kwargs["data"]))
    selected_rule._publish_selected_draft({
        "analysis": "Returned legal analysis",
        "legalRequirements": [{"title": "Duty", "proposition": "Preserve user control",
                               "applicabilityConditions": ["A regulated system"], "legalRequirementId": "PRIVATE_ID"}],
        "assessmentRules": [{"concept": "Control", "legalIntent": "Verify the safeguard",
                             "criteria": [{"statement": "Review approval path", "criterionId": "PRIVATE_ID"}]}],
        "prompt": "PRIVATE_PROMPT",
    }, 1)
    preview = events[0]["draft_preview"]
    assert preview["requirements"] == [{"title": "Duty", "description": "Preserve user control", "points": ["A regulated system"]}]
    assert preview["rules"] == [{"title": "Control", "description": "Verify the safeguard", "points": ["Review approval path"]}]
    assert "PRIVATE_" not in str(preview)


def test_repair_uses_safe_category_and_does_not_force_non_assessable_rules():
    rejection = WorkerCallbackError("invalid output", status_code=422, error_code=SELECTED_RULE_INVALID_RESULT, issue_code="REQUIREMENT_LINK_INVALID")
    feedback = selected_rule._repair_messages({"ruleId": "rule"}, {}, rejection)[-1]["content"]
    assert "Check parent requirement and criterion bindings" in feedback
    assert "NON_ASSESSABLE with a factual nonAssessableReason" in feedback
    assert "LEGAL_REVIEW_REQUIRED" in feedback
    assert "Preserve every sourced operative LegalRequirement" in feedback


@pytest.mark.parametrize("decision,coverage,expected", [
    ("APPROVED", "COVERED_BY_ASSESSMENT_RULES", "SUCCEEDED"),
    ("REVIEW_REQUIRED", "NON_ASSESSABLE", "FAILED"),
    ("APPROVED", "NON_ASSESSABLE", "FAILED"),
])
def test_independent_review_overrides_author_self_attestation(runtime_assets, monkeypatch, decision, coverage, expected):
    review_prompt = (runtime_assets.parent / "preparation.semantic-review.txt").read_text(encoding="utf-8")

    api = SelectedFixtureApi()
    original_claim = api.claim_selected_rule_preparation
    ref = {"documentId": "law", "locator": "art-7::cl-1", "contentSha256": "sha256:" + "a" * 64}
    def claim(run_id):
        result = original_claim(run_id)
        result["input"]["citations"] = [{**ref, "content": "Pinned legal provision"}]
        return result
    monkeypatch.setattr(api, "claim_selected_rule_preparation", claim)
    draft = {
        "analysis": "AUTHOR_ANALYSIS",
        "legalRequirements": [{"legalRequirementId": "req", "sourceRefs": [ref],
                               "coverage": {"state": "COVERED_BY_ASSESSMENT_RULES", "nonAssessableReason": None}}],
        "assessmentRules": [{"assessmentRuleId": "rule", "legalRequirementIds": ["req"], "investigationGoals": ["Inspect compliance"]}],
        "semanticValidation": {"status": "PASSED", "verifier": "AUTHOR_SELF_ATTESTATION"},
    }
    check = {"assessmentRuleId": "rule", "legalRequirementId": "req", "verdict": "GROUNDED",
             "rationale": "Independent evidence", "sourceRefs": [ref]}
    review = {"decision": decision, "requirements": [{"legalRequirementId": "req", "coverage": coverage,
              "rationale": "Independent classification", "sourceRefs": [ref]}], "checks": [check]}
    calls = []
    def create(**kwargs):
        return SimpleNamespace(prompt=kwargs["system_prompt"])
    async def invoke(agent, payload, timeout=None):
        calls.append((agent.prompt, payload))
        return {"structured_response": review if agent.prompt == review_prompt else draft}
    monkeypatch.setattr(selected_rule, "create_agent", create)
    monkeypatch.setattr(selected_rule, "_invoke_selected_rule", invoke)
    result = selected_rule.run_selected_rule_preparation(api, "semantic", model=object())
    assert result["state"] == expected
    assert len(calls) == 2
    assert calls[1][0] == review_prompt
    reviewer_input = calls[1][1]["messages"][0]["content"]
    assert "AUTHOR_ANALYSIS" not in reviewer_input and "AUTHOR_SELF_ATTESTATION" not in reviewer_input
    assert "Pinned legal provision" in reviewer_input
    if expected == "SUCCEEDED":
        assert api.completions[-1][2]["semanticValidation"]["checks"] == [check]
    else:
        assert not api.validations
        assert api.completions[-1][3] == SELECTED_RULE_SCOPE_REVIEW_REQUIRED
        assert "semanticValidation" not in api.completions[-1][2]


def test_selected_draft_full_text_parts_and_exact_source_positions(monkeypatch):
    from orchestration.agent_stream import _sanitize_payload

    events = []
    monkeypatch.setattr(selected_rule, "publish_agent_stream_event", lambda *args, **kwargs: events.append(kwargs["data"]))
    a = {"documentId": "doc-a", "locator": "art-17::cl-2::pt-c", "contentSha256": "sha256:" + "a" * 64}
    b = {"documentId": "doc-b", "locator": "art-18::cl-1", "contentSha256": "sha256:" + "b" * 64}
    text = "Nội dung pháp lý đầy đủ. " * 100
    points = [f"Điều kiện {index}" for index in range(64)]
    selected_rule._publish_selected_draft({
        "analysis": text,
        "legalRequirements": [
            {"title": f"Duty {i}", "proposition": text, "applicabilityConditions": points,
             "sourceRefs": [b if i % 2 else a]} for i in range(9)
        ],
        "assessmentRules": [],
    }, 1, [a, b])
    assert len(events) == 2
    previews = [_sanitize_payload({"event_type": "CUSTOM_PROGRESS", "preparation_run_id": "run", "data": data})["data"]["draft_preview"] for data in events]
    assert previews[0]["summary"] == text.strip()
    assert [part["part_index"] for part in previews] == [0, 1]
    rows = [row for part in previews for row in part["requirements"]]
    assert len(rows) == 9
    assert rows[-1]["description"] == text.strip()
    assert rows[0]["points"] == points
    assert rows[1]["citation_indexes"] == [1]
    assert rows[0]["citation_indexes"] == [0]
    assert "sha256:" not in str(previews)


def test_drop_rules_without_investigation_goals():
    from rule_set_preparation.selected_rule import _drop_rules_without_investigation_goals

    output = {
        "legalRequirements": [
            {"legalRequirementId": "req-1", "coverage": {"state": "COVERED_BY_ASSESSMENT_RULES"}},
            {"legalRequirementId": "req-2", "coverage": {"state": "COVERED_BY_ASSESSMENT_RULES"}},
        ],
        "assessmentRules": [
            {"assessmentRuleId": "rule-empty", "legalRequirementIds": ["req-1"], "investigationGoals": []},
            {"assessmentRuleId": "rule-valid", "legalRequirementIds": ["req-2"], "investigationGoals": ["Inspect logging"]},
        ],
    }
    _drop_rules_without_investigation_goals(output)
    assert [r["assessmentRuleId"] for r in output["assessmentRules"]] == ["rule-valid"]
    assert output["legalRequirements"][0]["coverage"]["state"] == "NON_ASSESSABLE"
    assert output["legalRequirements"][0]["coverage"]["nonAssessableReason"].startswith("NO_INVESTIGATION_GOALS:")
    assert output["legalRequirements"][1]["coverage"]["state"] == "COVERED_BY_ASSESSMENT_RULES"


def test_normalize_assessment_rule_hints_strips_abstract_graph_noise_and_deduplicates():
    from rule_set_preparation.selected_rule import _normalize_assessment_rule_hints

    output = {
        "assessmentRules": [
            {
                "assessmentRuleId": "rule-1",
                "mainGroup": "INCIDENT_AND_BREACH_RESPONSE",
                "keywords": ["circuit_breaker", "circuit_breaker", "fallback"],
                "investigationGoals": ["Check handler", "Check handler"],
                "requiredEvidence": [
                    "Source code and tests for incident mitigation",
                    "Bằng chứng vận hành thực tế khi có sự cố",
                ],
                "supportingEvidence": ["Tài liệu hướng dẫn vận hành"],
                "graphQueries": [{"name": "abstract"}],
                "startingNodeTypes": ["AI_SYSTEM", "SERVICE"],
                "targetNodeTypes": ["MITIGATION_CONTROL"],
                "edgeStrategies": ["IMPLEMENTS"],
            }
        ]
    }
    _normalize_assessment_rule_hints(output)
    rule = output["assessmentRules"][0]
    assert rule["keywords"] == ["circuit_breaker", "fallback"]
    assert rule["investigationGoals"] == ["Check handler"]
    assert rule["requiredEvidence"] == ["Source code and tests for incident mitigation"]
    for removed_key in (
        "supportingEvidence",
        "graphQueries",
        "startingNodeTypes",
        "targetNodeTypes",
        "edgeStrategies",
    ):
        assert removed_key not in rule


def test_normalize_assessment_rule_hints_strips_extended_non_repo_evidence_categories():
    from rule_set_preparation.selected_rule import _normalize_assessment_rule_hints

    output = {
        "assessmentRules": [
            {
                "assessmentRuleId": "rule-ext-non-repo",
                "requiredEvidence": [
                    "Source code implementing machine-readable watermark embedding",
                    "Hợp đồng SLA và thỏa thuận thương mại với đối tác",
                    "Biên bản đào tạo nhân sự và quyết định thành lập hội đồng đạo đức",
                    "Chứng từ bảo hiểm trách nhiệm dân sự và bồi thường thiệt hại",
                    "Hồ sơ đăng ký cơ chế thử nghiệm có kiểm soát (sandbox) và chứng nhận hợp quy",
                    "Báo cáo sự cố gửi Bộ Khoa học và Công nghệ",
                    "Quy chế nội bộ tổ chức và quy trình quản trị ngoài hệ thống",
                    "Biên bản kiểm định hạ tầng vật lý trung tâm dữ liệu",
                    "Third-party vendor contract and SLA agreement",
                    "HR training records and ethics committee charter",
                    "Insurance policy and tax incentive approval",
                    "Regulatory filing and conformity certificate",
                    "Physical facility inspection report",
                    "Configuration, schema, and tests for risk classification",
                ],
            }
        ]
    }
    _normalize_assessment_rule_hints(output)
    assert output["assessmentRules"][0]["requiredEvidence"] == [
        "Source code implementing machine-readable watermark embedding",
        "Configuration, schema, and tests for risk classification",
    ]


def test_normalize_assessment_rule_hints_sanitizes_non_repo_phrases_in_investigation_goals():
    from rule_set_preparation.selected_rule import _normalize_assessment_rule_hints

    output = {
        "assessmentRules": [
            {
                "assessmentRuleId": "rule-goals-clean",
                "investigationGoals": [
                    "Kiểm tra việc duy trì cơ chế qua mã nguồn, cấu hình, kiểm thử và bằng chứng vận hành",
                    "Thu thập hồ sơ pháp lý và biên bản đào tạo nhân sự ngoài hệ thống",
                    "Verify watermark configuration and unit tests",
                ],
                "requiredEvidence": [
                    "Source code and tests",
                ],
            }
        ]
    }
    _normalize_assessment_rule_hints(output)
    assert output["assessmentRules"][0]["investigationGoals"] == [
        "Kiểm tra việc duy trì cơ chế qua mã nguồn, cấu hình, kiểm thử",
        "Verify watermark configuration and unit tests",
    ]

