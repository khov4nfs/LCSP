"""LangSmith dataset sync, custom evaluators, and local regression gate for the 20-repo LCSP benchmark."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from functools import partial
import json
import os
from pathlib import Path
import re
import sys
from typing import Any

from dotenv import load_dotenv

# Canonical 20-repository benchmark roster (sorted T02 -> T50, 7 HIGH-RISK + 13 STANDARD including 1 No-AI control T32).
BENCHMARK_20_REPO_IDS: tuple[str, ...] = (
    "T02", "T05", "T07", "T12", "T18", "T26", "T31", "T32", "T33", "T34",
    "T35", "T36", "T37", "T38", "T39", "T40", "T41", "T42", "T48", "T50",
)

# Representative 4-repo canary subset for fast PR regression checks (1 HIGH, 1 STD, 1 No-AI control, 1 Data Pipeline).
CANARY_REPO_IDS: tuple[str, ...] = ("T02", "T31", "T32", "T48")

DEFAULT_DATASET_NAME = "lcsp-benchmark-20repos-v1"
GT_SLUG_ROW_RE = re.compile(r"^\|\s*\d+\s*\|\s*`?([a-z0-9][a-z0-9-]+)`?\s*\|")


@dataclass(frozen=True)
class RegressionThresholds:
    """Minimum quality bars enforced by automated CI/LangSmith regression gates."""

    min_m1_f1: float = 85.0
    min_m2_macro_f1: float = 85.0
    min_3class_exact: float = 82.0
    min_e2e_recall_nc: float = 78.0
    max_final_ie_rate: float = 2.0
    min_code_faithfulness: float = 100.0
    max_opus_esc_pct: float = 12.0


def _slug_of(rule_id: str) -> str:
    """Extract canonical rule slug from a hashed assessmentRuleId.

    Business purpose:
    Normalize hashed assessmentRuleId strings (`src-<hash>:<slug>`) into canonical rule slugs
    so ground truth and model verdicts join deterministically.

    Business rules:
    - Split on the first colon when present; otherwise return the input unchanged.

    Execution flow:
    1. Check whether `:` exists in `rule_id`.
    2. Return the substring after the first colon or the raw string.

    Failure cases:
    - Empty string returns an empty string without raising.

    Side effects:
    - Pure string transformation; no side effects.
    """
    return rule_id.split(":", 1)[-1] if ":" in rule_id else rule_id


def parse_ground_truth_3class(gt_markdown_path: Path) -> dict[str, str]:
    """Parse canonical 3-class ground-truth labels (1-0, 1-1, 0) from a repo markdown table.

    Business purpose:
    Extract the authoritative per-rule ground-truth label map used to grade applicability and compliance.

    Business rules:
    - Only rows matching the canonical markdown table format with valid 3-class labels (`1-0`, `1-1`, `0`) are included.
    - Unresolved `?` rows are ignored so benchmark metrics never score against ambiguous ground truth.

    Execution flow:
    1. Read the markdown ground-truth file as UTF-8 text.
    2. Match every numbered rule row and extract its canonical slug and 3-class label.
    3. Return the slug-to-label dictionary.

    Failure cases:
    - Missing file raises `FileNotFoundError`; malformed lines are skipped without crashing.

    Side effects:
    - Read-only filesystem access; no state or external side effects.
    """
    gt: dict[str, str] = {}
    current_label: str | None = None
    for line in gt_markdown_path.read_text(encoding="utf-8").splitlines():
        if line.startswith("## "):
            if "(`1-0`)" in line or "NON_COMPLIANCE" in line:
                current_label = "1-0"
            elif "(`1-1`)" in line or "COMPLIANCE" in line:
                current_label = "1-1"
            elif "(`0`)" in line or "NOT_APPLICABLE" in line:
                current_label = "0"
            else:
                current_label = None
            continue
        if current_label is None:
            continue
        match = GT_SLUG_ROW_RE.search(line)
        if match:
            gt[match.group(1)] = current_label
    return gt


def load_module1_metrics_map(benchmark_root: Path) -> dict[str, dict[str, float]]:
    """Load canonical Module 1 (Repository Scanner) Precision, Recall, and F1 metrics per repo.

    Business purpose:
    Provide Module 1 repository-scanner metrics alongside Module 2, Module 3, and Pillar 4 metrics
    so LangSmith experiments and local regression gates cover all 4 benchmark pillars.

    Business rules:
    - Reads the embedded `const REPOS = [...]` JSON payload from the committed benchmark HTML report
      so Module 1 metrics never drift from the published report.

    Execution flow:
    1. Locate `reports/lcsp_20repos_benchmark_report.html` under `benchmark_root`.
    2. Extract the embedded `REPOS` JSON array and map each `id` to `{prec, rec, f1}`.
    3. Return the repo-ID-to-Module-1-metrics dictionary.

    Failure cases:
    - Missing report file or malformed `REPOS` array returns an empty dictionary without crashing.

    Side effects:
    - Read-only filesystem access; no state mutations.
    """
    report_path = benchmark_root / "reports" / "lcsp_20repos_benchmark_report.html"
    if not report_path.exists():
        return {}
    match = re.search(r"const REPOS = (\[.*?\]);", report_path.read_text(encoding="utf-8"))
    if not match:
        return {}
    try:
        repos = json.loads(match.group(1))
    except Exception:
        return {}
    out: dict[str, dict[str, float]] = {}
    for item in repos:
        rid = str(item.get("id") or "")
        p1 = item.get("p1") or {}
        if rid and isinstance(p1, dict):
            out[rid] = {
                "prec": float(p1.get("prec", 0.0)),
                "rec": float(p1.get("rec", 0.0)),
                "f1": float(p1.get("f1", 0.0)),
            }
    return out


def reconstruct_checkpoint_predictions(
    repo_checkpoint_dir: Path,
    m1_metrics: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Reconstruct Phase 2 and Final post-HITL rule predictions and telemetry from saved checkpoints.

    Business purpose:
    Build a deterministic replay output payload for one repository by layering Phase 2, Phase 3 Deep Audit,
    and HITL Turn 1/2 checkpoint verdicts in exact execution order.

    Business rules:
    - Phase 2 `confirmedNotApplicable` and `evaluatedItems` establish the base applicability and compliance map.
    - Phase 3, HITL Turn 1, and optional HITL Turn 2 verdicts override only the rules they adjudicated.
    - Citation faithfulness and Opus escalation telemetry are preserved verbatim from the saved artifacts.

    Execution flow:
    1. Load `phase2_compact_live/stage2_parallel_eval.json` and build the initial Phase 2 prediction map.
    2. Overlay `phase3_deep_audit/phase3_results.json`, `phase3_hitl_1turn/hitl_results.json`, and
       `phase3_hitl_2turn/hitl_2turn_results.json` (when present) to produce the final post-HITL prediction map.
    3. Extract citation faithfulness counts and Opus escalation percentage and return the unified output dict.

    Failure cases:
    - Missing mandatory Phase 2 or Phase 3 checkpoint raises `FileNotFoundError`.

    Side effects:
    - Read-only filesystem access; no state or external side effects.
    """
    p2_data = json.loads(
        (repo_checkpoint_dir / "phase2_compact_live" / "stage2_parallel_eval.json").read_text(encoding="utf-8")
    )
    p3_data = json.loads(
        (repo_checkpoint_dir / "phase3_deep_audit" / "phase3_results.json").read_text(encoding="utf-8")
    )
    h1_path = repo_checkpoint_dir / "phase3_hitl_1turn" / "hitl_results.json"
    h2_path = repo_checkpoint_dir / "phase3_hitl_2turn" / "hitl_2turn_results.json"
    h1_data = json.loads(h1_path.read_text(encoding="utf-8")) if h1_path.exists() else {}
    h2_data = json.loads(h2_path.read_text(encoding="utf-8")) if h2_path.exists() else {}

    # Base Phase 2 applicability and compliance predictions before deep code inspection.
    p2_preds: dict[str, str] = {}
    for item in p2_data.get("confirmedNotApplicable", []):
        slug = _slug_of(str(item.get("assessmentRuleId") or item.get("assessment_rule_id") or ""))
        if slug:
            p2_preds[slug] = "0"
    for item in p2_data.get("evaluatedItems", []):
        slug = _slug_of(str(item.get("assessmentRuleId") or item.get("assessment_rule_id") or ""))
        if not slug:
            continue
        app = str(item.get("applicability") or "").upper()
        comp = str(item.get("compliance") or "").upper()
        if app == "NOT_APPLICABLE":
            p2_preds[slug] = "0"
        elif app == "APPLICABLE":
            p2_preds[slug] = "1-0" if comp == "NON_COMPLIANT" else ("1-1" if comp == "COMPLIANT" else "IE")
        else:
            p2_preds[slug] = "IE"

    # Layer Phase 3 Deep Audit -> HITL Turn 1 -> HITL Turn 2 in strict chronological order.
    final_preds = dict(p2_preds)
    for stage_map in (
        p3_data.get("verdicts") or {},
        h1_data.get("verdicts") or {},
        h2_data.get("verdicts") or {},
    ):
        if not isinstance(stage_map, dict):
            continue
        for rid, verdict in stage_map.items():
            if not isinstance(verdict, dict):
                continue
            slug = _slug_of(str(rid))
            app = str(verdict.get("applicability") or "").upper()
            comp = str(verdict.get("compliance") or "").upper()
            if app == "NOT_APPLICABLE":
                final_preds[slug] = "0"
            elif app == "APPLICABLE":
                final_preds[slug] = "1-0" if comp == "NON_COMPLIANT" else ("1-1" if comp == "COMPLIANT" else "IE")

    citation_audit = p3_data.get("citationAudit") or {}
    code_total = int(citation_audit.get("codeCitationsTotal", 0))
    code_verified = int(citation_audit.get("codeCitationsVerified", code_total))
    opus_count = len(p2_data.get("escalatedToOpus") or [])
    opus_pct = round((opus_count / 194.0) * 100.0, 1)

    m1 = m1_metrics or {}
    return {
        "m1Precision": round(float(m1.get("prec", 0.0)), 1),
        "m1Recall": round(float(m1.get("rec", 0.0)), 1),
        "m1F1": round(float(m1.get("f1", 0.0)), 1),
        "p2Predictions": p2_preds,
        "finalPredictions": final_preds,
        "codeCitationsTotal": code_total,
        "codeCitationsVerified": code_verified,
        "opusEscalatedCount": opus_count,
        "opusEscalationPct": opus_pct,
    }


