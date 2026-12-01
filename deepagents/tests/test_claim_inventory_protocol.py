"""Provider-free native-tool protocol tests, including real TypeScript Gate convergence."""
import json
from copy import deepcopy
from contextlib import contextmanager

import pytest



from middleware.failure_policy import NoProgressDetected
from rule_set_preparation.claim_inventory import claim_id, fingerprint, normalized_graph

from structural_semantic_fixture import mechanical_arguments
from claim_protocol_harness import RUN, ScriptedApi, runtime, bridge, call, discover, author


class _GovernedPreparationApi:
    """Test-only server authority for native preparation model turns."""

    def __init__(self, namespace):
        from test_api_capability_recovery_store import MemoryRecoveryApi

        self.namespace = namespace
        self.requests = []
        self.consumes = []
        self.recovery_api = MemoryRecoveryApi()

    def recovery_operation(self, payload):
        # Why: native graph turns must retain encrypted capability and answer evidence on the server.
        # How: forward to the in-memory API contract fake used by recovery tests.
        # Invariant: the test never relies on worker-local SQLite for dispatch authority.
        return self.recovery_api.recovery_operation(payload)

    def post_settled_usage(self, _payload):
        # Why: STARTED attempt telemetry is committed before each scripted model turn.
        # How: acknowledge the separate non-billable telemetry callback.
        # Invariant: telemetry acknowledgement cannot replace admission or settlement.
        return None

    def request_invocation_admission(self, payload):
        self.requests.append(payload)
        ordinal = len(self.requests)
        return {
            "admissionId": f"claim-protocol-{self.namespace}-admission-{ordinal}",
            "invocationId": f"claim-protocol-{self.namespace}-invocation-{ordinal}",
            "capabilityToken": f"claim-protocol-capability-{ordinal}",
            "state": "ADMITTED",
        }

    def consume_invocation_admission(self, payload):
        self.consumes.append(payload)
        return {"consumed": True}

    def settle_invocation_usage(self, payload):
        return {"settled": True, "slotReleased": True, "debitMode": "OFF"}


@contextmanager
def _governed_native_graph(monkeypatch, tmp_path, model):
    """Bind offline scripted turns to a real run context and test-only admission API."""
    from conftest import use_model_routes
    from middleware import usage_metering
    from middleware.paid_admission import isolated_test_scripted_models, register_test_scripted_model
    from middleware.usage_metering import AgentRunState, activate_agent_run_state

    # Why: Native graph tests now cross the same server-issued admission boundary as production.
    # How: Register the scripted route and persist encrypted capability state in a temporary store.
    # Invariant: Missing context still fails closed; tests never contact localhost or use a real wallet.
    use_model_routes(monkeypatch, {
        "routes": {"primary": {"provider": "anthropic", "protocol": "anthropic", "model": "claude-sonnet-4-6", "options": {"max_output_tokens": 4096, "context_window_tokens": 1000000}}},
        "roles": {"default": "primary", "rule-set-preparation": "primary", "claim-author": "primary"},
    })
    monkeypatch.setenv("WORKER_ENVELOPE_ENCRYPTION_KEY", "a" * 64)
    monkeypatch.setenv("WORKER_RECOVERY_DB_PATH", str(tmp_path / "capability-recovery.sqlite3"))
    monkeypatch.setenv("USAGE_RECOVERY_STORE_PATH", str(tmp_path / "usage-recovery.sqlite3"))
    # The scripted model has no native provider transport; identity is vouched for by the
    # isolated registry, while unrelated models retain the production identity check.
    original_identity = usage_metering.assert_model_identity
    monkeypatch.setattr(usage_metering, "assert_model_identity", lambda candidate, response=None: None if candidate is model else original_identity(candidate, response))
    authority = _GovernedPreparationApi(tmp_path.name)
    state = AgentRunState(run_id=RUN, agent_role="rule-set-preparation", preparation_run_id=RUN, api_client=authority)
    with isolated_test_scripted_models():
        register_test_scripted_model(model, "primary", credential_salt="0" * 64)
        with activate_agent_run_state(state):
            yield authority


@pytest.fixture(scope="module")
def seed():
    return bridge({"action": "INIT"})


