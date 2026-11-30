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
    cfg = RunConfig(mode="SCRIPTED", trials_per_case=3, max_input_tokens=65536, max_output_tokens=1024, max_model_calls_per_trial=12)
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


def test_p12_rejects_factory_identity_drift_and_tampered_or_missing_receipt(tmp_path):
    import json

    from langchain_core.messages import AIMessage
    from evals.comparative_benchmark import compare_arms, run_comparative_benchmark
    from evals.evaluation_boundary import EvaluationModelInput
    from evals.rag_baseline import B1ModelResponse

    class _ProbeModel:
        model_name = "shared-sim-v1"

        def invoke(self, _messages, **_kwargs):
            return AIMessage(
                content=B1ModelResponse(verdict="UNRESOLVED", cited_evidence_ids=(), rationale="ok").model_dump_json(),
                usage_metadata={"input_tokens": 10, "output_tokens": 5, "total_tokens": 15},
            )

        def bind_tools(self, _tools, **_kwargs):
            return self

    class _DriftedModel(_ProbeModel):
        model_name = "drifted-sim-v2"

    def drifting_factory(inp: EvaluationModelInput):
        # Return _ProbeModel on manifest probe (prompt is None for B1/B2), drift on real B2 calls.
        if inp.arm == "B2" and inp.prompt is not None:
            return _DriftedModel()
        return _ProbeModel()

    cases = [
        c for c in frozen_cases(PILOT_CASES, PILOT_COHORT)
        if not c.is_fault_injection and not c.hitl_answers and c.gold_rubric.stages[0].stage == "INITIAL"
    ][:2]
    cfg = RunConfig(mode="SCRIPTED", trials_per_case=3)
    drift_dir = tmp_path / "drift"
    drift_report = run_comparative_benchmark(
        output_dir=drift_dir, config=cfg, pilot_subset=cases, simulated_model_factory=drifting_factory,
    )
    assert drift_report["status"] == "INCOMPLETE"
    assert drift_report.get("comparatorStatus") == "FAILED_INTEGRITY"

    # Also verify tampered governanceReceipt in a valid run fails compare_arms.
    clean_dir = tmp_path / "clean-receipt"
    run_comparative_benchmark(
        output_dir=clean_dir, config=cfg, pilot_subset=cases, simulated_model_factory=lambda _i: _ProbeModel(),
    )
    b1_trials_path = clean_dir / "B1" / "trials.jsonl"
    b1_trials = [TrialOutcome.model_validate_json(l) for l in b1_trials_path.read_text().splitlines()]
    t_path = clean_dir / "B1" / b1_trials[0].trace_path
    t_doc = json.loads(t_path.read_text())
    t_doc["governanceReceipt"]["admitted_calls"] = 99
    raw_tampered = json.dumps(t_doc).encode("utf-8")
    t_path.write_bytes(raw_tampered)
    from hashlib import sha256
    b1_trials[0] = b1_trials[0].model_copy(update={"trace_sha256": sha256(raw_tampered).hexdigest()})
    b1_trials_path.write_text("\n".join(r.model_dump_json() for r in b1_trials) + "\n")
    with pytest.raises(ValueError, match="SCORING_GOVERNANCE_RECEIPT_MISMATCH"):
        compare_arms(clean_dir, cases, cfg)


