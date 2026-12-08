"""P12 controlled comparative diagnostics; no production runtime or paid-model bypass."""
from __future__ import annotations

import json
from collections import Counter
from pathlib import Path
from typing import Any, Callable, Sequence

from evals.benchmark_runner import DEEPAGENTS_ROOT, load_benchmark_cases, run_benchmark
from evals.benchmark_schema import BenchmarkCase, RunConfig, TrialOutcome
from evals.evaluation_boundary import EvaluationModelInput, provider_settings_from_config
from evals.legal_reasoning.p14_cohort import fixture_fingerprints, load_cohort
from evals.rag_baseline import B1RetrievalConfig, _B2_ADAPTER_VERSION, run_b1_baseline
from evals.run_manifest import stable_hash
from evals.scorer import (
    compute_canonical_retrieval_bundle_sha256,
    compute_pass_pow_k_summary,
    resolve_trace_file,
    validate_run_artifacts_for_scoring,
)
from evals.source_admission import validate_benchmark_case_admission

LEGAL = DEEPAGENTS_ROOT / "evals" / "legal_reasoning"
PILOT_CASES = LEGAL / "p14-cases.vn-ai.v1.json"
PILOT_COHORT = LEGAL / "p14-shared-cohort.vn-ai.v2.json"
HITL_CASES = LEGAL / "official-hitl.v1" / "cases.json"
HITL_COHORT = LEGAL / "official-hitl.v1" / "cohort.json"
ARMS = ("B1", "B2", "B4")
LABELS = ("APPLICABLE_COMPLIANT", "APPLICABLE_NON_COMPLIANT", "NOT_APPLICABLE",
          "WAITING_FOR_HUMAN", "BLOCKED", "UNRESOLVED")
_DEFAULT_SCRIPTED_ADAPTERS = frozenset({"_ScriptedB1ChatModel", "_CaseScriptedModel"})


def _case_complexity_stratum(case: BenchmarkCase) -> str:
    """Business purpose: Assign a deterministic complexity stratum to each benchmark case.
    Business rules:
    - Separates negative controls, multi-provision/exception cases, and single-provision cases.
    Execution flow:
    1. Classify by negative control flag, provision count, and rule exceptions.
    Failure cases:
    - Pure deterministic classification; never raises.
    Side effects:
    - Pure read-only calculation with no external I/O.
    """
    if case.is_negative_control:
        return "NEGATIVE_CONTROL"
    has_exceptions = any(bool(r.exceptions) for r in case.rule_definitions)
    if len(case.legal_provisions) > 1 or has_exceptions:
        return "MULTI_PROVISION_OR_EXCEPTION"
    return "SINGLE_PROVISION"


def frozen_cases(
    source: Path,
    cohort_path: Path,
    *,
    require_official_vn: bool = True,
    allow_repo_snapshot_drift: bool = False,
) -> list[BenchmarkCase]:
    """Business purpose: Load exact admitted Vietnamese cases from the shared P15 cohort.
    Business rules:
    - All rows must match source, rule, scenario, repository and split fingerprints.
    Execution flow: 1. Admit cases. 2. Verify each row. 3. Deduplicate case IDs, not stages.
    Failure cases:
    - Missing, changed, extra or duplicate source cases fail closed with ValueError.
    Side effects:
    - Reads checked-in cohort and case JSON artifacts (read-only).
    """
    cohort = load_cohort(cohort_path)
    cases = load_benchmark_cases(source, split="ALL", require_official_vn=require_official_vn)
    by_id = {case.case_id: case for case in cases}
    if len(by_id) != len(cases):
        raise ValueError("P12_DUPLICATE_CASE")
    expected = set()
    for row in cohort["cases"]:
        case = by_id[row["p14CaseId"]]
        actual_fp = fixture_fingerprints(case, row["lifecycleStage"], row["targetRuleId"])
        expected_fp = dict(row["fixtureFingerprints"])
        if allow_repo_snapshot_drift:
            actual_fp.pop("repositorySnapshotSha256", None)
            expected_fp.pop("repositorySnapshotSha256", None)
        if case.split != row["split"] or actual_fp != expected_fp:
            raise ValueError("P12_FROZEN_COHORT_MISMATCH")
        key = (case.case_id, row["lifecycleStage"])
        if key in expected:
            raise ValueError("P12_DUPLICATE_STAGE")
        expected.add(key)
    if expected != {(c.case_id, s.stage) for c in cases for s in c.gold_rubric.stages}:
        raise ValueError("P12_COHORT_INVENTORY_MISMATCH")
    return cases