def test_real_native_tools_and_api_gate_converge_without_provider_or_preparation(seed):
    seed, ctx, tools, api = runtime(seed)
    remap = discover(seed, ctx, tools)
    ready = call(tools, "finalize_semantic_claim_inventory")
    assert ready["outcome"] == "PASSED", ready
    assert ctx.inventory.phase == "CLAIM_INVENTORY_READY"
    frozen = deepcopy(ctx.inventory.frozen)
    author(seed, ctx, tools, remap)
    result = call(tools, "validate_compliance_rule_set")
    assert result["outcome"] == "PASSED", result
    assert ctx.inventory.phase == "SUBMISSION_READY"
    assert ctx.inventory.frozen == frozen
    assert call(tools, "submit_compliance_rule_set")["preparationState"] == "SUCCEEDED"
    assert ctx.inventory.phase == "COMPLETION"
    assert api.submitted["claimInventory"]["fingerprint"] == ready["fingerprint"]
    assert all(r["sourceRefs"] for r in api.submitted["legalRequirements"])
    assert all(r["sourceRefs"] for r in api.submitted["assessmentRules"])


def test_incomplete_inventory_feedback_then_no_progress_before_submission(seed):
    _, ctx, tools, _ = runtime(seed)
    # The graph schema needs at least one claim, but missing reviews are a real inventory gap.
    c = seed["packet"]["semanticGraph"]["claims"][0]
    call(tools, "register", identity_key="duty", source_node_ids=c["sourceNodeIds"], claim_type="DUTY", statement=c["statement"], actor=c["operative"]["actor"], action=c["operative"]["action"])
    assert "NO_PROGRESS" not in call(tools, "validate_semantic_claim_inventory")
    second = call(tools, "validate_semantic_claim_inventory")
    assert second["NO_PROGRESS"]
    with pytest.raises(NoProgressDetected):
        call(tools, "validate_semantic_claim_inventory")
    assert ctx.submission is None


def test_valid_discovery_repair_then_rule_repair_keeps_denominator_fixed(seed):
    seed, ctx, tools, _ = runtime(seed)
    remap = discover(seed, ctx, tools)
    missing_node = next(iter(ctx.draft["sourceAccounting"]))
    review = ctx.draft["sourceAccounting"].pop(missing_node)
    assert call(tools, "validate_semantic_claim_inventory")["outcome"] == "FAILED"
    ctx.draft["sourceAccounting"][missing_node] = review
    assert call(tools, "finalize_semantic_claim_inventory")["outcome"] == "PASSED"
    frozen_hash = ctx.inventory.frozen_fingerprint
    author(seed, ctx, tools, remap)
    req = next(iter(ctx.draft["legalRequirements"].values()))
    removed = req["claimBindings"].pop()
    first = call(tools, "validate_compliance_rule_set")
    assert first["outcome"] == "FAILED"
    req["claimBindings"].append(removed)
    assert call(tools, "validate_compliance_rule_set")["outcome"] == "PASSED"
    assert ctx.inventory.frozen_fingerprint == frozen_hash


def test_freeze_forbids_mutation_and_reopen_invalidates_and_remaps(seed):
    seed, ctx, tools, api = runtime(seed)
    remap = discover(seed, ctx, tools)
    assert call(tools, "finalize_semantic_claim_inventory")["outcome"] == "PASSED"
    author(seed, ctx, tools, remap)
    old = ctx.draft_packet()
    cid = next(iter(ctx.inventory.identities))
    assert call(tools, "update", claim_id=cid, claim_type="CONTEXT", statement="changed")["outcome"] == "FAILED"
    reopened = call(tools, "reopen_semantic_claim_inventory", reason="Additional material claim discovered in source review")
    assert reopened["revision"] == 2
    assert not ctx.draft["legalRequirements"] and not ctx.draft["assessmentRules"]
    assert ctx.inventory.phase == "CLAIM_DISCOVERY" and cid not in ctx.inventory.identities
    stale = api.validate_compliance_rule_set(RUN, old)
    assert any(x["code"] in ["STALE_INVENTORY_BINDING", "CLAIM_INVENTORY_REQUIRED"] for x in stale["failures"])


def test_canonical_identity_ignores_wording_order_and_call_order():
    one = claim_id(RUN, 1, ["b", "a"], "  export   Duty ")
    assert one == claim_id(RUN, 1, ["a", "b"], "export duty")
    assert one != claim_id(RUN, 2, ["a", "b"], "export duty")


