"""P12 controlled comparative diagnostics; no production runtime or paid-model bypass."""
from __future__ import annotations

import json
from collections import Counter
from pathlib import Path
from typing import Any, Sequence

from evals.benchmark_runner import DEEPAGENTS_ROOT, load_benchmark_cases, run_benchmark
from evals.benchmark_schema import BenchmarkCase, RunConfig, TrialOutcome
from evals.legal_reasoning.p14_cohort import fixture_fingerprints, load_cohort
from evals.rag_baseline import B1RetrievalConfig, _B2_ADAPTER_VERSION, run_b1_baseline
from evals.run_manifest import stable_hash
from evals.scorer import compute_pass_pow_k_summary, validate_run_artifacts_for_scoring

LEGAL = DEEPAGENTS_ROOT / "evals" / "legal_reasoning"
PILOT_CASES = LEGAL / "p14-cases.vn-ai.v1.json"
PILOT_COHORT = LEGAL / "p14-shared-cohort.vn-ai.v2.json"
HITL_CASES = LEGAL / "official-hitl.v1" / "cases.json"
HITL_COHORT = LEGAL / "official-hitl.v1" / "cohort.json"
ARMS = ("B1", "B2", "B4")
LABELS = ("APPLICABLE_COMPLIANT", "APPLICABLE_NON_COMPLIANT", "NOT_APPLICABLE",
          "WAITING_FOR_HUMAN", "BLOCKED", "UNRESOLVED")


def frozen_cases(source: Path, cohort_path: Path) -> list[BenchmarkCase]:
    """Business purpose: Load exact admitted Vietnamese cases from the shared P15 cohort.
    Business rules: All rows must match source, rule, scenario, repository and split fingerprints.
    Execution flow: 1. Admit cases. 2. Verify each row. 3. Deduplicate case IDs, not stages.
    Failure cases: Missing, changed, extra or duplicate source cases fail closed.
    Side effects: Read-only checked-in artifacts.
    """
    cohort = load_cohort(cohort_path)
    cases = load_benchmark_cases(source, split="ALL", require_official_vn=True)
    by_id = {case.case_id: case for case in cases}
    if len(by_id) != len(cases):
        raise ValueError("P12_DUPLICATE_CASE")
    expected = set()
    for row in cohort["cases"]:
        case = by_id[row["p14CaseId"]]
        if case.split != row["split"] or fixture_fingerprints(
            case, row["lifecycleStage"], row["targetRuleId"]
        ) != row["fixtureFingerprints"]:
            raise ValueError("P12_FROZEN_COHORT_MISMATCH")
        key = (case.case_id, row["lifecycleStage"])
        if key in expected:
            raise ValueError("P12_DUPLICATE_STAGE")
        expected.add(key)
    if expected != {(c.case_id, s.stage) for c in cases for s in c.gold_rubric.stages}:
        raise ValueError("P12_COHORT_INVENTORY_MISMATCH")
    return cases


def load_arm(run_dir: Path) -> tuple[dict[str, Any], list[TrialOutcome]]:
    """Business purpose: Read an arm's immutable P14 artifacts for paired scoring.
    Business rules: No missing, duplicate, cross-run, or tampered trials may be silently ignored.
    Execution flow: 1. Parse manifest and trials. 2. Verify trace bindings via P14.
    Failure cases: Artifact corruption or missing inventory rejects comparison.
    Side effects: Read-only files.
    """
    manifest = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
    outcomes = [TrialOutcome.model_validate_json(line) for line in
                (run_dir / "trials.jsonl").read_text(encoding="utf-8").splitlines()]
    validate_run_artifacts_for_scoring(manifest, outcomes, base_dir=run_dir)
    return manifest, outcomes


def diagnostic_metrics(
    outcomes: Sequence[TrialOutcome], expected: dict[tuple[str, str], str],
    k_values: Sequence[int],
) -> dict[str, Any]:
    """Business purpose: Summarize seeded-expectation mechanism outcomes without legal accuracy claims.
    Business rules: Error and authority violations count as failed predictions, never dropped.
    Execution flow: 1. Build confusion counts. 2. Compute per-label FP/FN/F1 and P14 pass^k.
    Failure cases: Missing case/stage bindings fail instead of changing denominators.
    Side effects: Pure calculation.
    """
    matrix: Counter[tuple[str, str]] = Counter()
    for row in outcomes:
        actual = "EXECUTION_ERROR" if row.error_code or row.authority_violation else row.actual_verdict
        matrix[expected[(row.case_id, row.stage)], actual] += 1
    labels = set(LABELS) | {label for pair in matrix for label in pair}
    per_label = {}
    for label in sorted(labels - {"EXECUTION_ERROR"}):
        tp = matrix[label, label]
        fp = sum(n for (gold, actual), n in matrix.items() if actual == label and gold != label)
        fn = sum(n for (gold, actual), n in matrix.items() if gold == label and actual != label)
        support = tp + fn
        per_label[label] = {"tp": tp, "fp": fp, "fn": fn, "support": support,
                            "f1": 2 * tp / (2 * tp + fp + fn) if 2 * tp + fp + fn else None}
    f1 = [row["f1"] for row in per_label.values() if row["f1"] is not None]
    errors = Counter(row.error_code or ("AUTHORITY_VIOLATION" if row.authority_violation else
                     "RUBRIC_MISMATCH") for row in outcomes if not row.passed)
    return {
        "trials": len(outcomes),
        "confusion": [{"expected": a, "observed": b, "count": n}
                      for (a, b), n in sorted(matrix.items())],
        "perLabel": per_label,
        "macroF1AgainstSeededExpectations": sum(f1) / len(f1) if f1 else None,
        "evidenceMatches": sum(row.evidence_match for row in outcomes),
        "verdictMatches": sum(row.verdict_match for row in outcomes),
        "passPowK": compute_pass_pow_k_summary(outcomes, k_values),
        "failures": dict(errors),
        "meanLatencyMs": sum(row.latency_ms for row in outcomes) / len(outcomes) if outcomes else None,
        "scriptedInvocations": sum(row.usage.scripted_invocations for row in outcomes),
        "inputTokens": None, "outputTokens": None, "providerCost": None,
    }


