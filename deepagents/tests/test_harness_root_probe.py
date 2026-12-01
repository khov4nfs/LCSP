"""Verify research overlays reach actual native Root model calls, not just a simulator."""
from __future__ import annotations

import pytest
from langchain_core.messages import SystemMessage
from langgraph.checkpoint.memory import InMemorySaver

from assessment_root.agent import create_assessment_root_agent
from evals.harness_root_probe import ARMS, ROOT_ID, bundle_digest, root_arm_scope, run_root_probe
from runtime_instruction_bundle import production_runtime_bundle, registered_instruction_reference, root_research_bundle_pin
from test_assessment_root_agent import FakeClient, RootScriptedModel, _run, complete_root_messages

# Exercise the actual registered loader rather than the global offline fixture substitute.
pytestmark = pytest.mark.production_instruction_bundle


@pytest.mark.parametrize("arm", tuple(ARMS))
def test_native_root_receives_exact_research_guidance(tmp_path, arm):
    baseline = registered_instruction_reference()
    production_before = production_runtime_bundle(fresh=True)
    original = baseline.instruction(ROOT_ID)
    base_digest = bundle_digest(baseline)
    with root_arm_scope(arm, baseline, base_digest) as scoped_digest:
        scoped = production_runtime_bundle()
        assert root_research_bundle_pin() == scoped_digest
        assert scoped.instruction(ROOT_ID) == (
            original + "\n\n" + "\n".join(ARMS[arm]) if ARMS[arm] else original
        )
        assert all(scoped.instruction(name) == baseline.instruction(name)
                   for name in baseline.entries if name != ROOT_ID)
        assert (scoped_digest == base_digest) == (arm == "H0")
        client = FakeClient()
        run = _run(tmp_path, client)
        model = RootScriptedModel(responses=complete_root_messages())
        agent = create_assessment_root_agent(
            run=run, model=model, governance=(), graph_tools=[], checkpointer=InMemorySaver()
        )
        agent.invoke(
            {"messages": [{"role": "user", "content": "Assess the pinned fixture."}]},
            config={"configurable": {"thread_id": run.thread_id}},
        )
        system = [str(message.content) for turn in model.prompts for message in turn
                  if isinstance(message, SystemMessage)]
        assert system and all(original in text for text in system)
        for guidance in ARMS["H3"]:
            assert all((guidance in text) == (guidance in ARMS[arm]) for text in system)
        assert run.prompt_manifest["promptsSha256"].get("resolved_system_message")
    assert root_research_bundle_pin() is None
    assert baseline.instruction(ROOT_ID) == original
    assert production_runtime_bundle().instruction(ROOT_ID) == production_before.instruction(ROOT_ID)


def test_scope_fail_closed_and_restores_after_error():
    baseline = registered_instruction_reference()
    production_before = production_runtime_bundle(fresh=True)
    original = baseline.instruction(ROOT_ID)
    with pytest.raises(ValueError, match="BASELINE_DRIFT"):
        with root_arm_scope("H1", baseline, "0" * 64):
            pytest.fail("drifted bundle admitted")
    with pytest.raises(ValueError, match="UNKNOWN_ARM"):
        with root_arm_scope("LIVE", baseline, bundle_digest(baseline)):
            pytest.fail("unknown arm admitted")
    with pytest.raises(RuntimeError, match="test failure"):
        with root_arm_scope("H3", baseline, bundle_digest(baseline)):
            with pytest.raises(ValueError, match="NESTED_SCOPE"):
                with root_arm_scope("H1", baseline, bundle_digest(baseline)):
                    pytest.fail("nested scope admitted")
            raise RuntimeError("test failure")
    assert production_runtime_bundle().instruction(ROOT_ID) == production_before.instruction(ROOT_ID)


def test_probe_rejects_excess_repeats_before_writing(tmp_path):
    output = tmp_path / "probe"
    with pytest.raises(ValueError, match="EXECUTION_BUDGET"):
        run_root_probe(output, repeats=4)
    assert not output.exists()


def test_p12_native_four_arm_rehearsal(tmp_path):
    report = run_root_probe(tmp_path / "native-probe")
    assert report["releaseStatus"] == "BLOCKED"
    assert report["selectedArm"] == "H0"
    assert report["semanticGainClaimed"] is False
    assert set(report["arms"]) == set(ARMS)
    assert len({row["bundleSha256"] for row in report["arms"].values()}) == 4
    for row in report["arms"].values():
        # Four cases include one wait/resume pair: five independently scored stages.
        assert row["stageCount"] == 5
        assert row["scriptedModelCalls"] > 0
        assert row["nativeGraphCount"] > 0
        assert row["providerCostUsd"] is None
        assert len(row["traceDigestsSha256"]) == 64


@pytest.mark.parametrize("resume_arm", ("H0", "H1", "H2", None))
def test_native_checkpoint_research_pin_is_fail_closed(tmp_path, resume_arm):
    """A real native checkpoint must carry the same scope through its authorization guard."""
    from assessment_root.failure_reasons import NativeCheckpointAuthorizationError
    from assessment_root.runner import _validate_resumed_checkpoint_scope, run_assessment_root
    from test_assessment_root_agent import ASSESSMENT, THREAD
    from contextlib import nullcontext

    baseline = registered_instruction_reference()
    production_before = production_runtime_bundle(fresh=True)
    base_digest = bundle_digest(baseline)
    saver = InMemorySaver()
    client = FakeClient()
    run = _run(tmp_path, client)
    # Use the native runner to persist metadata rather than constructing a fake checkpoint.
    from test_assessment_root_agent import _call
    model = RootScriptedModel(responses=[_call("get_assessment_context", {}, "context"), *complete_root_messages()])
    with root_arm_scope("H1", baseline, base_digest) as pin:
        result = run_assessment_root(
            client, ASSESSMENT, backend_factory=lambda *_: (run.backend, None),
            model=model, checkpointer=saver, governance=(),
        )
        assert result["state"] == "SUCCEEDED"
        agent = create_assessment_root_agent(
            run=run, model=RootScriptedModel(), governance=(), graph_tools=[], checkpointer=saver,
        )
        saved = agent.get_state({"configurable": {"thread_id": THREAD, "checkpoint_ns": ""}})
        assert saved.metadata["root_research_bundle_sha256"] == pin
    scope = root_arm_scope(resume_arm, baseline, base_digest) if resume_arm is not None else nullcontext()
    with scope:
        kwargs = dict(assessment_id=ASSESSMENT, run=run, claim={"assessmentId": ASSESSMENT},
                      audit_request_id=None, expected_thread_id=THREAD,
                      expected_checkpoint_id=saved.config["configurable"]["checkpoint_id"],
                      human_wait_recovery=False)
        if resume_arm == "H1":
            _validate_resumed_checkpoint_scope(saved, **kwargs)
        else:
            with pytest.raises(NativeCheckpointAuthorizationError, match="research harness checkpoint pin mismatch"):
                _validate_resumed_checkpoint_scope(saved, **kwargs)
