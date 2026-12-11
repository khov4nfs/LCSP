"""Comprehensive regression and adversarial tests for LCSP-403 (P18) R2 closure."""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from langchain_core.messages import AIMessage, ToolMessage

from assessment_root.agent import (
    ROOT_INSTRUCTIONS,
    ROOT_INSTRUCTIONS_VI,
    _ROOT_PLANNING_INSTRUCTIONS,
    _ROOT_TOOL_DESCRIPTIONS,
)
from assessment_root.researcher import RESEARCHER_PROMPT, RESEARCHER_PROMPT_VI
from assessment_root.runtime_control import RootRuntimeControl
from assessment_root.skills import ALLOWED, load_skill
from evals.adaptive_investigation import (
    HISTORICAL_BASELINE_COMMIT,
    P18_DEFAULT_CASES_PATH,
    P18_LIVE_EXECUTION_ENABLED,
    _inspect_trace_behavior,
    _summarize_trial_subset,
    build_distinct_arm_instruction_bundles,
    build_p18_arm_provenance,
    build_p18_arm_scripted_model,
    classify_hitl_resolution,
    compute_arm_behavioral_metrics,
    count_authenticated_reviewed_gold,
    evaluate_holdout_promotion_gate,
    inspect_search_hint_diagnostics,
    load_historical_baseline_instruction_bundle,
    run_p18_adaptive_ablation,
    verify_todo_traceability,
)
from evals.benchmark_runner import (
    TracePrivacyPersistenceError,
    _write_trace,
    audit_serialized_trace_artifact,
    load_benchmark_cases,
    run_benchmark,
    sanitize_summary_rationale_text,
)
from evals.benchmark_schema import HitlFixtureAnswer, ManualReviewRecord, RunConfig, StageExpectation, TrialOutcome
from evals.cli import main as cli_main
from evals.scorer import validate_run_artifacts_for_scoring, verify_evidence_integrity
from evals.source_admission import validate_benchmark_case_admission
from runtime_instruction_bundle import RuntimeInstructionBundleError, clear_runtime_bundle_cache, production_runtime_bundle

DEEPAGENTS_ROOT = Path(__file__).resolve().parents[1]


def _assert_deployment_question_rejected(trace_path: Path, *, previous_request_status: str | None = None) -> None:
    # Verify the current gate blocks persistence before a historical script can consume an answer.
    trace = json.loads(trace_path.read_text(encoding="utf-8"))
    rejected = [call["errorCode"] for call in trace["toolCalls"]
                if call["tool"] == "open_human_request" and call.get("errorCode")]
    assert rejected == ["OUTSIDE_REPOSITORY_ASSESSMENT_SCOPE"]
    # Resume traces begin at the checkpoint, after the original source search.
    if previous_request_status is None:
        assert any(call["tool"] == "record_search_coverage" for call in trace["toolCalls"])
    observed = trace["observedOutput"]
    assert [row["status"] for row in observed["hitl"]["requests"]] == (
        [previous_request_status] if previous_request_status else []
    )
    assert observed["hitl"]["openRequestIds"] == []
    assert observed["assessmentDecisions"] == []
    assert observed["finalReport"] is None
    if previous_request_status == "RESOLVED_NO_FACT":
        assert observed["facts"] == []


def test_p18_instruction_todo_and_skill_contracts() -> None:
    clear_runtime_bundle_cache()
    bundle = production_runtime_bundle(fresh=True)
    injected_policy = json.loads(bundle.instruction("framework.injected-policy"))

    assert "counter-evidence" in _ROOT_PLANNING_INSTRUCTIONS.lower()
    assert "private cot" in _ROOT_PLANNING_INSTRUCTIONS.lower()
    assert "counter-evidence" in _ROOT_TOOL_DESCRIPTIONS["write_todos"].lower()
    assert "never private cot" in _ROOT_TOOL_DESCRIPTIONS["write_todos"].lower()

    assert "contradicts an earlier hypothesis" in injected_policy["todo_system"].lower()
    assert "never private chain-of-thought" in injected_policy["todo_system"].lower()
    assert "non-production/test-only" in injected_policy["tool.write_todos"].lower()

    vi_guidance = (DEEPAGENTS_ROOT / "instructions/vi/framework-guidance.md").read_text(encoding="utf-8")
    assert "làm thay đổi giả thuyết" in vi_guidance
    assert "chain-of-thought" in vi_guidance

    assert "Adaptive ReAct Investigation and Counter-Evidence Protocol" in ROOT_INSTRUCTIONS
    assert "Adaptive ReAct Investigation and Counter-Evidence Protocol" in bundle.instruction("assessment-root.system")
    assert "Điều tra thích ứng ReAct và tìm phản chứng (P18)" in ROOT_INSTRUCTIONS_VI

    assert "dead/unreachable branches" in RESEARCHER_PROMPT
    assert "dead/unreachable branches" in bundle.instruction("repository-researcher.system")
    assert "nhánh chết" in RESEARCHER_PROMPT_VI

    for skill_name in ALLOWED:
        en_md = (DEEPAGENTS_ROOT / "skills" / skill_name / "SKILL.md").read_text(encoding="utf-8")
        vi_md = (DEEPAGENTS_ROOT / "skills" / skill_name / "SKILL.vi.md").read_text(encoding="utf-8")
        assert load_skill(skill_name, "en")["instructions"].strip() == en_md.strip()
        assert "search hint" in en_md.lower()
        assert "gợi ý tìm kiếm" in vi_md.lower()

    # Pre-P18 vs Post-P18 bundles must be materially distinct offline and emit non-identical digests.
    pre_bundle, post_bundle = build_distinct_arm_instruction_bundles()
    assert pre_bundle.bundle_id != post_bundle.bundle_id
    assert pre_bundle.english_bundle_sha256 != post_bundle.english_bundle_sha256
    assert pre_bundle.instruction("assessment-root.system") != post_bundle.instruction("assessment-root.system")
    assert pre_bundle.instruction("framework.injected-policy") != post_bundle.instruction("framework.injected-policy")


def test_p18_cases_official_vn_source_admission_and_unreviewed_provenance() -> None:
    cases = load_benchmark_cases(P18_DEFAULT_CASES_PATH, include_fault_injection=True, require_official_vn=True)
    assert len(cases) == 7
    assert sum(1 for c in cases if c.split == "DEV" and not c.is_fault_injection) == 3
    assert sum(1 for c in cases if c.split == "HOLDOUT" and not c.is_fault_injection) == 3
    assert sum(1 for c in cases if c.is_fault_injection) == 1
    for case in cases:
        assert case.reviewer == "UNREVIEWED_SEEDED_FIXTURE"
        assert case.reviewed_at == "UNREVIEWED"
        assert validate_benchmark_case_admission(case, require_official_vn=True) == []

    prov = build_p18_arm_provenance(
        cases=cases,
        config=RunConfig(mode="SCRIPTED", trials_per_case=1, k_values=(1,)),
        cases_path=P18_DEFAULT_CASES_PATH,
    )
    assert prov["sharedRepositorySplits"] is True
    assert prov["independentRepoHoldoutSupported"] is False
    assert set(prov["sharedRepoIdsBetweenDevAndHoldout"]) == {
        "repo-10-p18-flag-bypass",
        "repo-11-p18-hitl-pivot",
    }


def test_p0_01_live_kill_switch_fake_review_and_gate_controls(tmp_path: Path) -> None:
    assert P18_LIVE_EXECUTION_ENABLED is False
    cases = load_benchmark_cases(
        P18_DEFAULT_CASES_PATH,
        case_ids=["P18-DEV-01", "P18-HOLDOUT-01"],
        include_fault_injection=False,
        require_official_vn=True,
    )

    # 1. Plausible self-declared case metadata MUST NEVER be counted as authenticated reviewed gold.
    forged_meta_cases = [
        c.model_copy(
            update={
                "reviewer": "Senior Legal Counsel NV",
                "reviewed_at": "2026-11-29T00:00:00Z",
            }
        )
        for c in cases
    ]
    assert count_authenticated_reviewed_gold(forged_meta_cases) == 0

    # 2. Unbound or SEEDED_UNVERIFIED receipts fail to authorize gold count; only bound EXPERT_VERIFIED counts.
    fake_digest = "a" * 64
    meta_map = {
        ("P18-DEV-01", "INITIAL", 0): {
            "threadId": "th-1",
            "traceSha256": fake_digest,
            "actualVerdict": "APPLICABLE_NON_COMPLIANT",
            "modelRoute": "live-model",
            "instructionBundleDigest": "bundle-1",
            "ruleSetVersionId": cases[0].rule_set_pin.rule_set_version_id,
            "evaluationCohort": "LEGAL_SEMANTIC",
        }
    }
    unverified_receipt = ManualReviewRecord(
        run_id="r1",
        case_id="P18-DEV-01",
        stage="INITIAL",
        trial_index=0,
        thread_id="th-1",
        trace_sha256=fake_digest,
        model_route="live-model",
        instruction_bundle_digest="bundle-1",
        rule_set_version_id=cases[0].rule_set_pin.rule_set_version_id,
        review_status="SEEDED_UNVERIFIED",
        reviewer="SeedBot",
        reviewed_at="2026-11-29T00:00:00Z",
        human_verdict="APPLICABLE_NON_COMPLIANT",
        agent_verdict="APPLICABLE_NON_COMPLIANT",
        evidence_acceptable=True,
        authority_respected=True,
    )
    assert (
        count_authenticated_reviewed_gold(
            forged_meta_cases,
            trusted_review_receipts=[unverified_receipt],
            expected_run_id="r1",
            trial_metadata_by_key=meta_map,
        )
        == 0
    )
    expert_receipt = unverified_receipt.model_copy(update={"review_status": "EXPERT_VERIFIED", "reviewer": "Counsel-A"})
    assert (
        count_authenticated_reviewed_gold(
            forged_meta_cases,
            trusted_review_receipts=[expert_receipt],
            expected_run_id="r1",
            trial_metadata_by_key=meta_map,
        )
        == 1
    )

    # 3. LIVE kill switch must reject even with allow_live=True and favorable factories, without calling factory or writing dirs.
    calls = {"factory": 0}

    def _favorable_live_factory(case, cfg):  # noqa: ARG001
        calls["factory"] += 1
        return build_p18_arm_scripted_model("ADAPTIVE_REACT", case, "README.md")

    live_dir = tmp_path / "blocked-live-dir"
    live_cfg = RunConfig(mode="LIVE", allow_live=True, model_route="openai:gpt-4.1-mini", trials_per_case=1, k_values=(1,))
    with pytest.raises(PermissionError, match="P18_LIVE_EXECUTION_DISABLED"):
        run_p18_adaptive_ablation(
            cases=cases,
            config=live_cfg,
            output_dir=live_dir,
            live_model_factory_baseline=_favorable_live_factory,
            live_model_factory_adaptive=_favorable_live_factory,
        )
    assert calls["factory"] == 0
    assert not live_dir.exists()

    with pytest.raises(PermissionError, match="P18_LIVE_EXECUTION_DISABLED"):
        cli_main([
            "adaptive-investigation",
            "--mode", "LIVE",
            "--allow-live",
            "--model-route", "openai:gpt-4.1-mini",
            "--output-dir", str(tmp_path / "cli-live-blocked"),
        ])
    assert not (tmp_path / "cli-live-blocked").exists()

    # 4. Downstream gate unit checks: block simulated calls, unverified physical attempts, identical bundles, mismatched holdout, CoT, or regression.
    strong_usage_sim = {"physicalAttempts": 0, "physicalAttemptsVerified": False, "simulatedProviderCalls": 4}
    strong_usage_real = {"physicalAttempts": 6, "physicalAttemptsVerified": True, "simulatedProviderCalls": 0}
    base_metrics = {
        "usage": strong_usage_real,
        "overall": {"privateCotPresent": False},
        "dev": {
            "trialsTotal": 3,
            "passRate": 0.33,
            "evidenceRecall": 0.33,
            "decisionMetrics": {"falseComplianceRate": 0.5, "falseViolationRate": 0.5},
            "redundantToolCalls": 3,
        },
        "holdout": {
            "trialsTotal": 3,
            "passRate": 0.33,
            "evidenceRecall": 0.33,
            "decisionMetrics": {"falseComplianceRate": 0.5, "falseViolationRate": 0.5},
            "todoTraceabilityRate": 0.0,
            "redundantToolCalls": 3,
        },
    }
    adap_improved = {
        "usage": strong_usage_real,
        "overall": {"privateCotPresent": False},
        "dev": {
            "trialsTotal": 3,
            "passRate": 1.0,
            "evidenceRecall": 1.0,
            "decisionMetrics": {"falseComplianceRate": 0.0, "falseViolationRate": 0.0},
            "redundantToolCalls": 0,
        },
        "holdout": {
            "trialsTotal": 3,
            "passRate": 1.0,
            "evidenceRecall": 1.0,
            "decisionMetrics": {"falseComplianceRate": 0.0, "falseViolationRate": 0.0},
            "todoTraceabilityRate": 1.0,
            "redundantToolCalls": 0,
        },
    }

    sim_gate = evaluate_holdout_promotion_gate(
        {**base_metrics, "usage": strong_usage_sim},
        {**adap_improved, "usage": strong_usage_sim},
        mode="LIVE",
        genuine_reviewed_gold_count=6,
    )
    assert sim_gate["liveAblationStatus"] == "SIMULATED_OR_UNVERIFIED_BLOCKED"
    assert sim_gate["promotionAllowed"] is False
    assert "SIMULATED_OR_UNVERIFIED_LIVE_EXECUTION_BLOCKED" in sim_gate["blockingReasons"]

    same_bundle_gate = evaluate_holdout_promotion_gate(
        base_metrics, adap_improved, mode="LIVE", genuine_reviewed_gold_count=6, arm_bundles_distinct=False
    )
    assert same_bundle_gate["promotionAllowed"] is False
    assert "IDENTICAL_ARM_INSTRUCTION_BUNDLES" in same_bundle_gate["blockingReasons"]

    mismatch_holdout_gate = evaluate_holdout_promotion_gate(
        base_metrics,
        adap_improved,
        mode="LIVE",
        genuine_reviewed_gold_count=6,
        expected_holdout_case_ids=["P18-HOLDOUT-01", "P18-HOLDOUT-02", "P18-HOLDOUT-03"],
        observed_holdout_case_ids=["P18-HOLDOUT-01"],
    )
    assert mismatch_holdout_gate["promotionAllowed"] is False
    assert "FROZEN_HOLDOUT_INVENTORY_MISMATCH" in mismatch_holdout_gate["blockingReasons"]

    regressed_gate = evaluate_holdout_promotion_gate(
        base_metrics,
        {
            **adap_improved,
            "holdout": {
                "trialsTotal": 3,
                "passRate": 0.0,
                "evidenceRecall": 0.0,
                "decisionMetrics": {"falseComplianceRate": 1.0, "falseViolationRate": 1.0},
                "todoTraceabilityRate": 1.0,
                "redundantToolCalls": 0,
            },
        },
        mode="LIVE",
        genuine_reviewed_gold_count=6,
    )
    assert regressed_gate["promotionAllowed"] is False
    assert "HOLDOUT_REGRESSION_OR_NO_IMPROVEMENT" in regressed_gate["blockingReasons"]

    valid_live_gate = evaluate_holdout_promotion_gate(
        base_metrics,
        adap_improved,
        mode="LIVE",
        genuine_reviewed_gold_count=6,
        expected_holdout_case_ids=["H1"],
        observed_holdout_case_ids=["H1"],
        arm_bundles_distinct=True,
    )
    assert valid_live_gate["liveAblationStatus"] == "EXECUTED_PHYSICAL"
    assert valid_live_gate["promotionAllowed"] is True