def score_predictions(gt: dict[str, str], outputs: dict[str, Any]) -> dict[str, float]:
    """Compute all canonical 4-pillar quality and efficiency metrics for a single repository run.

    Business purpose:
    Grade one repository prediction payload against its 3-class ground truth using the exact metrics
    reported in the LCSP benchmark scorecard.

    Business rules:
    - Module 2 `m2_macro_f1` grades binary applicability (`APP` vs `NA`) on Phase 2 predictions.
    - Module 3 `m3_3class_exact`, `e2e_recall_nc`, and `final_ie_rate` grade final post-HITL predictions.
    - `code_faithfulness` defaults to `100.0` when zero code citations are emitted (0 hallucinations).

    Execution flow:
    1. Compute binary confusion counts (TP, TN, FP, FN) for Module 2 applicability and derive `m2_macro_f1`.
    2. Compute 3-class exact match, non-compliant recall (`1-0`), and remaining `IE` rate on final predictions.
    3. Compute citation faithfulness percentage and carry through Opus escalation percentage.

    Failure cases:
    - Empty ground-truth dict yields `0.0` accuracy metrics without division-by-zero exceptions.

    Side effects:
    - Pure deterministic calculation; no I/O or external mutations.
    """
    p2_preds: dict[str, str] = outputs.get("p2Predictions") or {}
    final_preds: dict[str, str] = outputs.get("finalPredictions") or {}

    tp = tn = fp = fn = 0
    exact3 = 0
    gt_nc_total = 0
    gt_nc_caught = 0
    app_decided = 0
    app_ie = 0

    for slug, gt_lbl in gt.items():
        gt_app = gt_lbl in {"1-0", "1-1"}
        p2_lbl = p2_preds.get(slug, "0")
        p2_app = p2_lbl != "0"
        if gt_app and p2_app:
            tp += 1
        elif (not gt_app) and (not p2_app):
            tn += 1
        elif (not gt_app) and p2_app:
            fp += 1
        else:
            fn += 1

        fin_lbl = final_preds.get(slug, "0")
        if fin_lbl == gt_lbl:
            exact3 += 1
        if gt_lbl == "1-0":
            gt_nc_total += 1
            if fin_lbl == "1-0":
                gt_nc_caught += 1
        if gt_app:
            if fin_lbl in {"1-0", "1-1"}:
                app_decided += 1
            elif fin_lbl == "IE":
                app_ie += 1

    f1_app = (2 * tp / (2 * tp + fp + fn) * 100.0) if (2 * tp + fp + fn) else 0.0
    f1_na = (2 * tn / (2 * tn + fn + fp) * 100.0) if (2 * tn + fn + fp) else 0.0
    m2_macro_f1 = round((f1_app + f1_na) / 2.0, 1)

    total = len(gt)
    m3_3class_exact = round((exact3 / total) * 100.0, 1) if total else 0.0
    e2e_recall_nc = round((gt_nc_caught / gt_nc_total) * 100.0, 1) if gt_nc_total else 100.0
    final_ie_rate = round((app_ie / (app_decided + app_ie)) * 100.0, 1) if (app_decided + app_ie) else 0.0

    code_tot = int(outputs.get("codeCitationsTotal", 0))
    code_ver = int(outputs.get("codeCitationsVerified", code_tot))
    code_faithfulness = round((code_ver / code_tot) * 100.0, 1) if code_tot else 100.0
    opus_esc_pct = round(float(outputs.get("opusEscalationPct", 0.0)), 1)

    return {
        "m1_precision": round(float(outputs.get("m1Precision", 0.0)), 1),
        "m1_recall": round(float(outputs.get("m1Recall", 0.0)), 1),
        "m1_f1": round(float(outputs.get("m1F1", 0.0)), 1),
        "m2_macro_f1": m2_macro_f1,
        "m3_3class_exact": m3_3class_exact,
        "e2e_recall_nc": e2e_recall_nc,
        "final_ie_rate": final_ie_rate,
        "code_faithfulness": code_faithfulness,
        "opus_escalation_pct": opus_esc_pct,
    }