def test_p12_retains_paired_retrieval_failures_and_b2_first_call_failure(tmp_path, monkeypatch):
    from langchain_core.messages import AIMessage
    from evals.comparative_benchmark import compare_arms, run_comparative_benchmark
    import evals.rag_baseline as rb

    cases = [
        c for c in frozen_cases(PILOT_CASES, PILOT_COHORT)
        if not c.is_fault_injection and not c.hitl_answers and c.gold_rubric.stages[0].stage == "INITIAL"
    ][:2]
    cfg = RunConfig(mode="SCRIPTED", trials_per_case=3)

    # 1. Asymmetric retrieval failure in B1 only -> compare_arms retains pair as NOT_COMPARABLE_RETRIEVAL_FAILURE.
    orig_retrieve = rb.retrieve_b1_evidence
    calls = 0

    def b1_only_flaky(case, *, retrieval_config=None):
        nonlocal calls
        calls += 1
        if retrieval_config and retrieval_config.adapter_version == rb._B1_ADAPTER_VERSION and calls == 1:
            raise RuntimeError("B1_ONLY_RETRIEVAL_FAIL")
        return orig_retrieve(case, retrieval_config=retrieval_config)

    monkeypatch.setattr(rb, "retrieve_b1_evidence", b1_only_flaky)
    asym_dir = tmp_path / "asym-ret"
    asym_report = run_comparative_benchmark(output_dir=asym_dir, config=cfg, pilot_subset=cases)
    assert asym_report["status"] == "COMPLETE"
    assert len(asym_report["pairedTrials"]) == 6
    assert any(p.get("retrievalParity") == "NOT_COMPARABLE_RETRIEVAL_FAILURE" for p in asym_report["pairedTrials"])
    monkeypatch.setattr(rb, "retrieve_b1_evidence", orig_retrieve)

    # 2. B2 first-call (ANALYZE) parse failure -> retains failed trial with ANALYZE FAILED phase.
    class _BadAnalyzeModel:
        model_name = "bad-analyze-v1"

        def invoke(self, _messages, **_kwargs):
            return AIMessage(
                content="NOT_VALID_JSON",
                usage_metadata={"input_tokens": 10, "output_tokens": 5, "total_tokens": 15},
            )

        def bind_tools(self, _tools, **_kwargs):
            return self

    b2_fail_dir = tmp_path / "b2-first-fail"
    b2_fail_report = run_comparative_benchmark(
        output_dir=b2_fail_dir, config=cfg, pilot_subset=cases, simulated_model_factory=lambda _i: _BadAnalyzeModel(),
    )
    assert b2_fail_report["armStatus"]["B1"] == "EXECUTED"
    assert b2_fail_report["armStatus"]["B2"] == "EXECUTED"
    assert b2_fail_report["armStatus"]["B4"] == "EXECUTED"
    assert b2_fail_report["metrics"]["B2"]["overall"]["failures"].get("B1_STRUCTURED_RESPONSE_INVALID", 0) == 6
    re_cmp = compare_arms(b2_fail_dir, cases, cfg)
    assert len(re_cmp["pairedTrials"]) == 6


def test_p12_enforces_provider_options_input_schema_tokens_currency_and_subset_hash(tmp_path):
    from langchain_core.messages import AIMessage, HumanMessage
    from evals.comparative_benchmark import run_comparative_benchmark
    from evals.evaluation_boundary import (
        EvaluationBudgetExceededError,
        GovernedEvaluationModelWrapper,
        provider_settings_from_config,
    )

    seen_kwargs: list[dict] = []

    class _CapturingModel:
        model_name = "cap-v1"

        def invoke(self, _messages, **kwargs):
            seen_kwargs.append(kwargs)
            return AIMessage(
                content="ok",
                usage_metadata={"input_tokens": 5, "output_tokens": 2, "total_tokens": 7},
                response_metadata={"provider_cost": 0.01, "cost_currency": "EUR"},
            )

        def bind_tools(self, _tools, **_kwargs):
            return self

    cfg = RunConfig(
        mode="SCRIPTED", trials_per_case=3, temperature=0.2,
        max_input_tokens=80, max_output_tokens=256, max_trial_budget_usd=1.0,
    )
    settings = provider_settings_from_config(cfg)
    wrapper = GovernedEvaluationModelWrapper(
        _CapturingModel(), arm="B1", mode="SCRIPTED", settings=settings, input_sha256="a" * 64,
    )
    # Non-USD currency when max_trial_budget_usd is active must fail closed!
    with pytest.raises(EvaluationBudgetExceededError, match="EVAL_CURRENCY_MISMATCH"):
        wrapper.invoke([HumanMessage(content="short")])
    assert seen_kwargs and seen_kwargs[0]["temperature"] == 0.2 and seen_kwargs[0]["max_output_tokens"] == 256

    # Binding large tool schemas must count toward max_input_tokens and deny BEFORE dispatch!
    dispatches_before = len(seen_kwargs)
    bound = wrapper.bind_tools([{"name": "huge_tool", "description": "x" * 1000}])
    with pytest.raises(EvaluationBudgetExceededError, match="EVAL_MAX_INPUT_TOKENS_EXCEEDED"):
        bound.invoke([HumanMessage(content="hi")])
    assert len(seen_kwargs) == dispatches_before

    # Tampered pilot_subset content (same case_id, changed title) must be rejected.
    cases = [
        c for c in frozen_cases(PILOT_CASES, PILOT_COHORT)
        if not c.is_fault_injection and not c.hitl_answers and c.gold_rubric.stages[0].stage == "INITIAL"
    ][:2]
    tampered_case = cases[0].model_copy(update={"title": "TAMPERED_TITLE"})
    with pytest.raises(ValueError, match="P12_UNADMITTED_PILOT_SUBSET"):
        run_comparative_benchmark(output_dir=tmp_path / "tampered-sub", config=cfg, pilot_subset=[tampered_case, cases[1]])


