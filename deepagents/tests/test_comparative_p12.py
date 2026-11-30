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


def test_p12_shared_model_input_boundary_and_identity(tmp_path):
    import json

    from langchain_core.messages import AIMessage
    from evals.comparative_benchmark import compare_arms, run_comparative_benchmark
    from evals.evaluation_boundary import FORBIDDEN_MODEL_INPUT_KEYS, EvaluationModelInput
    from evals.rag_baseline import B1ModelResponse

    captured_inputs: list[EvaluationModelInput] = []

    class _SharedSimulatedModel:
        model_name = "shared-sim-v1"

        def invoke(self, messages, **_kwargs):
            text = str(messages[0].content)
            if "Agentless" in text or "B1" in text or "Retrieved Evidence" in text:
                return AIMessage(
                    content=B1ModelResponse(
                        verdict="UNRESOLVED",
                        cited_evidence_ids=(),
                        rationale="Simulated shared evaluation.",
                    ).model_dump_json(),
                    usage_metadata={"input_tokens": 100, "output_tokens": 25, "total_tokens": 125},
                )
            return AIMessage(
                content="Insufficient evidence in simulated boundary test.",
                usage_metadata={"input_tokens": 120, "output_tokens": 20, "total_tokens": 140},
            )

        def bind_tools(self, _tools, **_kwargs):
            return self

    def shared_factory(model_input: EvaluationModelInput):
        assert isinstance(model_input, EvaluationModelInput)
        dumped = model_input.model_dump()
        for forbidden in FORBIDDEN_MODEL_INPUT_KEYS:
            assert forbidden not in dumped
        captured_inputs.append(model_input)
        return _SharedSimulatedModel()

    cases = [
        c for c in frozen_cases(PILOT_CASES, PILOT_COHORT)
        if not c.is_fault_injection and not c.hitl_answers and c.gold_rubric.stages[0].stage == "INITIAL"
    ][:2]
    cfg = RunConfig(mode="SCRIPTED", trials_per_case=3, max_input_tokens=16384, max_output_tokens=1024, max_model_calls_per_trial=6)
    out_dir = tmp_path / "sim-parity"
    report = run_comparative_benchmark(
        output_dir=out_dir,
        config=cfg,
        pilot_subset=cases,
        simulated_model_factory=shared_factory,
    )
    assert len(captured_inputs) > 0
    for arm in ("B1", "B2", "B4"):
        manifest = json.loads((out_dir / arm / "manifest.json").read_text())
        assert manifest["model"]["adapterClass"] == "_SharedSimulatedModel"
        assert manifest["model"]["configuredModelId"] == "shared-sim-v1"
    assert report["resourceParity"] == "SIMULATED_PARITY_VERIFIED"
    re_compared = compare_arms(out_dir, cases, cfg)
    assert re_compared["manifestDigests"] == report["manifestDigests"]