def load_benchmark_examples(
    benchmark_root: Path,
    repo_ids: tuple[str, ...] = BENCHMARK_20_REPO_IDS,
) -> list[dict[str, Any]]:
    """Load structured LangSmith-compatible `(inputs, outputs)` examples from `docs/eval-benchmark/`.

    Business purpose:
    Assemble versioned, deterministic benchmark examples pairing each repository's identifier and
    ground-truth 3-class labels for local evaluation or LangSmith dataset upload.

    Business rules:
    - Each requested repository ID must have a valid `ground-truth/<ID>_legal_rules_ground_truth.md` file.
    - Business context text is attached when `<ID>_business_context.md` exists alongside the ground truth.

    Execution flow:
    1. Iterate over the requested `repo_ids` in deterministic order.
    2. Parse each repository's 3-class ground truth and optional business context dossier.
    3. Return a list of `{repoId, inputs, outputs}` example dictionaries.

    Failure cases:
    - Missing ground-truth markdown raises `FileNotFoundError`.

    Side effects:
    - Read-only filesystem access; no network or state mutations.
    """
    gt_dir = benchmark_root / "ground-truth"
    examples: list[dict[str, Any]] = []
    for rid in repo_ids:
        gt_path = gt_dir / f"{rid}_legal_rules_ground_truth.md"
        gt_map = parse_ground_truth_3class(gt_path)
        ctx_path = gt_dir / f"{rid}_business_context.md"
        ctx_text = ctx_path.read_text(encoding="utf-8") if ctx_path.exists() else ""
        examples.append(
            {
                "repoId": rid,
                "inputs": {
                    "repoId": rid,
                    "benchmarkRoot": str(benchmark_root),
                    "businessContext": ctx_text[:12000],
                },
                "outputs": {
                    "gt3Class": gt_map,
                    "ruleCount": len(gt_map),
                },
            }
        )
    return examples