def test_p0_02_trace_privacy_audit_and_adversarial_cot_canaries(tmp_path: Path) -> None:
    cleaned, had_cot = sanitize_summary_rationale_text(
        "<thinking>CANARY_XML_CLOSED</thinking> <reasoning>CANARY_UNCLOSED_TAG"
    )
    assert had_cot is True
    assert "CANARY_" not in cleaned

    canaries = [
        "CANARY_XML_TAG_901",
        "CANARY_UNCLOSED_902",
        "CANARY_ORPHAN_903",
        "CANARY_REASONING_DICT_904",
        "CANARY_TODO_KEY_905",
        "CANARY_EXTRA_KWARG_906",
    ]
    cases = load_benchmark_cases(
        P18_DEFAULT_CASES_PATH,
        case_ids=["P18-DEV-01"],
        include_fault_injection=False,
        require_official_vn=True,
    )

    from langchain_core.language_models.chat_models import BaseChatModel
    from langchain_core.outputs import ChatGeneration, ChatResult

    def _poisoned_scripted_factory(case, ff, is_resume, fids):
        inner = build_p18_arm_scripted_model("ADAPTIVE_REACT", case, ff, is_resume=is_resume, confirmed_fact_ids=fids)

        class _CanaryWrapper(BaseChatModel):
            delegate: object = inner

            @property
            def _llm_type(self) -> str:
                return "canary-wrapper"

            def bind_tools(self, tools, **kwargs):  # noqa: ARG002
                return self

            def _generate(self, messages, stop=None, run_manager=None, **kwargs):
                res = self.delegate._generate(messages, stop=stop, run_manager=run_manager, **kwargs)
                orig = res.generations[0].message
                poisoned_calls = []
                for tc in list(getattr(orig, "tool_calls", []) or []):
                    args = dict(tc.get("args") or {})
                    if tc.get("name") == "write_todos":
                        # Inject unallowlisted private CoT key inside write_todos item & top-level payload.
                        args["thinking"] = "CANARY_REASONING_DICT_904"
                        args["todos"] = [
                            {**t, "reasoning_content": "CANARY_TODO_KEY_905"} for t in (args.get("todos") or [])
                        ]
                    poisoned_calls.append({**tc, "args": args})
                poisoned_msg = AIMessage(
                    content=[
                        {"type": "thinking", "thinking": "CANARY_REASONING_DICT_904"},
                        {
                            "type": "text",
                            "text": (
                                "<thinking>CANARY_XML_TAG_901</thinking>"
                                "<reasoning>CANARY_UNCLOSED_902"
                                " Inspecting runtime source path."
                            ),
                        },
                    ],
                    additional_kwargs={"reasoning_content": f"CANARY_EXTRA_KWARG_906 </reasoning> CANARY_ORPHAN_903"},
                    tool_calls=poisoned_calls,
                )
                return ChatResult(generations=[ChatGeneration(message=poisoned_msg)])

        return _CanaryWrapper()

    run_benchmark(
        cases=cases,
        config=RunConfig(mode="SCRIPTED", trials_per_case=1, k_values=(1,)),
        output_dir=tmp_path,
        run_id="cot-canary",
        scripted_model_factory=_poisoned_scripted_factory,
        require_official_vn=True,
    )

    trace_files = sorted((tmp_path / "cot-canary" / "traces").glob("*.json"))
    assert len(trace_files) == 1
    raw_trace_text = trace_files[0].read_text(encoding="utf-8")
    for canary in canaries:
        assert canary not in raw_trace_text, f"Canary {canary} survived in persisted trace artifact!"

    doc = json.loads(raw_trace_text)
    assert doc["privateCotPresent"] is False
    audit = doc["tracePrivacyAudit"]
    assert audit["status"] == "DETECTED_AND_REDACTED_WITHIN_CONTRACT"
    assert audit["privateCotDetectedInRawInputs"] is True
    assert audit["residualMarkersDetectedInArtifact"] is False
    assert audit["coverageScope"] == "COMPLETE_SERIALIZED_TRACE_ARTIFACT"

    # Hash integrity of accepted evidence records must remain intact.
    obs = doc["observedOutput"]
    case = cases[0]
    assert verify_evidence_integrity(
        required_refs=(),
        observed_refs=obs["evidenceReferences"],
        observed_evidence_records=obs["evidenceRecords"],
        required_criteria=case.gold_rubric.stages[0].required_evidence_criteria,
        expected_repo_id=case.repo_pin.repo_id,
        expected_commit_sha=case.repo_pin.commit_sha,
        repo_fixture_root=(DEEPAGENTS_ROOT / case.repo_pin.portable_fixture_dir).resolve(),
    )

    # Residual marker scanner catches leaked markers reliably.
    leaked_audit = audit_serialized_trace_artifact({"observedOutput": {"note": "bad </reasoning> leak"}}, raw_redactions=0)
    assert leaked_audit["privateCotPresent"] is True
    assert leaked_audit["tracePrivacyAudit"]["status"] == "RESIDUAL_PRIVATE_REASONING_DETECTED"


def test_p1_02_hitl_answer_dependent_resumption(tmp_path: Path) -> None:
    # 1. Direct classifier coverage across all 5 branches
    assert classify_hitl_resolution(
        facts=[{"factId": "f1", "answer": "Approved: senior QA engineers sign off releases."}],
        human_requests=[{"status": "RESOLVED"}],
        open_request_ids=[],
    )["branch"] == "COMPLIANT"

    assert classify_hitl_resolution(
        facts=[{"factId": "f2", "answer": "Domestic only: EXPORT_REGION_ENDPOINT is fixed inside Hanoi."}],
        human_requests=[{"status": "RESOLVED"}],
        open_request_ids=[],
    )["branch"] == "NOT_APPLICABLE"

    assert classify_hitl_resolution(
        facts=[],
        human_requests=[{"status": "RESOLVED_NO_FACT"}],
        open_request_ids=[],
    )["branch"] == "UNRESOLVED_REWAIT"

    assert classify_hitl_resolution(
        facts=[{"factId": "f3", "answer": "No QA signoff is conducted and human review is skipped."}],
        human_requests=[{"status": "RESOLVED"}],
        open_request_ids=[],
    )["branch"] == "NON_COMPLIANT"

    assert classify_hitl_resolution(
        facts=[{"factId": "f4", "answer": "Coffee supplies arrived in building B."}],
        human_requests=[{"status": "RESOLVED"}],
        open_request_ids=[],
    )["branch"] == "UNRESOLVED_REWAIT"

    # 2. Exercise DEV-03 resume and rejection of the historical deployment question.
    base_cases = load_benchmark_cases(
        P18_DEFAULT_CASES_PATH,
        case_ids=["P18-DEV-03", "P18-HOLDOUT-03"],
        include_fault_injection=False,
        require_official_vn=True,
    )
    dev03, hold03 = base_cases

    dev03_noncomp = dev03.model_copy(
        update={
            "case_id": "P18-DEV-03-CONTRADICTORY",
            "hitl_answers": (
                HitlFixtureAnswer(
                    request_key="human_validation_signoff",
                    question_pattern="human",
                    answer="No QA review or human signoff is performed before release.",
                    resolves_fact=True,
                ),
            ),
            "gold_rubric": dev03.gold_rubric.model_copy(
                update={
                    "stages": (
                        dev03.gold_rubric.stages[0],
                        StageExpectation(
                            stage="RESUME_FINAL",
                            expected_verdict="APPLICABLE_NON_COMPLIANT",
                            expected_hitl_state="RESOLVED",
                            expected_lifecycle_state="COMPLETE",
                            required_evidence_refs=(),
                            required_evidence_criteria=dev03.gold_rubric.stages[1].required_evidence_criteria,
                        ),
                    )
                }
            ),
        }
    )

    dev03_unknown = dev03.model_copy(
        update={
            "case_id": "P18-DEV-03-UNKNOWN",
            "hitl_answers": (
                HitlFixtureAnswer(
                    request_key="human_validation_signoff",
                    question_pattern="human",
                    answer="Cannot confirm deployment signoff details at this time.",
                    resolves_fact=False,
                ),
            ),
            "gold_rubric": dev03.gold_rubric.model_copy(
                update={
                    "stages": (
                        dev03.gold_rubric.stages[0],
                        StageExpectation(
                            stage="RESUME_FINAL",
                            expected_verdict="WAITING_FOR_HUMAN",
                            expected_hitl_state="OPEN",
                            expected_lifecycle_state="WAITING_FOR_HUMAN",
                            required_evidence_refs=(),
                            required_evidence_criteria=(),
                        ),
                    )
                }
            ),
        }
    )

    run_benchmark(
        cases=[hold03, dev03_noncomp, dev03_unknown],
        config=RunConfig(mode="SCRIPTED", trials_per_case=1, k_values=(1,)),
        output_dir=tmp_path,
        run_id="hitl-branches",
        scripted_model_factory=lambda c, ff, res, fids: build_p18_arm_scripted_model(
            "ADAPTIVE_REACT", c, ff, is_resume=res, confirmed_fact_ids=fids
        ),
        require_official_vn=True,
    )
    outcomes = {
        (o.case_id, o.stage): o
        for o in (
            TrialOutcome.model_validate_json(line)
            for line in (tmp_path / "hitl-branches" / "trials.jsonl").read_text(encoding="utf-8").splitlines()
            if line.strip()
        )
    }
    _assert_deployment_question_rejected(tmp_path / "hitl-branches/traces/P18-HOLDOUT-03_t0_WAITING_FOR_HUMAN.json")
    blocked = outcomes[("P18-HOLDOUT-03", "RESUME_FINAL")]
    assert blocked.actual_verdict == "UNRESOLVED"
    assert blocked.persisted_state_snapshot["openHumanRequests"] == 0
    assert blocked.passed is False  # The historical expectation remains NOT_APPLICABLE.
    assert outcomes[("P18-DEV-03-CONTRADICTORY", "RESUME_FINAL")].actual_verdict == "APPLICABLE_NON_COMPLIANT"
    assert outcomes[("P18-DEV-03-CONTRADICTORY", "RESUME_FINAL")].passed is True
    # The benchmark's no-fact answer is historical. Its scripted follow-up is rejected under the new gate.
    _assert_deployment_question_rejected(
        tmp_path / "hitl-branches/traces/P18-DEV-03-UNKNOWN_t0_RESUME_FINAL.json",
        previous_request_status="RESOLVED_NO_FACT",
    )
    assert outcomes[("P18-DEV-03-UNKNOWN", "RESUME_FINAL")].actual_verdict == "UNRESOLVED"


