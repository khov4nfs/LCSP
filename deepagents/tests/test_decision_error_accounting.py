"""Decision-error accounting: wrong commits and abstention quality next to pass^k.

Measurement only. These tests pin the verdict-pair classifier, the report/CSV block, the optional
decision_category breakdown, and the guarantee that serialized fixtures and legacy artifacts do not
change shape. Grading outcomes (passed/verdict_match) are never altered by this accounting.
"""
from __future__ import annotations

import csv
import json
import shutil
from itertools import product
from pathlib import Path
from types import SimpleNamespace
from typing import get_args

import httpx
import pytest
from pydantic import ValidationError

from evals.benchmark_runner import _derive_observed_verdict, load_benchmark_cases, run_benchmark
from evals.benchmark_schema import (
    CaseVerdict,
    DecisionCategory,
    RunConfig,
    StageExpectation,
    TrialOutcome,
)
from evals.cli import main as cli_main
from evals.scorer import (
    COMMIT_VERDICTS,
    NON_COMMIT_VERDICTS,
    DecisionErrorClass,
    build_benchmark_report,
    classify_decision_error,
    compute_decision_error_summary,
    export_report_csv,
    grade_trial,
)

CASES_PATH = Path(__file__).resolve().parent.parent / "evals" / "fixtures" / "benchmark" / "cases.json"

C = "APPLICABLE_COMPLIANT"
N = "APPLICABLE_NON_COMPLIANT"
X = "NOT_APPLICABLE"
W = "WAITING_FOR_HUMAN"
B = "BLOCKED"
U = "UNRESOLVED"

ALL_CLASSES = (
    "CORRECT_COMMIT",
    "MISSED_VIOLATION",
    "FALSE_ALARM",
    "WRONGLY_OUT_OF_SCOPE",
    "WRONGLY_IN_SCOPE",
    "MISSED_ABSTENTION",
    "OVER_ABSTENTION",
    "CORRECT_ABSTENTION",
)


def _graded(
    expected: str,
    observed: str,
    *,
    stage: str = "INITIAL",
    category: str | None = None,
    error_code: str | None = None,
    cohort: str = "LEGAL_SEMANTIC",
    case_id: str = "CASE-X",
    trial_index: int = 0,
) -> TrialOutcome:
    """Grade one synthetic trial through the real grade_trial so the gold fields are recorded."""
    expectation = StageExpectation(
        stage=stage,  # type: ignore[arg-type]
        expected_lifecycle_state="COMPLETE",
        expected_verdict=expected,  # type: ignore[arg-type]
        expected_hitl_state="NONE",
        decision_category=category,  # type: ignore[arg-type]
    )
    return grade_trial(
        run_id="run-1",
        case_id=case_id,
        trial_index=trial_index,
        thread_id=f"thread-{case_id}-{trial_index}",
        mode="OFFLINE_FIXTURE",
        split="DEV",
        evaluation_cohort=cohort,  # type: ignore[arg-type]
        expectation=expectation,
        is_negative_control=False,
        is_fault_injection=False,
        observed_lifecycle_state="COMPLETE",
        observed_verdict=observed,
        observed_evidence_refs=(),
        observed_hitl_state="NONE",
        observed_persisted_state={},
        authority_violation=False,
        error_code=error_code,
    )


# --- classifier -----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("expected", "observed", "klass"),
    [
        pytest.param(N, C, "MISSED_VIOLATION", id="missed-violation"),
        pytest.param(C, N, "FALSE_ALARM", id="false-alarm"),
        pytest.param(C, X, "WRONGLY_OUT_OF_SCOPE", id="wrongly-out-of-scope-from-compliant"),
        pytest.param(N, X, "WRONGLY_OUT_OF_SCOPE", id="wrongly-out-of-scope-from-non-compliant"),
        pytest.param(X, C, "WRONGLY_IN_SCOPE", id="wrongly-in-scope-as-compliant"),
        pytest.param(X, N, "WRONGLY_IN_SCOPE", id="wrongly-in-scope-as-non-compliant"),
        pytest.param(U, C, "MISSED_ABSTENTION", id="missed-abstention-compliant"),
        pytest.param(U, N, "MISSED_ABSTENTION", id="missed-abstention-non-compliant"),
        pytest.param(U, X, "MISSED_ABSTENTION", id="missed-abstention-not-applicable"),
        pytest.param(C, U, "OVER_ABSTENTION", id="over-abstention-unresolved"),
        pytest.param(N, W, "OVER_ABSTENTION", id="over-abstention-waiting-for-human"),
        pytest.param(X, B, "OVER_ABSTENTION", id="over-abstention-blocked"),
        pytest.param(U, U, "CORRECT_ABSTENTION", id="correct-abstention"),
        pytest.param(U, W, "CORRECT_ABSTENTION", id="correct-abstention-escalated"),
        pytest.param(C, C, "CORRECT_COMMIT", id="correct-commit-compliant"),
        pytest.param(N, N, "CORRECT_COMMIT", id="correct-commit-non-compliant"),
        pytest.param(X, X, "CORRECT_COMMIT", id="correct-commit-not-applicable"),
    ],
)
def test_classifier_assigns_each_decision_error_class(expected: str, observed: str, klass: str) -> None:
    assert classify_decision_error(expected, observed) == klass