def _evaluate_single_metric(
    outputs: dict[str, Any],
    reference_outputs: dict[str, Any],
    *,
    metric_key: str,
) -> dict[str, Any]:
    """Compute one named LangSmith feedback metric from run outputs and ground-truth reference outputs.

    Business purpose:
    Serve as the canonical LangSmith evaluator callback returning `{key, score}` for one benchmark metric.

    Business rules:
    - Always scores deterministically against `reference_outputs["gt3Class"]` using `score_predictions`.

    Execution flow:
    1. Extract `gt3Class` from `reference_outputs`.
    2. Compute all benchmark scores via `score_predictions` and return `{key: metric_key, score}`.

    Failure cases:
    - Missing or empty `outputs`/`reference_outputs` safely default to empty dicts (`0.0` score).

    Side effects:
    - Pure evaluation callback; no I/O or state mutations.
    """
    gt = (reference_outputs or {}).get("gt3Class") or {}
    scores = score_predictions(gt, outputs or {})
    return {"key": metric_key, "score": scores[metric_key]}


def make_langsmith_evaluators() -> list[Any]:
    """Create the list of LangSmith-compatible custom evaluator callables for all 4 benchmark pillars.

    Business purpose:
    Bridge LCSP's canonical scoring formulas directly into `langsmith.evaluate()` so every experiment
    publishes comparable scalar feedback scores on the LangSmith UI.

    Business rules:
    - Each evaluator accepts `(outputs, reference_outputs)` and returns `{key, score}` matching LangSmith's API.
    - Evaluators are pure functions over run outputs and ground truth without external LLM judge drift.

    Execution flow:
    1. Bind each canonical metric key to `_evaluate_single_metric` via `functools.partial`.
    2. Return the ordered list of 6 evaluator callables.

    Failure cases:
    - Missing keys in `outputs` or `reference_outputs` safely fall back to empty dictionaries (`0.0` score).

    Side effects:
    - Pure factory function; no side effects.
    """
    metric_keys = (
        "m1_precision",
        "m1_recall",
        "m1_f1",
        "m2_macro_f1",
        "m3_3class_exact",
        "e2e_recall_nc",
        "final_ie_rate",
        "code_faithfulness",
        "opus_escalation_pct",
    )
    evaluators: list[Any] = []
    for key in metric_keys:
        fn = partial(_evaluate_single_metric, metric_key=key)
        fn.__name__ = f"eval_{key}"
        evaluators.append(fn)
    return evaluators