def test_p12_pre_dispatch_zero_budget_reservation_override_and_async():
    import asyncio
    from langchain_core.messages import AIMessage, HumanMessage
    from evals.evaluation_boundary import (
        EvaluationBudgetExceededError,
        GovernedEvaluationModelWrapper,
        provider_settings_from_config,
    )

    dispatches = 0

    class _CountingAsyncModel:
        model_name = "count-v1"

        def invoke(self, _messages, **_kwargs):
            nonlocal dispatches
            dispatches += 1
            return AIMessage(
                content="ok",
                usage_metadata={"input_tokens": 5, "output_tokens": 2, "total_tokens": 7},
                response_metadata={"provider_cost": 0.01, "cost_currency": "USD"},
            )

        async def ainvoke(self, messages, **kwargs):
            return self.invoke(messages, **kwargs)

        def bind_tools(self, _tools, **_kwargs):
            return self

    # 1. Zero budget must deny BEFORE any dispatch and record empty dispatched_provider_options.
    cfg_zero = RunConfig(mode="SCRIPTED", max_trial_budget_usd=0.0)
    w_zero = GovernedEvaluationModelWrapper(
        _CountingAsyncModel(), arm="B1", mode="SCRIPTED",
        settings=provider_settings_from_config(cfg_zero), input_sha256="a" * 64,
    )
    with pytest.raises(EvaluationBudgetExceededError, match="EVAL_MAX_TRIAL_BUDGET_EXCEEDED"):
        w_zero.invoke([HumanMessage(content="hi")])
    assert dispatches == 0
    assert w_zero.build_receipt().dispatched_provider_options == {}

    # 2. Remaining $0.005 < estimated_cost_per_call_usd $0.01 must deny 2nd call BEFORE dispatch (via ainvoke).
    cfg_res = RunConfig(mode="SCRIPTED", max_trial_budget_usd=0.015, estimated_cost_per_call_usd=0.01)
    w_res = GovernedEvaluationModelWrapper(
        _CountingAsyncModel(), arm="B1", mode="SCRIPTED",
        settings=provider_settings_from_config(cfg_res), input_sha256="a" * 64,
    )
    bound_res = w_res.bind_tools([{"name": "t", "description": "d"}])
    asyncio.run(bound_res.ainvoke([HumanMessage(content="call 1")]))
    assert dispatches == 1
    with pytest.raises(EvaluationBudgetExceededError, match="EVAL_MAX_TRIAL_BUDGET_EXCEEDED"):
        asyncio.run(bound_res.ainvoke([HumanMessage(content="call 2")]))
    assert dispatches == 1

    # 3. Caller override of governed temperature must fail closed before dispatch.
    with pytest.raises(EvaluationBudgetExceededError, match="EVAL_PROVIDER_OPTION_OVERRIDE_REJECTED"):
        w_res.invoke([HumanMessage(content="override")], temperature=0.9)
    assert dispatches == 1