def test_schema_failure_no_progress_uses_effective_state_not_invalid_literal(seed):
    _, ctx, tools, _ = runtime(seed)
    call(tools, "register", identity_key="test", source_node_ids=[], claim_type="DUTY", statement="bad one")
    result = call(tools, "register", identity_key="other", source_node_ids=[], claim_type="DUTY", statement="different invalid wording")
    assert result["NO_PROGRESS"]
    with pytest.raises(NoProgressDetected):
        call(tools, "register", identity_key="third", source_node_ids=[], claim_type="DUTY", statement="still invalid")
    assert not ctx.inventory.identities


def test_bounded_inventory_queries_and_no_giant_mutation_tool(seed):
    seed, ctx, tools, _ = runtime(seed)
    discover(seed, ctx, tools)
    assert "add_to_packet_draft" not in tools
    result = call(tools, "get_claim_inventory", kind="CLAIMS", limit=2)
    assert len(result["items"]) == 2 and result["nextOffset"] == 2
    assert len(json.dumps(result)) < 24000


def test_four_claims_in_one_review_stay_distinct_and_omissions_have_specific_ids(seed):
    seed, ctx, tools, api = runtime(seed)
    remap = discover(seed, ctx, tools)
    node = next(n for n, review in ctx.draft["sourceAccounting"].items() if not review["claimIds"])
    ids = {}
    for kind, statement in [("DUTY", "The authority must compensate eligible persons"),
                            ("CONTEXT", "Context about the compensation regime"),
                            ("EXCEPTION", "Except where a final order excludes compensation"),
                            ("TRANSITION_RULE", "Compensation applies to claims arising after 2030-01-01")]:
        args = mechanical_arguments(ctx, dict(identity_key="mixed." + kind, source_node_ids=[node],
                      claim_type=kind, statement=statement, **({"actor": "The authority", "action": "compensate eligible persons"} if kind == "DUTY" else {})))
        if kind == "DUTY":
            args["assessability"] = "EXTERNAL_FULFILLMENT"
            args["semantic_frame"]["externalFulfillmentAspect"] = "Actual compensation payment by the authority"
        result = call(tools, "register", **args)
        ids[kind] = result["claim"]["claimId"]
    for kind in ["EXCEPTION", "TRANSITION_RULE"]:
        assert call(tools, "link", from_claim_id=ids[kind], to_claim_id=ids["DUTY"], kind="EXCEPTION_TO" if kind == "EXCEPTION" else "TEMPORALLY_APPLIES_TO")["outcome"] == "PASSED"
    call(tools, "link", from_claim_id=ids["CONTEXT"], to_claim_id=ids["DUTY"], kind="CONTEXT_FOR")
    assert call(tools, "account_source", source_node_id=node, claim_ids=list(ids.values()))["outcome"] == "PASSED"
    assert call(tools, "finalize_semantic_claim_inventory")["outcome"] == "PASSED"
    assert len(next(r for r in ctx.inventory.frozen["sourceAccounting"] if r["sourceNodeId"] == node)["claimIds"]) == 4
    author(seed, ctx, tools, remap)
    result = call(tools, "author_legal_requirement", requirement_key="external-compensation", title="Compensation",
                  operative_claim_ids=[ids["DUTY"]], applicability_claim_ids=[], context_claim_ids=[ids["CONTEXT"]],
                  exception_claim_ids=[ids["EXCEPTION"]], qualifier_claim_ids=[ids["TRANSITION_RULE"]], non_repository_duty=True,
                  non_assessable_reason="Performance is an external authority payment, not a repository capability")
    assert result["outcome"] == "PASSED", result
    assert call(tools, "validate_compliance_rule_set")["outcome"] == "PASSED"
    for kind in ["DUTY", "TRANSITION_RULE", "EXCEPTION"]:
        candidate = ctx.draft_packet()
        requirement = next(r for r in candidate["legalRequirements"] if r["legalRequirementId"] == "external-compensation")
        requirement["claimBindings"] = [b for b in requirement["claimBindings"] if b["claimId"] != ids[kind]]
        result = api.validate_compliance_rule_set(RUN, candidate)
        assert {"code": "UNACCOUNTED_SEMANTIC_CLAIM", "ref": "claim:" + ids[kind]} in [{"code": f["code"], "ref": f["ref"]} for f in result["failures"]]
    candidate = ctx.draft_packet()
    candidate["assessmentRules"][0]["requiredEvidence"] = ["System MUST implement automatic blocking and automatic unblocking"]
    result = api.validate_compliance_rule_set(RUN, candidate)
    assert any(f["code"] == "DOWNSTREAM_AUTHORITY_MISMATCH" for f in result["failures"])


