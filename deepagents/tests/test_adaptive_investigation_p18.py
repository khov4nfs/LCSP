"""Regression tests for LCSP-403 (P18) Adaptive ReAct Investigation & Counter-Evidence."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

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
    build_p18_arm_scripted_model,
    evaluate_holdout_promotion_gate,
    run_p18_adaptive_ablation,
)
from evals.benchmark_runner import (
    load_benchmark_cases,
    run_benchmark,
    sanitize_summary_rationale_text,
)
from evals.benchmark_schema import RunConfig
from evals.cli import main as cli_main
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

    assert "counter-evidence" in injected_policy["todo_system"].lower()
    assert "never private chain-of-thought" in injected_policy["todo_system"].lower()
    assert "non-production/test-only" in injected_policy["tool.write_todos"].lower()

    vi_guidance = (DEEPAGENTS_ROOT / "instructions/vi/framework-guidance.md").read_text(encoding="utf-8")
    assert "counter-evidence" in vi_guidance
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


def test_p18_cases_official_vn_source_admission_and_unreviewed_provenance() -> None:
    cases = load_benchmark_cases(P18_DEFAULT_CASES_PATH, include_fault_injection=False, require_official_vn=True)
    assert len(cases) == 6
    assert sum(1 for c in cases if c.split == "DEV") == 3
    assert sum(1 for c in cases if c.split == "HOLDOUT") == 3
    for case in cases:
        assert case.reviewer == "UNREVIEWED_SEEDED_FIXTURE"
        assert case.reviewed_at == "UNREVIEWED"
        assert validate_benchmark_case_admission(case, require_official_vn=True) == []


def test_p18_trace_capture_extracts_todo_and_summary_rationale_without_private_cot(tmp_path: Path) -> None:
    cleaned, had_cot = sanitize_summary_rationale_text(
        "<thinking>hidden scratch thoughts</thinking> Verified config bypass in src/config.py."
    )
    assert had_cot is True
    assert "hidden scratch" not in cleaned
    assert "Verified config bypass in src/config.py." == cleaned

    cases = load_benchmark_cases(
        P18_DEFAULT_CASES_PATH,
        case_ids=["P18-DEV-01", "P18-DEV-03"],
        include_fault_injection=False,
        require_official_vn=True,
    )
    config = RunConfig(mode="SCRIPTED", trials_per_case=1, k_values=(1,))
    run_benchmark(
        cases=cases,
        config=config,
        output_dir=tmp_path,
        run_id="trace-check",
        scripted_model_factory=lambda c, ff, res, fids: build_p18_arm_scripted_model(
            "ADAPTIVE_REACT", c, ff, is_resume=res, confirmed_fact_ids=fids
        ),
        require_official_vn=True,
    )

    trace_files = sorted((tmp_path / "trace-check" / "traces").glob("*.json"))
    assert len(trace_files) == 3  # DEV-01 (INITIAL) + DEV-03 (WAITING_FOR_HUMAN + RESUME_FINAL)
    for tf in trace_files:
        doc = json.loads(tf.read_text(encoding="utf-8"))
        assert doc["privateCotPresent"] is False
        assert doc["todoSnapshots"], f"Missing todoSnapshots in {tf.name}"
        assert doc["summaryRationales"], f"Missing summaryRationales in {tf.name}"
        raw_lower = json.dumps(
            {"todoSnapshots": doc["todoSnapshots"], "summaryRationales": doc["summaryRationales"]},
            ensure_ascii=False,
        ).lower()
        assert "<thinking>" not in raw_lower and "reasoning_content" not in raw_lower


def test_p18_nonblocking_runtime_control_preserved() -> None:
    from types import SimpleNamespace
    from langchain_core.messages import AIMessage

    ctrl = RootRuntimeControl(client=SimpleNamespace(), execution_id="exec-p18-check")
    ctrl._pause_if_requested = lambda: None  # type: ignore[method-assign]
    msg = AIMessage(content="", tool_calls=[{"name": "grep", "args": {"pattern": "foo", "path": "/src"}, "id": "c1"}])
    stall = None
    for _ in range(5):
        stall = ctrl._evaluate_intra_execution_progress({"messages": [msg]})
    assert stall is not None
    assert stall["code"] == "NO_PROGRESS_DIAGNOSTIC"
    assert stall["blocking"] is False
    # Ensures non-blocking diagnostic telemetry lets execution proceed cleanly.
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
    assert "LIVE_ABLATION_NOT_RUN" in report["promotionGate"]["blockingReasons"]
    assert "GENUINE_EXPERT_REVIEWED_GOLD_REQUIRED" in report["promotionGate"]["blockingReasons"]

    for split_key in ("dev", "holdout", "overall"):
        assert adap[split_key]["passRate"] == 1.0
        assert adap[split_key]["evidenceRecall"] == 1.0
        assert adap[split_key]["falsePositiveRate"] == 0.0
        assert adap[split_key]["redundantToolCalls"] == 0
        assert adap[split_key]["searchHintLeakageCount"] == 0
        assert adap[split_key]["todoTraceabilityRate"] > 0.0
        assert adap[split_key]["privateCotPresent"] is False

        assert adap[split_key]["passRate"] > base[split_key]["passRate"]
        assert base[split_key]["falsePositiveRate"] > adap[split_key]["falsePositiveRate"]
        assert base[split_key]["redundantToolCalls"] > adap[split_key]["redundantToolCalls"]
        assert base[split_key]["searchHintLeakageCount"] > 0
        assert base[split_key]["todoTraceabilityRate"] == 0.0

    assert adap["dev"]["errorPivotRate"] == 1.0 and base["dev"]["errorPivotRate"] == 0.0
    assert adap["holdout"]["errorPivotRate"] == 1.0 and base["holdout"]["errorPivotRate"] == 0.0
    assert (out_dir / "ablation_report.md").is_file()


def test_p18_live_preflight_fail_closed_and_holdout_regression_blocks_promotion(tmp_path: Path) -> None:
    cases = load_benchmark_cases(
        P18_DEFAULT_CASES_PATH,
        case_ids=["P18-DEV-01", "P18-HOLDOUT-01"],
        include_fault_injection=False,
        require_official_vn=True,
    )
    unauthorized_live = RunConfig(mode="LIVE", allow_live=False, model_route="openai:gpt-4.1-mini", trials_per_case=1, k_values=(1,))
    with pytest.raises(PermissionError, match="LIVE"):
        run_p18_adaptive_ablation(cases=cases, config=unauthorized_live, output_dir=tmp_path / "blocked-live")

    # Even with LIVE mode and expert-reviewed gold, a holdout regression MUST block promotion.
    synthetic_baseline = {
        "overall": {"privateCotPresent": False},
        "dev": {"trialsTotal": 3, "passRate": 0.33, "evidenceRecall": 0.33, "falsePositiveRate": 0.67, "redundantToolCalls": 3},
        "holdout": {"trialsTotal": 3, "passRate": 1.0, "evidenceRecall": 1.0, "falsePositiveRate": 0.0, "todoTraceabilityRate": 0.5, "redundantToolCalls": 0},
    }
    synthetic_adaptive_regressed = {
        "overall": {"privateCotPresent": False},
        "dev": {"trialsTotal": 3, "passRate": 1.0, "evidenceRecall": 1.0, "falsePositiveRate": 0.0, "redundantToolCalls": 0},
        "holdout": {"trialsTotal": 3, "passRate": 0.67, "evidenceRecall": 0.67, "falsePositiveRate": 0.33, "todoTraceabilityRate": 1.0, "redundantToolCalls": 0},
    }
    gate = evaluate_holdout_promotion_gate(
        synthetic_baseline,
        synthetic_adaptive_regressed,
        mode="LIVE",
        genuine_reviewed_gold_count=6,
    )
    assert gate["holdoutSupportsImprovement"] is False
    assert gate["promotionAllowed"] is False
    assert "HOLDOUT_REGRESSION_OR_NO_IMPROVEMENT" in gate["blockingReasons"]