def test_p12_rejects_missing_receipt_wrong_arm_recomputed_over_cap_and_partial_parity(tmp_path):
    from hashlib import sha256
    import json
    from langchain_core.messages import AIMessage
    from evals.comparative_benchmark import compare_arms, run_comparative_benchmark
    from evals.evaluation_boundary import EvaluationModelInput
    from evals.rag_baseline import B1ModelResponse, run_b1_baseline, B1RetrievalConfig, _B2_ADAPTER_VERSION
    from evals.run_manifest import stable_hash

    class _OkModel:
        model_name = "ok-v1"

        def invoke(self, messages, **_kwargs):
            text = str(messages[0].content)
            if "Agentless" in text or "Retrieved Evidence" in text:
                return AIMessage(
                    content=B1ModelResponse(verdict="UNRESOLVED", cited_evidence_ids=(), rationale="ok").model_dump_json(),
                    usage_metadata={"input_tokens": 10, "output_tokens": 5, "total_tokens": 15},
                )
            return AIMessage(
                content="Insufficient evidence.",
                usage_metadata={"input_tokens": 10, "output_tokens": 5, "total_tokens": 15},
            )

        def bind_tools(self, _tools, **_kwargs):
            return self

    cases = [
        c for c in frozen_cases(PILOT_CASES, PILOT_COHORT)
        if not c.is_fault_injection and not c.hitl_answers and c.gold_rubric.stages[0].stage == "INITIAL"
    ][:2]
    cfg = RunConfig(mode="SCRIPTED", trials_per_case=3)
    clean_dir = tmp_path / "receipt-checks"
    run_comparative_benchmark(
        output_dir=clean_dir, config=cfg, pilot_subset=cases, simulated_model_factory=lambda _i: _OkModel(),
    )

    # 1. Recomputed receipt with wrong arm ("B4" in "B1" trace) must fail compare_arms.
    b1_trials_path = clean_dir / "B1" / "trials.jsonl"
    orig_trials_text = b1_trials_path.read_text()
    b1_trials = [TrialOutcome.model_validate_json(l) for l in orig_trials_text.splitlines()]
    t_path = clean_dir / "B1" / b1_trials[0].trace_path
    orig_trace_bytes = t_path.read_bytes()
    t_doc = json.loads(orig_trace_bytes)

    bad_arm_rec = dict(t_doc["governanceReceipt"])
    bad_arm_rec["arm"] = "B4"
    bad_arm_rec["receipt_sha256"] = stable_hash({k: v for k, v in bad_arm_rec.items() if k != "receipt_sha256"})
    t_doc["governanceReceipt"] = bad_arm_rec
    raw_bad = json.dumps(t_doc).encode("utf-8")
    t_path.write_bytes(raw_bad)
    b1_trials_path.write_text("\n".join([
        b1_trials[0].model_copy(update={"trace_sha256": sha256(raw_bad).hexdigest()}).model_dump_json(),
        *(r.model_dump_json() for r in b1_trials[1:]),
    ]) + "\n")
    with pytest.raises(ValueError, match="SCORING_GOVERNANCE_RECEIPT_MISMATCH"):
        compare_arms(clean_dir, cases, cfg)

    # 2. Recomputed receipt with admitted_calls=99 > cap 12 must fail compare_arms.
    t_doc2 = json.loads(orig_trace_bytes)
    over_cap = dict(t_doc2["governanceReceipt"])
    over_cap["admitted_calls"] = 99
    over_cap["receipt_sha256"] = stable_hash({k: v for k, v in over_cap.items() if k != "receipt_sha256"})
    t_doc2["governanceReceipt"] = over_cap
    raw_over = json.dumps(t_doc2).encode("utf-8")
    t_path.write_bytes(raw_over)
    b1_trials_path.write_text("\n".join([
        b1_trials[0].model_copy(update={"trace_sha256": sha256(raw_over).hexdigest()}).model_dump_json(),
        *(r.model_dump_json() for r in b1_trials[1:]),
    ]) + "\n")
    with pytest.raises(ValueError, match="SCORING_GOVERNANCE_RECEIPT_MISMATCH"):
        compare_arms(clean_dir, cases, cfg)

    # 3. Missing governanceReceipt (with valid trace_sha256) must fail compare_arms.
    t_doc3 = json.loads(orig_trace_bytes)
    t_doc3.pop("governanceReceipt", None)
    raw_missing = json.dumps(t_doc3).encode("utf-8")
    t_path.write_bytes(raw_missing)
    b1_trials_path.write_text("\n".join([
        b1_trials[0].model_copy(update={"trace_sha256": sha256(raw_missing).hexdigest()}).model_dump_json(),
        *(r.model_dump_json() for r in b1_trials[1:]),
    ]) + "\n")
    with pytest.raises(ValueError, match="SCORING_GOVERNANCE_RECEIPT_MISMATCH"):
        compare_arms(clean_dir, cases, cfg)

    # 4. Pre-inference factory exception in B2 records EVAL_PRE_INFERENCE_FACTORY_ERROR and passes load_arm.
    def failing_factory(inp: EvaluationModelInput):
        if inp.prompt is not None:
            raise RuntimeError("FACTORY_INIT_CRASH")
        return _OkModel()

    pre_dir = tmp_path / "pre-inf-fail"
    run_b1_baseline(
        cases=[cases[0]], config=RunConfig(mode="SCRIPTED", trials_per_case=1),
        output_dir=pre_dir, run_id="b2-pre",
        retrieval_config=B1RetrievalConfig(adapter_version=_B2_ADAPTER_VERSION),
        simulated_model_factory=failing_factory,
    )
    from evals.comparative_benchmark import load_arm
    _, pre_rows = load_arm(pre_dir / "b2-pre", require_governance_receipt=True)
    assert pre_rows[0].error_code == "EVAL_PRE_INFERENCE_FACTORY_ERROR"


