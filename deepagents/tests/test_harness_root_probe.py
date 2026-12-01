"""Verify research overlays reach actual native Root model calls, not just a simulator."""
from __future__ import annotations

import pytest
from langchain_core.messages import SystemMessage
from langgraph.checkpoint.memory import InMemorySaver

from assessment_root.agent import create_assessment_root_agent
from evals.harness_root_probe import ARMS, ROOT_ID, bundle_digest, root_arm_scope, run_root_probe
from runtime_instruction_bundle import production_runtime_bundle
from test_assessment_root_agent import FakeClient, RootScriptedModel, _run, complete_root_messages

# Exercise the actual registered loader rather than the global offline fixture substitute.
pytestmark = pytest.mark.production_instruction_bundle


@pytest.mark.parametrize("arm", tuple(ARMS))
def test_native_root_receives_exact_research_guidance(tmp_path, arm):
    baseline = production_runtime_bundle(fresh=True)
    original = baseline.instruction(ROOT_ID)
    base_digest = bundle_digest(baseline)
    with root_arm_scope(arm, baseline, base_digest) as scoped_digest:
        scoped = production_runtime_bundle()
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
    assert baseline.instruction(ROOT_ID) == original
    assert production_runtime_bundle().instruction(ROOT_ID) == original


def test_scope_fail_closed_and_restores_after_error():
    baseline = production_runtime_bundle(fresh=True)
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
    assert production_runtime_bundle().instruction(ROOT_ID) == original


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