def compare_arms(
    output_dir: Path, cases: Sequence[BenchmarkCase], config: RunConfig,
) -> dict[str, Any]:
    """Business purpose: Compare three complete arms on exactly the same trial inventory.
    Business rules: Admit only SCRIPTED diagnostics; shared case/resource-input pins must match.
    Execution flow: 1. Validate arm artifacts. 2. Bind exact case/trial pairs. 3. Report every loss and win.
    Failure cases: Mixed configuration, missing trials or pin drift rejects the comparison.
    Side effects: Reads artifacts; no semantic promotion.
    """
    if config.mode != "SCRIPTED":
        raise PermissionError("P12_LIVE_COMPARABILITY_NOT_ESTABLISHED")
    arms = {arm: load_arm(output_dir / arm) for arm in ARMS}
    first = arms["B1"][0]
    expected = {(c.case_id, s.stage): s.expected_verdict for c in cases for s in c.gold_rubric.stages}
    inventory = {(cid, stage, trial) for cid, stage in expected
                 for trial in range(config.trials_per_case)}
    shared_pins = ("casesDatasetSha256", "repoPinsSha256", "corpusPinsSha256",
                   "ruleSetPinsSha256", "expectedInventorySha256", "runConfigSha256",
                   "sourceAdmission")
    source_hash = stable_hash([c.model_dump() for c in cases])
    components = {"B1": "rag-b1-baseline", "B2": "agentless-b2-baseline", "B4": "assessment-benchmark"}
    by_arm = {}
    for arm, (manifest, rows) in arms.items():
        if manifest.get("component") != components[arm]:
            raise ValueError(f"P12_WRONG_ARM:{arm}")
        if manifest.get("sourcePins", {}).get("casesDatasetSha256") != source_hash:
            raise ValueError("P12_CASES_MISMATCH")
        if any(manifest["sourcePins"].get(k) != first["sourcePins"].get(k) or
               k not in manifest["sourcePins"] for k in shared_pins):
            raise ValueError(f"P12_PAIR_PIN_MISMATCH:{arm}")
        if (manifest.get("runConfig") != config.model_dump(mode="json") or
                manifest.get("model") != first.get("model") or
                manifest.get("instructionBundle") != first.get("instructionBundle") or
                manifest.get("expectedTrialInventory") != first.get("expectedTrialInventory")):
            raise ValueError(f"P12_PAIR_CONFIG_MISMATCH:{arm}")
        keyed = {(r.case_id, r.stage, r.trial_index): r for r in rows}
        if set(keyed) != inventory or any(r.mode != "SCRIPTED" for r in rows):
            raise ValueError(f"P12_INCOMPLETE_PAIR:{arm}")
        by_arm[arm] = keyed
    if len({r.thread_id for rows in by_arm.values() for r in rows.values()}) != len(inventory) * len(ARMS):
        raise ValueError("P12_SHARED_THREAD")
    expected_b2 = first["b1RetrievalConfig"] | {"adapter_version": _B2_ADAPTER_VERSION}
    if expected_b2 != arms["B2"][0]["b1RetrievalConfig"]:
        raise ValueError("P12_RETRIEVAL_BUDGET_MISMATCH")
    categories = {c.case_id: c.task_category for c in cases}
    comparisons = []
    for cid, stage, trial in sorted(inventory):
        comparisons.append({"caseId": cid, "stage": stage, "trialIndex": trial,
                            "category": categories[cid],
                            "arms": {arm: {"verdict": rows[cid, stage, trial].actual_verdict,
                                           "passed": rows[cid, stage, trial].passed,
                                           "evidenceMatch": rows[cid, stage, trial].evidence_match,
                                           "error": rows[cid, stage, trial].error_code}
                                     for arm, rows in by_arm.items()}})
    metrics = {}
    for arm, (_, rows) in arms.items():
        metrics[arm] = {
            "overall": diagnostic_metrics(rows, expected, config.k_values),
            "bySplit": {split: diagnostic_metrics([r for r in rows if r.split == split], expected, config.k_values)
                        for split in ("DEV", "HOLDOUT")},
            "byCategory": {category: diagnostic_metrics([r for r in rows if categories[r.case_id] == category],
                                                         expected, config.k_values)
                           for category in sorted(set(categories.values()))},
            "negativeControls": diagnostic_metrics([r for r in rows if r.is_negative_control], expected, config.k_values),
        }
    return {"schemaVersion": "LCSP_P12_COMPARATIVE_V1", "mode": "SCRIPTED",
            "semanticAcceptance": "NOT_SCORED_SCRIPTED_ONLY",
            "resourceParity": "NOT_VERIFIED_PHYSICAL",
            "pairedInputPins": {k: first["sourcePins"][k] for k in shared_pins},
            "manifestDigests": {arm: m["manifestSha256"] for arm, (m, _) in arms.items()},
            "pairedTrials": comparisons, "metrics": metrics,
            "rootStrictPassComparison": {arm: {
                "wins": sum(p["arms"]["B4"]["passed"] and not p["arms"][arm]["passed"] for p in comparisons),
                "losses": sum(p["arms"][arm]["passed"] and not p["arms"]["B4"]["passed"] for p in comparisons),
                "ties": sum(p["arms"][arm]["passed"] == p["arms"]["B4"]["passed"] for p in comparisons),
            } for arm in ("B1", "B2")},
            "limitations": [
                "Scripted models differ in behavior and are not model-quality controls.",
                "Strict P14 pass includes lifecycle; B1/B2 do not implement native completion.",
                "No verified shared physical budget, token/cost receipts or independently reviewed legal gold.",
            ]}