def test_p12_rejects_tampered_metrics_bundle_phase_and_unverified_admission(tmp_path):
    import json

    from evals.comparative_benchmark import compare_arms, run_comparative_benchmark

    cases = [
        c for c in frozen_cases(PILOT_CASES, PILOT_COHORT)
        if not c.is_fault_injection and not c.hitl_answers and c.gold_rubric.stages[0].stage == "INITIAL"
    ][:2]
    cfg = RunConfig(mode="SCRIPTED", trials_per_case=3)
    out_dir = tmp_path / "tamper"
    run_comparative_benchmark(output_dir=out_dir, config=cfg, pilot_subset=cases)

    # 1. Tamper evidence_match in B1 trials.jsonl -> compare_arms must fail closed via shared scorer.
    b1_trials_path = out_dir / "B1" / "trials.jsonl"
    orig_trials = b1_trials_path.read_text()
    rows = [TrialOutcome.model_validate_json(line) for line in orig_trials.splitlines()]
    tampered = rows[0].model_copy(update={"evidence_match": not rows[0].evidence_match})
    b1_trials_path.write_text("\n".join([tampered.model_dump_json(), *(r.model_dump_json() for r in rows[1:])]) + "\n")
    with pytest.raises(ValueError, match="SCORING_OUTCOME_TRACE_MISMATCH"):
        compare_arms(out_dir, cases, cfg)
    b1_trials_path.write_text(orig_trials)

    # 2. Tamper authority_violation in B1 trials.jsonl -> fail closed.
    tampered_auth = rows[0].model_copy(update={"authority_violation": True})
    b1_trials_path.write_text("\n".join([tampered_auth.model_dump_json(), *(r.model_dump_json() for r in rows[1:])]) + "\n")
    with pytest.raises(ValueError, match="SCORING_OUTCOME_TRACE_MISMATCH"):
        compare_arms(out_dir, cases, cfg)
    b1_trials_path.write_text(orig_trials)

    # 3. Direct compare_arms with unverified admission case must fail closed.
    unverified_case = cases[0].model_copy(update={
        "legal_provisions": (cases[0].legal_provisions[0].model_copy(update={"source_kind": "SYNTHETIC_PINNED_LAW"}), *cases[0].legal_provisions[1:])
    })
    with pytest.raises(ValueError, match="SOURCE_ADMISSION_FAILED"):
        compare_arms(out_dir, [unverified_case, *cases[1:]], cfg)

    # 4. Tamper B2 retrieved_evidence.jsonl vs B1 -> P12_RETRIEVAL_BUNDLE_MISMATCH.
    b2_ev_path = out_dir / "B2" / "retrieved_evidence.jsonl"
    orig_ev = b2_ev_path.read_text()
    ev_lines = orig_ev.splitlines()
    first_ev = json.loads(ev_lines[0])
    first_ev["retrieval_status"] = "EMPTY"
    b2_ev_path.write_text("\n".join([json.dumps(first_ev), *ev_lines[1:]]) + "\n")
    with pytest.raises(ValueError, match="SCORING_RETRIEVAL_DIGEST_MISMATCH"):
        compare_arms(out_dir, cases, cfg)
    b2_ev_path.write_text(orig_ev)


def test_p12_retains_trial_local_retrieval_failure_and_incomplete_arm(tmp_path, monkeypatch):
    import json

    from evals.comparative_benchmark import run_comparative_benchmark

    cases = [
        c for c in frozen_cases(PILOT_CASES, PILOT_COHORT)
        if not c.is_fault_injection and not c.hitl_answers and c.gold_rubric.stages[0].stage == "INITIAL"
    ][:2]
    cfg = RunConfig(mode="SCRIPTED", trials_per_case=3)

    # 1. Trial-local retrieval failure in B1 retains failed TrialOutcome instead of aborting arm.
    call_count = 0
    import evals.rag_baseline as rb
    orig_retrieve = rb.retrieve_b1_evidence

    def flaky_retrieve(case, *, retrieval_config=None):
        nonlocal call_count
        call_count += 1
        if call_count == 2:
            raise RuntimeError("SIMULATED_RETRIEVAL_IO_ERROR")
        return orig_retrieve(case, retrieval_config=retrieval_config)

    monkeypatch.setattr(rb, "retrieve_b1_evidence", flaky_retrieve)
    report_b1 = run_b1_baseline(cases=cases, config=cfg, output_dir=tmp_path, run_id="b1-flaky")
    trials = [TrialOutcome.model_validate_json(line) for line in (tmp_path / "b1-flaky" / "trials.jsonl").read_text().splitlines()]
    assert len(trials) == 6
    failed = [t for t in trials if t.error_code is not None]
    assert len(failed) == 1
    assert failed[0].error_code == "B1_RETRIEVAL_OR_PROMPT_ERROR"
    assert not failed[0].passed
    assert report_b1["semanticReliability"]["overall"]["totalTrials"] + report_b1["technicalControls"]["totalTrials"] == 6

    # 2. Arm-level failure in run_comparative_benchmark retains comparative-report.json with INCOMPLETE status.
    monkeypatch.setattr(rb, "retrieve_b1_evidence", orig_retrieve)
    import evals.comparative_benchmark as cb

    def fail_b4(**_kwargs):
        raise RuntimeError("INJECTED_B4_ARM_CRASH")

    monkeypatch.setattr(cb, "run_benchmark", fail_b4)
    inc_dir = tmp_path / "incomplete-run"
    inc_report = run_comparative_benchmark(output_dir=inc_dir, config=cfg, pilot_subset=cases)
    assert (inc_dir / "comparative-report.json").is_file()
    persisted = json.loads((inc_dir / "comparative-report.json").read_text())
    assert persisted["status"] == "INCOMPLETE"
    assert persisted["armStatus"]["B1"] == "EXECUTED"
    assert persisted["armStatus"]["B2"] == "EXECUTED"
    assert persisted["armStatus"]["B4"] == "FAILED_INCOMPLETE"
    assert persisted["armStatus"]["B5"] == "NOT_EXECUTED"