def test_p12_partial_options_downgrade_parity_and_positive_control_verifies(tmp_path):
    from hashlib import sha256
    import json
    from langchain_core.messages import AIMessage
    from evals.comparative_benchmark import compare_arms, run_comparative_benchmark
    from evals.rag_baseline import B1ModelResponse
    from evals.run_manifest import stable_hash

    class _NoKwargsModel:
        model_name = "nokwargs-v1"

        def invoke(self, messages):
            text = str(messages[0].content)
            if "Agentless" in text or "Retrieved Evidence" in text:
                return AIMessage(
                    content=B1ModelResponse(verdict="UNRESOLVED", cited_evidence_ids=(), rationale="ok").model_dump_json(),
                    usage_metadata={"input_tokens": 10, "output_tokens": 5, "total_tokens": 15},
                )
            return AIMessage(
                content="Insufficient evidence.",
                usage_metadata={"input_tokens": 10, "output_tokens": 5, "total_tokens": 15},
            )

        def bind_tools(self, _tools, **_kwargs):
            return self

    cases = [
        c for c in frozen_cases(PILOT_CASES, PILOT_COHORT)
        if not c.is_fault_injection and not c.hitl_answers and c.gold_rubric.stages[0].stage == "INITIAL"
    ][:2]
    cfg = RunConfig(mode="SCRIPTED", trials_per_case=3)

    # 1. Valid diagnostic run with _NoKwargsModel (omits temperature/max_output_tokens/timeout -> {})
    # must retain all rows cleanly, downgrade resourceParity, and NOT claim simulated parity verified.
    diag_dir = tmp_path / "diag-nokwargs"
    diag_report = run_comparative_benchmark(
        output_dir=diag_dir, config=cfg, pilot_subset=cases, simulated_model_factory=lambda _i: _NoKwargsModel(),
    )
    assert diag_report["status"] == "COMPLETE"
    assert diag_report["resourceParity"] == "NOT_VERIFIED_INCOMPLETE_OR_FAILED"
    assert diag_report["matchedPairCoverage"]["matchedSuccessfulPairs"] == 0
    assert not any("Simulated model parity verified" in line for line in diag_report["limitations"])

    # 2. Positive control with **kwargs support -> full options observed -> SIMULATED_PARITY_VERIFIED.
    class _FullKwargsModel(_NoKwargsModel):
        model_name = "fullkwargs-v1"

        def invoke(self, messages, **_kwargs):
            return super().invoke(messages)

    pos_dir = tmp_path / "pos-fullkwargs"
    pos_report = run_comparative_benchmark(
        output_dir=pos_dir, config=cfg, pilot_subset=cases, simulated_model_factory=lambda _i: _FullKwargsModel(),
    )
    assert pos_report["resourceParity"] == "SIMULATED_PARITY_VERIFIED"
    assert pos_report["matchedPairCoverage"]["matchedSuccessfulPairs"] == 6
    assert any("Simulated model parity verified" in line for line in pos_report["limitations"])

    # 3. Missing modelInputSha256 with recomputed trace_sha256 must fail compare_arms when receipt required.
    b1_trials_path = pos_dir / "B1" / "trials.jsonl"
    b1_trials = [TrialOutcome.model_validate_json(l) for l in b1_trials_path.read_text().splitlines()]
    t_path = pos_dir / "B1" / b1_trials[0].trace_path
    t_doc = json.loads(t_path.read_text())
    t_doc.pop("modelInputSha256", None)
    raw_no_pin = json.dumps(t_doc).encode("utf-8")
    t_path.write_bytes(raw_no_pin)
    b1_trials_path.write_text("\n".join([
        b1_trials[0].model_copy(update={"trace_sha256": sha256(raw_no_pin).hexdigest()}).model_dump_json(),
        *(r.model_dump_json() for r in b1_trials[1:]),
    ]) + "\n")
    with pytest.raises(ValueError, match="SCORING_GOVERNANCE_RECEIPT_MISMATCH"):
        compare_arms(pos_dir, cases, cfg)