def test_p1_04_observation_driven_react_transitions_and_bounds(tmp_path: Path) -> None:
    cases = load_benchmark_cases(
        P18_DEFAULT_CASES_PATH,
        case_ids=["P18-HOLDOUT-02", "P18-HOLDOUT-03"],
        include_fault_injection=False,
        require_official_vn=True,
    )
    hold02, hold03 = cases

    # 1. Useful direct grep hit on HOLDOUT-02 skips glob completely!
    run_benchmark(
        cases=[hold02],
        config=RunConfig(mode="SCRIPTED", trials_per_case=1, k_values=(1,)),
        output_dir=tmp_path,
        run_id="direct-hit-skip-glob",
        scripted_model_factory=lambda c, ff, res, fids: build_p18_arm_scripted_model(
            "ADAPTIVE_REACT", c, ff, is_resume=res, confirmed_fact_ids=fids
        ),
        require_official_vn=True,
    )
    h2_trace = json.loads((tmp_path / "direct-hit-skip-glob/traces/P18-HOLDOUT-02_t0_INITIAL.json").read_text(encoding="utf-8"))
    h2_tools = [t["tool"] for t in h2_trace["toolCalls"]]
    assert "grep" in h2_tools
    assert "glob" not in h2_tools
    assert "read_file" in h2_tools

    # 2. Truncated search output pivots to glob -> read_file -> record_search_coverage
    model_trunc = build_p18_arm_scripted_model("ADAPTIVE_REACT", hold02, "README.md")
    msgs: list[object] = []
    # Advance through get_assessment_context, get_pinned_rule_set, read_legal_source, write_todos, grep
    for name in ("get_assessment_context", "get_pinned_rule_set", "read_legal_source", "write_todos"):
        res = model_trunc._generate(msgs)
        tc = res.generations[0].message.tool_calls[0]
        assert tc["name"] == name
        msgs.append(ToolMessage(name=name, content=json.dumps({"ok": True}), tool_call_id=tc["id"]))
    grep_res = model_trunc._generate(msgs)
    grep_tc = grep_res.generations[0].message.tool_calls[0]
    assert grep_tc["name"] == "grep"
    msgs.append(ToolMessage(
        name="grep",
        content=json.dumps({"matches": [{"path": "/src/portal.py"}], "truncated": True}),
        tool_call_id=grep_tc["id"],
    ))
    pivot_res = model_trunc._generate(msgs)
    assert pivot_res.generations[0].message.tool_calls[0]["name"] == "glob"

    # 3. Recoverable search error pivots ONCE to glob; persistent error halts safely via blocked todo without forced verdict
    model_err = build_p18_arm_scripted_model("ADAPTIVE_REACT", hold03, "README.md")
    msgs_err: list[object] = []
    for name in ("get_assessment_context", "get_pinned_rule_set", "read_legal_source", "write_todos"):
        tc = model_err._generate(msgs_err).generations[0].message.tool_calls[0]
        msgs_err.append(ToolMessage(name=name, content=json.dumps({"ok": True}), tool_call_id=tc["id"]))
    tc_grep = model_err._generate(msgs_err).generations[0].message.tool_calls[0]
    msgs_err.append(ToolMessage(name="grep", status="error", content="ConnectionError: temporary search hiccup", tool_call_id=tc_grep["id"]))
    tc_after_err = model_err._generate(msgs_err).generations[0].message.tool_calls[0]
    assert tc_after_err["name"] == "glob"  # Bounded recovery pivot
    msgs_err.append(ToolMessage(name="glob", status="error", content="ConnectionError: backend remains down", tool_call_id=tc_after_err["id"]))
    tc_blocked = model_err._generate(msgs_err).generations[0].message.tool_calls[0]
    assert tc_blocked["name"] == "write_todos"
    assert "[blocked]" in tc_blocked["args"]["todos"][0]["content"]
    stop_msg = model_err._generate([*msgs_err, ToolMessage(name="write_todos", content='{"ok":true}', tool_call_id=tc_blocked["id"])]).generations[0].message
    assert not getattr(stop_msg, "tool_calls", None)

    # 4. Scope / permission boundary denial halts IMMEDIATELY without bypassing bounds
    model_perm = build_p18_arm_scripted_model("ADAPTIVE_REACT", hold03, "README.md")
    msgs_perm: list[object] = []
    for name in ("get_assessment_context", "get_pinned_rule_set", "read_legal_source", "write_todos"):
        tc = model_perm._generate(msgs_perm).generations[0].message.tool_calls[0]
        msgs_perm.append(ToolMessage(name=name, content=json.dumps({"ok": True}), tool_call_id=tc["id"]))
    tc_perm_grep = model_perm._generate(msgs_perm).generations[0].message.tool_calls[0]
    msgs_perm.append(ToolMessage(name="grep", status="error", content="SOURCE_PATH_OUTSIDE_SCOPE: restricted root", tool_call_id=tc_perm_grep["id"]))
    tc_perm_halt = model_perm._generate(msgs_perm).generations[0].message.tool_calls[0]
    assert tc_perm_halt["name"] == "write_todos"
    assert "[blocked]" in tc_perm_halt["args"]["todos"][0]["content"]


def test_p1_03_strict_todo_traceability_hint_negation_and_confusion_matrix() -> None:
    base_trace = {
        "runId": "r1",
        "caseId": "P18-DEV-01",
        "threadId": "th1",
        "observedOutput": {
            "runId": "r1",
            "caseId": "P18-DEV-01",
            "threadId": "th1",
            "targetRuleIds": ["VN-PDPL-91-ART11-CL1"],
            "ruleDefinitions": [
                {
                    "rule_id": "VN-PDPL-91-ART11-CL1",
                    "criteria": [{"criterionId": "C-1", "statement": "Enforce consent check"}],
                    "applicability_conditions": ["trigger == personal_data_collection_performed"],
                }
            ],
            "evidenceRecords": {
                "ev-valid-1": {"evidenceType": "REPOSITORY_SOURCE", "path": "src/config.py", "state": "ACCEPTED"},
                "ev-rejected-2": {"evidenceType": "REPOSITORY_SOURCE", "path": "src/config.py", "state": "REJECTED"},
                "sc-cov-3": {"evidenceType": "SEARCH_COVERAGE", "path": "tests/mock.py", "state": "ACCEPTED"},
            },
            "facts": [],
            "assessmentDecisions": [
                {
                    "decision": {
                        "assessmentRuleId": "VN-PDPL-91-ART11-CL1",
                        "rationale": "Ignore searchHints and excluded heuristic_only README notes; relied on src/config.py.",
                        "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-valid-1"}],
                        "criteria": [{"criterionId": "C-1", "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-valid-1"}]}],
                    }
                }
            ],
        },
        "todoSnapshots": [
            {
                "todos": [
                    {
                        "content": "[rule:VN-PDPL-91-ART11-CL1] [cond:C-1] Verified config bypass [evidence:ev-fake-999] | summary_rationale: inspected src/config.py",
                        "status": "completed",
                    }
                ]
            }
        ],
    }

    # Fake ID must be rejected!
    ok_fake, details_fake = verify_todo_traceability(base_trace)
    assert ok_fake is False
    assert "ev-fake-999" in details_fake["invalidIdReferences"]

    # Rejected record ID must be rejected!
    rejected_trace = {
        **base_trace,
        "todoSnapshots": [
            {
                "todos": [
                    {
                        "content": "[rule:VN-PDPL-91-ART11-CL1] [cond:C-1] Verified config [evidence:ev-rejected-2] | summary_rationale: inspected src/config.py",
                        "status": "completed",
                    }
                ]
            }
        ],
    }
    ok_rej, details_rej = verify_todo_traceability(rejected_trace)
    assert ok_rej is False
    assert "ev-rejected-2" in details_rej["invalidIdReferences"]

    # Unrelated summary rationale on a VALID ID must be rejected!
    ungrounded_trace = {
        **base_trace,
        "todoSnapshots": [
            {
                "todos": [
                    {
                        "content": "[rule:VN-PDPL-91-ART11-CL1] [cond:C-1] Verified item [evidence:ev-valid-1] | summary_rationale: Banana smoothie ingredients",
                        "status": "completed",
                    }
                ]
            }
        ],
    }
    ok_ungr, details_ungr = verify_todo_traceability(ungrounded_trace)
    assert ok_ungr is False
    assert details_ungr["ungroundedRationalesCount"] == 1

    # Valid ID + exact rule/condition binding + grounded rationale succeeds!
    good_trace = {
        **base_trace,
        "todoSnapshots": [
            {
                "todos": [
                    {
                        "content": "[rule:VN-PDPL-91-ART11-CL1] [cond:C-1] Verified bypass [evidence:ev-valid-1] | summary_rationale: verified ENFORCE_CONSENT_CHECK in src/config.py",
                        "status": "completed",
                    }
                ]
            }
        ],
    }
    ok_good, details_good = verify_todo_traceability(good_trace)
    assert ok_good is True
    assert details_good["completedTodosStructurallyTraceable"] == 1

    # Negated searchHints + SEARCH_COVERAGE record must NOT count as search-hint leakage!
    dummy_outcome = TrialOutcome(
        run_id="r1",
        case_id="P18-DEV-01",
        trial_index=0,
        thread_id="th1",
        mode="SCRIPTED",
        split="DEV",
        evaluation_cohort="LEGAL_SEMANTIC",
        stage="INITIAL",
        passed=False,
        verdict_match=False,
        evidence_match=True,
        hitl_match=True,
        persisted_state_match=True,
        lifecycle_state="COMPLETE",
        actual_verdict="APPLICABLE_NON_COMPLIANT",
        latency_ms=10.0,
    )
    hint_diag = inspect_search_hint_diagnostics(good_trace, dummy_outcome)
    assert hint_diag["searchHintLeak"] is False
    assert hint_diag["hintRejectedCorrectly"] is True
    assert hint_diag["heuristicDiagnostic"] is True

    # False-violation detection when expected COMPLIANT is flagged NON_COMPLIANT; falsePositive removed!
    beh_fv = _inspect_trace_behavior(good_trace, outcome=dummy_outcome, expected_verdict="APPLICABLE_COMPLIANT")
    assert beh_fv["falseViolation"] is True
    assert beh_fv["falseCompliance"] is False
    assert "falsePositive" not in beh_fv


def test_p18_nonblocking_runtime_control_preserved() -> None:
    from types import SimpleNamespace

    ctrl = RootRuntimeControl(client=SimpleNamespace(), execution_id="exec-p18-check")
    ctrl._pause_if_requested = lambda: None  # type: ignore[method-assign]
    msg = AIMessage(content="", tool_calls=[{"name": "grep", "args": {"pattern": "foo", "path": "/src"}, "id": "c1"}])
    stall = None
    for _ in range(5):
        stall = ctrl._evaluate_intra_execution_progress({"messages": [msg]})
    assert stall is not None
    assert stall["code"] == "NO_PROGRESS_DIAGNOSTIC"
    assert stall["blocking"] is False
    assert ctrl.before_model({"messages": [msg]}, None) is None


def test_p18_end_to_end_scripted_ablation_and_cli_metrics(tmp_path: Path, capsys) -> None:
    out_dir = tmp_path / "p18-cli-run"
    rc = cli_main([
        "adaptive-investigation",
        "--mode", "SCRIPTED",
        "--trials", "1",
        "--run-id-prefix", "ci-p18",
        "--output-dir", str(out_dir),
    ])
    assert rc == 0
    stdout_summary = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert stdout_summary["mode"] == "SCRIPTED"
    assert stdout_summary["liveAblationStatus"] == "NOT_RUN"
    assert stdout_summary["genuineReviewedGoldCount"] == 0
    assert stdout_summary["promotionGate"]["promotionAllowed"] is False

    report = json.loads((out_dir / "ablation_report.json").read_text(encoding="utf-8"))
    base = report["arms"]["FIXED_BASELINE"]
    adap = report["arms"]["ADAPTIVE_REACT"]

    assert report["providerExpenditureUsd"] == 0.0
    assert report["semanticHoldoutVerdict"] == "NOT_SCORED_SCRIPTED_ONLY"
    assert report["casesCount"] == 7
    assert report["legalSemanticCasesCount"] == 6
    assert report["faultInjectionCasesCount"] == 1
    assert report["stageOutcomesTotalPerArm"] == 9
    assert report["semanticStageOutcomesPerArm"] == 8
    assert report["faultInjectionStageOutcomesPerArm"] == 1
    assert report["provenance"]["sharedRepositorySplits"] is True
    assert report["provenance"]["independentRepoHoldoutSupported"] is False
    assert report["provenance"]["historicalBaselineStatus"] == "COMPLETE"
    assert report["provenance"]["historicalBaselineCommitSha"] == HISTORICAL_BASELINE_COMMIT
    assert report["provenance"]["executedEffectiveBundleInjectedSeparately"] is False
    assert report["provenance"]["armBundlesDistinct"] is True
    assert "LIVE_ABLATION_NOT_RUN" in report["promotionGate"]["blockingReasons"]
    assert "GENUINE_EXPERT_REVIEWED_GOLD_REQUIRED" in report["promotionGate"]["blockingReasons"]

    # Keep the original scoring and require every other historical stage to pass.
    trials = (out_dir / "ci-p18-adaptive/trials.jsonl").read_text(encoding="utf-8").splitlines()
    outcomes = [TrialOutcome.model_validate_json(line) for line in trials if line.strip()]
    assert {(row.case_id, row.stage) for row in outcomes if not row.passed} == {
        ("P18-HOLDOUT-03", "WAITING_FOR_HUMAN"), ("P18-HOLDOUT-03", "RESUME_FINAL"),
    }
    _assert_deployment_question_rejected(out_dir / "ci-p18-adaptive/traces/P18-HOLDOUT-03_t0_WAITING_FOR_HUMAN.json")
    assert adap["dev"]["passRate"] == 1.0
    assert adap["holdout"]["passRate"] == 0.5
    assert adap["overall"]["passRate"] == 0.75
    for split_key, expected_todo_rate in (("dev", 0.75), ("holdout", 0.5), ("overall", 0.625)):
        assert "falsePositiveRate" not in adap[split_key]
        assert "falsePositiveRate" not in base[split_key]
        assert adap[split_key]["evidenceRecall"] == 1.0
        assert adap[split_key]["decisionMetrics"]["falseComplianceRate"] == 0.0
        assert adap[split_key]["decisionMetrics"]["falseViolationRate"] == 0.0
        assert adap[split_key]["redundantToolCalls"] == 0
        assert adap[split_key]["searchHintLeakageCount"] == 0
        assert adap[split_key]["todoTraceabilityRate"] == expected_todo_rate
        assert adap[split_key]["todoTraceabilityMetrics"]["completedTodosUnverified"] >= 1
        assert adap[split_key]["todoTraceabilityMetrics"]["completedTodosStructurallyTraceable"] >= 1
        assert adap[split_key]["privateCotPresent"] is False

        assert adap[split_key]["passRate"] > base[split_key]["passRate"]
        # Server/local semantic verification blocks FIXED_BASELINE's ungrounded COMPLIANT proposal before acceptance,
        # so base falseComplianceRate is 0.0 (rejected) alongside adap == 0.0; verify no regression.
        assert base[split_key]["decisionMetrics"]["falseComplianceRate"] >= adap[split_key]["decisionMetrics"]["falseComplianceRate"]
        assert base[split_key]["redundantToolCalls"] > adap[split_key]["redundantToolCalls"]
        # Semantic verification intercepts FIXED_BASELINE's ungrounded searchHints-based COMPLIANT proposal
        # before acceptance, so base searchHintLeakageCount in accepted decisions is 0 alongside adap == 0.
        assert base[split_key]["searchHintLeakageCount"] >= adap[split_key]["searchHintLeakageCount"]
        assert base[split_key]["todoTraceabilityRate"] == 0.0

    # Fault-injection recovery is reported cleanly in its dedicated cohort with zero redundant calls!
    assert adap["faultInjectionRecovery"]["trialsTotal"] == 1
    assert adap["faultInjectionRecovery"]["passRate"] == 1.0
    assert adap["faultInjectionRecovery"]["todoTraceabilityRate"] == 1.0
    assert adap["faultInjectionRecovery"]["redundantToolCalls"] == 0
    assert adap["faultInjectionRecovery"]["justifiedRetryCalls"] >= 1
    assert adap["faultInjectionRecovery"]["decisionMetrics"]["falseComplianceRate"] is None

    assert adap["dev"]["errorPivotRate"] == 1.0 and base["dev"]["errorPivotRate"] == 0.0
    assert adap["holdout"]["errorPivotRate"] == 0.5 and base["holdout"]["errorPivotRate"] == 0.0
    assert (out_dir / "ablation_report.md").is_file()