def load_arm(run_dir: Path, *, require_governance_receipt: bool = False) -> tuple[dict[str, Any], list[TrialOutcome]]:
    """Business purpose: Read an arm's immutable P14 artifacts for paired scoring.
    Business rules:
    - No missing, duplicate, cross-run, or tampered trials may be silently ignored.
    - Enforces extended outcomeBinding, retrievalArtifact, B2 phase, and optional receipt validation.
    Execution flow: 1. Parse manifest and trials. 2. Verify trace bindings via P14.
    Failure cases:
    - Artifact corruption or missing inventory rejects comparison with ValueError.
    Side effects:
    - Reads per-arm manifest, trials, traces, and retrieval artifacts (read-only).
    """
    manifest = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
    outcomes = [TrialOutcome.model_validate_json(line) for line in
                (run_dir / "trials.jsonl").read_text(encoding="utf-8").splitlines() if line.strip()]
    validate_run_artifacts_for_scoring(
        manifest,
        outcomes,
        base_dir=run_dir,
        require_extended_binding=True,
        require_governance_receipt=require_governance_receipt,
    )
    return manifest, outcomes


def diagnostic_metrics(
    outcomes: Sequence[TrialOutcome], expected: dict[tuple[str, str], str],
    k_values: Sequence[int],
) -> dict[str, Any]:
    """Business purpose: Summarize seeded-expectation mechanism outcomes without legal accuracy claims.
    Business rules:
    - Error and authority violations count as failed predictions, never dropped.
    Execution flow: 1. Build confusion counts. 2. Compute per-label FP/FN/F1 and P14 pass^k.
    Failure cases:
    - Missing case/stage bindings raise KeyError instead of changing denominators.
    Side effects:
    - Pure in-memory metric calculation with no external I/O.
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
    in_tok = [r.usage.input_tokens for r in outcomes if r.usage.input_tokens is not None]
    out_tok = [r.usage.output_tokens for r in outcomes if r.usage.output_tokens is not None]
    costs = [r.usage.provider_cost for r in outcomes if r.usage.provider_cost is not None]
    common_matches = sum(
        1 for row in outcomes
        if row.verdict_match and row.evidence_match and not row.error_code and not row.authority_violation
    )
    return {
        "trials": len(outcomes),
        "confusion": [{"expected": a, "observed": b, "count": n}
                      for (a, b), n in sorted(matrix.items())],
        "perLabel": per_label,
        "macroF1AgainstSeededExpectations": sum(f1) / len(f1) if f1 else None,
        "evidenceMatches": sum(row.evidence_match for row in outcomes),
        "verdictMatches": sum(row.verdict_match for row in outcomes),
        "commonVerdictAndEvidenceMatches": common_matches,
        "commonVerdictAndEvidenceMatchRate": (common_matches / len(outcomes)) if outcomes else None,
        "passPowK": compute_pass_pow_k_summary(outcomes, k_values),
        "failures": dict(errors),
        "meanLatencyMs": sum(row.latency_ms for row in outcomes) / len(outcomes) if outcomes else None,
        "scriptedInvocations": sum(row.usage.scripted_invocations for row in outcomes),
        "usageAvailability": "AVAILABLE" if (in_tok or out_tok or costs) else "N/A",
        "inputTokens": sum(in_tok) if in_tok else None,
        "outputTokens": sum(out_tok) if out_tok else None,
        "providerCost": round(sum(costs), 8) if costs else None,
    }


def _gold_provenance_summary(cases: Sequence[BenchmarkCase]) -> dict[str, Any]:
    """Business purpose: Summarize reviewed gold provenance without overstating independent review.
    Business rules:
    - Excludes all seeded/unreviewed sentinel labels; named metadata is not authenticated expert review.
    Execution flow:
    1. Collect unique reviewers and gold revisions.
    2. Compute independentReviewOverlayCount and semanticAcceptanceStatus.
    Failure cases:
    - Pure aggregation; never raises on valid BenchmarkCase sequence.
    Side effects:
    - Pure read-only calculation with no external I/O.
    """
    reviewers = sorted({c.reviewer for c in cases})
    revisions = sorted({c.gold_rubric.gold_revision for c in cases})
    independent_count = sum(1 for c in cases if c.reviewer.strip().upper() not in {
        "UNREVIEWED_FIXTURE", "UNREVIEWED_SEEDED_FIXTURE", "SEEDED_UNVERIFIED", "UNREVIEWED", "",
    })
    return {
        "goldRevisions": revisions,
        "reviewers": reviewers,
        "independentReviewOverlayCount": independent_count,
        "semanticAcceptanceStatus": (
            "INDEPENDENTLY_REVIEWED_OVERLAY_PRESENT" if independent_count > 0
            else "NOT_ACCEPTED_UNREVIEWED_GOLD"
        ),
    }


def _complexity_strata_summary(cases: Sequence[BenchmarkCase]) -> dict[str, Any]:
    """Business purpose: Freeze per-case complexity strata and digest for reproducible cohort reporting.
    Business rules:
    - Maps every case_id deterministically via _case_complexity_stratum and hashes the mapping.
    Execution flow:
    1. Classify each case. 2. Count per stratum. 3. Compute strataSha256.
    Failure cases:
    - Pure aggregation; never raises on valid BenchmarkCase sequence.
    Side effects:
    - Pure read-only calculation with no external I/O.
    """
    by_case = {c.case_id: _case_complexity_stratum(c) for c in cases}
    counts = dict(sorted(Counter(by_case.values()).items()))
    return {
        "counts": counts,
        "byCaseId": by_case,
        "strataSha256": stable_hash(by_case),
    }


def compare_arms(
    output_dir: Path, cases: Sequence[BenchmarkCase], config: RunConfig,
) -> dict[str, Any]:
    """Business purpose: Compare three complete arms on exactly the same trial inventory.
    Business rules:
    - Admit only SCRIPTED diagnostics; require official VN admission even for direct calls.
    - Shared case/resource-input pins, providerSettings, and per-trial B1/B2 retrieval bundles must match.
    Execution flow: 1. Admit cases and validate arm artifacts. 2. Bind exact case/trial pairs. 3. Report losses/wins.
    Failure cases:
    - Mixed configuration, missing trials, unverified admission, or bundle/pin drift rejects comparison.
    Side effects:
    - Reads per-arm artifacts from output_dir with no semantic promotion or writes.
    """
    if config.mode != "SCRIPTED":
        raise PermissionError("P12_LIVE_COMPARABILITY_NOT_ESTABLISHED")
    for case in cases:
        admission_errors = validate_benchmark_case_admission(case, require_official_vn=True)
        if admission_errors:
            raise ValueError(f"SOURCE_ADMISSION_FAILED:{';'.join(admission_errors)}")

    arms = {arm: load_arm(output_dir / arm) for arm in ARMS}
    first = arms["B1"][0]
    expected = {(c.case_id, s.stage): s.expected_verdict for c in cases for s in c.gold_rubric.stages}
    inventory = {(cid, stage, trial) for cid, stage in expected
                 for trial in range(config.trials_per_case)}
    shared_pins = ("casesDatasetSha256", "repoPinsSha256", "corpusPinsSha256",
                   "ruleSetPinsSha256", "expectedInventorySha256", "runConfigSha256",
                   "sourceAdmission")
    source_hash = stable_hash([c.model_dump() for c in cases])
    expected_provider = provider_settings_from_config(config).model_dump()
    components = {"B1": "rag-b1-baseline", "B2": "agentless-b2-baseline", "B4": "assessment-benchmark"}
    by_arm = {}
    adapter_classes = set()
    for arm, (manifest, rows) in arms.items():
        if manifest.get("component") != components[arm]:
            raise ValueError(f"P12_WRONG_ARM:{arm}")
        admission = (manifest.get("sourcePins") or {}).get("sourceAdmission")
        if admission != {"requiredOfficialVn": True, "disposition": "OFFICIAL_VN_VERIFIED"}:
            raise ValueError(f"SOURCE_ADMISSION_FAILED:MANIFEST_UNVERIFIED:{arm}")
        if manifest.get("sourcePins", {}).get("casesDatasetSha256") != source_hash:
            raise ValueError("P12_CASES_MISMATCH")
        if any(manifest["sourcePins"].get(k) != first["sourcePins"].get(k) or
               k not in manifest["sourcePins"] for k in shared_pins):
            raise ValueError(f"P12_PAIR_PIN_MISMATCH:{arm}")
        if (manifest.get("runConfig") != config.model_dump(mode="json") or
                manifest.get("providerSettings") != expected_provider or
                manifest.get("instructionBundle") != first.get("instructionBundle") or
                manifest.get("expectedTrialInventory") != first.get("expectedTrialInventory")):
            raise ValueError(f"P12_PAIR_CONFIG_MISMATCH:{arm}")
        adapter_classes.add((manifest.get("model") or {}).get("adapterClass"))
        keyed = {(r.case_id, r.stage, r.trial_index): r for r in rows}
        if set(keyed) != inventory or any(r.mode != "SCRIPTED" for r in rows):
            raise ValueError(f"P12_INCOMPLETE_PAIR:{arm}")
        by_arm[arm] = keyed

    # Injected simulated models must share identical model identity across all arms and have
    # per-trial governance receipts validated; scripted smoke adapters stay labeled smoke.
    is_scripted_smoke = adapter_classes.issubset(_DEFAULT_SCRIPTED_ADAPTERS)
    receipt_by_arm: dict[str, dict[tuple[str, str, int], dict[str, Any]]] = {}
    input_pin_by_arm: dict[str, dict[tuple[str, str, int], str | None]] = {}
    if not is_scripted_smoke:
        for arm, (manifest, rows) in arms.items():
            if manifest.get("model") != first.get("model"):
                raise ValueError(f"P12_PAIR_MODEL_MISMATCH:{arm}")
            # Re-validate with require_governance_receipt=True so missing/drifted receipts fail closed.
            load_arm(output_dir / arm, require_governance_receipt=True)
        for arm in ARMS:
            receipt_by_arm[arm] = {}
            input_pin_by_arm[arm] = {}
            for key, r in by_arm[arm].items():
                tr = json.loads(resolve_trace_file(str(r.trace_path), output_dir / arm).read_text(encoding="utf-8"))
                receipt_by_arm[arm][key] = tr.get("governanceReceipt") or {}
                input_pin_by_arm[arm][key] = tr.get("modelInputSha256")

    if len({r.thread_id for rows in by_arm.values() for r in rows.values()}) != len(inventory) * len(ARMS):
        raise ValueError("P12_SHARED_THREAD")
    expected_b2 = first["b1RetrievalConfig"] | {"adapter_version": _B2_ADAPTER_VERSION}
    if expected_b2 != arms["B2"][0]["b1RetrievalConfig"]:
        raise ValueError("P12_RETRIEVAL_BUDGET_MISMATCH")

    # Recompute normalized B1/B2 bundle parity from validated retrieved_evidence.jsonl records
    # via shared trace resolver; retain valid retrieval failures as NOT_COMPARABLE_RETRIEVAL_FAILURE.
    retrieval_records: dict[str, dict[tuple[str, int, str], dict[str, Any]]] = {}
    for arm_name in ("B1", "B2"):
        ev_file = output_dir / arm_name / "retrieved_evidence.jsonl"
        parsed_ev: dict[tuple[str, int, str], dict[str, Any]] = {}
        for raw_line in ev_file.read_text(encoding="utf-8").splitlines():
            if raw_line.strip():
                rec = json.loads(raw_line)
                parsed_ev[(str(rec.get("case_id")), int(rec.get("trial_index", -1)), str(rec.get("thread_id")))] = rec
        retrieval_records[arm_name] = parsed_ev

    pair_retrieval_parity: dict[tuple[str, str, int], str] = {}
    for cid, stage, trial in sorted(inventory):
        b1_row = by_arm["B1"][cid, stage, trial]
        b2_row = by_arm["B2"][cid, stage, trial]
        b1_rec = retrieval_records["B1"].get((cid, trial, b1_row.thread_id))
        b2_rec = retrieval_records["B2"].get((cid, trial, b2_row.thread_id))
        if b1_rec is None or b2_rec is None:
            raise ValueError(f"P12_RETRIEVAL_BUNDLE_MISMATCH:{cid}:{stage}:{trial}")
        b1_failed = b1_row.error_code == "B1_RETRIEVAL_OR_PROMPT_ERROR"
        b2_failed = b2_row.error_code == "B1_RETRIEVAL_OR_PROMPT_ERROR"
        if b1_failed or b2_failed:
            pair_retrieval_parity[cid, stage, trial] = "NOT_COMPARABLE_RETRIEVAL_FAILURE"
            continue
        if compute_canonical_retrieval_bundle_sha256(b1_rec) != compute_canonical_retrieval_bundle_sha256(b2_rec):
            raise ValueError(f"P12_RETRIEVAL_BUNDLE_MISMATCH:{cid}:{stage}:{trial}")
        pair_retrieval_parity[cid, stage, trial] = "MATCHED"

    categories = {c.case_id: c.task_category for c in cases}
    strata = {c.case_id: _case_complexity_stratum(c) for c in cases}
    comparisons = []
    for cid, stage, trial in sorted(inventory):
        comparisons.append({"caseId": cid, "stage": stage, "trialIndex": trial,
                            "category": categories[cid],
                            "complexityStratum": strata[cid],
                            "retrievalParity": pair_retrieval_parity[cid, stage, trial],
                            "arms": {arm: {"verdict": rows[cid, stage, trial].actual_verdict,
                                           "passed": rows[cid, stage, trial].passed,
                                           "verdictMatch": rows[cid, stage, trial].verdict_match,
                                           "evidenceMatch": rows[cid, stage, trial].evidence_match,
                                           "authorityViolation": rows[cid, stage, trial].authority_violation,
                                           "error": rows[cid, stage, trial].error_code}
                                     for arm, rows in by_arm.items()}})
    metrics = {}
    for arm, (_, rows) in arms.items():
        cohorts = sorted({r.evaluation_cohort for r in rows})
        metrics[arm] = {
            "overall": diagnostic_metrics(rows, expected, config.k_values),
            "bySplit": {split: diagnostic_metrics([r for r in rows if r.split == split], expected, config.k_values)
                        for split in ("DEV", "HOLDOUT")},
            "byCohort": {cohort: diagnostic_metrics([r for r in rows if r.evaluation_cohort == cohort], expected, config.k_values)
                         for cohort in cohorts},
            "byCategory": {category: diagnostic_metrics([r for r in rows if categories[r.case_id] == category],
                                                         expected, config.k_values)
                           for category in sorted(set(categories.values()))},
            "byComplexityStratum": {stratum: diagnostic_metrics([r for r in rows if strata[r.case_id] == stratum],
                                                                 expected, config.k_values)
                                    for stratum in sorted(set(strata.values()))},
            "negativeControls": diagnostic_metrics([r for r in rows if r.is_negative_control], expected, config.k_values),
        }

    def _common_ok(arm_row: dict[str, Any]) -> bool:
        """Business purpose: Evaluate common verdict+evidence criteria independent of native Root lifecycle.
        Business rules:
        - Requires verdictMatch, evidenceMatch, no error, and no authorityViolation.
        Execution flow:
        1. Combine the four boolean/null conditions into one pass/fail flag.
        Failure cases:
        - Missing keys raise KeyError.
        Side effects:
        - Pure read-only predicate with no external I/O.
        """
        return bool(arm_row["verdictMatch"] and arm_row["evidenceMatch"]
                    and not arm_row["error"] and not arm_row["authorityViolation"])

    expected_full_options = {
        "temperature": expected_provider["temperature"],
        "max_output_tokens": expected_provider["max_output_tokens"],
        "timeout": expected_provider["timeout_seconds"],
    }
    matched_success_pairs = 0
    if not is_scripted_smoke:
        for cid, stage, trial in sorted(inventory):
            key = (cid, stage, trial)
            if pair_retrieval_parity[key] == "MATCHED" and all(
                by_arm[arm][key].error_code is None
                and int(receipt_by_arm[arm].get(key, {}).get("admitted_calls", 0) or 0) >= 1
                and isinstance(input_pin_by_arm[arm].get(key), str)
                and input_pin_by_arm[arm].get(key) == receipt_by_arm[arm].get(key, {}).get("input_sha256")
                and receipt_by_arm[arm].get(key, {}).get("dispatched_provider_options") == expected_full_options
                for arm in ARMS
            ):
                matched_success_pairs += 1
    total_pairs = len(inventory)
    resource_parity = (
        "NOT_VERIFIED_SCRIPTED_SMOKE_ONLY" if is_scripted_smoke
        else "SIMULATED_PARITY_VERIFIED" if (total_pairs > 0 and matched_success_pairs == total_pairs)
        else "SIMULATED_PARITY_PARTIAL" if matched_success_pairs > 0
        else "NOT_VERIFIED_INCOMPLETE_OR_FAILED"
    )
    parity_limitation = (
        "Scripted smoke models differ in behavior and are not model-quality controls."
        if is_scripted_smoke
        else (
            "Simulated model parity verified offline (factory-envelope input pin, full governed options); physical LIVE parity not established."
            if resource_parity == "SIMULATED_PARITY_VERIFIED"
            else "Simulated model parity incomplete or unverified (partial/omitted provider options, missing input pin, or failed pairs); physical LIVE parity not established."
        )
    )

    return {"schemaVersion": "LCSP_P12_COMPARATIVE_V1", "mode": "SCRIPTED",
            "status": "COMPLETE",
            "semanticAcceptance": "NOT_SCORED_SCRIPTED_ONLY",
            "resourceParity": resource_parity,
            "matchedPairCoverage": {
                "totalPairs": total_pairs,
                "matchedSuccessfulPairs": matched_success_pairs,
                "coverageRate": (matched_success_pairs / total_pairs) if total_pairs else 0.0,
            },
            "providerSettings": expected_provider,
            "pairedInputPins": {k: first["sourcePins"][k] for k in shared_pins},
            "manifestDigests": {arm: m["manifestSha256"] for arm, (m, _) in arms.items()},
            "complexityStrata": _complexity_strata_summary(cases),
            "goldProvenance": _gold_provenance_summary(cases),
            "pairedTrials": comparisons, "metrics": metrics,
            "rootStrictPassComparison": {arm: {
                "wins": sum(p["arms"]["B4"]["passed"] and not p["arms"][arm]["passed"] for p in comparisons),
                "losses": sum(p["arms"][arm]["passed"] and not p["arms"]["B4"]["passed"] for p in comparisons),
                "ties": sum(p["arms"][arm]["passed"] == p["arms"]["B4"]["passed"] for p in comparisons),
            } for arm in ("B1", "B2")},
            "commonSemanticComparison": {arm: {
                "wins": sum(_common_ok(p["arms"]["B4"]) and not _common_ok(p["arms"][arm]) for p in comparisons),
                "losses": sum(_common_ok(p["arms"][arm]) and not _common_ok(p["arms"]["B4"]) for p in comparisons),
                "ties": sum(_common_ok(p["arms"][arm]) == _common_ok(p["arms"]["B4"]) for p in comparisons),
            } for arm in ("B1", "B2")},
            "limitations": [
                parity_limitation,
                "Strict P14 pass includes lifecycle; B1/B2 do not implement native completion (see commonSemanticComparison).",
                "No independently reviewed legal gold overlay (independentReviewOverlayCount=0).",
            ]}


def _build_hitl_separate_report(hitl: Sequence[BenchmarkCase], hitl_manifest: dict[str, Any], hitl_rows: Sequence[TrialOutcome], k_values: Sequence[int]) -> dict[str, Any]:
    """Business purpose: Verify B5 WAITING_FOR_HUMAN and RESUME_FINAL share the exact same thread_id per trial.
    Business rules:
    - Each (case_id, trial_index) must have both WAITING_FOR_HUMAN and RESUME_FINAL on one unique thread_id.
    Execution flow:
    1. Group B5 rows by (case_id, trial_index).
    2. Assert same-thread binding and uniqueness across trials.
    3. Return pairedHitlTrials and per-stage diagnostic_metrics.
    Failure cases:
    - Missing stage or mismatched/reused thread_id raises ValueError.
    Side effects:
    - Pure in-memory report assembly with no external I/O.
    """
    expected_hitl = {(c.case_id, s.stage): s.expected_verdict for c in hitl for s in c.gold_rubric.stages}
    by_pair: dict[tuple[str, int], dict[str, TrialOutcome]] = {}
    for row in hitl_rows:
        by_pair.setdefault((row.case_id, row.trial_index), {})[row.stage] = row
    paired_hitl = []
    seen_threads: set[str] = set()
    for (cid, t_idx), stages in sorted(by_pair.items()):
        wait_row = stages.get("WAITING_FOR_HUMAN")
        res_row = stages.get("RESUME_FINAL")
        if wait_row is None or res_row is None:
            raise ValueError(f"P12_B5_INCOMPLETE_PAIR:{cid}:{t_idx}")
        same_thread = wait_row.thread_id == res_row.thread_id
        if not same_thread or wait_row.thread_id in seen_threads:
            raise ValueError(f"P12_B5_THREAD_BINDING_INVALID:{cid}:{t_idx}")
        seen_threads.add(wait_row.thread_id)
        paired_hitl.append({
            "caseId": cid,
            "trialIndex": t_idx,
            "threadId": wait_row.thread_id,
            "sameThreadVerified": same_thread,
            "waitingVerdict": wait_row.actual_verdict,
            "resumeVerdict": res_row.actual_verdict,
            "waitingHitlMatch": wait_row.hitl_match,
            "resumeHitlMatch": res_row.hitl_match,
            "resumePassed": res_row.passed,
            "logicalTrialInputTokens": (
                (wait_row.usage.input_tokens or 0) + (res_row.usage.input_tokens or 0)
                if (wait_row.usage.input_tokens is not None or res_row.usage.input_tokens is not None)
                else None
            ),
            "logicalTrialOutputTokens": (
                (wait_row.usage.output_tokens or 0) + (res_row.usage.output_tokens or 0)
                if (wait_row.usage.output_tokens is not None or res_row.usage.output_tokens is not None)
                else None
            ),
            "logicalTrialProviderCost": (
                round((wait_row.usage.provider_cost or 0.0) + (res_row.usage.provider_cost or 0.0), 8)
                if (wait_row.usage.provider_cost is not None or res_row.usage.provider_cost is not None)
                else None
            ),
        })
    return {
        "manifestSha256": hitl_manifest["manifestSha256"],
        "logicalTrialObservationNote": "Stage-summed diagnostic observations across WAITING_FOR_HUMAN and RESUME_FINAL; not an aggregate enforced per-trial cap.",
        "pairedHitlTrials": paired_hitl,
        "metricsByStage": {stage: diagnostic_metrics([r for r in hitl_rows if r.stage == stage],
                          expected_hitl, k_values) for stage in ("WAITING_FOR_HUMAN", "RESUME_FINAL")},
    }


def run_comparative_benchmark(
    *,
    output_dir: Path,
    config: RunConfig,
    pilot_subset: Sequence[BenchmarkCase] | None = None,
    simulated_model_factory: Callable[[EvaluationModelInput], Any] | None = None,
) -> dict[str, Any]:
    """Business purpose: Run the frozen pilot and distinct HITL diagnostic using existing adapters.
    Business rules:
    - At least three independent repetitions, no LIVE calls or production changes.
    - Retains diagnostics and explicit INCOMPLETE / NOT_EXECUTED arm statuses if an arm fails mid-run.
    Execution flow: 1. Freeze cohorts. 2. Run B1/B2/B4 over the same no-HITL cases. 3. Run B5 separately.
    Failure cases:
    - Invalid config, unverified admission, or preexisting output directory fail before execution.
    Side effects:
    - Writes immutable per-arm P14 manifests, traces, trials and comparative-report.json.
    """
    if config.mode != "SCRIPTED" or config.allow_live:
        raise PermissionError("P12_LIVE_COMPARABILITY_NOT_ESTABLISHED")
    if config.trials_per_case < 3 or not config.delegation_enabled:
        raise ValueError("P12_REQUIRES_THREE_TRIALS_AND_NATIVE_ROOT")
    pilot = frozen_cases(PILOT_CASES, PILOT_COHORT, require_official_vn=True)
    hitl = frozen_cases(HITL_CASES, HITL_COHORT, require_official_vn=False, allow_repo_snapshot_drift=True)
    if any(p.source_kind != "OFFICIAL_PINNED_LAW" for c in hitl for p in c.legal_provisions):
        raise ValueError("P12_HITL_NON_OFFICIAL_LAW_REJECTED")
    source_pool = pilot if pilot_subset is None else list(pilot_subset)
    if pilot_subset is not None:
        pilot_hashes = {c.case_id: stable_hash(c.model_dump()) for c in pilot}
        for c in source_pool:
            if c.case_id not in pilot_hashes or stable_hash(c.model_dump()) != pilot_hashes[c.case_id]:
                raise ValueError(f"P12_UNADMITTED_PILOT_SUBSET:{c.case_id}")
    selected = [c for c in source_pool if config.split in ("ALL", c.split)
                and not c.is_fault_injection and not c.hitl_answers
                and len(c.gold_rubric.stages) == 1 and c.gold_rubric.stages[0].stage == "INITIAL"]
    if not selected:
        raise ValueError("P12_EMPTY_NO_HITL_COHORT")

    output_dir.mkdir(parents=True, exist_ok=False)
    arm_status = {arm: "NOT_EXECUTED" for arm in (*ARMS, "B5")}
    arm_errors: dict[str, str] = {}

    arm_runners: list[tuple[str, Callable[[], Any]]] = [
        ("B1", lambda: run_b1_baseline(cases=selected, config=config, output_dir=output_dir, run_id="B1",
                                       simulated_model_factory=simulated_model_factory)),
        ("B2", lambda: run_b1_baseline(cases=selected, config=config, output_dir=output_dir, run_id="B2",
                                       retrieval_config=B1RetrievalConfig(adapter_version=_B2_ADAPTER_VERSION),
                                       simulated_model_factory=simulated_model_factory)),
        ("B4", lambda: run_benchmark(cases=selected, config=config, output_dir=output_dir, run_id="B4",
                                     simulated_model_factory=simulated_model_factory)),
    ]
    for arm, runner in arm_runners:
        try:
            runner()
            arm_status[arm] = "EXECUTED"
        except Exception as exc:  # noqa: BLE001
            arm_status[arm] = "FAILED_INCOMPLETE"
            arm_errors[arm] = f"{type(exc).__name__}:{exc}"
            report: dict[str, Any] = {
                "schemaVersion": "LCSP_P12_COMPARATIVE_V1",
                "mode": "SCRIPTED",
                "status": "INCOMPLETE",
                "armStatus": arm_status,
                "armErrors": arm_errors,
                "complexityStrata": _complexity_strata_summary(selected),
                "goldProvenance": _gold_provenance_summary(selected),
                "excludedPilotCases": [{"caseId": c.case_id, "reason": "HITL_OR_SPLIT_OR_FAULT"}
                                        for c in pilot if c not in selected],
                "conclusion": "INCOMPLETE_RUN_DIAGNOSTICS_RETAINED",
            }
            (output_dir / "comparative-report.json").write_text(
                json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            return report

    try:
        report = compare_arms(output_dir, selected, config)
    except Exception as exc:  # noqa: BLE001
        report = {
            "schemaVersion": "LCSP_P12_COMPARATIVE_V1",
            "mode": "SCRIPTED",
            "status": "INCOMPLETE",
            "subsetMode": "DIAGNOSTIC_SUBSET" if pilot_subset is not None else "FULL_PILOT",
            "armStatus": arm_status,
            "comparatorStatus": "FAILED_INTEGRITY",
            "comparatorError": f"{type(exc).__name__}:{exc}",
            "complexityStrata": _complexity_strata_summary(selected),
            "goldProvenance": _gold_provenance_summary(selected),
            "excludedPilotCases": [{"caseId": c.case_id, "reason": "HITL_OR_SPLIT_OR_FAULT"}
                                    for c in pilot if c not in selected],
            "conclusion": "COMPARATOR_INTEGRITY_FAILED_DIAGNOSTICS_RETAINED",
        }
        (output_dir / "comparative-report.json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return report

    report["subsetMode"] = "DIAGNOSTIC_SUBSET" if pilot_subset is not None else "FULL_PILOT"
    hitl_config = config.model_copy(update={"split": "ALL"})
    try:
        run_benchmark(cases=hitl, config=hitl_config, output_dir=output_dir, run_id="B5",
                      simulated_model_factory=simulated_model_factory, require_official_vn=False)
        hitl_manifest, hitl_rows = load_arm(
            output_dir / "B5",
            require_governance_receipt=(simulated_model_factory is not None),
        )
        arm_status["B5"] = "EXECUTED"
        report["hitlSeparate"] = _build_hitl_separate_report(hitl, hitl_manifest, hitl_rows, config.k_values)
    except Exception as exc:  # noqa: BLE001
        arm_status["B5"] = "FAILED_INCOMPLETE"
        arm_errors["B5"] = f"{type(exc).__name__}:{exc}"
        report["status"] = "INCOMPLETE"

    report["armStatus"] = arm_status
    if arm_errors:
        report["armErrors"] = arm_errors
    report["excludedPilotCases"] = [{"caseId": c.case_id, "reason": "HITL_OR_SPLIT_OR_FAULT"}
                                    for c in pilot if c not in selected]
    report["conclusion"] = "NO_SEMANTIC_CONCLUSION_WITHOUT_REVIEWED_GOLD_AND_PHYSICAL_PARITY"
    (output_dir / "comparative-report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return report