def test_p12_end_to_end_paired_b1_b2_b4_and_b5_hitl(tmp_path):
    import json

    from evals.comparative_benchmark import run_comparative_benchmark

    cases = [
        c for c in frozen_cases(PILOT_CASES, PILOT_COHORT)
        if not c.is_fault_injection and not c.hitl_answers and c.gold_rubric.stages[0].stage == "INITIAL"
    ][:3]
    cfg = RunConfig(mode="SCRIPTED", trials_per_case=3)
    out_dir = tmp_path / "e2e-paired"
    report = run_comparative_benchmark(output_dir=out_dir, config=cfg, pilot_subset=cases)
    assert (out_dir / "comparative-report.json").is_file()
    assert report["status"] == "COMPLETE"
    assert len(report["pairedTrials"]) == 9
    assert "commonSemanticComparison" in report
    assert "rootStrictPassComparison" in report
    assert "complexityStrata" in report
    assert report["goldProvenance"]["independentReviewOverlayCount"] == 0
    # Verify B5 binds WAITING_FOR_HUMAN and RESUME_FINAL to the same thread_id per trial.
    paired_hitl = report["hitlSeparate"]["pairedHitlTrials"]
    assert len(paired_hitl) == 3
    assert all(row["sameThreadVerified"] is True for row in paired_hitl)
    assert len({row["threadId"] for row in paired_hitl}) == 3


def test_p12_enforces_shared_resource_ceilings_with_fake_provider(tmp_path):
    from langchain_core.messages import AIMessage
    from evals.comparative_benchmark import run_comparative_benchmark
    from evals.evaluation_boundary import EvaluationModelInput
    from evals.rag_baseline import B1ModelResponse

    class _FakeProviderModel:
        model_name = "fake-governed-v1"

        def invoke(self, _messages, **_kwargs):
            return AIMessage(
                content=B1ModelResponse(
                    verdict="UNRESOLVED",
                    cited_evidence_ids=(),
                    rationale="Fake provider response.",
                ).model_dump_json(),
                usage_metadata={
                    "input_tokens": 50,
                    "output_tokens": 10,
                    "total_tokens": 60,
                },
                response_metadata={
                    "provider_cost": 0.001,
                    "cost_currency": "USD",
                },
            )

        def bind_tools(self, _tools, **_kwargs):
            return self

    cases = [
        c for c in frozen_cases(PILOT_CASES, PILOT_COHORT)
        if not c.is_fault_injection and not c.hitl_answers and c.gold_rubric.stages[0].stage == "INITIAL"
    ][:2]
    # B2 makes 2 calls (ANALYZE + VERIFY), so max_model_calls_per_trial=1 must fail B2 trials cleanly!
    cfg = RunConfig(mode="SCRIPTED", trials_per_case=3, max_model_calls_per_trial=1)
    out_dir = tmp_path / "budget-cap"
    report = run_comparative_benchmark(
        output_dir=out_dir,
        config=cfg,
        pilot_subset=cases,
        simulated_model_factory=lambda _inp: _FakeProviderModel(),
    )
    assert report["metrics"]["B2"]["overall"]["failures"].get("EVAL_MAX_MODEL_CALLS_EXCEEDED", 0) == 6
    assert report["metrics"]["B1"]["overall"]["inputTokens"] == 300
    assert report["metrics"]["B1"]["overall"]["providerCost"] == pytest.approx(0.006)