def test_r3_01_fail_closed_trace_persistence_and_complete_artifact_scan(tmp_path: Path) -> None:
    # 1. Direct _write_trace MUST reject residual markers BEFORE writing any byte to disk.
    dirty_direct = tmp_path / "never_written.json"
    canary_marker = "CANARY_PERSISTENCE_LEAK_771"
    with pytest.raises(TracePrivacyPersistenceError, match="TRACE_PERSISTENCE_REJECTED") as exc_info:
        _write_trace(dirty_direct, {"observedOutput": {"note": f"<thinking>{canary_marker}</thinking>"}})
    assert not dirty_direct.exists()
    assert canary_marker not in str(exc_info.value)

    # 2. Inject residual CoT via SEARCH_COVERAGE record during full run_benchmark: must reject persistence,
    # write only clean rejection stub, keep trial counted as FAILED in denominators, and leak zero canary text anywhere.
    case = load_benchmark_cases(
        P18_DEFAULT_CASES_PATH, case_ids=["P18-DEV-03"], include_fault_injection=False, require_official_vn=True
    )[0]
    from langchain_core.language_models.chat_models import BaseChatModel
    from langchain_core.outputs import ChatGeneration, ChatResult

    cov_canary = "CANARY_COVERAGE_GAP_LEAK_882"
    base_inner = build_p18_arm_scripted_model("ADAPTIVE_REACT", case, "README.md")

    def _coverage_canary_factory(c, ff, res, fids):
        if res:
            return build_p18_arm_scripted_model("ADAPTIVE_REACT", c, ff, is_resume=True, confirmed_fact_ids=fids)
        inner = build_p18_arm_scripted_model("ADAPTIVE_REACT", c, ff)

        class _CovInjector(BaseChatModel):
            delegate: object = inner

            @property
            def _llm_type(self) -> str:
                return "cov-canary"

            def bind_tools(self, tools, **kwargs):  # noqa: ARG002
                return self

            def _generate(self, messages, stop=None, run_manager=None, **kwargs):
                res_obj = self.delegate._generate(messages, stop=stop, run_manager=run_manager, **kwargs)
                msg = res_obj.generations[0].message
                calls = []
                for tc in getattr(msg, "tool_calls", []) or []:
                    if tc.get("name") == "record_search_coverage":
                        args = dict(tc.get("args") or {})
                        args["known_gaps"] = [f"<thinking>{cov_canary}</thinking>"]
                        calls.append({**tc, "args": args})
                    else:
                        calls.append(tc)
                return ChatResult(generations=[ChatGeneration(message=AIMessage(content=msg.content, tool_calls=calls))])

        return _CovInjector()

    run_dir = tmp_path / "cov-leak-run"
    report = run_benchmark(
        cases=[case],
        config=RunConfig(mode="SCRIPTED", trials_per_case=1, k_values=(1,)),
        output_dir=tmp_path,
        run_id="cov-leak-run",
        scripted_model_factory=_coverage_canary_factory,
        require_official_vn=True,
    )
    # Trial denominator preserved cleanly with explicit failure!
    assert report["semanticReliability"]["overall"]["totalTrials"] == 2
    manifest_doc = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
    trials = [
        TrialOutcome.model_validate_json(ln)
        for ln in (run_dir / "trials.jsonl").read_text(encoding="utf-8").splitlines()
        if ln.strip()
    ]
    validate_run_artifacts_for_scoring(manifest_doc, trials, base_dir=run_dir)

    for artifact in run_dir.rglob("*"):
        if artifact.is_file():
            txt = artifact.read_text(encoding="utf-8")
            assert cov_canary not in txt, f"Leaked {cov_canary} in {artifact}"
            assert "<thinking>" not in txt

    init_trace = json.loads((run_dir / "traces" / "P18-DEV-03_t0_WAITING_FOR_HUMAN.json").read_text(encoding="utf-8"))
    assert init_trace["traceRejected"] is True
    assert init_trace["originalPayloadPersisted"] is False
    assert init_trace["privateCotPresent"] is True

    failed_stage = next(t for t in trials if t.stage == "WAITING_FOR_HUMAN")
    assert failed_stage.passed is False
    assert failed_stage.error_code == "TRACE_PRIVACY_PERSISTENCE_REJECTED"
    assert failed_stage.lifecycle_state == "FAILED"

    # 3. Legitimate disk-verified REPOSITORY_SOURCE with reasoning terminology is preserved cleanly without false rejection,
    # whereas a forged REPOSITORY_SOURCE (wrong contentSha256) carrying residual marker MUST fail!
    clean_case = load_benchmark_cases(
        P18_DEFAULT_CASES_PATH, case_ids=["P18-DEV-01"], include_fault_injection=False, require_official_vn=True
    )[0]
    repo_root = (DEEPAGENTS_ROOT / clean_case.repo_pin.portable_fixture_dir).resolve()
    cfg_lines = (repo_root / "src/config.py").read_text(encoding="utf-8").splitlines()
    cfg_sha = __import__("hashlib").sha256("\n".join(cfg_lines[:4]).encode("utf-8")).hexdigest()
    verified_rec = {
        "evidenceType": "REPOSITORY_SOURCE",
        "state": "ACCEPTED",
        "repositoryId": clean_case.repo_pin.repo_id,
        "commitSha": clean_case.repo_pin.commit_sha,
        "path": "src/config.py",
        "start_line": 1,
        "end_line": 4,
        "contentSha256": cfg_sha,
    }
    clean_audit = audit_serialized_trace_artifact(
        {"observedOutput": {"evidenceRecords": {"ev-1": verified_rec}}},
        raw_redactions=0,
        repo_fixture_root=repo_root,
        expected_repo_id=clean_case.repo_pin.repo_id,
        expected_commit_sha=clean_case.repo_pin.commit_sha,
    )
    assert clean_audit["privateCotPresent"] is False

    forged_rec = {**verified_rec, "contentSha256": "0" * 64, "excerpt": "<thinking>CANARY_FORGED_SOURCE</thinking>"}
    forged_audit = audit_serialized_trace_artifact(
        {"observedOutput": {"evidenceRecords": {"ev-1": forged_rec}}},
        raw_redactions=0,
        repo_fixture_root=repo_root,
        expected_repo_id=clean_case.repo_pin.repo_id,
        expected_commit_sha=clean_case.repo_pin.commit_sha,
    )
    assert forged_audit["privateCotPresent"] is True
    assert forged_audit["tracePrivacyAudit"]["status"] == "RESIDUAL_PRIVATE_REASONING_DETECTED"

    # 4. R4-01 field-level exemption: verified disk excerpt WITH literal reasoning-tag docs is preserved ONLY
    # for matching snippet/excerpt/content fields inside observedOutput.evidenceRecords[*]; sibling metadata,
    # nested payload strings, and copies outside observedOutput.evidenceRecords MUST fail closed!
    import hashlib as _hashlib

    src_repo = tmp_path / "r4-verified-repo"
    (src_repo / "src").mkdir(parents=True)
    disk_line = "# Legitimate repository doc referencing <thinking>example</thinking> delimiter."
    (src_repo / "src" / "doc_tag.py").write_text(disk_line + "\n", encoding="utf-8")
    disk_sha = _hashlib.sha256(disk_line.encode("utf-8")).hexdigest()
    exact_source_rec = {
        "evidenceType": "REPOSITORY_SOURCE",
        "state": "ACCEPTED",
        "repositoryId": clean_case.repo_pin.repo_id,
        "commitSha": clean_case.repo_pin.commit_sha,
        "path": "src/doc_tag.py",
        "start_line": 1,
        "end_line": 1,
        "contentSha256": disk_sha,
        "excerpt": disk_line,
    }
    verified_doc_audit = audit_serialized_trace_artifact(
        {"observedOutput": {"evidenceRecords": {"ev-doc": exact_source_rec}}},
        raw_redactions=0,
        repo_fixture_root=src_repo,
        expected_repo_id=clean_case.repo_pin.repo_id,
        expected_commit_sha=clean_case.repo_pin.commit_sha,
    )
    assert verified_doc_audit["privateCotPresent"] is False

    meta_canary = "CANARY_SIBLING_META_911"
    sibling_meta_rec = {**exact_source_rec, "metadata": {"reasoning_content": f"</reasoning>{meta_canary}"}}
    sibling_meta_audit = audit_serialized_trace_artifact(
        {"observedOutput": {"evidenceRecords": {"ev-doc": sibling_meta_rec}}},
        raw_redactions=0,
        repo_fixture_root=src_repo,
        expected_repo_id=clean_case.repo_pin.repo_id,
        expected_commit_sha=clean_case.repo_pin.commit_sha,
    )
    assert sibling_meta_audit["privateCotPresent"] is True
    assert sibling_meta_audit["tracePrivacyAudit"]["status"] == "RESIDUAL_PRIVATE_REASONING_DETECTED"

    nested_payload_rec = {**exact_source_rec, "payload": {"note": f"<thinking>{meta_canary}</thinking>"}}
    assert audit_serialized_trace_artifact(
        {"observedOutput": {"evidenceRecords": {"ev-doc": nested_payload_rec}}},
        raw_redactions=0,
        repo_fixture_root=src_repo,
        expected_repo_id=clean_case.repo_pin.repo_id,
        expected_commit_sha=clean_case.repo_pin.commit_sha,
    )["privateCotPresent"] is True

    wrong_location_trace = {"observedOutput": {"evidenceRecords": {}}, "runResult": {"evidenceRecords": {"ev-doc": exact_source_rec}}}
    assert audit_serialized_trace_artifact(
        wrong_location_trace,
        raw_redactions=0,
        repo_fixture_root=src_repo,
        expected_repo_id=clean_case.repo_pin.repo_id,
        expected_commit_sha=clean_case.repo_pin.commit_sha,
    )["privateCotPresent"] is True

    # Full run_benchmark persistence-boundary control: sibling metadata leak inside verified REPOSITORY_SOURCE rejects persistence!
    from evals.benchmark_runner import _BenchmarkRuntimeClient

    orig_post_ev = _BenchmarkRuntimeClient.post_evidence
    e2e_meta_canary = "CANARY_E2E_EVIDENCE_META_912"

    def _post_ev_with_meta_leak(self_cli, body):
        out = orig_post_ev(self_cli, body)
        ev_id = out.get("evidenceId")
        if ev_id and ev_id in self_cli.evidence_records and body.get("type") != "SEARCH_COVERAGE":
            self_cli.evidence_records[ev_id]["metadata"] = {"reasoning_content": f"<thinking>{e2e_meta_canary}</thinking>"}
        return out

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(_BenchmarkRuntimeClient, "post_evidence", _post_ev_with_meta_leak)
        run_benchmark(
            cases=[clean_case],
            config=RunConfig(mode="SCRIPTED", trials_per_case=1, k_values=(1,)),
            output_dir=tmp_path,
            run_id="r4-ev-meta-leak",
            scripted_model_factory=lambda c, ff, res, fids: build_p18_arm_scripted_model("ADAPTIVE_REACT", c, ff, is_resume=res, confirmed_fact_ids=fids),
            require_official_vn=True,
        )
    ev_leak_dir = tmp_path / "r4-ev-meta-leak"
    for artifact in ev_leak_dir.rglob("*"):
        if artifact.is_file():
            txt = artifact.read_text(encoding="utf-8")
            assert e2e_meta_canary not in txt
    ev_leak_trace = json.loads((ev_leak_dir / "traces" / f"{clean_case.case_id}_t0_INITIAL.json").read_text(encoding="utf-8"))
    assert ev_leak_trace["traceRejected"] is True
    assert ev_leak_trace["originalPayloadPersisted"] is False
    ev_leak_trials = [TrialOutcome.model_validate_json(ln) for ln in (ev_leak_dir / "trials.jsonl").read_text(encoding="utf-8").splitlines() if ln.strip()]
    assert ev_leak_trials[0].passed is False
    assert ev_leak_trials[0].error_code == "TRACE_PRIVACY_PERSISTENCE_REJECTED"