def test_rule_validation_no_progress_cannot_be_evaded_by_titles_or_progress_notes(seed):
    seed, ctx, tools, _ = runtime(seed)
    remap = discover(seed, ctx, tools)
    call(tools, "finalize_semantic_claim_inventory")
    author(seed, ctx, tools, remap)
    requirement = next(iter(ctx.draft["legalRequirements"].values()))
    requirement["claimBindings"].pop()
    assert call(tools, "validate_compliance_rule_set")["outcome"] == "FAILED"
    requirement["title"] = "A different label does not repair missing claim authority"
    assert call(tools, "validate_compliance_rule_set")["NO_PROGRESS"]
    requirement["title"] = "Yet another label"
    with pytest.raises(NoProgressDetected):
        call(tools, "validate_compliance_rule_set")
    assert not ctx.submission


def test_indexed_review_and_paginated_claim_lookup_at_corpus_scale(seed):
    import time
    _, ctx, tools, _ = runtime(seed)
    nodes = [nid for nid,n in ctx.source_graph.nodes.items() if n["content"].strip()]
    started = time.perf_counter()
    for i in range(2000):
        result = ctx.inventory.put_claim("scale." + str(i), [nodes[i % len(nodes)]], "CONTEXT",
                                         "Synthetic contextual proposition " + str(i), None, None, True, None, **{k: v for k, v in mechanical_arguments(ctx, {"source_node_ids": [nodes[i % len(nodes)]], "claim_type": "CONTEXT"}).items() if k in {"source_support", "semantic_authority", "semantic_frame", "assessability"}})
        assert result["outcome"] == "PASSED"
    for node, claims in ctx.inventory.claims_by_node.items():
        # At most 128 claims per review is the bounded tool contract; this test measures lookup, not oversized mutation rejection.
        if len(claims) <= 128:
            result = call(tools, "account_source", source_node_id=node, claim_ids=sorted(claims))
            assert result["outcome"] == "PASSED"
    result = call(tools, "get_claim_inventory", kind="CLAIMS", source_node_id=nodes[0], limit=10)
    assert len(result["items"]) == 10 and result["total"] >= 100
    assert time.perf_counter() - started < 10


def test_native_managed_agent_uses_same_thread_phase_protocol_without_provider(seed, tmp_path, monkeypatch):
    from langchain_core.messages import AIMessage
    from rule_set_preparation.agent import create_rule_set_preparation_agent
    from test_rule_set_preparation_native_isolation_preparation import RuleSetPreparationScriptedModel
    seed, recorded_ctx, tools, _ = runtime(seed)
    remap = discover(seed, recorded_ctx, tools)
    assert call(tools, 'finalize_semantic_claim_inventory')['outcome'] == 'PASSED'
    actions = []
    class RecordingTool:
        def __init__(self, name, tool): self.name, self.tool = name, tool
        def invoke(self, args):
            actions.append(AIMessage(content='', tool_calls=[{'name': self.name, 'args': args, 'id': str(len(actions))}]))
            return self.tool.invoke(args)
    recording = {name: RecordingTool(name, tool) for name, tool in tools.items()}
    author(seed, recorded_ctx, recording, remap)
    call(recording, 'validate_compliance_rule_set')
    actions.append(AIMessage(content='', tool_calls=[{'name': 'submit_compliance_rule_set', 'args': {}, 'id': 'submit'}]))
    _, ctx, current, api = runtime(seed)
    discover(seed, ctx, current)
    assert call(current, 'finalize_semantic_claim_inventory')['outcome'] == 'PASSED'
    frozen = deepcopy(ctx.inventory.frozen)
    model = RuleSetPreparationScriptedModel(responses=actions)
    agent = create_rule_set_preparation_agent(context=ctx, legal_source_root=tmp_path, model=model)
    with _governed_native_graph(monkeypatch, tmp_path, model) as authority:
        agent.invoke({'messages': [{'role': 'user', 'content': 'Author, validate and submit the committed inventory'}]})
    assert authority.requests and len(authority.requests) == len(authority.consumes)
    assert ctx.submission and api.submitted['claimInventory']['revision'] == 1
    assert ctx.inventory.frozen == frozen and ctx.inventory.phase == 'COMPLETION'
    assert 'author_legal_requirement' in {name for names in model.bound_tool_names for name in names}


