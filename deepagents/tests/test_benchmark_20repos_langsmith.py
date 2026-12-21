"""Unit tests for the 20-repo LangSmith benchmark runner, evaluators, and regression gate."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock

from evals.benchmark_20repos_langsmith import (
    CANARY_REPO_IDS,
    RegressionThresholds,
    check_regression_gate,
    load_benchmark_examples,
    make_langsmith_evaluators,
    run_local_regression_eval,
    score_predictions,
    sync_langsmith_dataset,
)

BENCHMARK_ROOT = Path(__file__).resolve().parents[2] / "docs" / "eval-benchmark"


def test_score_predictions_and_langsmith_evaluators_match_expected_values() -> None:
    """Verify pure evaluator wrappers return exact canonical metric keys and values."""
    gt = {"r1": "1-0", "r2": "1-1", "r3": "0", "r4": "0"}
    outputs = {
        "m1Precision": 90.0,
        "m1Recall": 100.0,
        "m1F1": 94.7,
        "p2Predictions": {"r1": "IE", "r2": "1-1", "r3": "0", "r4": "0"},
        "finalPredictions": {"r1": "1-0", "r2": "1-1", "r3": "0", "r4": "0"},
        "codeCitationsTotal": 2,
        "codeCitationsVerified": 2,
        "opusEscalationPct": 5.0,
    }
    scores = score_predictions(gt, outputs)
    assert scores["m1_f1"] == 94.7
    assert scores["m2_macro_f1"] == 100.0
    assert scores["m3_3class_exact"] == 100.0
    assert scores["e2e_recall_nc"] == 100.0
    assert scores["final_ie_rate"] == 0.0
    assert scores["code_faithfulness"] == 100.0
    assert scores["opus_escalation_pct"] == 5.0

    # Verify all 9 LangSmith evaluator callables (4 pillars) produce matching key/score dicts.
    evaluators = make_langsmith_evaluators()
    assert len(evaluators) == 9
    results = {ev(outputs, {"gt3Class": gt})["key"]: ev(outputs, {"gt3Class": gt})["score"] for ev in evaluators}
    assert results == scores


def test_check_regression_gate_passes_healthy_metrics_and_catches_regressions() -> None:
    """Verify regression gate passes above thresholds and flags every breached metric."""
    healthy = {
        "m1_f1": 88.0,
        "m2_macro_f1": 89.9,
        "m3_3class_exact": 86.0,
        "e2e_recall_nc": 81.5,
        "final_ie_rate": 0.0,
        "code_faithfulness": 100.0,
        "opus_escalation_pct": 7.2,
    }
    assert check_regression_gate(healthy, RegressionThresholds()) == []

    regressed = {
        "m1_f1": 70.0,
        "m2_macro_f1": 80.0,
        "m3_3class_exact": 75.0,
        "e2e_recall_nc": 70.0,
        "final_ie_rate": 5.0,
        "code_faithfulness": 90.0,
        "opus_escalation_pct": 18.0,
    }
    failures = check_regression_gate(regressed, RegressionThresholds())
    assert len(failures) == 7


def test_sync_langsmith_dataset_is_idempotent() -> None:
    """Verify dataset sync creates only missing examples and skips existing repoIds."""
    client = MagicMock()
    client.has_dataset.return_value = True
    dataset = MagicMock(id="ds-123")
    client.read_dataset.return_value = dataset
    client.list_examples.return_value = [MagicMock(inputs={"repoId": "T02"})]

    examples = [
        {"repoId": "T02", "inputs": {"repoId": "T02"}, "outputs": {"gt3Class": {}}},
        {"repoId": "T31", "inputs": {"repoId": "T31"}, "outputs": {"gt3Class": {}}},
    ]
    summary = sync_langsmith_dataset(client, "lcsp-benchmark-20repos-v1", examples)
    assert summary["createdCount"] == 1
    assert summary["skippedCount"] == 1
    client.create_example.assert_called_once()


def test_local_regression_eval_passes_on_canary_and_all_20_repos() -> None:
    """Verify real offline regression gate passes on both the 4-repo canary and full 20-repo benchmark."""
    canary_examples = load_benchmark_examples(BENCHMARK_ROOT, CANARY_REPO_IDS)
    assert len(canary_examples) == 4

    macro, per_repo, failures = run_local_regression_eval(BENCHMARK_ROOT)
    assert len(per_repo) == 20
    assert failures == []
    assert macro["m1_f1"] >= 87.5
    assert macro["m2_macro_f1"] >= 89.0
    assert macro["m3_3class_exact"] >= 85.5
    assert macro["final_ie_rate"] == 0.0
    assert macro["code_faithfulness"] == 100.0