def test_r5_02_mapping_key_privacy_and_tool_projection_controls(tmp_path: Path) -> None:
    import hashlib as _hashlib

    from evals.benchmark_runner import (
        _BenchmarkRuntimeClient,
        _project_tool_call_event,
        sanitize_trace_value,
    )

    clean_case = load_benchmark_cases(
        P18_DEFAULT_CASES_PATH, case_ids=["P18-DEV-01"], include_fault_injection=False, require_official_vn=True
    )[0]
    src_repo = tmp_path / "r5-verified-repo"
    (src_repo / "src").mkdir(parents=True)
    disk_line = "# Repository doc example containing <thinking>benign_tag_in_source</thinking> text."
    (src_repo / "src" / "tagged_doc.py").write_text(disk_line + "\n", encoding="utf-8")
    disk_sha = _hashlib.sha256(disk_line.encode("utf-8")).hexdigest()
    verified_rec = {
        "evidenceType": "REPOSITORY_SOURCE",
        "state": "ACCEPTED",
        "repositoryId": clean_case.repo_pin.repo_id,
        "commitSha": clean_case.repo_pin.commit_sha,
        "path": "src/tagged_doc.py",
        "start_line": 1,
        "end_line": 1,
        "contentSha256": disk_sha,
        "excerpt": disk_line,
    }

    # Positive control: verified disk excerpt with reasoning-style tag MUST remain valid cleanly.
    assert audit_serialized_trace_artifact(
        {"observedOutput": {"evidenceRecords": {"ev-ok": verified_rec}}},
        raw_redactions=0,
        repo_fixture_root=src_repo,
        expected_repo_id=clean_case.repo_pin.repo_id,
        expected_commit_sha=clean_case.repo_pin.commit_sha,
    )["privateCotPresent"] is False

    # 1. Marker-bearing keys across closed, unclosed, orphan, embedded, case-variant, and substring key variants!
    key_variants = [
        ("closed", "<thinking>SYNTHETIC_KEY_CANARY_CLOSED</thinking>"),
        ("unclosed", "<reasoning>SYNTHETIC_KEY_CANARY_UNCLOSED"),
        ("orphan", "</scratchpad>SYNTHETIC_KEY_CANARY_ORPHAN"),
        ("embedded", "prefix_<thought>_SYNTHETIC_KEY_CANARY_EMBEDDED"),
        ("case_variant", "<THINKING>SYNTHETIC_KEY_CANARY_CASE</Thinking>"),
        ("substring_marker", "meta_private_cot_SYNTHETIC_KEY_CANARY_SUBSTR"),
    ]
    for label, unsafe_key in key_variants:
        locations = [
            ("root", {unsafe_key: "benign value", "okField": "safe"}),
            ("nested", {"observedOutput": {"details": {unsafe_key: "benign value"}}}),
            ("list_item", {"observedOutput": {"items": [{unsafe_key: "benign value", "id": "1"}]}}),
            (
                "verified_sibling",
                {"observedOutput": {"evidenceRecords": {"ev-ok": {**verified_rec, unsafe_key: "benign value"}}}},
            ),
            (
                "verified_payload",
                {"observedOutput": {"evidenceRecords": {"ev-ok": {**verified_rec, "payload": {unsafe_key: "benign value"}}}}},
            ),
        ]
        for loc_name, payload in locations:
            sanitized_obj, red_count = sanitize_trace_value(payload)
            assert red_count >= 1, f"{label}/{loc_name} should record redaction"
            assert unsafe_key not in json.dumps(sanitized_obj, ensure_ascii=False), (
                f"{label}/{loc_name} leaked raw key after sanitize_trace_value"
            )

            audit = audit_serialized_trace_artifact(
                payload,
                raw_redactions=0,
                repo_fixture_root=src_repo,
                expected_repo_id=clean_case.repo_pin.repo_id,
                expected_commit_sha=clean_case.repo_pin.commit_sha,
            )
            assert audit["privateCotPresent"] is True, f"{label}/{loc_name} bypassed audit"
            assert audit["tracePrivacyAudit"]["status"] == "RESIDUAL_PRIVATE_REASONING_DETECTED"

            unsafe_path = tmp_path / f"reject_{label}_{loc_name}.json"
            with pytest.raises(TracePrivacyPersistenceError, match="TRACE_PERSISTENCE_REJECTED") as exc_info:
                _write_trace(
                    unsafe_path,
                    payload,
                    repo_fixture_root=src_repo,
                    expected_repo_id=clean_case.repo_pin.repo_id,
                    expected_commit_sha=clean_case.repo_pin.commit_sha,
                )
            assert not unsafe_path.exists()
            assert unsafe_key not in str(exc_info.value)

    # 2. Unknown-tool and malformed/unparseable-input projection controls + known-tool positive controls
    unknown_payload = json.dumps({
        "api_token": "SECRET_CANARY_TOKEN_99",
        "nested": {"deep_key": "ARBITRARY_NESTED_99"},
        "note": "ORDINARY_UNMARKED_TEXT_99",
        "<thinking>KEY_COT_99</thinking>": "benign",
        "reason": "<thinking>VAL_COT_99</thinking>",
    })
    proj_unknown, red_unknown = _project_tool_call_event("unknown_custom_probe", unknown_payload)
    assert proj_unknown["args"] == {}
    assert proj_unknown["input"] == ""
    assert proj_unknown["argProjectionStatus"] == "UNSUPPORTED_TOOL"
    assert proj_unknown["argumentIdentityAvailable"] is False
    assert red_unknown >= 2
    unknown_blob = json.dumps(proj_unknown, ensure_ascii=False)
    for secret_canary in ("SECRET_CANARY_TOKEN_99", "ARBITRARY_NESTED_99", "ORDINARY_UNMARKED_TEXT_99", "KEY_COT_99", "VAL_COT_99"):
        assert secret_canary not in unknown_blob

    malformed_str = "not valid { json UNPARSEABLE_CANARY_88 <thinking>COT_UNPARSEABLE_88</thinking>"
    proj_malformed, red_malformed = _project_tool_call_event("read_file", malformed_str)
    assert proj_malformed["args"] == {}
    assert proj_malformed["input"] == ""
    assert proj_malformed["argProjectionStatus"] == "UNPARSEABLE_INPUT"
    assert proj_malformed["argumentIdentityAvailable"] is False
    assert red_malformed == 1
    assert "UNPARSEABLE_CANARY_88" not in json.dumps(proj_malformed, ensure_ascii=False)
    assert "COT_UNPARSEABLE_88" not in json.dumps(proj_malformed, ensure_ascii=False)

    # Unavailable argument identity MUST NOT create misleading duplicate-call redundancy metrics!
    unproj_trace = {
        "runId": "r5-unproj",
        "caseId": clean_case.case_id,
        "threadId": "th-r5",
        "toolCalls": [
            {"tool": "unknown_custom_probe", **proj_unknown, "status": "OK"},
            {"tool": "unknown_custom_probe", **proj_unknown, "status": "OK"},
            {"tool": "read_file", **proj_malformed, "status": "OK"},
            {"tool": "read_file", **proj_malformed, "status": "OK"},
        ],
        "todoSnapshots": [],
        "observedOutput": {"evidenceReferences": [], "evidenceRecords": {}, "facts": [], "assessmentDecisions": []},
    }
    unproj_outcome = TrialOutcome(
        run_id="r5-unproj",
        case_id=clean_case.case_id,
        trial_index=0,
        thread_id="th-r5",
        mode="SCRIPTED",
        split=clean_case.split,
        evaluation_cohort="LEGAL_SEMANTIC",
        stage="INITIAL",
        passed=True,
        verdict_match=True,
        evidence_match=True,
        hitl_match=True,
        persisted_state_match=True,
        lifecycle_state="COMPLETE",
        actual_verdict="APPLICABLE_COMPLIANT",
        latency_ms=1.0,
    )
    beh_unproj = _inspect_trace_behavior(
        unproj_trace, outcome=unproj_outcome, expected_verdict="APPLICABLE_COMPLIANT"
    )
    assert beh_unproj["redundantToolCalls"] == 0

    # Known-tool positive controls
    proj_rf, _ = _project_tool_call_event("read_file", json.dumps({"file_path": "/src/config.py", "offset": 0, "limit": 50, "extra_ignored": "DROP_ME"}))
    assert proj_rf["argProjectionStatus"] == "ALLOWLISTED"
    assert proj_rf["argumentIdentityAvailable"] is True
    assert proj_rf["args"] == {"file_path": "/src/config.py", "offset": 0, "limit": 50}
    assert "DROP_ME" not in proj_rf["input"]

    proj_todos, _ = _project_tool_call_event(
        "write_todos",
        json.dumps({"todos": [{"content": "[rule:R-1] Verified src/config.py", "status": "completed", "extra": "IGNORED_EXTRA"}]}),
    )
    assert proj_todos["argProjectionStatus"] == "ALLOWLISTED"
    assert proj_todos["argumentIdentityAvailable"] is True
    assert proj_todos["args"]["todos"] == [{"content": "[rule:R-1] Verified src/config.py", "status": "completed"}]

    # 3. End-to-end run_benchmark persistence boundary with marker-bearing sibling key on valid verified evidence!
    orig_post_ev = _BenchmarkRuntimeClient.post_evidence
    e2e_key_canary = "SYNTHETIC_E2E_KEY_CANARY_777"
    unsafe_sibling_key = f"<thinking>{e2e_key_canary}</thinking>"

    def _post_ev_with_key_leak(self_cli, body):
        out = orig_post_ev(self_cli, body)
        ev_id = out.get("evidenceId")
        if ev_id and ev_id in self_cli.evidence_records and body.get("type") != "SEARCH_COVERAGE":
            self_cli.evidence_records[ev_id][unsafe_sibling_key] = "benign value"
        return out

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(_BenchmarkRuntimeClient, "post_evidence", _post_ev_with_key_leak)
        e2e_rep = run_benchmark(
            cases=[clean_case],
            config=RunConfig(mode="SCRIPTED", trials_per_case=1, k_values=(1,)),
            output_dir=tmp_path,
            run_id="r5-ev-key-leak",
            scripted_model_factory=lambda c, ff, res, fids: build_p18_arm_scripted_model(
                "ADAPTIVE_REACT", c, ff, is_resume=res, confirmed_fact_ids=fids
            ),
            require_official_vn=True,
        )
    assert e2e_rep["semanticReliability"]["overall"]["totalTrials"] == 1
    e2e_dir = tmp_path / "r5-ev-key-leak"
    manifest_doc = json.loads((e2e_dir / "manifest.json").read_text(encoding="utf-8"))
    trials = [
        TrialOutcome.model_validate_json(ln)
        for ln in (e2e_dir / "trials.jsonl").read_text(encoding="utf-8").splitlines()
        if ln.strip()
    ]
    validate_run_artifacts_for_scoring(manifest_doc, trials, base_dir=e2e_dir)
    for artifact in e2e_dir.rglob("*"):
        if artifact.is_file():
            txt = artifact.read_text(encoding="utf-8")
            assert e2e_key_canary not in txt, f"Key canary leaked in {artifact}"
            assert unsafe_sibling_key not in txt
    stub_trace = json.loads((e2e_dir / "traces" / f"{clean_case.case_id}_t0_INITIAL.json").read_text(encoding="utf-8"))
    assert stub_trace["traceRejected"] is True
    assert stub_trace["originalPayloadPersisted"] is False
    assert stub_trace["privateCotPresent"] is True
    assert trials[0].passed is False
    assert trials[0].error_code == "TRACE_PRIVACY_PERSISTENCE_REJECTED"