def test_typed_tools_convert_for_provider_and_candidate_removal_preserves_freeze(seed):
    from langchain_google_genai import ChatGoogleGenerativeAI
    seed, ctx, tools, _ = runtime(seed)
    ChatGoogleGenerativeAI(model="gemini-3.5-flash-lite", api_key="fixture").bind_tools(list(tools.values()))
    remap = discover(seed, ctx, tools)
    call(tools, "finalize_semantic_claim_inventory")
    author(seed, ctx, tools, remap)
    frozen = deepcopy(ctx.inventory.frozen)
    requirement = next(iter(ctx.draft["legalRequirements"]))
    result = call(tools, "remove_rule_candidate", kind="LEGAL_REQUIREMENT", candidate_id=requirement, reason="Replace an incompatible aggregation")
    assert result["outcome"] == "PASSED" and result["invalidatedAssessmentRules"]
    assert ctx.inventory.frozen == frozen
    author(seed, ctx, tools, remap)
    assert call(tools, "validate_compliance_rule_set")["outcome"] == "PASSED"


@pytest.mark.parametrize("parallel_batch", [False, True])
def test_native_graph_terminates_repeated_inventory_validation_after_feedback(seed, tmp_path, monkeypatch, parallel_batch):
    from langchain_core.messages import AIMessage
    from rule_set_preparation.agent import create_rule_set_preparation_agent
    from test_rule_set_preparation_native_isolation_preparation import RuleSetPreparationScriptedModel
    _, ctx, _, api = runtime(seed)
    calls = [{'name': 'finalize_semantic_claim_inventory', 'args': {}, 'id': f'invalid-{i}'} for i in range(4 if parallel_batch else 3)]
    responses = ([AIMessage(content='', tool_calls=calls[:3]), AIMessage(content='', tool_calls=calls[3:])] if parallel_batch else
        [AIMessage(content='', tool_calls=[c]) for c in calls])
    model = RuleSetPreparationScriptedModel(responses=responses)
    agent = create_rule_set_preparation_agent(context=ctx, legal_source_root=tmp_path, model=model)
    with _governed_native_graph(monkeypatch, tmp_path, model) as authority:
        with pytest.raises(NoProgressDetected):
            agent.invoke({'messages': [{'role': 'user', 'content': 'Finalize without the required coverage'}]})
    assert authority.requests and len(authority.requests) == len(authority.consumes)
    assert ctx.inventory.inventory_validation_calls == 3 and api.submitted is None
    assert ctx.trace[-1]['phase'] == 'CLAIM_INVENTORY_VALIDATION'


def test_empty_inventory_is_actionable_feedback_without_callback_exception(seed):
    _, ctx, tools, _ = runtime(seed)
    result = call(tools, "validate_semantic_claim_inventory")
    assert result["outcome"] == "FAILED" and "INCOMPLETE_STRUCTURAL_ACCOUNTING" in result["gaps"]
    assert ctx.inventory.phase == "CLAIM_DISCOVERY"


def test_legitimate_multiple_narrowings_keep_distinct_criterion_ids(seed):
    seed, ctx, tools, _ = runtime(seed)
    remap = discover(seed, ctx, tools)
    call(tools, "finalize_semantic_claim_inventory")
    author(seed, ctx, tools, remap)
    first = next(iter(ctx.draft["assessmentRules"].values()))
    second = call(tools, "author_assessment_rule", assessment_rule_id="additional-narrowing", concept="A narrower investigation",
                  legal_requirement_ids=first["legalRequirementIds"], investigation_focus="Only one repository endpoint is inspected in this optional investigation")
    assert second["outcome"] == "PASSED"
    assert second["assessmentRule"]["criteria"][0]["criterionId"] != first["criteria"][0]["criterionId"]
    assert call(tools, "validate_compliance_rule_set")["outcome"] == "PASSED"