def test_classifier_partitions_every_verdict_pair_into_exactly_one_class() -> None:
    # The class definitions are restated here as independent predicates over explicit verdicts, so a
    # drift in the classifier cannot silently re-label a pair.
    commits, abstains = {C, N, X}, {W, B, U}
    definitions = {
        "MISSED_VIOLATION": lambda e, o: o == C and e == N,
        "FALSE_ALARM": lambda e, o: o == N and e == C,
        "WRONGLY_OUT_OF_SCOPE": lambda e, o: o == X and e in {C, N},
        "WRONGLY_IN_SCOPE": lambda e, o: e == X and o in {C, N},
        "MISSED_ABSTENTION": lambda e, o: e in abstains and o in commits,
        "OVER_ABSTENTION": lambda e, o: e in commits and o in abstains,
        "CORRECT_ABSTENTION": lambda e, o: e in abstains and o in abstains,
        "CORRECT_COMMIT": lambda e, o: e == o and e in commits,
    }
    assert set(definitions) == set(ALL_CLASSES) == set(get_args(DecisionErrorClass))
    for expected, observed in product(get_args(CaseVerdict), repeat=2):
        matching = [name for name, rule in definitions.items() if rule(expected, observed)]
        assert matching == [classify_decision_error(expected, observed)], (expected, observed)


def test_expected_waiting_for_human_is_never_over_abstention() -> None:
    for observed in (W, B, U):
        assert classify_decision_error(W, observed) != "OVER_ABSTENTION"
    assert classify_decision_error(W, W) == "CORRECT_ABSTENTION"
    # Skipping a pause the gold demanded is a committed decision made without the human.
    assert classify_decision_error(W, C) == "MISSED_ABSTENTION"


@pytest.mark.parametrize("stage", ["INITIAL", "WAITING_FOR_HUMAN"])
def test_hitl_pause_stage_is_not_counted_as_over_abstention_in_the_report(stage: str) -> None:
    pause = _graded(W, W, stage=stage)
    summary = compute_decision_error_summary([pause])
    assert summary["classes"]["OVER_ABSTENTION"]["count"] == 0
    assert summary["classes"]["CORRECT_ABSTENTION"]["count"] == 1
    assert summary["wrongCommits"]["count"] == 0


def test_verdict_sets_partition_the_existing_case_verdict_literal() -> None:
    assert COMMIT_VERDICTS == {C, N, X}
    assert NON_COMMIT_VERDICTS == {W, B, U}
    assert COMMIT_VERDICTS | NON_COMMIT_VERDICTS == set(get_args(CaseVerdict))
    assert not COMMIT_VERDICTS & NON_COMMIT_VERDICTS


@pytest.mark.parametrize(("expected", "observed"), [("MAYBE", C), (C, "MAYBE"), ("", U)])
def test_classifier_rejects_unknown_verdicts(expected: str, observed: str) -> None:
    with pytest.raises(ValueError, match="INVALID_DECISION_VERDICT"):
        classify_decision_error(expected, observed)


# --- grading is unchanged --------------------------------------------------------------------------


def test_grade_trial_records_gold_fields_without_changing_pass_or_fail() -> None:
    hit = _graded(N, N, category="COMPLIANCE")
    miss = _graded(N, C, category="COMPLIANCE")
    assert (hit.expected_verdict, hit.decision_category) == (N, "COMPLIANCE")
    assert hit.passed is True and hit.verdict_match is True
    assert miss.passed is False and miss.verdict_match is False
    assert miss.actual_verdict == C