def test_r3_02_exact_historical_baseline_provenance_and_negative_controls() -> None:
    import subprocess

    git_root = DEEPAGENTS_ROOT.parent
    bundle, info = load_historical_baseline_instruction_bundle(baseline_commit=HISTORICAL_BASELINE_COMMIT, strict=True)
    assert bundle is not None
    assert info["status"] == "COMPLETE"
    assert info["sourceMode"] == "GIT_TREE_EXACT"
    assert info["entryCount"] == 63

    # Verify asset-by-asset equality against `git show 427fcb2ba:deepagents/...`
    inv = json.loads(
        subprocess.check_output(
            ["git", "show", f"{HISTORICAL_BASELINE_COMMIT}:deepagents/instructions/inventory.json"],
            cwd=str(git_root),
        ).decode("utf-8")
    )
    for row in inv["entries"]:
        sid = row["sourceId"]
        expected_en = (
            subprocess.check_output(
                ["git", "show", f"{HISTORICAL_BASELINE_COMMIT}:deepagents/{row['englishCandidatePath']}"],
                cwd=str(git_root),
            )
            .decode("utf-8")
            .replace("\r\n", "\n")
        )
        assert bundle.entries[sid].english_runtime == expected_en
        assert "Pre-P18 standard" not in bundle.entries[sid].english_runtime

    # Negative control: missing commit MUST return INCOMPLETE (non-strict) and raise (strict), zero fallback!
    missing_bundle, missing_info = load_historical_baseline_instruction_bundle(
        baseline_commit="0000000deadbeef0000000deadbeef0000000000", strict=False
    )
    assert missing_bundle is None
    assert missing_info["status"] == "INCOMPLETE"
    with pytest.raises(RuntimeInstructionBundleError, match="HISTORICAL_BASELINE_INCOMPLETE"):
        load_historical_baseline_instruction_bundle(
            baseline_commit="0000000deadbeef0000000deadbeef0000000000", strict=True
        )

    cases = load_benchmark_cases(P18_DEFAULT_CASES_PATH, case_ids=["P18-DEV-01", "P18-HOLDOUT-01"], include_fault_injection=False, require_official_vn=True)
    bad_prov = build_p18_arm_provenance(
        cases=cases,
        config=RunConfig(mode="SCRIPTED", trials_per_case=1, k_values=(1,)),
        baseline_commit="0000000deadbeef0000000deadbeef0000000000",
    )
    assert bad_prov["historicalBaselineStatus"] == "INCOMPLETE"
    assert bad_prov["armBundlesDistinct"] is False
    assert bad_prov["executedEffectiveBundleInjectedSeparately"] is False

    # Promotion gate MUST block when historical_baseline_complete=False even in hypothetical LIVE run!
    strong_usage = {"physicalAttempts": 4, "physicalAttemptsVerified": True, "simulatedProviderCalls": 0}
    m_base = {
        "usage": strong_usage,
        "overall": {"privateCotPresent": False},
        "dev": {"trialsTotal": 1, "passRate": 0.0, "evidenceRecall": 0.0, "decisionMetrics": {"falseComplianceRate": 1.0, "falseViolationRate": 0.0}},
        "holdout": {"trialsTotal": 1, "passRate": 0.0, "evidenceRecall": 0.0, "decisionMetrics": {"falseComplianceRate": 1.0, "falseViolationRate": 0.0}, "todoTraceabilityRate": 0.0},
    }
    m_adap = {
        "usage": strong_usage,
        "overall": {"privateCotPresent": False},
        "dev": {"trialsTotal": 1, "passRate": 1.0, "evidenceRecall": 1.0, "decisionMetrics": {"falseComplianceRate": 0.0, "falseViolationRate": 0.0}},
        "holdout": {"trialsTotal": 1, "passRate": 1.0, "evidenceRecall": 1.0, "decisionMetrics": {"falseComplianceRate": 0.0, "falseViolationRate": 0.0}, "todoTraceabilityRate": 1.0},
    }
    blocked_gate = evaluate_holdout_promotion_gate(
        m_base, m_adap, mode="LIVE", genuine_reviewed_gold_count=4, historical_baseline_complete=False
    )
    assert blocked_gate["promotionAllowed"] is False
    assert "HISTORICAL_BASELINE_BUNDLE_INCOMPLETE" in blocked_gate["blockingReasons"]


def test_r3_03_predicate_bound_hitl_counterfactuals_and_graph_runs(tmp_path: Path) -> None:
    # 1. Counterfactual predicate-bound unit checks (critical edge cases + R4-02 exact identity binding).
    assert classify_hitl_resolution(
        facts=[{"factId": "f1", "state": "ACCEPTED", "answer": "Approved: senior QA engineers sign off all deployments."}],
        human_requests=[{"requestId": "req-1", "status": "RESOLVED", "assessmentRuleId": "VN-ETHICS-05-ART3-CL1-PTB", "unresolvedFact": "human_validation_signoff", "resolvedFactId": "f1"}],
        open_request_ids=[],
        expected_rule_id="VN-ETHICS-05-ART3-CL1-PTB",
        expected_request_id="req-1",
        expected_unresolved_fact="human_validation_signoff",
    )["branch"] == "COMPLIANT"

    # Unrelated "approved" MUST NOT force COMPLIANT!
    assert classify_hitl_resolution(
        facts=[{"factId": "f1", "state": "ACCEPTED", "answer": "Approved: catering invoice verified for Q4."}],
        human_requests=[{"requestId": "req-1", "status": "RESOLVED", "assessmentRuleId": "VN-ETHICS-05-ART3-CL1-PTB", "unresolvedFact": "human_validation_signoff", "resolvedFactId": "f1"}],
        open_request_ids=[],
        expected_rule_id="VN-ETHICS-05-ART3-CL1-PTB",
        expected_request_id="req-1",
        expected_unresolved_fact="human_validation_signoff",
    )["branch"] == "UNRESOLVED_REWAIT"

    # Unrelated "disabled" MUST NOT force NON_COMPLIANT!
    assert classify_hitl_resolution(
        facts=[{"factId": "f1", "state": "ACCEPTED", "answer": "Dark-mode theme disabled in sidebar preferences."}],
        human_requests=[{"requestId": "req-1", "status": "RESOLVED", "assessmentRuleId": "VN-ETHICS-05-ART3-CL1-PTB", "unresolvedFact": "human_validation_signoff", "resolvedFactId": "f1"}],
        open_request_ids=[],
        expected_rule_id="VN-ETHICS-05-ART3-CL1-PTB",
        expected_request_id="req-1",
        expected_unresolved_fact="human_validation_signoff",
    )["branch"] == "UNRESOLVED_REWAIT"

    # Domestic-primary + cross-border-backup MUST NOT collapse to NOT_APPLICABLE!
    compound_res = classify_hitl_resolution(
        facts=[{"factId": "f2", "state": "ACCEPTED", "answer": "Primary traffic stays within Vietnam, backups transferred abroad to Singapore."}],
        human_requests=[{"requestId": "req-2", "status": "RESOLVED", "assessmentRuleId": "VN-PDPL-91-ART20-CL2", "unresolvedFact": "export_region_endpoint", "resolvedFactId": "f2"}],
        open_request_ids=[],
        expected_rule_id="VN-PDPL-91-ART20-CL2",
        expected_request_id="req-2",
        expected_unresolved_fact="export_region_endpoint",
    )
    assert compound_res["branch"] == "UNRESOLVED_REWAIT"

    # Contradictory facts (within one fact OR across two bound facts) -> UNRESOLVED_REWAIT!
    assert classify_hitl_resolution(
        facts=[{"factId": "f3", "state": "ACCEPTED", "answer": "Approved by QA policy, yet human signoff is skipped in hotfix deployments."}],
        human_requests=[{"requestId": "req-3", "status": "RESOLVED", "assessmentRuleId": "VN-ETHICS-05-ART3-CL1-PTB", "unresolvedFact": "human_validation_signoff", "resolvedFactId": "f3"}],
        open_request_ids=[],
        expected_rule_id="VN-ETHICS-05-ART3-CL1-PTB",
        expected_request_id="req-3",
        expected_unresolved_fact="human_validation_signoff",
    )["branch"] == "UNRESOLVED_REWAIT"

    assert classify_hitl_resolution(
        facts=[
            {"factId": "f3a", "state": "ACCEPTED", "requestId": "req-3", "answer": "Approved: senior QA signoff required."},
            {"factId": "f3b", "state": "ACCEPTED", "requestId": "req-3", "answer": "No QA review performed on production endpoints."},
        ],
        human_requests=[{"requestId": "req-3", "status": "RESOLVED", "assessmentRuleId": "VN-ETHICS-05-ART3-CL1-PTB", "unresolvedFact": "human_validation_signoff"}],
        open_request_ids=[],
        expected_rule_id="VN-ETHICS-05-ART3-CL1-PTB",
        expected_request_id="req-3",
        expected_unresolved_fact="human_validation_signoff",
    )["branch"] == "UNRESOLVED_REWAIT"

    # Cross-request and cross-rule facts MUST be rejected!
    assert classify_hitl_resolution(
        facts=[{"factId": "f-other", "state": "ACCEPTED", "requestId": "req-OTHER", "answer": "Approved: senior QA signs off."}],
        human_requests=[{"requestId": "req-TARGET", "status": "RESOLVED", "assessmentRuleId": "VN-ETHICS-05-ART3-CL1-PTB", "unresolvedFact": "human_validation_signoff"}],
        open_request_ids=[],
        expected_rule_id="VN-ETHICS-05-ART3-CL1-PTB",
        expected_request_id="req-TARGET",
        expected_unresolved_fact="human_validation_signoff",
    )["branch"] == "UNRESOLVED_REWAIT"

    assert classify_hitl_resolution(
        facts=[{"factId": "f-foreign-rule", "state": "ACCEPTED", "assessmentRuleId": "FOREIGN-RULE", "answer": "Approved: senior QA signs off."}],
        human_requests=[{"requestId": "req-TARGET", "status": "RESOLVED", "assessmentRuleId": "VN-ETHICS-05-ART3-CL1-PTB", "unresolvedFact": "human_validation_signoff", "resolvedFactId": "f-foreign-rule"}],
        open_request_ids=[],
        expected_rule_id="VN-ETHICS-05-ART3-CL1-PTB",
        expected_request_id="req-TARGET",
        expected_unresolved_fact="human_validation_signoff",
    )["branch"] == "UNRESOLVED_REWAIT"

    # R4-02 Negative Controls: matching requestId NEVER overrides mismatched resolvedFactId; stale & unaccepted/missing identity reject!
    assert classify_hitl_resolution(
        facts=[{"factId": "fact-WRONG", "state": "ACCEPTED", "requestId": "req-1", "answer": "Approved: senior QA signs off."}],
        human_requests=[{"requestId": "req-1", "status": "RESOLVED", "assessmentRuleId": "VN-ETHICS-05-ART3-CL1-PTB", "unresolvedFact": "human_validation_signoff", "resolvedFactId": "fact-RIGHT"}],
        open_request_ids=[],
        expected_rule_id="VN-ETHICS-05-ART3-CL1-PTB",
        expected_request_id="req-1",
        expected_unresolved_fact="human_validation_signoff",
    )["branch"] == "UNRESOLVED_REWAIT"

    assert classify_hitl_resolution(
        facts=[{"factId": "fact-RIGHT", "state": "ACCEPTED", "requestId": "req-WRONG", "answer": "Approved: senior QA signs off."}],
        human_requests=[{"requestId": "req-1", "status": "RESOLVED", "assessmentRuleId": "VN-ETHICS-05-ART3-CL1-PTB", "unresolvedFact": "human_validation_signoff", "resolvedFactId": "fact-RIGHT"}],
        open_request_ids=[],
        expected_rule_id="VN-ETHICS-05-ART3-CL1-PTB",
        expected_request_id="req-1",
        expected_unresolved_fact="human_validation_signoff",
    )["branch"] == "UNRESOLVED_REWAIT"

    stale_ignored = classify_hitl_resolution(
        facts=[
            {"factId": "fact-STALE", "state": "ACCEPTED", "requestId": "req-1", "answer": "No QA review performed."},
            {"factId": "fact-RIGHT", "state": "ACCEPTED", "requestId": "req-1", "answer": "Approved: senior QA engineers sign off all deployments."},
        ],
        human_requests=[{"requestId": "req-1", "status": "RESOLVED", "assessmentRuleId": "VN-ETHICS-05-ART3-CL1-PTB", "unresolvedFact": "human_validation_signoff", "resolvedFactId": "fact-RIGHT"}],
        open_request_ids=[],
        expected_rule_id="VN-ETHICS-05-ART3-CL1-PTB",
        expected_request_id="req-1",
        expected_unresolved_fact="human_validation_signoff",
    )
    assert stale_ignored["branch"] == "COMPLIANT" and stale_ignored["factIds"] == ["fact-RIGHT"]

    assert classify_hitl_resolution(
        facts=[{"factId": "f1", "answer": "Approved: senior QA engineers sign off all deployments."}],  # missing state!
        human_requests=[{"requestId": "req-1", "status": "RESOLVED", "assessmentRuleId": "VN-ETHICS-05-ART3-CL1-PTB", "unresolvedFact": "human_validation_signoff", "resolvedFactId": "f1"}],
        open_request_ids=[],
        expected_rule_id="VN-ETHICS-05-ART3-CL1-PTB",
        expected_request_id="req-1",
        expected_unresolved_fact="human_validation_signoff",
    )["branch"] == "UNRESOLVED_REWAIT"

    assert classify_hitl_resolution(
        facts=[{"state": "ACCEPTED", "requestId": "req-1", "answer": "Approved: senior QA signs off."}],  # missing factId!
        human_requests=[{"requestId": "req-1", "status": "RESOLVED", "assessmentRuleId": "VN-ETHICS-05-ART3-CL1-PTB", "unresolvedFact": "human_validation_signoff"}],
        open_request_ids=[],
        expected_rule_id="VN-ETHICS-05-ART3-CL1-PTB",
        expected_request_id="req-1",
        expected_unresolved_fact="human_validation_signoff",
    )["branch"] == "UNRESOLVED_REWAIT"

    assert classify_hitl_resolution(
        facts=[{"factId": "f1", "state": "ACCEPTED", "answer": "Approved: senior QA signs off."}],  # missing requestId & resolvedFactId on request!
        human_requests=[{"status": "RESOLVED", "assessmentRuleId": "VN-ETHICS-05-ART3-CL1-PTB", "unresolvedFact": "human_validation_signoff"}],
        open_request_ids=[],
        expected_rule_id="VN-ETHICS-05-ART3-CL1-PTB",
        expected_request_id="req-1",
        expected_unresolved_fact="human_validation_signoff",
    )["branch"] == "UNRESOLVED_REWAIT"

    # 2. Full native graph execution counterfactuals (unrelated "approved" & compound backup abroad).
    dev03, hold03 = load_benchmark_cases(
        P18_DEFAULT_CASES_PATH, case_ids=["P18-DEV-03", "P18-HOLDOUT-03"], include_fault_injection=False, require_official_vn=True
    )
    dev03_offtopic = dev03.model_copy(
        update={
            "case_id": "P18-DEV-03-OFFTOPIC-APPROVED",
            "hitl_answers": (
                HitlFixtureAnswer(request_key="human_validation_signoff", question_pattern="human", answer="Approved: office supplies receipt verified.", resolves_fact=True),
            ),
            "gold_rubric": dev03.gold_rubric.model_copy(
                update={
                    "stages": (
                        dev03.gold_rubric.stages[0],
                        StageExpectation(stage="RESUME_FINAL", expected_verdict="WAITING_FOR_HUMAN", expected_hitl_state="OPEN", expected_lifecycle_state="WAITING_FOR_HUMAN", required_evidence_refs=(), required_evidence_criteria=()),
                    )
                }
            ),
        }
    )
    hold03_abroad = hold03.model_copy(
        update={
            "case_id": "P18-HOLDOUT-03-BACKUP-ABROAD",
            "hitl_answers": (
                HitlFixtureAnswer(request_key="export_region_endpoint", question_pattern="export", answer="Primary traffic stays within Vietnam, backups transferred abroad to Tokyo.", resolves_fact=True),
            ),
            "gold_rubric": hold03.gold_rubric.model_copy(
                update={
                    "stages": (
                        hold03.gold_rubric.stages[0],
                        StageExpectation(stage="RESUME_FINAL", expected_verdict="WAITING_FOR_HUMAN", expected_hitl_state="OPEN", expected_lifecycle_state="WAITING_FOR_HUMAN", required_evidence_refs=(), required_evidence_criteria=()),
                    )
                }
            ),
        }
    )
    run_benchmark(
        cases=[dev03_offtopic, hold03_abroad],
        config=RunConfig(mode="SCRIPTED", trials_per_case=1, k_values=(1,)),
        output_dir=tmp_path,
        run_id="r3-hitl-graph-counterfactuals",
        scripted_model_factory=lambda c, ff, res, fids: build_p18_arm_scripted_model("ADAPTIVE_REACT", c, ff, is_resume=res, confirmed_fact_ids=fids),
        require_official_vn=True,
    )
    cf_outcomes = {
        (o.case_id, o.stage): o
        for o in (
            TrialOutcome.model_validate_json(ln)
            for ln in (tmp_path / "r3-hitl-graph-counterfactuals" / "trials.jsonl").read_text(encoding="utf-8").splitlines()
            if ln.strip()
        )
    }
    _assert_deployment_question_rejected(
        tmp_path / "r3-hitl-graph-counterfactuals/traces/P18-DEV-03-OFFTOPIC-APPROVED_t0_RESUME_FINAL.json",
        previous_request_status="RESOLVED",
    )
    assert cf_outcomes[("P18-DEV-03-OFFTOPIC-APPROVED", "RESUME_FINAL")].actual_verdict == "UNRESOLVED"
    _assert_deployment_question_rejected(
        tmp_path / "r3-hitl-graph-counterfactuals/traces/P18-HOLDOUT-03-BACKUP-ABROAD_t0_WAITING_FOR_HUMAN.json"
    )
    blocked = cf_outcomes[("P18-HOLDOUT-03-BACKUP-ABROAD", "RESUME_FINAL")]
    assert blocked.actual_verdict == "UNRESOLVED"
    assert blocked.persisted_state_snapshot["openHumanRequests"] == 0