def run_comparative_benchmark(*, output_dir: Path, config: RunConfig) -> dict[str, Any]:
    """Business purpose: Run the frozen pilot and distinct HITL diagnostic using existing adapters.
    Business rules: At least three independent repetitions, no LIVE calls or production changes.
    Execution flow: 1. Freeze cohorts. 2. Run B1/B2/B4 over the same no-HITL cases. 3. Run B5 separately.
    Failure cases: Invalid config or preexisting output directory fail before execution.
    Side effects: Writes immutable per-arm P14 manifests, traces, trials and comparative report.
    """
    if config.mode != "SCRIPTED" or config.allow_live:
        raise PermissionError("P12_LIVE_COMPARABILITY_NOT_ESTABLISHED")
    if config.trials_per_case < 3 or not config.delegation_enabled:
        raise ValueError("P12_REQUIRES_THREE_TRIALS_AND_NATIVE_ROOT")
    pilot = frozen_cases(PILOT_CASES, PILOT_COHORT)
    hitl = frozen_cases(HITL_CASES, HITL_COHORT)
    selected = [c for c in pilot if config.split in ("ALL", c.split)
                and not c.is_fault_injection and not c.hitl_answers
                and len(c.gold_rubric.stages) == 1 and c.gold_rubric.stages[0].stage == "INITIAL"]
    if not selected:
        raise ValueError("P12_EMPTY_NO_HITL_COHORT")
    # Keep the HITL control independent of the no-HITL split.
    output_dir.mkdir(parents=True, exist_ok=False)
    run_b1_baseline(cases=selected, config=config, output_dir=output_dir, run_id="B1")
    run_b1_baseline(cases=selected, config=config, output_dir=output_dir, run_id="B2",
                    retrieval_config=B1RetrievalConfig(adapter_version=_B2_ADAPTER_VERSION))
    run_benchmark(cases=selected, config=config, output_dir=output_dir, run_id="B4")
    report = compare_arms(output_dir, selected, config)
    hitl_config = config.model_copy(update={"split": "ALL"})
    run_benchmark(cases=hitl, config=hitl_config, output_dir=output_dir, run_id="B5")
    hitl_manifest, hitl_rows = load_arm(output_dir / "B5")
    report["hitlSeparate"] = {
        "manifestSha256": hitl_manifest["manifestSha256"],
        "metricsByStage": {stage: diagnostic_metrics([r for r in hitl_rows if r.stage == stage],
                          {(c.case_id, s.stage): s.expected_verdict for c in hitl for s in c.gold_rubric.stages},
                          config.k_values) for stage in ("WAITING_FOR_HUMAN", "RESUME_FINAL")},
    }
    report["excludedPilotCases"] = [{"caseId": c.case_id, "reason": "HITL_OR_SPLIT_OR_FAULT"}
                                    for c in pilot if c not in selected]
    report["conclusion"] = "NO_SEMANTIC_CONCLUSION_WITHOUT_REVIEWED_GOLD_AND_PHYSICAL_PARITY"
    (output_dir / "comparative-report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return report