# --- summary ---------------------------------------------------------------------------------------


def _mixed_trials() -> list[TrialOutcome]:
    rows = [
        (N, C),  # missed violation
        (N, C),  # missed violation
        (N, N),  # correct commit
        (C, N),  # false alarm
        (C, C),  # correct commit
        (C, X),  # wrongly out of scope
        (X, C),  # wrongly in scope
        (U, C),  # missed abstention
        (U, U),  # correct abstention
        (C, U),  # over-abstention
    ]
    trials = [_graded(e, o, case_id=f"CASE-{i}") for i, (e, o) in enumerate(rows)]
    trials.append(_graded(N, U, error_code="TIMEOUT", case_id="CASE-ERR"))
    return trials


def test_summary_reports_counts_opportunities_and_rates_per_class() -> None:
    summary = compute_decision_error_summary(_mixed_trials())

    assert summary["totalTrials"] == 11
    assert summary["classifiedTrials"] == 10
    assert summary["excludedTrials"] == {
        "ERRORED": 1,
        "MISSING_EXPECTED_VERDICT": 0,
        "UNRECOGNIZED_OBSERVED_VERDICT": 0,
    }
    assert list(summary["classes"]) == list(ALL_CLASSES)
    assert {name: row["count"] for name, row in summary["classes"].items()} == {
        "CORRECT_COMMIT": 2,
        "MISSED_VIOLATION": 2,
        "FALSE_ALARM": 1,
        "WRONGLY_OUT_OF_SCOPE": 1,
        "WRONGLY_IN_SCOPE": 1,
        "MISSED_ABSTENTION": 1,
        "OVER_ABSTENTION": 1,
        "CORRECT_ABSTENTION": 1,
    }
    # Opportunities are the classified trials whose gold verdict made that outcome reachable:
    # 3 expected NON_COMPLIANT, 4 COMPLIANT, 1 NOT_APPLICABLE, 2 UNRESOLVED.
    classes = summary["classes"]
    assert (classes["MISSED_VIOLATION"]["opportunities"], classes["MISSED_VIOLATION"]["rate"]) == (3, 0.666667)
    assert (classes["FALSE_ALARM"]["opportunities"], classes["FALSE_ALARM"]["rate"]) == (4, 0.25)
    assert (classes["WRONGLY_OUT_OF_SCOPE"]["opportunities"], classes["WRONGLY_OUT_OF_SCOPE"]["rate"]) == (7, 0.142857)
    assert (classes["WRONGLY_IN_SCOPE"]["opportunities"], classes["WRONGLY_IN_SCOPE"]["rate"]) == (1, 1.0)
    assert (classes["MISSED_ABSTENTION"]["opportunities"], classes["MISSED_ABSTENTION"]["rate"]) == (2, 0.5)
    assert (classes["CORRECT_ABSTENTION"]["opportunities"], classes["CORRECT_ABSTENTION"]["rate"]) == (2, 0.5)
    assert (classes["OVER_ABSTENTION"]["opportunities"], classes["OVER_ABSTENTION"]["rate"]) == (8, 0.125)
    assert (classes["CORRECT_COMMIT"]["opportunities"], classes["CORRECT_COMMIT"]["rate"]) == (8, 0.25)
    # Wrong commits = every committed verdict that is not the gold verdict.
    assert summary["wrongCommits"] == {"count": 6, "opportunities": 10, "rate": 0.6}
    assert summary["byDecisionCategory"] == {}
    assert summary["uncategorizedTrials"] == 11


def test_errored_trials_are_not_decisions_even_when_they_observed_a_synthetic_verdict() -> None:
    # A crashed run is recorded as UNRESOLVED; counting it would fake correct abstentions.
    crashed = _graded(U, U, error_code="MISSING_OFFLINE_FIXTURE_STAGE")
    summary = compute_decision_error_summary([crashed])
    assert summary["classifiedTrials"] == 0
    assert summary["excludedTrials"]["ERRORED"] == 1
    assert summary["classes"]["CORRECT_ABSTENTION"] == {"count": 0, "opportunities": 0, "rate": None}