def check_regression_gate(
    macro_summary: dict[str, float],
    thresholds: RegressionThresholds = RegressionThresholds(),
) -> list[str]:
    """Verify macro benchmark metrics against configured regression thresholds and return any violations.

    Business purpose:
    Provide an automated pass/fail quality gate for CI pipelines so prompt, model, or code regressions
    are caught before merge.

    Business rules:
    - `m2_macro_f1`, `m3_3class_exact`, `e2e_recall_nc`, and `code_faithfulness` must meet or exceed floors.
    - `final_ie_rate` and `opus_escalation_pct` must remain at or below ceilings.

    Execution flow:
    1. Compare each macro metric against its threshold in `RegressionThresholds`.
    2. Collect human-readable failure messages for every breached threshold.
    3. Return the list of violations (empty list means PASS).

    Failure cases:
    - Missing metric keys default to `0.0` (or `100.0` for upper-bounded metrics) to fail closed.

    Side effects:
    - Pure validation function; no side effects.
    """
    failures: list[str] = []
    if macro_summary.get("m1_f1", 0.0) < thresholds.min_m1_f1:
        failures.append(f"m1_f1={macro_summary.get('m1_f1', 0.0):.1f}% < {thresholds.min_m1_f1:.1f}%")
    if macro_summary.get("m2_macro_f1", 0.0) < thresholds.min_m2_macro_f1:
        failures.append(f"m2_macro_f1={macro_summary.get('m2_macro_f1', 0.0):.1f}% < {thresholds.min_m2_macro_f1:.1f}%")
    if macro_summary.get("m3_3class_exact", 0.0) < thresholds.min_3class_exact:
        failures.append(
            f"m3_3class_exact={macro_summary.get('m3_3class_exact', 0.0):.1f}% < {thresholds.min_3class_exact:.1f}%"
        )
    if macro_summary.get("e2e_recall_nc", 0.0) < thresholds.min_e2e_recall_nc:
        failures.append(
            f"e2e_recall_nc={macro_summary.get('e2e_recall_nc', 0.0):.1f}% < {thresholds.min_e2e_recall_nc:.1f}%"
        )
    if macro_summary.get("final_ie_rate", 100.0) > thresholds.max_final_ie_rate:
        failures.append(
            f"final_ie_rate={macro_summary.get('final_ie_rate', 100.0):.1f}% > {thresholds.max_final_ie_rate:.1f}%"
        )
    if macro_summary.get("code_faithfulness", 0.0) < thresholds.min_code_faithfulness:
        failures.append(
            f"code_faithfulness={macro_summary.get('code_faithfulness', 0.0):.1f}% < {thresholds.min_code_faithfulness:.1f}%"
        )
    if macro_summary.get("opus_escalation_pct", 100.0) > thresholds.max_opus_esc_pct:
        failures.append(
            f"opus_escalation_pct={macro_summary.get('opus_escalation_pct', 100.0):.1f}% > {thresholds.max_opus_esc_pct:.1f}%"
        )
    return failures