def test_discovery_reason_rewording_does_not_repair_same_structural_gaps(seed):
    seed, ctx, tools, _ = runtime(seed)
    discover(seed, ctx, tools)
    ctx.draft["sourceAccounting"].pop(next(n for n, row in ctx.draft["sourceAccounting"].items() if row["claimIds"]))
    assert call(tools, "validate_semantic_claim_inventory")["outcome"] == "FAILED"
    review = next(row for row in ctx.draft["sourceAccounting"].values() if not row["claimIds"])
    review["nonSemanticReason"] = "Another explanation for the same structural heading disposition"
    assert call(tools, "validate_semantic_claim_inventory")["NO_PROGRESS"]
    review["nonSemanticReason"] = "A third wording does not review the missing node"
    with pytest.raises(NoProgressDetected):
        call(tools, "validate_semantic_claim_inventory")


def test_parallel_claim_update_cannot_cross_inventory_freeze(seed):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event
    seed, ctx, tools, api = runtime(seed)
    discover(seed, ctx, tools)
    entered, release = Event(), Event()
    original = api.claim_inventory_operation
    def delayed(run_id, action, revision, **fields):
        if action == "FINALIZE":
            entered.set()
            assert release.wait(5)
        return original(run_id, action, revision, **fields)
    api.claim_inventory_operation = delayed
    claim = next(iter(ctx.draft["semanticClaims"].values()))
    with ThreadPoolExecutor(max_workers=2) as pool:
        freeze = pool.submit(call, tools, "finalize_semantic_claim_inventory")
        assert entered.wait(5)
        update = pool.submit(call, tools, "update", claim_id=claim["claimId"], claim_type="CONTEXT", statement="Late mutation")
        assert not update.done()
        release.set()
        assert freeze.result()["outcome"] == "PASSED"
        assert update.result()["outcome"] == "FAILED"
    assert normalized_graph(ctx.inventory.graph()) == ctx.inventory.frozen


def test_phase_fingerprints_and_accounting_survive_safe_durable_stream(seed):
    from orchestration.agent_stream import AgentStreamSession, activate_agent_stream
    seed, ctx, tools, _ = runtime(seed)
    events = []
    session = AgentStreamSession(assessment_id=None, run_id="offline-protocol", correlation_id="offline-correlation", boundary_name="rule-set-preparation", emit_payload=events.append, boundary_type="RULE_SET_PREPARATION", preparation_run_id=RUN)
    with activate_agent_stream(session):
        remap = discover(seed, ctx, tools)
        call(tools, "finalize_semantic_claim_inventory")
        author(seed, ctx, tools, remap)
        call(tools, "validate_compliance_rule_set")
    validations = [e["data"] for e in events if e.get("data", {}).get("activity_kind") == "CLAIM_PHASE_VALIDATION"]
    assert [e["phase"] for e in validations] == ["CLAIM_INVENTORY_VALIDATION", "RULE_VALIDATION"]
    assert all(e["durability"] == "DURABLE" and len(e["claim_inventory_fingerprint"]) == 64 for e in validations)
    assert len({e["claim_inventory_fingerprint"] for e in validations}) == 1
    assert validations[0]["coverage"]["semanticClaims"]["unaccounted"] > 0
    assert validations[-1]["coverage"]["semanticClaims"]["unaccounted"] == 0
    transitions = [e["data"]["phase"] for e in events if e.get("data", {}).get("activity_kind") == "CLAIM_PHASE_TRANSITION"]
    assert "CLAIM_INVENTORY_READY" in transitions and "RULE_AUTHORING" in transitions and "SUBMISSION_READY" in transitions


def test_combined_packet_arguments_are_rejected_even_if_provider_ignores_schema(seed):
    _, ctx, tools, _ = runtime(seed)
    result = call(tools, "validate_compliance_rule_set", packet={"legalRequirements": []})
    assert result["outcome"] == "FAILED" and "CLAIM_SCHEMA_INVALID" in result["gaps"]
    assert "replacement packet" in tools["validate_compliance_rule_set"].description
    assert not ctx.draft["legalRequirements"]