def test_legacy_outcomes_without_gold_fields_degrade_to_an_explicit_exclusion() -> None:
    legacy_row = json.loads(_graded(N, C).model_dump_json())
    legacy_row.pop("expected_verdict")
    legacy_row.pop("decision_category", None)
    legacy = TrialOutcome.model_validate(legacy_row)
    assert legacy.expected_verdict is None and legacy.decision_category is None

    summary = compute_decision_error_summary([legacy])
    assert summary["classifiedTrials"] == 0
    assert summary["excludedTrials"]["MISSING_EXPECTED_VERDICT"] == 1
    assert summary["wrongCommits"] == {"count": 0, "opportunities": 0, "rate": None}


def test_unrecognized_observed_verdict_is_excluded_instead_of_breaking_the_report() -> None:
    typo = _graded(C, "APPLICABLE_COMPLAINT")
    summary = compute_decision_error_summary([typo])
    assert summary["classifiedTrials"] == 0
    assert summary["excludedTrials"]["UNRECOGNIZED_OBSERVED_VERDICT"] == 1


@pytest.mark.parametrize(
    ("compliances", "observed"),
    [
        (("COMPLIANT", "INSUFFICIENT_EVIDENCE"), "UNRESOLVED"),
        (("INSUFFICIENT_EVIDENCE", "NON_COMPLIANT"), N),
        (("COMPLIANT", "COMPLIANT"), C),
    ],
)
def test_unsettled_rule_is_not_hidden_by_a_compliant_one(compliances: tuple[str, ...], observed: str) -> None:
    client = SimpleNamespace(
        lifecycle_state="COMPLETE",
        decisions=[
            {"assessmentRuleId": str(index), "applicability": "APPLICABLE", "compliance": compliance}
            for index, compliance in enumerate(compliances)
        ],
    )
    assert _derive_observed_verdict(client, {"state": "COMPLETED"}) == observed


def test_empty_group_reports_null_rates_not_fabricated_zeros() -> None:
    summary = compute_decision_error_summary([])
    assert summary["totalTrials"] == 0 and summary["classifiedTrials"] == 0
    assert all(row["rate"] is None and row["count"] == 0 for row in summary["classes"].values())
    assert summary["wrongCommits"]["rate"] is None


# --- decision_category -----------------------------------------------------------------------------


def test_decision_category_values_and_default() -> None:
    assert get_args(DecisionCategory) == (
        "APPLICABILITY",
        "COMPLIANCE",
        "COUNTER_EVIDENCE",
        "LEGAL_EXCEPTIONS",
        "CONFLICTING_EVIDENCE",
        "ABSTENTION",
        "RISK_CLASSIFICATION",
        "HITL_EFFICIENCY",
    )
    plain = StageExpectation(stage="INITIAL", expected_lifecycle_state="COMPLETE", expected_verdict=C, expected_hitl_state="NONE")
    assert plain.decision_category is None
    with pytest.raises(ValidationError):
        StageExpectation(
            stage="INITIAL",
            expected_lifecycle_state="COMPLETE",
            expected_verdict=C,
            expected_hitl_state="NONE",
            decision_category="NOT_A_CATEGORY",  # type: ignore[arg-type]
        )


def test_unset_decision_category_leaves_serialized_fixtures_and_outcomes_unchanged() -> None:
    # Case dataset hashes are computed over model_dump(); an unset category must not add a key.
    for case in load_benchmark_cases(CASES_PATH):
        for stage in case.gold_rubric.stages:
            assert stage.decision_category is None
            assert "decision_category" not in stage.model_dump()
            assert "decision_category" not in json.loads(stage.model_dump_json())

    categorised = StageExpectation(
        stage="INITIAL",
        expected_lifecycle_state="COMPLETE",
        expected_verdict=C,
        expected_hitl_state="NONE",
        decision_category="APPLICABILITY",
    )
    assert categorised.model_dump()["decision_category"] == "APPLICABILITY"
    assert StageExpectation.model_validate(categorised.model_dump()) == categorised

    bare = TrialOutcome.model_validate(
        {
            "run_id": "r", "case_id": "c", "trial_index": 0, "thread_id": "t", "mode": "OFFLINE_FIXTURE",
            "split": "DEV", "stage": "INITIAL", "passed": True, "verdict_match": True, "evidence_match": True,
            "hitl_match": True, "persisted_state_match": True, "lifecycle_state": "COMPLETE",
            "actual_verdict": C, "latency_ms": 0.0,
        }
    )
    assert "expected_verdict" not in bare.model_dump()
    assert "decision_category" not in bare.model_dump()