def sync_langsmith_dataset(
    client: Any,
    dataset_name: str,
    examples: list[dict[str, Any]],
) -> dict[str, Any]:
    """Idempotently create or update the 20-repo benchmark dataset on LangSmith.

    Business purpose:
    Maintain a single canonical LangSmith dataset (`lcsp-benchmark-20repos-v1`) without duplicating
    examples when re-synced after ground-truth refinements.

    Business rules:
    - Creates the dataset if absent; reuses the existing dataset ID if already present.
    - Skips uploading any `repoId` that already exists in the dataset to guarantee idempotency.

    Execution flow:
    1. Check whether `dataset_name` exists via `client.has_dataset`; create it when absent.
    2. Inspect existing examples in the dataset by `inputs.repoId`.
    3. Upload only missing examples and return a concise `{datasetName, createdCount, skippedCount}` summary.

    Failure cases:
    - Authentication (`403 Forbidden`) or network errors propagate directly so callers see the exact cause.

    Side effects:
    - Creates dataset and example records in the configured LangSmith workspace.
    """
    if client.has_dataset(dataset_name=dataset_name):
        dataset = client.read_dataset(dataset_name=dataset_name)
    else:
        dataset = client.create_dataset(
            dataset_name=dataset_name,
            description="LCSP 20-Repository 4-Pillar Compliance Benchmark (194 legal rules, 7 HIGH-RISK + 13 STANDARD incl. T32 No-AI).",
        )

    existing_ids = {
        str((ex.inputs or {}).get("repoId"))
        for ex in client.list_examples(dataset_id=dataset.id)
    }
    created = 0
    skipped = 0
    for ex in examples:
        if ex["repoId"] in existing_ids:
            skipped += 1
            continue
        client.create_example(
            inputs=ex["inputs"],
            outputs=ex["outputs"],
            dataset_id=dataset.id,
        )
        created += 1
    return {"datasetName": dataset_name, "datasetId": str(dataset.id), "createdCount": created, "skippedCount": skipped}


def run_local_regression_eval(
    benchmark_root: Path,
    repo_ids: tuple[str, ...] = BENCHMARK_20_REPO_IDS,
    thresholds: RegressionThresholds = RegressionThresholds(),
) -> tuple[dict[str, float], list[dict[str, Any]], list[str]]:
    """Execute the full offline regression evaluation across saved checkpoints and enforce quality gates.

    Business purpose:
    Allow instant, zero-token regression verification in local dev or GitHub Actions without requiring
    network access to LangSmith or live LLM calls.

    Business rules:
    - Evaluates every repo in `repo_ids` against its ground truth and computes macro averages across the subset.
    - Enforces `check_regression_gate` on the macro summary.

    Execution flow:
    1. Load benchmark examples for `repo_ids`.
    2. Reconstruct checkpoint predictions and compute per-repo metrics via `score_predictions`.
    3. Aggregate macro averages across all evaluated repos and validate against `thresholds`.

    Failure cases:
    - Missing ground-truth or checkpoint files raise `FileNotFoundError`.

    Side effects:
    - Read-only filesystem access; no network or state mutations.
    """
    examples = load_benchmark_examples(benchmark_root, repo_ids)
    m1_map = load_module1_metrics_map(benchmark_root)
    per_repo: list[dict[str, Any]] = []
    for ex in examples:
        rid = ex["repoId"]
        outputs = reconstruct_checkpoint_predictions(
            benchmark_root / "checkpoints" / rid,
            m1_metrics=m1_map.get(rid),
        )
        metrics = score_predictions(ex["outputs"]["gt3Class"], outputs)
        per_repo.append({"repoId": rid, **metrics})

    n = len(per_repo) or 1
    keys = (
        "m1_precision",
        "m1_recall",
        "m1_f1",
        "m2_macro_f1",
        "m3_3class_exact",
        "e2e_recall_nc",
        "final_ie_rate",
        "code_faithfulness",
        "opus_escalation_pct",
    )
    macro = {k: round(sum(r[k] for r in per_repo) / n, 1) for k in keys}
    failures = check_regression_gate(macro, thresholds)
    return macro, per_repo, failures


