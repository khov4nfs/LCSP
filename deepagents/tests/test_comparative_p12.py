"""P12 contract diagnostics, not independent legal evaluation."""
import pytest

from evals.benchmark_schema import RunConfig, TrialOutcome
from evals.comparative_benchmark import diagnostic_metrics, frozen_cases, PILOT_CASES, PILOT_COHORT, run_comparative_benchmark
from evals.rag_baseline import B1RetrievalConfig, _B2_ADAPTER_VERSION, run_b1_baseline


def test_p12_rejects_live_before_artifacts(tmp_path):
    output = tmp_path / "live"
    with pytest.raises(PermissionError, match="P12_LIVE_COMPARABILITY"):
        run_comparative_benchmark(output_dir=output, config=RunConfig(mode="LIVE", allow_live=True))
    assert not output.exists()


def test_p12_rejects_short_trials(tmp_path):
    with pytest.raises(ValueError, match="P12_REQUIRES_THREE"):
        run_comparative_benchmark(output_dir=tmp_path / "short",
                                  config=RunConfig(mode="SCRIPTED", trials_per_case=1))


def test_p12_frozen_official_pilot():
    cases = frozen_cases(PILOT_CASES, PILOT_COHORT)
    assert len(cases) == 30
    assert sum(c.gold_rubric.stages[0].stage == "INITIAL" for c in cases) == 29


def test_p12_failures_remain_in_denominator():
    base = dict(run_id="test", case_id="case", trial_index=0, thread_id="thread",
                mode="SCRIPTED", split="DEV", stage="INITIAL", passed=False,
                verdict_match=False, evidence_match=False, hitl_match=True,
                persisted_state_match=False, lifecycle_state="PAUSED",
                actual_verdict="APPLICABLE_NON_COMPLIANT", latency_ms=1.0)
    row = TrialOutcome(**base, error_code="TIMEOUT")
    report = diagnostic_metrics([row], {("case", "INITIAL"): "APPLICABLE_NON_COMPLIANT"}, (1, 3))
    assert report["perLabel"]["APPLICABLE_NON_COMPLIANT"]["fn"] == 1
    assert report["perLabel"]["APPLICABLE_NON_COMPLIANT"]["tp"] == 0
    assert report["passPowK"]["pass^3"]["score"] is None
    assert report["providerCost"] is None


def test_b2_fixed_two_phase_smoke(tmp_path):
    import json
    from types import SimpleNamespace

    from langchain_core.messages import AIMessage
    from evals.rag_baseline import B1ModelResponse

    case = next(c for c in frozen_cases(PILOT_CASES, PILOT_COHORT)
                if c.gold_rubric.stages[0].stage == "INITIAL")
    calls = []

    def factory(_case, _prompt, _bundle):
        def invoke(messages):
            calls.append(messages[0].content)
            return AIMessage(content=B1ModelResponse(verdict="UNRESOLVED", rationale="Unverified.").model_dump_json())
        return SimpleNamespace(invoke=invoke)

    run_b1_baseline(cases=[case], config=RunConfig(mode="SCRIPTED", trials_per_case=1),
                    output_dir=tmp_path, run_id="b2",
                    retrieval_config=B1RetrievalConfig(adapter_version=_B2_ADAPTER_VERSION),
                    model_factory=factory)
    row = TrialOutcome.model_validate_json((tmp_path / "b2" / "trials.jsonl").read_text())
    trace = json.loads((tmp_path / "b2" / row.trace_path).read_text())
    assert len(calls) == 2 and row.usage.scripted_invocations == 2
    assert "Agentless ANALYZE" in calls[0] and "Agentless VERIFY" in calls[1]
    assert [p["phase"] for p in trace["agentlessPhases"]] == ["ANALYZE", "VERIFY"]