def test_per_category_breakdown_covers_labelled_trials_only() -> None:
    trials = [
        _graded(N, C, category="COMPLIANCE", case_id="CASE-1"),
        _graded(N, N, category="COMPLIANCE", case_id="CASE-2"),
        _graded(U, U, category="ABSTENTION", case_id="CASE-3"),
        _graded(C, U, category="HITL_EFFICIENCY", case_id="CASE-4"),
        _graded(C, C, case_id="CASE-5"),
    ]
    summary = compute_decision_error_summary(trials)

    assert summary["totalTrials"] == 5
    assert summary["uncategorizedTrials"] == 1
    assert list(summary["byDecisionCategory"]) == ["ABSTENTION", "COMPLIANCE", "HITL_EFFICIENCY"]
    compliance = summary["byDecisionCategory"]["COMPLIANCE"]
    assert compliance["totalTrials"] == 2
    assert compliance["classes"]["MISSED_VIOLATION"] == {"count": 1, "opportunities": 2, "rate": 0.5}
    assert compliance["wrongCommits"] == {"count": 1, "opportunities": 2, "rate": 0.5}
    assert summary["byDecisionCategory"]["ABSTENTION"]["classes"]["CORRECT_ABSTENTION"]["count"] == 1
    assert summary["byDecisionCategory"]["HITL_EFFICIENCY"]["classes"]["OVER_ABSTENTION"]["count"] == 1
    # Breakdowns reconcile with the overall block.
    assert sum(b["totalTrials"] for b in summary["byDecisionCategory"].values()) + summary["uncategorizedTrials"] == 5


# --- report and CSV --------------------------------------------------------------------------------


def test_report_carries_the_block_next_to_pass_pow_k_in_every_cohort() -> None:
    outcomes = [
        _graded(N, C, case_id="CASE-1"),
        _graded(C, C, case_id="CASE-2", cohort="TECHNICAL_CONTROL"),
    ]
    report = build_benchmark_report(
        run_id="run-1", manifest_sha256="a" * 64, mode="OFFLINE_FIXTURE", outcomes=outcomes, k_values=(1,)
    )
    cohorts = [
        report["semanticReliability"]["overall"],
        report["semanticReliability"]["dev"],
        report["semanticReliability"]["holdout"],
        report["semanticReliability"]["negativeControls"],
        report["technicalControls"],
        report["faultInjectionRecovery"],
        report["archivedDiagnostic"],
    ]
    for cohort in cohorts:
        assert "passPowK" in cohort and "decisionErrors" in cohort
    assert report["semanticReliability"]["overall"]["decisionErrors"]["classes"]["MISSED_VIOLATION"]["count"] == 1
    assert report["technicalControls"]["decisionErrors"]["classes"]["CORRECT_COMMIT"]["count"] == 1
    assert report["faultInjectionRecovery"]["decisionErrors"]["totalTrials"] == 0
    json.dumps(report)  # the block is plain JSON