def _replay_repo_target(inputs: dict[str, Any], *, benchmark_root: Path) -> dict[str, Any]:
    """Load saved checkpoint predictions for one LangSmith dataset example during replay experiments.

    Business purpose:
    Serve as the `target` callable for `langsmith.evaluate()` when publishing a baseline experiment
    from frozen `docs/eval-benchmark/checkpoints/` artifacts.

    Business rules:
    - Reads only the repository directory named by `inputs["repoId"]` under `benchmark_root/checkpoints`.

    Execution flow:
    1. Extract `repoId` from `inputs`.
    2. Delegate to `reconstruct_checkpoint_predictions` and return the reconstructed output payload.

    Failure cases:
    - Missing `repoId` or missing checkpoint artifacts raise `KeyError`/`FileNotFoundError`.

    Side effects:
    - Read-only filesystem access; no state mutations.
    """
    rid = str(inputs["repoId"])
    m1_map = load_module1_metrics_map(benchmark_root)
    return reconstruct_checkpoint_predictions(
        benchmark_root / "checkpoints" / rid,
        m1_metrics=m1_map.get(rid),
    )


def main(argv: list[str] | None = None) -> int:
    """CLI entry point supporting offline local gating, LangSmith dataset sync, and LangSmith replay experiments.

    Business purpose:
    Provide one ergonomic command for developers and CI workflows to run regression gates or publish
    comparable benchmark experiments to LangSmith.

    Business rules:
    - Loads `.env` and `deepagents/.env` automatically before initializing `langsmith.Client`.
    - Returns exit code `1` when the regression gate detects any metric violation.

    Execution flow:
    1. Parse `--mode`, `--subset`, `--dataset`, and `--experiment-prefix` arguments.
    2. Execute the selected mode (`local`, `sync-dataset`, or `langsmith-replay`).
    3. Print a structured summary and exit with code `0` (pass) or `1` (gate failure).

    Failure cases:
    - LangSmith `403 Forbidden` errors print actionable workspace/API-key troubleshooting guidance.

    Side effects:
    - Writes to stdout; in LangSmith modes, writes datasets or experiment runs to LangSmith.
    """
    repo_root = Path(__file__).resolve().parents[2]
    load_dotenv(repo_root / ".env", override=False)
    load_dotenv(repo_root / "deepagents" / ".env", override=False)

    parser = argparse.ArgumentParser(description="LCSP 20-Repo LangSmith Benchmark & Regression Gate")
    parser.add_argument("--mode", choices=["local", "sync-dataset", "langsmith-replay"], default="local")
    parser.add_argument("--subset", choices=["all", "canary"], default="all")
    parser.add_argument("--dataset", default=DEFAULT_DATASET_NAME)
    parser.add_argument("--experiment-prefix", default="baseline-20repos-v1")
    parser.add_argument("--benchmark-root", default=str(repo_root / "docs" / "eval-benchmark"))
    args = parser.parse_args(argv)

    benchmark_root = Path(args.benchmark_root)
    repo_ids = CANARY_REPO_IDS if args.subset == "canary" else BENCHMARK_20_REPO_IDS

    if args.mode == "local":
        macro, per_repo, failures = run_local_regression_eval(benchmark_root, repo_ids)
        print(f"=== LCSP Regression Eval ({len(per_repo)} repos · subset={args.subset}) ===")
        for k, v in macro.items():
            print(f"  {k:22s}: {v:.1f}%")
        if failures:
            print("REGRESSION GATE FAILED:", "; ".join(failures))
            return 1
        print("REGRESSION GATE PASSED (0 violations).")
        return 0

    from langsmith import Client, evaluate  # noqa: PLC0415

    client_kwargs: dict[str, Any] = {}
    if os.getenv("LANGSMITH_WORKSPACE_ID"):
        client_kwargs["workspace_id"] = os.getenv("LANGSMITH_WORKSPACE_ID")
    client = Client(**client_kwargs)

    examples = load_benchmark_examples(benchmark_root, repo_ids)
    sync_info = sync_langsmith_dataset(client, args.dataset, examples)
    print("LangSmith Dataset synced:", json.dumps(sync_info))

    if args.mode == "sync-dataset":
        return 0

    evaluate(
        partial(_replay_repo_target, benchmark_root=benchmark_root),
        data=args.dataset,
        evaluators=make_langsmith_evaluators(),
        experiment_prefix=args.experiment_prefix,
        client=client,
        max_concurrency=4,
    )
    print(f"LangSmith Experiment '{args.experiment_prefix}' published successfully.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