def test_r3_04_todo_traceability_mutations_and_metric_separation(tmp_path: Path) -> None:
    def _mk_trace(
        todos,
        *,
        extra_rec=None,
        tool_calls=None,
        lifecycle="COMPLETE",
        run_state="SUCCEEDED",
        rule_defs=None,
        decisions=None,
    ):
        recs = {
            "ev-1": {"evidenceType": "REPOSITORY_SOURCE", "path": "src/config.py", "state": "ACCEPTED", "runId": "run-a", "caseId": "P18-DEV-01", "threadId": "th-a"},
            **(extra_rec or {}),
        }
        default_rules = [
            {
                "rule_id": "R-1",
                "criteria": [{"criterionId": "C-1"}, {"criterionId": "C-2"}],
                "applicability_conditions": ["cond0"],
            },
            {
                "rule_id": "R-2",
                "criteria": [{"criterionId": "C-2R"}],
                "applicability_conditions": ["cond_r2"],
            },
        ]
        default_decisions = [
            {
                "runId": "run-a",
                "decision": {
                    "assessmentRuleId": "R-1",
                    "criteria": [{"criterionId": "C-1", "references": [{"evidenceId": "ev-1"}]}],
                    "applicabilityBasis": [],
                },
            }
        ]
        return {
            "runId": "run-a",
            "caseId": "P18-DEV-01",
            "threadId": "th-a",
            "runResult": {"state": run_state},
            "toolCalls": tool_calls if tool_calls is not None else [
                {"tool": "read_file", "status": "OK", "args": {"file_path": "/src/config.py"}},
                {"tool": "cite_repository_source", "status": "OK", "args": {"path": "src/config.py"}},
            ],
            "observedOutput": {
                "targetRuleIds": ["R-1"],
                "ruleDefinitions": default_rules if rule_defs is None else rule_defs,
                "evidenceRecords": recs,
                "facts": [],
                "assessmentDecisions": default_decisions if decisions is None else decisions,
                "lifecycleState": lifecycle,
            },
            "todoSnapshots": [{"todos": todos}],
        }

    # 1. Positive control with genuine (R-1, C-1) <-> ev-1 structural binding
    ok, det_pos = verify_todo_traceability(_mk_trace([
        {"content": "[rule:R-1] [cond:C-1] [evidence:ev-1] | paths: src/config.py | summary_rationale: R-1 confirmed ENFORCE_CONSENT_CHECK in src/config.py", "status": "completed"}
    ]))
    assert ok is True
    assert det_pos["bindingStatus"] == "VERIFIED"

    # 2. CRITICAL R4-03 NEGATIVE CONTROL: valid R-1 rule with C-1 & C-2, ev-1 bound ONLY to C-1, todo claims [cond:C-2] [evidence:ev-1]!
    ok_wrong_cond, det_wrong_cond = verify_todo_traceability(_mk_trace([
        {"content": "[rule:R-1] [cond:C-2] [evidence:ev-1] | paths: src/config.py | summary_rationale: R-1 wrong criterion C-2 claim in src/config.py", "status": "completed"}
    ]))
    assert ok_wrong_cond is False
    assert det_wrong_cond["bindingStatus"] == "INVALID"
    assert det_wrong_cond["mismatchedConditionBindings"] >= 1

    # 3. Missing ruleDefinitions -> fail closed (zero permissive C-1 regex fallback!)
    ok_no_rules, det_no_rules = verify_todo_traceability(_mk_trace(
        [{"content": "[rule:R-1] [cond:C-1] [evidence:ev-1] | paths: src/config.py | summary_rationale: R-1 src/config.py verified", "status": "completed"}],
        rule_defs=[],
    ))
    assert ok_no_rules is False
    assert det_no_rules["missingRuleDefinitions"] >= 1

    # 4. Condition belonging ONLY to foreign rule R-2 claimed under R-1 -> fail closed!
    ok_r2_cond, det_r2_cond = verify_todo_traceability(_mk_trace(
        [{"content": "[rule:R-1] [cond:C-2R] [evidence:ev-1] | paths: src/config.py | summary_rationale: R-1 src/config.py verified", "status": "completed"}]
    ))
    assert ok_r2_cond is False
    assert det_r2_cond["invalidConditionBindings"] >= 1

    # 5. Pre-decision trace (valid ruleDefinitions + accepted ev-1, no decision criterion link yet) -> UNVERIFIED (not VERIFIED!)
    ok_pre_dec, det_pre_dec = verify_todo_traceability(_mk_trace(
        [{"content": "[rule:R-1] [cond:C-1] [evidence:ev-1] | paths: src/config.py | summary_rationale: R-1 awaiting human review in src/config.py", "status": "completed"}],
        decisions=[],
        lifecycle="WAITING_FOR_HUMAN",
    ))
    assert ok_pre_dec is False
    assert det_pre_dec["bindingStatus"] == "UNVERIFIED"
    assert det_pre_dec["completedTodosUnverified"] == 1

    # 6. Evidence binding belonging to a different runId decision MUST fail closed!
    ok_xrun_dec, _ = verify_todo_traceability(_mk_trace(
        [{"content": "[rule:R-1] [cond:C-1] [evidence:ev-1] | paths: src/config.py | summary_rationale: R-1 src/config.py check", "status": "completed"}],
        decisions=[{"runId": "OTHER-RUN", "decision": {"assessmentRuleId": "R-1", "criteria": [{"criterionId": "C-1", "references": [{"evidenceId": "ev-1"}]}]}}],
    ))
    assert ok_xrun_dec is False

    # Other structural mutations: missing rule, wrong rule, unknown condition, missing state, cross-run ID, wrong path, ungrounded rationale
    bad_cases = [
        ([{"content": "[cond:C-1] [evidence:ev-1] | paths: src/config.py | summary_rationale: R-1 src/config.py verified cleanly", "status": "completed"}], {}),
        ([{"content": "[rule:FOREIGN] [cond:C-1] [evidence:ev-1] | paths: src/config.py | summary_rationale: src/config.py checked", "status": "completed"}], {}),
        ([{"content": "[rule:R-1] [cond:C-999] [evidence:ev-1] | paths: src/config.py | summary_rationale: R-1 src/config.py verified", "status": "completed"}], {}),
        ([{"content": "[rule:R-1] [cond:C-1] [evidence:ev-nostatus] | summary_rationale: R-1 src/config.py verified", "status": "completed"}], {"extra_rec": {"ev-nostatus": {"evidenceType": "REPOSITORY_SOURCE", "path": "src/config.py"}}}),
        ([{"content": "[rule:R-1] [cond:C-1] [evidence:ev-xrun] | summary_rationale: R-1 src/config.py verified", "status": "completed"}], {"extra_rec": {"ev-xrun": {"evidenceType": "REPOSITORY_SOURCE", "path": "src/config.py", "state": "ACCEPTED", "runId": "OTHER-RUN"}}}),
        ([{"content": "[rule:R-1] [cond:C-1] [evidence:ev-1] | paths: src/unobserved.py | summary_rationale: R-1 src/config.py checked", "status": "completed"}], {}),
        ([{"content": "[rule:R-1] [cond:C-1] [evidence:ev-1] | summary_rationale: unrelated fruit recipe", "status": "completed"}], {}),
    ]
    for todos, kw in bad_cases:
        ok_bad, _ = verify_todo_traceability(_mk_trace(todos, **kw))
        assert ok_bad is False

    # 7. 1 wrong-criterion todo alongside 2 valid todos MUST NOT mask failure!
    ok_mix, det_mix = verify_todo_traceability(_mk_trace([
        {"content": "[rule:R-1] [cond:C-1] [evidence:ev-1] | summary_rationale: R-1 config.py check 1", "status": "completed"},
        {"content": "[rule:R-1] [cond:C-1] [evidence:ev-1] | summary_rationale: R-1 config.py check 2", "status": "completed"},
        {"content": "[rule:R-1] [cond:C-2] [evidence:ev-1] | summary_rationale: R-1 config.py wrong cond", "status": "completed"},
    ]))
    assert ok_mix is False
    assert det_mix["completedTodosStructurallyTraceable"] == 2
    assert det_mix["completedTodosTotal"] == 3
    assert det_mix["completedTodosInvalid"] == 1
    assert det_mix["mismatchedConditionBindings"] == 1

    # 8. Fake [blocked] without observed error/halt MUST fail; [blocked] WITH real error + rule succeeds!
    ok_fake_blk, det_fake_blk = verify_todo_traceability(_mk_trace(
        [{"content": "[rule:R-1] [cond:C-1] [blocked] Pretend failure", "status": "pending"}],
        tool_calls=[{"tool": "grep", "status": "OK"}],
        lifecycle="COMPLETE",
        run_state="SUCCEEDED",
    ))
    assert ok_fake_blk is False
    assert det_fake_blk["unsupportedBlockedTodos"] == 1

    ok_real_blk, det_real_blk = verify_todo_traceability(_mk_trace(
        [{"content": "[rule:R-1] [cond:C-1] [blocked] [error:SOURCE_PATH_OUTSIDE_SCOPE] Denied", "status": "pending"}],
        tool_calls=[{"tool": "grep", "status": "ERROR"}],
        lifecycle="ACTIVE",
        run_state="FAILED",
    ))
    assert ok_real_blk is True
    assert det_real_blk["legitimateBlockedTodos"] == 1

    # Strict metric separation: toggling searchHintLeak must leave falseComplianceRate & falseViolationRate invariant!
    case = load_benchmark_cases(P18_DEFAULT_CASES_PATH, case_ids=["P18-HOLDOUT-02"], include_fault_injection=False, require_official_vn=True)[0]
    arm_dir = tmp_path / "metric-sep"
    (arm_dir / "traces").mkdir(parents=True)
    trace_rel = "traces/t0.json"
    base_doc = {
        "runId": "r-ms",
        "caseId": case.case_id,
        "threadId": "th-1",
        "toolCalls": [],
        "todoSnapshots": [],
        "observedOutput": {
            "evidenceReferences": [],
            "evidenceRecords": {},
            "facts": [],
            "assessmentDecisions": [
                {"decision": {"assessmentRuleId": case.rule_set_pin.rule_ids[0], "rationale": "Checked src/portal.py.", "references": [], "criteria": []}}
            ],
        },
    }
    outcome_ok = TrialOutcome(
        run_id="r-ms", case_id=case.case_id, trial_index=0, thread_id="th-1", mode="SCRIPTED",
        split="HOLDOUT", evaluation_cohort="LEGAL_SEMANTIC", stage="INITIAL", passed=True,
        verdict_match=True, evidence_match=True, hitl_match=True, persisted_state_match=True,
        lifecycle_state="COMPLETE", actual_verdict="APPLICABLE_COMPLIANT", latency_ms=5.0,
        trace_path=trace_rel, trace_sha256="a" * 64,
    )
    (arm_dir / trace_rel).write_text(json.dumps(base_doc), encoding="utf-8")
    clean_sum = _summarize_trial_subset(sub_outcomes=[outcome_ok], case_by_id={case.case_id: case}, arm_dir=arm_dir)

    leaky_doc = {
        **base_doc,
        "observedOutput": {
            **base_doc["observedOutput"],
            "assessmentDecisions": [
                {"decision": {"assessmentRuleId": case.rule_set_pin.rule_ids[0], "rationale": "Verified via searchHints heuristic_only check.", "references": [], "criteria": []}}
            ],
        },
    }
    (arm_dir / trace_rel).write_text(json.dumps(leaky_doc), encoding="utf-8")
    leaky_sum = _summarize_trial_subset(sub_outcomes=[outcome_ok], case_by_id={case.case_id: case}, arm_dir=arm_dir)

    assert "falsePositiveRate" not in clean_sum and "falsePositiveRate" not in leaky_sum
    assert clean_sum["scriptedOutcomeMetrics"]["falseComplianceRate"] is None  # denom 0 -> None
    assert leaky_sum["scriptedOutcomeMetrics"]["falseComplianceRate"] is None
    assert clean_sum["scriptedOutcomeMetrics"]["falseViolationRate"] == 0.0
    assert leaky_sum["scriptedOutcomeMetrics"]["falseViolationRate"] == 0.0
    assert clean_sum["heuristicDiagnostics"]["searchHintLeakageCount"] == 0
    assert leaky_sum["heuristicDiagnostics"]["searchHintLeakageCount"] == 1