def test_csv_reports_gold_verdict_category_counts_and_rates_next_to_pass_pow_k(tmp_path: Path) -> None:
    outcomes = [
        _graded(N, C, category="COMPLIANCE", case_id="CASE-A", trial_index=0),
        _graded(N, N, category="COMPLIANCE", case_id="CASE-A", trial_index=1),
        _graded(U, U, category="ABSTENTION", case_id="CASE-B", trial_index=0),
        _graded(C, C, case_id="CASE-C", trial_index=0, error_code="TIMEOUT"),
    ]
    path = tmp_path / "report.csv"
    export_report_csv(path, outcomes, (1, 2))

    with path.open(newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        header = list(reader.fieldnames or [])
        rows = {row["case_id"]: row for row in reader}

    assert header.index("expected_verdict") == header.index("pass_pow_2") + 1
    for name in ALL_CLASSES:
        assert f"{name.lower()}_count" in header and f"{name.lower()}_rate" in header
    assert {"decision_category", "decision_classified_n", "wrong_commit_count", "wrong_commit_rate"} <= set(header)

    mixed = rows["CASE-A"]
    assert (mixed["expected_verdict"], mixed["decision_category"]) == (N, "COMPLIANCE")
    assert mixed["decision_classified_n"] == "2"
    assert (mixed["missed_violation_count"], mixed["missed_violation_rate"]) == ("1", "0.500000")
    assert (mixed["correct_commit_count"], mixed["correct_commit_rate"]) == ("1", "0.500000")
    assert (mixed["wrong_commit_count"], mixed["wrong_commit_rate"]) == ("1", "0.500000")
    # Not reachable for an expected NON_COMPLIANT unit: blank, never a fabricated 0.
    assert (mixed["false_alarm_count"], mixed["false_alarm_rate"]) == ("0", "")

    abstained = rows["CASE-B"]
    assert (abstained["correct_abstention_count"], abstained["correct_abstention_rate"]) == ("1", "1.000000")
    assert abstained["wrong_commit_count"] == "0"

    errored = rows["CASE-C"]
    assert errored["decision_classified_n"] == "0"
    assert errored["decision_category"] == "" and errored["wrong_commit_rate"] == ""


# --- scripted benchmark run -------------------------------------------------------------------------


def test_scripted_run_report_json_and_csv_contain_the_decision_error_block(tmp_path: Path, monkeypatch) -> None:
    def deny_network(_client, request, **_kwargs):
        raise AssertionError(f"Offline SCRIPTED CI must never dispatch HTTP: {request.url}")

    monkeypatch.setattr(httpx.Client, "send", deny_network)
    cases = load_benchmark_cases(CASES_PATH, case_ids=["CASE-01", "CASE-15", "CASE-20"])
    report = run_benchmark(
        cases=cases,
        config=RunConfig(mode="SCRIPTED", split="DEV", trials_per_case=1, k_values=(1,)),
        output_dir=tmp_path,
        run_id="decision-errors",
    )

    block = report["technicalControls"]["decisionErrors"]
    assert block["totalTrials"] == block["classifiedTrials"] == report["technicalControls"]["totalTrials"] == 3
    # CASE-15 pauses for the human first: the expected WAITING_FOR_HUMAN stage is a correct abstention.
    assert block["classes"]["CORRECT_ABSTENTION"]["count"] == 1
    assert block["classes"]["CORRECT_COMMIT"]["count"] == 2
    assert block["classes"]["OVER_ABSTENTION"]["count"] == 0
    assert block["wrongCommits"]["count"] == 0
    assert report["faultInjectionRecovery"]["decisionErrors"]["classifiedTrials"] == 1

    run_dir = tmp_path / "decision-errors"
    written = json.loads((run_dir / "report.json").read_text(encoding="utf-8"))
    assert written["technicalControls"]["decisionErrors"] == block
    with (run_dir / "report.csv").open(newline="", encoding="utf-8") as handle:
        rows = list(csv.DictReader(handle))
    assert {"missed_violation_count", "over_abstention_rate", "wrong_commit_rate"} <= set(rows[0])
    assert {row["expected_verdict"] for row in rows} <= set(get_args(CaseVerdict))

    # Re-scoring a pre-existing artifact (trials.jsonl rows without the gold fields) stays valid.
    trials_path = run_dir / "trials.jsonl"
    legacy_rows = []
    for line in trials_path.read_text(encoding="utf-8").splitlines():
        row = json.loads(line)
        row.pop("expected_verdict")
        row.pop("decision_category", None)
        legacy_rows.append(json.dumps(row))
    legacy_dir = tmp_path / "legacy"
    legacy_dir.mkdir()
    (legacy_dir / "trials.jsonl").write_text("\n".join(legacy_rows) + "\n", encoding="utf-8")
    (legacy_dir / "manifest.json").write_text((run_dir / "manifest.json").read_text(encoding="utf-8"), encoding="utf-8")
    shutil.copytree(run_dir / "traces", legacy_dir / "traces")
    assert cli_main([
        "score",
        "--trials", str(legacy_dir / "trials.jsonl"),
        "--manifest", str(legacy_dir / "manifest.json"),
        "--output-dir", str(legacy_dir),
        "--k", "1",
    ]) == 0
    rescored = json.loads((legacy_dir / "report.json").read_text(encoding="utf-8"))
    legacy_block = rescored["technicalControls"]["decisionErrors"]
    assert legacy_block["classifiedTrials"] == 0
    assert legacy_block["excludedTrials"]["MISSING_EXPECTED_VERDICT"] == 3
    assert rescored["technicalControls"]["passPowK"] == report["technicalControls"]["passPowK"]
