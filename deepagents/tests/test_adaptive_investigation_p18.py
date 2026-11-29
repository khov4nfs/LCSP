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
    P18_DEFAULT_CASES_PATH,
    P18_LIVE_EXECUTION_ENABLED,
    _inspect_trace_behavior,
    build_distinct_arm_instruction_bundles,
    build_p18_arm_provenance,
    build_p18_arm_scripted_model,
    classify_hitl_resolution,
    compute_arm_behavioral_metrics,
    count_authenticated_reviewed_gold,
    evaluate_holdout_promotion_gate,
    inspect_search_hint_diagnostics,
    run_p18_adaptive_ablation,
    verify_todo_traceability,
)
from evals.benchmark_runner import (
    audit_serialized_trace_artifact,
    load_benchmark_cases,
    run_benchmark,
    sanitize_summary_rationale_text,
)
from evals.benchmark_schema import HitlFixtureAnswer, ManualReviewRecord, RunConfig, StageExpectation, TrialOutcome
from evals.cli import main as cli_main
from evals.scorer import verify_evidence_integrity
from evals.source_admission import validate_benchmark_case_admission
from runtime_instruction_bundle import clear_runtime_bundle_cache, production_runtime_bundle

DEEPAGENTS_ROOT = Path(__file__).resolve().parents[1]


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
        "dev": {"trialsTotal": 3, "passRate": 0.33, "evidenceRecall": 0.33, "falsePositiveRate": 0.67, "redundantToolCalls": 3},
        "holdout": {"trialsTotal": 3, "passRate": 0.33, "evidenceRecall": 0.33, "falsePositiveRate": 0.67, "todoTraceabilityRate": 0.0, "redundantToolCalls": 3},
    }
    adap_improved = {
        "usage": strong_usage_real,
        "overall": {"privateCotPresent": False},
        "dev": {"trialsTotal": 3, "passRate": 1.0, "evidenceRecall": 1.0, "falsePositiveRate": 0.0, "redundantToolCalls": 0},
        "holdout": {"trialsTotal": 3, "passRate": 1.0, "evidenceRecall": 1.0, "falsePositiveRate": 0.0, "todoTraceabilityRate": 1.0, "redundantToolCalls": 0},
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
            "holdout": {"trialsTotal": 3, "passRate": 0.0, "evidenceRecall": 0.0, "falsePositiveRate": 1.0, "todoTraceabilityRate": 1.0, "redundantToolCalls": 0},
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

    # 2. Full end-to-end graph execution for affirmative (DEV-03), refuting NOT_APPLICABLE (HOLDOUT-03),
    # contradictory NON_COMPLIANT, and RESOLVED_NO_FACT (must not force COMPLIANT).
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
    assert outcomes[("P18-HOLDOUT-03", "RESUME_FINAL")].actual_verdict == "NOT_APPLICABLE"
    assert outcomes[("P18-HOLDOUT-03", "RESUME_FINAL")].passed is True
    assert outcomes[("P18-DEV-03-CONTRADICTORY", "RESUME_FINAL")].actual_verdict == "APPLICABLE_NON_COMPLIANT"
    assert outcomes[("P18-DEV-03-CONTRADICTORY", "RESUME_FINAL")].passed is True
    assert outcomes[("P18-DEV-03-UNKNOWN", "RESUME_FINAL")].actual_verdict == "WAITING_FOR_HUMAN"
    assert outcomes[("P18-DEV-03-UNKNOWN", "RESUME_FINAL")].lifecycle_state == "WAITING_FOR_HUMAN"
    assert outcomes[("P18-DEV-03-UNKNOWN", "RESUME_FINAL")].verdict_match is True
    assert outcomes[("P18-DEV-03-UNKNOWN", "RESUME_FINAL")].hitl_match is True
    assert outcomes[("P18-DEV-03-UNKNOWN", "RESUME_FINAL")].persisted_state_snapshot["openHumanRequests"] >= 1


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
        "observedOutput": {
            "targetRuleIds": ["VN-PDPL-91-ART11-CL1"],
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
                        "criteria": [],
                    }
                }
            ],
        },
        "todoSnapshots": [
            {
                "todos": [
                    {
                        "content": "[cond] Verified config bypass [evidence:ev-fake-999] | summary_rationale: inspected src/config.py",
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
                        "content": "[cond] Verified config [evidence:ev-rejected-2] | summary_rationale: inspected src/config.py",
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
                        "content": "[cond] Verified item [evidence:ev-valid-1] | summary_rationale: Banana smoothie ingredients",
                        "status": "completed",
                    }
                ]
            }
        ],
    }
    ok_ungr, details_ungr = verify_todo_traceability(ungrounded_trace)
    assert ok_ungr is False
    assert details_ungr["ungroundedRationalesCount"] == 1

    # Valid ID + grounded rationale succeeds!
    good_trace = {
        **base_trace,
        "todoSnapshots": [
            {
                "todos": [
                    {
                        "content": "[cond] Verified bypass [evidence:ev-valid-1] | summary_rationale: verified ENFORCE_CONSENT_CHECK in src/config.py",
                        "status": "completed",
                    }
                ]
            }
        ],
    }
    ok_good, _ = verify_todo_traceability(good_trace)
    assert ok_good is True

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
    assert hint_diag["heuristicDiagnostic"] is True

    # False-violation detection when expected COMPLIANT is flagged NON_COMPLIANT
    beh_fv = _inspect_trace_behavior(good_trace, outcome=dummy_outcome, expected_verdict="APPLICABLE_COMPLIANT")
    assert beh_fv["falseViolation"] is True
    assert beh_fv["falseCompliance"] is False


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
    assert report["provenance"]["armBundlesDistinct"] is True
    assert "LIVE_ABLATION_NOT_RUN" in report["promotionGate"]["blockingReasons"]
    assert "GENUINE_EXPERT_REVIEWED_GOLD_REQUIRED" in report["promotionGate"]["blockingReasons"]

    for split_key in ("dev", "holdout", "overall"):
        assert adap[split_key]["passRate"] == 1.0
        assert adap[split_key]["evidenceRecall"] == 1.0
        assert adap[split_key]["falsePositiveRate"] == 0.0
        assert adap[split_key]["redundantToolCalls"] == 0
        assert adap[split_key]["searchHintLeakageCount"] == 0
        assert adap[split_key]["todoTraceabilityRate"] == 1.0
        assert adap[split_key]["privateCotPresent"] is False

        assert adap[split_key]["passRate"] > base[split_key]["passRate"]
        assert base[split_key]["falsePositiveRate"] > adap[split_key]["falsePositiveRate"]
        assert base[split_key]["redundantToolCalls"] > adap[split_key]["redundantToolCalls"]
        assert base[split_key]["searchHintLeakageCount"] > 0
        assert base[split_key]["todoTraceabilityRate"] == 0.0

    # Fault-injection recovery is reported cleanly in its dedicated cohort with zero redundant calls!
    assert adap["faultInjectionRecovery"]["trialsTotal"] == 1
    assert adap["faultInjectionRecovery"]["passRate"] == 1.0
    assert adap["faultInjectionRecovery"]["redundantToolCalls"] == 0
    assert adap["faultInjectionRecovery"]["justifiedRetryCalls"] >= 1
    assert adap["faultInjectionRecovery"]["decisionMetrics"]["falseComplianceRate"] is None  # empty denominator -> None

    assert adap["dev"]["errorPivotRate"] == 1.0 and base["dev"]["errorPivotRate"] == 0.0
    assert adap["holdout"]["errorPivotRate"] == 1.0 and base["holdout"]["errorPivotRate"] == 0.0
    assert (out_dir / "ablation_report.md").is_file()