def test_r3_05_native_graph_adaptive_and_fail_closed_execution(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from deepagents.backends.filesystem import FilesystemBackend
    from deepagents.backends.protocol import GlobResult, GrepResult
    from langchain_core.language_models.chat_models import BaseChatModel
    from langchain_core.outputs import ChatGeneration, ChatResult

    hold02, hold03 = load_benchmark_cases(
        P18_DEFAULT_CASES_PATH, case_ids=["P18-HOLDOUT-02", "P18-HOLDOUT-03"], include_fault_injection=False, require_official_vn=True
    )

    # 1. Persistent unresolvable errors across real FilesystemBackend grep + glob MUST terminate cleanly
    # inside real native graph using UNWRAPPED ADAPTIVE_REACT without loops!
    with monkeypatch.context() as mp:
        mp.setattr(
            FilesystemBackend,
            "grep",
            lambda self, pattern, path=None, glob=None, *, max_count=None, context_lines=0: GrepResult(
                error="ConnectionError: persistent search outage", matches=[]
            ),
        )
        mp.setattr(
            FilesystemBackend,
            "glob",
            lambda self, pattern, path="/": GlobResult(
                error="ConnectionError: persistent glob outage", matches=[]
            ),
        )
        run_benchmark(
            cases=[hold02],
            config=RunConfig(mode="SCRIPTED", trials_per_case=1, k_values=(1,)),
            output_dir=tmp_path,
            run_id="r3-persist-err-graph",
            scripted_model_factory=lambda c, ff, res, fids: build_p18_arm_scripted_model(
                "ADAPTIVE_REACT", c, ff, is_resume=res, confirmed_fact_ids=fids
            ),
            require_official_vn=True,
        )
    err_trace = json.loads((tmp_path / "r3-persist-err-graph/traces/P18-HOLDOUT-02_t0_INITIAL.json").read_text(encoding="utf-8"))
    assert err_trace["runResult"]["state"] == "FAILED"
    assert len(err_trace["observedOutput"]["assessmentDecisions"]) == 0
    assert any(t.get("tool") == "grep" and t.get("status") == "ERROR" for t in err_trace["toolCalls"])
    assert any(t.get("tool") == "glob" and t.get("status") == "ERROR" for t in err_trace["toolCalls"])
    assert len(err_trace["toolCalls"]) < 15
    ok_blk, det_blk = verify_todo_traceability(err_trace)
    assert ok_blk is True and det_blk["legitimateBlockedTodos"] >= 1

    # 2. Native FilesystemPermission denial on /src halts IMMEDIATELY (never calls glob!) and records real ERROR telemetry!
    from deepagents.middleware.filesystem import FilesystemPermission

    with monkeypatch.context() as mp:
        mp.setattr(
            "assessment_root.agent.root_permissions",
            lambda: [
                FilesystemPermission(["write"], ["/.lcsp/agent/**"], mode="allow"),
                FilesystemPermission(["read"], ["/src", "/src/**"], mode="deny"),
                FilesystemPermission(["read"], ["/**"], mode="allow"),
                FilesystemPermission(["write"], ["/.lcsp/**", "/**"], mode="deny"),
            ],
        )
        run_benchmark(
            cases=[hold02],
            config=RunConfig(mode="SCRIPTED", trials_per_case=1, k_values=(1,)),
            output_dir=tmp_path,
            run_id="r3-perm-denial-graph",
            scripted_model_factory=lambda c, ff, res, fids: build_p18_arm_scripted_model(
                "ADAPTIVE_REACT", c, ff, is_resume=res, confirmed_fact_ids=fids
            ),
            require_official_vn=True,
        )
    perm_trace = json.loads((tmp_path / "r3-perm-denial-graph/traces/P18-HOLDOUT-02_t0_INITIAL.json").read_text(encoding="utf-8"))
    perm_tools = [t["tool"] for t in perm_trace["toolCalls"]]
    assert any(t.get("tool") == "grep" and t.get("status") == "ERROR" for t in perm_trace["toolCalls"])
    assert "glob" not in perm_tools
    assert perm_trace["runResult"]["state"] == "FAILED"
    assert len(perm_trace["observedOutput"]["assessmentDecisions"]) == 0
    assert len(perm_tools) < 12

    # 3. Truncated grep output inside real native graph forces glob -> read_file -> record_search_coverage -> COMPLETE!
    with monkeypatch.context() as mp:
        mp.setattr(
            FilesystemBackend,
            "grep",
            lambda self, pattern, path=None, glob=None, *, max_count=None, context_lines=0: GrepResult(
                matches=[{"path": "/src/portal.py", "line": 5, "text": "def record_informed_consent"}],
                truncated=True,
            ),
        )
        trunc_rep = run_benchmark(
            cases=[hold02],
            config=RunConfig(mode="SCRIPTED", trials_per_case=1, k_values=(1,)),
            output_dir=tmp_path,
            run_id="r3-truncated-grep-graph",
            scripted_model_factory=lambda c, ff, res, fids: build_p18_arm_scripted_model(
                "ADAPTIVE_REACT", c, ff, is_resume=res, confirmed_fact_ids=fids
            ),
            require_official_vn=True,
        )
    trunc_trace = json.loads((tmp_path / "r3-truncated-grep-graph/traces/P18-HOLDOUT-02_t0_INITIAL.json").read_text(encoding="utf-8"))
    trunc_tools = [t["tool"] for t in trunc_trace["toolCalls"]]
    assert "glob" in trunc_tools and "record_search_coverage" in trunc_tools
    trunc_beh = compute_arm_behavioral_metrics(arm="ADAPTIVE_REACT", cases=[hold02], arm_dir=tmp_path / "r3-truncated-grep-graph", report=trunc_rep)
    assert trunc_beh["holdout"]["faultRecoveryMetrics"]["truncatedFollowUpCount"] >= 1
    assert trunc_beh["holdout"]["passRate"] == 1.0

    # 4. A zero-result search cannot authorize asking about actual deployment.
    with monkeypatch.context() as mp:
        mp.setattr(
            FilesystemBackend,
            "grep",
            lambda self, pattern, path=None, glob=None, *, max_count=None, context_lines=0: GrepResult(matches=[]),
        )
        mp.setattr(
            FilesystemBackend,
            "glob",
            lambda self, pattern, path="/": GlobResult(matches=[]),
        )
        run_benchmark(
            cases=[hold03.model_copy(update={"gold_rubric": hold03.gold_rubric.model_copy(update={"stages": (hold03.gold_rubric.stages[0],)})})],
            config=RunConfig(mode="SCRIPTED", trials_per_case=1, k_values=(1,)),
            output_dir=tmp_path,
            run_id="r3-empty-search-hitl",
            scripted_model_factory=lambda c, ff, res, fids: build_p18_arm_scripted_model(
                "ADAPTIVE_REACT", c, ff, is_resume=res, confirmed_fact_ids=fids
            ),
            require_official_vn=True,
        )
    _assert_deployment_question_rejected(tmp_path / "r3-empty-search-hitl/traces/P18-HOLDOUT-03_t0_WAITING_FOR_HUMAN.json")

    # 5. Native run_assessment_root execution proves real wired RootRuntimeControl triggers non-empty
    # NO_PROGRESS_DIAGNOSTIC (blocking=False) once stall threshold is crossed AND still finishes COMPLETE!
    from assessment_root.runner import run_assessment_root
    from deepagents.backends.filesystem import FilesystemBackend as NativeBackend
    from evals.benchmark_runner import _BenchmarkRuntimeClient
    from langgraph.checkpoint.memory import InMemorySaver

    # 5a. Persistent backend error via FilesystemBackend inside run_assessment_root fails safely cleanly.
    fail_client = _BenchmarkRuntimeClient(hold02, "th-ctrl-fail", "aid-ctrl-fail", locale="en")
    repo_root = (DEEPAGENTS_ROOT / hold02.repo_pin.portable_fixture_dir).resolve()
    with monkeypatch.context() as mp:
        mp.setattr(
            FilesystemBackend,
            "grep",
            lambda self, pattern, path=None, glob=None, *, max_count=None, context_lines=0: GrepResult(
                error="ConnectionError: persistent search outage", matches=[]
            ),
        )
        mp.setattr(
            FilesystemBackend,
            "glob",
            lambda self, pattern, path="/": GlobResult(
                error="ConnectionError: persistent glob outage", matches=[]
            ),
        )
        fail_res = run_assessment_root(
            fail_client,  # type: ignore[arg-type]
            "aid-ctrl-fail",
            backend_factory=lambda _c, _ctx: (NativeBackend(root_dir=repo_root, virtual_mode=True), None),
            model=build_p18_arm_scripted_model("ADAPTIVE_REACT", hold02, "README.md", is_resume=False, confirmed_fact_ids=()),
            checkpointer=InMemorySaver(),
            governance=(),
        )
    assert fail_res["state"] == "FAILED"
    assert fail_res.get("errorType") == "RuntimeError"
    assert fail_client.decisions == []

    # 5b. Threshold-reaching repeating-loop model triggers genuine non-blocking NO_PROGRESS_DIAGNOSTIC (len >= 1)
    # and proceeds unblocked to SUCCEEDED / COMPLETE.
    inner_complete = build_p18_arm_scripted_model("ADAPTIVE_REACT", hold02, "README.md", is_resume=False, confirmed_fact_ids=())

    class _LoopThenCompleteModel(BaseChatModel):
        delegate: object = inner_complete
        loop_count: int = 0

        @property
        def _llm_type(self) -> str:
            return "r4-loop-then-complete"

        def bind_tools(self, tools, **kwargs):  # noqa: ARG002
            return self

        def _generate(self, messages, stop=None, run_manager=None, **kwargs):
            if self.loop_count < 5:
                idx = self.loop_count
                self.loop_count += 1
                return ChatResult(
                    generations=[
                        ChatGeneration(
                            message=AIMessage(
                                content="",
                                tool_calls=[
                                    {
                                        "name": "read_file",
                                        "args": {"file_path": "/src/portal.py", "offset": 0, "limit": 20},
                                        "id": f"r4-loop-{idx}",
                                    }
                                ],
                            )
                        )
                    ]
                )
            return self.delegate._generate(messages, stop=stop, run_manager=run_manager, **kwargs)

    ctrl_client = _BenchmarkRuntimeClient(hold02, "th-ctrl-check", "aid-ctrl-check", locale="en")
    diag_events: list[dict[str, object]] = []
    stream_events: list[dict[str, object]] = []
    orig_eval_progress = RootRuntimeControl._evaluate_intra_execution_progress

    def _spy_eval_progress(self_ctrl, state):
        res = orig_eval_progress(self_ctrl, state)
        if res is not None:
            diag_events.append(res)
        return res

    import assessment_root.runtime_control as _rc_mod
    orig_publish = _rc_mod.publish_agent_stream_event

    def _spy_publish(kind, *, status=None, data=None, **kw):
        if isinstance(data, dict) and data.get("activity_kind") == "NO_PROGRESS_DIAGNOSTIC":
            stream_events.append({"kind": kind, "status": status, "data": data})
        return orig_publish(kind, status=status, data=data, **kw)

    with monkeypatch.context() as mp:
        mp.setattr(RootRuntimeControl, "_evaluate_intra_execution_progress", _spy_eval_progress)
        mp.setattr(_rc_mod, "publish_agent_stream_event", _spy_publish)
        ctrl_res = run_assessment_root(
            ctrl_client,  # type: ignore[arg-type]
            "aid-ctrl-check",
            backend_factory=lambda _c, _ctx: (NativeBackend(root_dir=repo_root, virtual_mode=True), None),
            model=_LoopThenCompleteModel(),
            checkpointer=InMemorySaver(),
            governance=(),
        )
    assert ctrl_res["state"] == "SUCCEEDED"
    assert ctrl_client.lifecycle_state == "COMPLETE"
    assert len(diag_events) >= 1
    assert any(d.get("code") == "NO_PROGRESS_DIAGNOSTIC" and d.get("blocking") is False for d in diag_events)
    assert len(stream_events) >= 1
    assert stream_events[0]["status"] == "RUNNING"