def test_callback_runtime_failure_is_not_mislabeled_as_claim_shape_error(seed):
    from tools.common.capabilities.platform.api_client import WorkerCallbackError
    seed, ctx, tools, api = runtime(seed)
    remap = discover(seed, ctx, tools)
    call(tools, "finalize_semantic_claim_inventory")
    author(seed, ctx, tools, remap)
    def unavailable(*args): raise WorkerCallbackError("Synthetic API unavailable", status_code=503)
    api.validate_compliance_rule_set = unavailable
    with pytest.raises(WorkerCallbackError):
        call(tools, "validate_compliance_rule_set")


@pytest.mark.production_instruction_bundle
@pytest.mark.parametrize("optimized", [False, True])
def test_harness_preparation_native_authoring_rehearsal(seed, tmp_path, monkeypatch, optimized):
    """Run the existing native authoring protocol with all four scoped Preparation skills."""
    from langchain_core.messages import AIMessage
    from rule_set_preparation.agent import create_rule_set_preparation_agent
    from rule_set_preparation.preparation_skills import _SKILLS
    from test_rule_set_preparation_native_isolation_preparation import RuleSetPreparationScriptedModel
    from evals.run_manifest import digest
    from harness_optimization.components import UNIFIED_PREPARATION_COMPONENTS, build_component_bundle
    from runtime_instruction_bundle import (
        production_runtime_bundle, registered_instruction_reference, instruction_content_digest, root_research_instruction_scope,
    )

    seed, recorded_ctx, tools, _ = runtime(seed)
    remap = discover(seed, recorded_ctx, tools)
    assert call(tools, "finalize_semantic_claim_inventory")["outcome"] == "PASSED"
    actions = [AIMessage(content="", tool_calls=[{
        "name": "load_preparation_skill", "args": {"name": name}, "id": f"skill-{index}",
    }]) for index, name in enumerate(sorted(_SKILLS))]

    class RecordingTool:
        def __init__(self, name, tool):
            self.name, self.tool = name, tool

        def invoke(self, args):
            actions.append(AIMessage(content="", tool_calls=[{
                "name": self.name, "args": args, "id": str(len(actions)),
            }]))
            return self.tool.invoke(args)

    recording = {name: RecordingTool(name, tool) for name, tool in tools.items()}
    author(seed, recorded_ctx, recording, remap)
    call(recording, "validate_compliance_rule_set")
    actions.append(AIMessage(content="", tool_calls=[{
        "name": "submit_compliance_rule_set", "args": {}, "id": "submit",
    }]))
    _, ctx, current, api = runtime(seed)
    discover(seed, ctx, current)
    assert call(current, "finalize_semantic_claim_inventory")["outcome"] == "PASSED"
    frozen = deepcopy(ctx.inventory.frozen)
    baseline = registered_instruction_reference()
    production_before = production_runtime_bundle(fresh=True)
    candidate = build_component_bundle(
        baseline, instruction_content_digest(baseline),
        UNIFIED_PREPARATION_COMPONENTS if optimized else (), preparation=True,
    )
    model = RuleSetPreparationScriptedModel(responses=actions)
    # This is an offline test with the existing test-only admission API and no provider.
    with root_research_instruction_scope(candidate, instruction_content_digest(candidate)):
        agent = create_rule_set_preparation_agent(context=ctx, legal_source_root=tmp_path, model=model)
        with _governed_native_graph(monkeypatch, tmp_path, model) as authority:
            agent.invoke({"messages": [{"role": "user", "content": "Author, validate and submit the committed inventory"}]})
        assert authority.requests and len(authority.requests) == len(authority.consumes)
        expected = {name: digest(candidate.instruction("skill." + name)) for name in _SKILLS}
        assert ctx.used_skill_hashes == expected
        assert any(receipt.get("availableSkillsSha256") == expected
                   and receipt.get("selectedSkillsSha256") == expected
                   for receipt in ctx.model_facing_manifests.values())
    assert ctx.submission and api.submitted["claimInventory"]["revision"] == 1
    assert ctx.inventory.frozen == frozen and ctx.inventory.phase == "COMPLETION"
    assert production_runtime_bundle().instruction("preparation.authoring") == production_before.instruction("preparation.authoring")
