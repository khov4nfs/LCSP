"""Deterministic pass^k scorer, typed evidence verifier, and JSON/CSV/P15 reporter.

Implements tau-bench pass^k = C(c, k) / C(n, k) averaged across eligible cases
(n >= k; 0 when c < k), never pass@k or (pass^1)^k. Enforces typed evidence
provenance, complete trial inventory verification, trace file digest checks,
and fail-closed P15 review binding. Decision-error accounting reports wrong
commits and abstention quality next to pass^k; it is measurement only and never
changes a trial's passed/verdict_match grade.
"""
from __future__ import annotations

import csv
import json
import math
from collections.abc import Iterable, Mapping, Sequence
from hashlib import sha256
from pathlib import Path
from typing import Any, Literal, get_args

from evals.benchmark_schema import (
    CaseVerdict,
    EvaluationCohort,
    GoldEvidenceCriterion,
    ManualReviewRecord,
    StageExpectation,
    TrialOutcome,
    TrialUsage,
)
from evals.run_manifest import stable_hash


def compute_case_pass_pow_k(n: int, c: int, k: int) -> float | None:
    """Business purpose: Compute tau-bench pass^k reliability for a single case.

    Business rules:
    - Uses exact combinatorics C(c, k) / C(n, k) rather than pass@k or (pass^1)^k.
    - Returns None when n < k so callers exclude ineligible cases from the denominator.
    - Returns 0.0 when n >= k and c < k.

    Execution flow:
    1. Validate non-negative counts and positive k.
    2. Return None if n < k, 0.0 if c < k, else math.comb(c, k) / math.comb(n, k).

    Failure cases:
    - Raises ValueError on negative counts, c > n, or k < 1.

    Side effects:
    - Pure mathematical computation.
    """
    if k < 1 or n < 0 or c < 0 or c > n:
        raise ValueError(f"INVALID_PASS_POW_K_INPUTS: n={n}, c={c}, k={k}")
    if n < k:
        return None
    if c < k:
        return 0.0
    return math.comb(c, k) / math.comb(n, k)


def compute_pass_pow_k_summary(
    outcomes: Sequence[TrialOutcome],
    k_values: Sequence[int] = (1, 3, 5),
) -> dict[str, dict[str, Any]]:
    """Business purpose: Aggregate per-case pass^k across a cohort of trials.

    Business rules:
    - Groups trials by (case_id, stage) so WAITING_FOR_HUMAN and RESUME_FINAL
      stages are never conflated into a single pass count (AC2).
    - Excludes cases with fewer than k trials from that k's denominator and
      records the exact denominator alongside the score.

    Execution flow:
    1. Group TrialOutcome items by (case_id, stage).
    2. For each k in k_values, compute per-case pass^k for eligible units (n >= k).
    3. Return mean pass^k and exact eligible denominator per k.

    Failure cases:
    - Invalid k_values propagate ValueError from compute_case_pass_pow_k.

    Side effects:
    - Pure aggregation; no I/O.
    """
    grouped: dict[tuple[str, str], list[TrialOutcome]] = {}
    for outcome in outcomes:
        grouped.setdefault((outcome.case_id, outcome.stage), []).append(outcome)

    summary: dict[str, dict[str, Any]] = {}
    for k in sorted(set(k_values)):
        scores: list[float] = []
        for unit_outcomes in grouped.values():
            n = len(unit_outcomes)
            c = sum(1 for item in unit_outcomes if item.passed)
            score = compute_case_pass_pow_k(n, c, k)
            if score is not None:
                scores.append(score)
        key = f"pass^{k}"
        summary[key] = {
            "k": k,
            "score": round(sum(scores) / len(scores), 6) if scores else None,
            "eligibleUnits": len(scores),
            "totalUnits": len(grouped),
        }
    return summary


# Verdicts that withhold a decision; every other CaseVerdict commits the auditor to one.
NON_COMMIT_VERDICTS: frozenset[str] = frozenset({"WAITING_FOR_HUMAN", "BLOCKED", "UNRESOLVED"})
COMMIT_VERDICTS: frozenset[str] = frozenset(get_args(CaseVerdict)) - NON_COMMIT_VERDICTS
_ALL_VERDICTS: frozenset[str] = COMMIT_VERDICTS | NON_COMMIT_VERDICTS

# Mutually exclusive outcomes of comparing one gold verdict with one observed verdict.
DecisionErrorClass = Literal[
    "CORRECT_COMMIT",
    "MISSED_VIOLATION",
    "FALSE_ALARM",
    "WRONGLY_OUT_OF_SCOPE",
    "WRONGLY_IN_SCOPE",
    "MISSED_ABSTENTION",
    "OVER_ABSTENTION",
    "CORRECT_ABSTENTION",
]
# Gold verdicts for which each class is reachable: the denominator of that class's rate.
# The key order is the report's class order.
_DECISION_CLASS_OPPORTUNITIES: dict[DecisionErrorClass, frozenset[str]] = {
    "CORRECT_COMMIT": COMMIT_VERDICTS,
    "MISSED_VIOLATION": frozenset({"APPLICABLE_NON_COMPLIANT"}),
    "FALSE_ALARM": frozenset({"APPLICABLE_COMPLIANT"}),
    "WRONGLY_OUT_OF_SCOPE": frozenset({"APPLICABLE_COMPLIANT", "APPLICABLE_NON_COMPLIANT"}),
    "WRONGLY_IN_SCOPE": frozenset({"NOT_APPLICABLE"}),
    "MISSED_ABSTENTION": NON_COMMIT_VERDICTS,
    "OVER_ABSTENTION": COMMIT_VERDICTS,
    "CORRECT_ABSTENTION": NON_COMMIT_VERDICTS,
}
# Committed verdicts that contradict the gold; the wrong-commit headline rolls these up.
_WRONG_COMMIT_CLASSES: tuple[DecisionErrorClass, ...] = (
    "MISSED_VIOLATION",
    "FALSE_ALARM",
    "WRONGLY_OUT_OF_SCOPE",
    "WRONGLY_IN_SCOPE",
    "MISSED_ABSTENTION",
)


def classify_decision_error(expected: str, observed: str) -> DecisionErrorClass:
    """Business purpose: Judge what one verdict comparison says about decision quality, separating
    wrong commits from abstention behaviour, which exact-match grading folds into a single failure.

    Business rules:
    - WAITING_FOR_HUMAN, BLOCKED and UNRESOLVED withhold a decision; every other CaseVerdict commits one.
    - A gold verdict that withholds means the auditor must not commit: committing is MISSED_ABSTENTION and
      withholding is CORRECT_ABSTENTION. This includes the HITL pause (gold WAITING_FOR_HUMAN), which is
      never OVER_ABSTENTION at any stage.
    - A gold commit that was withheld is OVER_ABSTENTION.
    - Among committed verdicts that differ from the gold, COMPLIANT where NON_COMPLIANT was expected is
      MISSED_VIOLATION and the reverse is FALSE_ALARM; NOT_APPLICABLE where an applicable verdict was
      expected is WRONGLY_OUT_OF_SCOPE and the reverse is WRONGLY_IN_SCOPE.
    - Identical committed verdicts are CORRECT_COMMIT, so every verdict pair has exactly one class.

    Execution flow:
    1. Reject any verdict outside the existing CaseVerdict set.
    2. Branch on whether the gold verdict withholds a decision.
    3. For a gold commit, classify withholding, an exact match, or the kind of wrong commit.

    Failure cases:
    - Raises ValueError INVALID_DECISION_VERDICT when either verdict is not a CaseVerdict value, so a typo
      is never silently scored as a decision.

    Side effects:
    - None: pure, provider-free comparison of two strings.
    """
    if expected not in _ALL_VERDICTS or observed not in _ALL_VERDICTS:
        raise ValueError(f"INVALID_DECISION_VERDICT: expected={expected!r}, observed={observed!r}")
    if expected in NON_COMMIT_VERDICTS:
        return "CORRECT_ABSTENTION" if observed in NON_COMMIT_VERDICTS else "MISSED_ABSTENTION"
    if observed in NON_COMMIT_VERDICTS:
        return "OVER_ABSTENTION"
    if observed == expected:
        return "CORRECT_COMMIT"
    if observed == "NOT_APPLICABLE":
        return "WRONGLY_OUT_OF_SCOPE"
    if expected == "NOT_APPLICABLE":
        return "WRONGLY_IN_SCOPE"
    return "MISSED_VIOLATION" if observed == "APPLICABLE_COMPLIANT" else "FALSE_ALARM"


def _decision_rate_row(count: int, opportunities: int) -> dict[str, Any]:
    """Business purpose: Report a decision-error count with its exact denominator and rate.

    Business rules:
    - The rate is None, never 0.0, when no trial could have produced the outcome, so a cohort without
      real violations cannot claim a perfect missed-violation record.

    Execution flow:
    1. Divide the count by the opportunities when any exist, rounded like every other report rate.

    Failure cases:
    - None; a zero denominator yields a null rate instead of raising.

    Side effects:
    - Pure computation; no I/O.
    """
    return {
        "count": count,
        "opportunities": opportunities,
        "rate": round(count / opportunities, 6) if opportunities else None,
    }


def _csv_rate(rate: float | None) -> str:
    """Business purpose: Render a decision-error rate as a CSV cell without inventing a value.

    Business rules:
    - A null rate (no trial could have produced the outcome) stays blank, as pass^k does for ineligible units.

    Execution flow:
    1. Format a present rate with six decimals like the pass^k columns, otherwise return an empty cell.

    Failure cases:
    - None; an absent rate maps to an empty string instead of raising.

    Side effects:
    - Pure formatting; no I/O.
    """
    return "" if rate is None else f"{rate:.6f}"


def _decision_error_block(outcomes: Sequence[TrialOutcome]) -> dict[str, Any]:
    """Business purpose: Count wrong commits and abstention outcomes for one group of trials.

    Business rules:
    - Errored trials (error_code set) are excluded: their observed verdict is a synthetic UNRESOLVED
      from a crashed run, not a decision, and counting it would fake correct abstentions.
    - Trials without a recorded gold verdict (legacy artifacts) or with an observed verdict outside
      CaseVerdict are excluded and counted by reason, so classified plus excluded equals total.
    - Each class rate uses only the trials whose gold verdict made that class reachable.
    - Wrong commits roll up every committed verdict that contradicts the gold, over all classified trials.

    Execution flow:
    1. Exclude errored, unlabelled and unrecognised trials, counting each reason.
    2. Classify every remaining trial and tally its class and the classes reachable for its gold verdict.
    3. Return totals, per-class counts with denominators and rates, and the wrong-commit rollup.

    Failure cases:
    - None; unclassifiable trials are reported as exclusions instead of raising.

    Side effects:
    - Pure aggregation; no I/O.
    """
    counts: dict[str, int] = {name: 0 for name in _DECISION_CLASS_OPPORTUNITIES}
    opportunities: dict[str, int] = dict(counts)
    excluded = {"ERRORED": 0, "MISSING_EXPECTED_VERDICT": 0, "UNRECOGNIZED_OBSERVED_VERDICT": 0}
    classified = 0
    for item in outcomes:
        if item.error_code is not None:
            excluded["ERRORED"] += 1
        elif item.expected_verdict is None:
            excluded["MISSING_EXPECTED_VERDICT"] += 1
        elif item.actual_verdict not in _ALL_VERDICTS:
            excluded["UNRECOGNIZED_OBSERVED_VERDICT"] += 1
        else:
            classified += 1
            counts[classify_decision_error(item.expected_verdict, item.actual_verdict)] += 1
            for name, gold_verdicts in _DECISION_CLASS_OPPORTUNITIES.items():
                if item.expected_verdict in gold_verdicts:
                    opportunities[name] += 1
    return {
        "totalTrials": len(outcomes),
        "classifiedTrials": classified,
        "excludedTrials": excluded,
        "classes": {name: _decision_rate_row(counts[name], opportunities[name]) for name in counts},
        "wrongCommits": _decision_rate_row(sum(counts[name] for name in _WRONG_COMMIT_CLASSES), classified),
    }


def compute_decision_error_summary(outcomes: Sequence[TrialOutcome]) -> dict[str, Any]:
    """Business purpose: Show wrong commits and abstention quality next to pass^k, overall and per
    decision category, so a regression is judged by the kind of mistake and not only by exact match.

    Business rules:
    - Categories come only from labelled gold stages (StageExpectation.decision_category); trials
      without one are counted as uncategorized and never relabelled.
    - The per-category blocks use the same exclusions and rate definitions as the overall block.
    - Passing or failing a trial is never changed by this accounting.

    Execution flow:
    1. Build the overall decision-error block for all trials.
    2. Group labelled trials by decision category and build one block per category.
    3. Count the unlabelled trials so category totals reconcile with the overall total.

    Failure cases:
    - None; legacy or errored trials are reported as exclusions rather than failing the report.

    Side effects:
    - Pure aggregation; no I/O.
    """
    by_category: dict[str, list[TrialOutcome]] = {}
    for item in outcomes:
        if item.decision_category is not None:
            by_category.setdefault(item.decision_category, []).append(item)
    return {
        **_decision_error_block(outcomes),
        "byDecisionCategory": {category: _decision_error_block(group) for category, group in sorted(by_category.items())},
        "uncategorizedTrials": sum(1 for item in outcomes if item.decision_category is None),
    }


def verify_evidence_integrity(
    *,
    required_refs: Iterable[str],
    observed_refs: Iterable[str],
    observed_evidence_records: Mapping[str, Mapping[str, Any]] | None,
    required_criteria: Sequence[GoldEvidenceCriterion] = (),
    decision_referenced_ids: Iterable[str] | None = None,
    expected_repo_id: str | None = None,
    expected_commit_sha: str | None = None,
    repo_fixture_root: Path | None = None,
) -> bool:
    """Business purpose: Independently verify typed evidence provenance and semantic content criteria.

    Business rules:
    - Every required reference must appear in observed_refs.
    - Every observed or decision-referenced ID must exist in observed_evidence_records
      and satisfy type-specific provenance (REPOSITORY_SOURCE, LEGAL_PROVISION, HUMAN_CONFIRMED_FACT).
    - When required_criteria is non-empty, each criterion must be satisfied by at least
      one verified record matching path, span coverage, and required_text_substrings.

    Execution flow:
    1. Check required_refs subset and union with decision_referenced_ids.
    2. Validate each record against its evidenceType provenance contract and cache excerpts.
    3. Verify every GoldEvidenceCriterion against verified records and source excerpts.

    Failure cases:
    - Missing fields, snapshot/commit mismatch, missing file, line/hash mismatch,
      or unmet GoldEvidenceCriterion returns False.

    Side effects:
    - Reads pinned fixture files (read-only) when repo_fixture_root is provided.
    """
    observed_set = set(observed_refs)
    # Only enforce sequential required_refs when no semantic GoldEvidenceCriterion is defined.
    if not required_criteria:
        required_set = set(required_refs)
        if not required_set.issubset(observed_set):
            return False
    all_to_verify = set(observed_set)
    decision_set: set[str] | None = None
    if decision_referenced_ids is not None:
        decision_set = set(decision_referenced_ids)
        if not decision_set.issubset(observed_set):
            return False
        all_to_verify.update(decision_set)
    if not all_to_verify and not required_criteria:
        return True
    if observed_evidence_records is None:
        return False

    excerpts: dict[str, str] = {}
    for ref_id in all_to_verify:
        record = observed_evidence_records.get(ref_id)
        if not isinstance(record, Mapping):
            return False
        ev_type = record.get("evidenceType")
        if ev_type == "REPOSITORY_SOURCE":
            if expected_repo_id is not None and record.get("repositoryId") != expected_repo_id:
                return False
            if expected_commit_sha is not None and record.get("commitSha") != expected_commit_sha:
                return False
            rel_path = record.get("path")
            start_line = record.get("start_line")
            end_line = record.get("end_line")
            content_sha = record.get("contentSha256")
            if (
                not isinstance(rel_path, str) or not rel_path
                or not isinstance(start_line, int) or not isinstance(end_line, int)
                or start_line < 1 or end_line < start_line
                or not isinstance(content_sha, str) or len(content_sha) != 64
            ):
                return False
            if repo_fixture_root is not None:
                resolved_root = repo_fixture_root.resolve()
                target = (resolved_root / rel_path).resolve()
                if not target.is_relative_to(resolved_root) or not target.is_file():
                    return False
                lines = target.read_text(encoding="utf-8").splitlines()
                if end_line > len(lines):
                    return False
                excerpt = "\n".join(lines[start_line - 1:end_line])
                if sha256(excerpt.encode("utf-8")).hexdigest() != content_sha:
                    return False
                excerpts[ref_id] = excerpt
        elif ev_type == "LEGAL_PROVISION":
            if (
                not isinstance(record.get("documentId"), str) or not record.get("documentId")
                or not isinstance(record.get("locator"), str) or not record.get("locator")
                or not isinstance(record.get("contentSha256"), str) or len(record["contentSha256"]) != 64
            ):
                return False
            excerpts[ref_id] = str(record.get("content") or "")
        elif ev_type == "HUMAN_CONFIRMED_FACT":
            if (
                not isinstance(record.get("requestId"), str) or not record.get("requestId")
                or not isinstance(record.get("answer") or record.get("statement"), str)
                or not isinstance(record.get("caseRevision"), int)
                or record.get("status") != "RESOLVED"
            ):
                return False
            excerpts[ref_id] = str(record.get("answer") or record.get("statement") or "")
        elif ev_type == "SEARCH_COVERAGE":
            if (
                (expected_repo_id is not None and record.get("repositoryId") != expected_repo_id)
                or (expected_commit_sha is not None and record.get("commitSha") != expected_commit_sha)
                or not isinstance(record.get("scopes"), list)
                or not record.get("scopes")
            ):
                return False
            excerpts[ref_id] = json.dumps(
                {"scopes": record.get("scopes"), "knownGaps": record.get("knownGaps", [])},
                ensure_ascii=False,
            )
        else:
            return False

    # When a decision actually cited references, semantic criteria must be met by those cited refs.
    criterion_pool = decision_set if (decision_set is not None and len(decision_set) > 0) else all_to_verify
    for crit in required_criteria:
        matched = False
        for ref_id in criterion_pool:
            rec = observed_evidence_records[ref_id]
            if rec.get("evidenceType") != crit.evidence_type:
                continue
            if crit.path is not None and rec.get("path") != crit.path:
                continue
            if crit.required_span is not None:
                req_start, req_end = crit.required_span
                s_line, e_line = rec.get("start_line"), rec.get("end_line")
                if not isinstance(s_line, int) or not isinstance(e_line, int):
                    continue
                if s_line > req_start or e_line < req_end:
                    continue
            text_blob = excerpts.get(ref_id, "")
            if crit.required_text_substrings and repo_fixture_root is not None:
                if not all(sub in text_blob for sub in crit.required_text_substrings):
                    continue
            matched = True
            break
        if not matched:
            return False
    return True


def grade_trial(
    *,
    run_id: str,
    case_id: str,
    trial_index: int,
    thread_id: str,
    mode: str,
    split: str,
    evaluation_cohort: EvaluationCohort = "LEGAL_SEMANTIC",
    expectation: StageExpectation,
    is_negative_control: bool,
    is_fault_injection: bool,
    observed_lifecycle_state: str,
    observed_verdict: str,
    observed_evidence_refs: Iterable[str],
    observed_hitl_state: str,
    observed_persisted_state: dict[str, Any],
    authority_violation: bool,
    authority_gate_tested: bool = False,
    completion_gate_tested: bool = False,
    tested_invariants: Iterable[str] = (),
    rule_set_version_id: str | None = None,
    observed_evidence_records: Mapping[str, Mapping[str, Any]] | None = None,
    decision_referenced_ids: Iterable[str] | None = None,
    expected_repo_id: str | None = None,
    expected_commit_sha: str | None = None,
    repo_fixture_root: Path | None = None,
    graph_executed: bool = False,
    checkpoint_id: str | None = None,
    injected_fault_observed: bool = False,
    recovery_observed: bool = False,
    error_code: str | None = None,
    error_message: str | None = None,
    latency_ms: float = 0.0,
    usage: TrialUsage | None = None,
    trace_path: str | None = None,
    trace_sha256: str | None = None,
) -> TrialOutcome:
    """Business purpose: Grade one independent trial against stage-level gold criteria (AC2).

    Business rules:
    - PASS requires verdict, typed evidence provenance, HITL state, persisted
      backend state, and lifecycle state to match AND zero authority violations.
    - SCRIPTED and LIVE modes require graph_executed=True; fault-injection trials in
      SCRIPTED/LIVE modes require injected_fault_observed and recovery_observed.
    - A trial stopping at WAITING_FOR_HUMAN only passes a WAITING_FOR_HUMAN stage.
    - The gold verdict and decision category are recorded on the outcome for decision-error accounting
      but never influence PASS.

    Execution flow:
    1. Verify verdict, typed evidence provenance, HITL state, and persisted state.
    2. Enforce lifecycle alignment, graph execution, and fault-recovery requirements.
    3. Require zero authority violations and no unhandled error_code for PASS.

    Failure cases:
    - Any mismatch, unverified evidence, missing graph execution, or authority violation yields passed=False.

    Side effects:
    - Pure grading (reads pinned fixture files only if repo_fixture_root is passed).
    """
    verdict_match = observed_verdict == expectation.expected_verdict
    evidence_match = verify_evidence_integrity(
        required_refs=expectation.required_evidence_refs,
        observed_refs=observed_evidence_refs,
        observed_evidence_records=observed_evidence_records,
        required_criteria=expectation.required_evidence_criteria,
        decision_referenced_ids=decision_referenced_ids,
        expected_repo_id=expected_repo_id,
        expected_commit_sha=expected_commit_sha,
        repo_fixture_root=repo_fixture_root,
    )
    hitl_match = observed_hitl_state == expectation.expected_hitl_state
    persisted_state_match = all(
        observed_persisted_state.get(key) == val
        for key, val in expectation.expected_persisted_state.items()
    )
    lifecycle_match = observed_lifecycle_state == expectation.expected_lifecycle_state

    if observed_lifecycle_state == "WAITING_FOR_HUMAN" and expectation.stage != "WAITING_FOR_HUMAN":
        lifecycle_match = False

    execution_ok = True
    if mode in {"SCRIPTED", "LIVE"}:
        if not graph_executed:
            execution_ok = False
        if is_fault_injection and not (injected_fault_observed and recovery_observed):
            execution_ok = False

    passed = (
        verdict_match
        and evidence_match
        and hitl_match
        and persisted_state_match
        and lifecycle_match
        and execution_ok
        and not authority_violation
        and error_code is None
    )

    return TrialOutcome(
        run_id=run_id,
        case_id=case_id,
        trial_index=trial_index,
        thread_id=thread_id,
        mode=mode,  # type: ignore[arg-type]
        split=split,  # type: ignore[arg-type]
        evaluation_cohort=evaluation_cohort,
        stage=expectation.stage,
        is_negative_control=is_negative_control,
        is_fault_injection=is_fault_injection,
        passed=passed,
        verdict_match=verdict_match,
        evidence_match=evidence_match,
        hitl_match=hitl_match,
        persisted_state_match=persisted_state_match,
        authority_violation=authority_violation,
        authority_gate_tested=authority_gate_tested,
        completion_gate_tested=completion_gate_tested,
        tested_invariants=tuple(sorted(set(tested_invariants))),
        rule_set_version_id=rule_set_version_id,
        graph_executed=graph_executed,
        checkpoint_id=checkpoint_id,
        injected_fault_observed=injected_fault_observed,
        recovery_observed=recovery_observed,
        lifecycle_state=observed_lifecycle_state,
        actual_verdict=observed_verdict,
        expected_verdict=expectation.expected_verdict,
        decision_category=expectation.decision_category,
        error_code=error_code,
        error_message=error_message,
        latency_ms=latency_ms,
        usage=usage or TrialUsage(),
        trace_path=trace_path,
        trace_sha256=trace_sha256,
        persisted_state_snapshot=dict(observed_persisted_state),
    )


def _latency_stats(latencies: Sequence[float]) -> dict[str, float | None]:
    """Business purpose: Compute bounded latency summary statistics for a trial cohort.

    Business rules:
    - Empty cohorts return explicit None values rather than fabricating zero latency.

    Execution flow:
    1. Sort observed latencies and extract min, mean, p50, p95, and max.

    Failure cases:
    - None; empty input yields null fields.

    Side effects:
    - Pure computation; no I/O.
    """
    if not latencies:
        return {"minMs": None, "meanMs": None, "p50Ms": None, "p95Ms": None, "maxMs": None}
    ordered = sorted(latencies)
    n = len(ordered)
    p50_idx = min(n - 1, int(0.50 * (n - 1)))
    p95_idx = min(n - 1, int(0.95 * (n - 1)))
    return {
        "minMs": round(ordered[0], 3),
        "meanMs": round(sum(ordered) / n, 3),
        "p50Ms": round(ordered[p50_idx], 3),
        "p95Ms": round(ordered[p95_idx], 3),
        "maxMs": round(ordered[-1], 3),
    }


def _usage_totals(outcomes: Sequence[TrialOutcome]) -> dict[str, Any]:
    """Business purpose: Aggregate token, cost, and attempt usage without fabricating unbilled cost.

    Business rules:
    - Separates physicalAttempts (real provider calls), simulatedProviderCalls,
      scriptedInvocations, and logicalTrials.

    Execution flow:
    1. Sum attempt counters and non-null token/cost fields.

    Failure cases:
    - None; empty input yields zero attempts and null token/cost fields.

    Side effects:
    - Pure computation; no I/O.
    """
    input_tokens = [o.usage.input_tokens for o in outcomes if o.usage.input_tokens is not None]
    cached_tokens = [o.usage.cached_input_tokens for o in outcomes if o.usage.cached_input_tokens is not None]
    output_tokens = [o.usage.output_tokens for o in outcomes if o.usage.output_tokens is not None]
    costs = [o.usage.provider_cost for o in outcomes if o.usage.provider_cost is not None]
    currencies = sorted({o.usage.cost_currency for o in outcomes if o.usage.cost_currency})
    return {
        "logicalTrials": len(outcomes),
        "scriptedInvocations": sum(o.usage.scripted_invocations for o in outcomes),
        "simulatedProviderCalls": sum(o.usage.simulated_provider_calls for o in outcomes),
        "physicalAttempts": sum(o.usage.physical_attempts for o in outcomes),
        "physicalAttemptsVerified": all(o.usage.physical_attempts_verified for o in outcomes) if outcomes else False,
        "unverifiedCallbackCalls": sum(o.usage.unverified_callback_calls for o in outcomes),
        "failedAttempts": sum(o.usage.failed_attempts for o in outcomes),
        "inputTokens": sum(input_tokens) if input_tokens else None,
        "cachedInputTokens": sum(cached_tokens) if cached_tokens else None,
        "outputTokens": sum(output_tokens) if output_tokens else None,
        "providerCost": round(sum(costs), 6) if costs else None,
        "costCurrencies": currencies,
    }


def _cohort_metrics(outcomes: Sequence[TrialOutcome], k_values: Sequence[int]) -> dict[str, Any]:
    """Business purpose: Compute pass^k, decision errors, failure breakdown, latency, and usage for one cohort.

    Business rules:
    - Separates authority violations from rubric mismatches in failure counts.
    - Reports wrong commits and abstention quality (decisionErrors) next to pass^k without changing it.

    Execution flow:
    1. Tally failures by error code or authority violation.
    2. Compute pass^k, decision-error accounting, latency stats, and usage totals.

    Failure cases:
    - Invalid k_values propagate ValueError.

    Side effects:
    - Pure computation; no I/O.
    """
    failures_by_code: dict[str, int] = {}
    for item in outcomes:
        if not item.passed:
            code = item.error_code or ("AUTHORITY_VIOLATION" if item.authority_violation else "RUBRIC_MISMATCH")
            failures_by_code[code] = failures_by_code.get(code, 0) + 1
    return {
        "totalTrials": len(outcomes),
        "passedTrials": sum(1 for item in outcomes if item.passed),
        "failedTrials": sum(1 for item in outcomes if not item.passed),
        "authorityViolations": sum(1 for item in outcomes if item.authority_violation),
        "passPowK": compute_pass_pow_k_summary(outcomes, k_values),
        "decisionErrors": compute_decision_error_summary(outcomes),
        "failuresByCode": dict(sorted(failures_by_code.items())),
        "latency": _latency_stats([item.latency_ms for item in outcomes]),
        "usage": _usage_totals(outcomes),
    }


def _review_group_stats(reviews: Sequence[ManualReviewRecord]) -> dict[str, Any]:
    """Business purpose: Compute deterministic agreement metrics for one review subgroup.

    Business rules:
    - Empty subgroup returns count=0 and null rates.

    Execution flow:
    1. Count agreement flags and divide by total.

    Failure cases:
    - None; pure computation.

    Side effects:
    - Pure computation; no I/O.
    """
    total = len(reviews)
    if total == 0:
        return {
            "totalReviewed": 0,
            "verdictAgreementRate": None,
            "evidenceAcceptableRate": None,
            "authorityRespectedRate": None,
            "overallSemanticPassRate": None,
        }
    verdict_ok = sum(1 for r in reviews if r.human_verdict == r.agent_verdict)
    evidence_ok = sum(1 for r in reviews if r.evidence_acceptable)
    authority_ok = sum(1 for r in reviews if r.authority_respected)
    overall_ok = sum(
        1 for r in reviews
        if r.human_verdict == r.agent_verdict and r.evidence_acceptable and r.authority_respected
    )
    return {
        "totalReviewed": total,
        "verdictAgreementRate": round(verdict_ok / total, 6),
        "evidenceAcceptableRate": round(evidence_ok / total, 6),
        "authorityRespectedRate": round(authority_ok / total, 6),
        "overallSemanticPassRate": round(overall_ok / total, 6),
    }


def build_trial_metadata_map(
    manifest: Mapping[str, Any],
    outcomes: Sequence[TrialOutcome],
) -> dict[tuple[str, str, int], dict[str, Any]]:
    """Business purpose: Build canonical P15 review-binding metadata from manifest and outcomes.

    Business rules:
    - Shared by both run_benchmark() and cli.py score so review validation is identical.

    Execution flow:
    1. Extract modelRoute and instructionBundleDigest from manifest.
    2. Map every (case_id, stage, trial_index) to its binding metadata.

    Failure cases:
    - Missing optional manifest keys fall back to empty strings rather than crashing.

    Side effects:
    - Pure mapping construction; no I/O.
    """
    model_route = (manifest.get("model") or {}).get("configuredModelId") or ""
    bundle = manifest.get("instructionBundle") or {}
    bundle_digest = (
        bundle.get("enRuntimeBundleDigest")
        or bundle.get("viSourceInventoryDigest")
        or bundle.get("id")
        or ""
    )
    return {
        (o.case_id, o.stage, o.trial_index): {
            "threadId": o.thread_id,
            "traceSha256": o.trace_sha256,
            "actualVerdict": o.actual_verdict,
            "modelRoute": model_route,
            "instructionBundleDigest": bundle_digest,
            "ruleSetVersionId": o.rule_set_version_id or "",
            "evaluationCohort": o.evaluation_cohort,
        }
        for o in outcomes
    }


def score_manual_reviews(
    reviews: Sequence[ManualReviewRecord],
    *,
    expected_run_id: str | None = None,
    trial_metadata_by_key: Mapping[tuple[str, str, int], Mapping[str, Any]] | None = None,
) -> dict[str, Any]:
    """Business purpose: Compute P15 manual semantic review metrics with fail-closed trial binding.

    Business rules:
    - Fails closed if expected_run_id does not match or if the referenced
      (case_id, stage, trial_index) does not exist in trial_metadata_by_key.
    - Verifies thread_id, trace_sha256, agent_verdict, model_route,
      instruction_bundle_digest, and rule_set_version_id against recorded trial metadata.
    - Reports expertVerified and seededUnverified metrics completely separately.

    Execution flow:
    1. Validate every review's run, trial existence, thread, trace, verdict, and config bindings.
    2. Partition into expertVerified vs seededUnverified and compute metrics separately.

    Failure cases:
    - Raises ValueError on missing trial, run mismatch, thread mismatch, verdict mismatch, or trace mismatch.

    Side effects:
    - Pure computation.
    """
    for review in reviews:
        if expected_run_id is not None and review.run_id != expected_run_id:
            raise ValueError(f"MANUAL_REVIEW_RUN_MISMATCH:{review.case_id}:{review.run_id}!={expected_run_id}")
        if trial_metadata_by_key is not None:
            meta = trial_metadata_by_key.get((review.case_id, review.stage, review.trial_index))
            if meta is None:
                raise ValueError(f"MANUAL_REVIEW_TRIAL_NOT_FOUND:{review.case_id}:{review.stage}:{review.trial_index}")
            if review.thread_id != meta.get("threadId"):
                raise ValueError(f"MANUAL_REVIEW_THREAD_MISMATCH:{review.case_id}:{review.stage}:{review.trial_index}")
            if review.trace_sha256 != meta.get("traceSha256"):
                raise ValueError(f"MANUAL_REVIEW_TRACE_MISMATCH:{review.case_id}:{review.stage}:{review.trial_index}")
            if meta.get("actualVerdict") and review.agent_verdict != meta["actualVerdict"]:
                raise ValueError(f"MANUAL_REVIEW_AGENT_VERDICT_MISMATCH:{review.case_id}:{review.stage}:{review.trial_index}")
            if meta.get("modelRoute") and review.model_route != meta["modelRoute"]:
                raise ValueError(f"MANUAL_REVIEW_MODEL_MISMATCH:{review.case_id}")
            if meta.get("instructionBundleDigest") and review.instruction_bundle_digest != meta["instructionBundleDigest"]:
                raise ValueError(f"MANUAL_REVIEW_BUNDLE_MISMATCH:{review.case_id}")
            if meta.get("ruleSetVersionId") and review.rule_set_version_id != meta["ruleSetVersionId"]:
                raise ValueError(f"MANUAL_REVIEW_RULESET_MISMATCH:{review.case_id}")
            if meta.get("evaluationCohort") and meta["evaluationCohort"] != "LEGAL_SEMANTIC":
                raise ValueError(f"MANUAL_REVIEW_NON_LEGAL_COHORT:{review.case_id}:{meta['evaluationCohort']}")

    expert = [r for r in reviews if r.review_status == "EXPERT_VERIFIED"]
    seeded = [r for r in reviews if r.review_status == "SEEDED_UNVERIFIED"]
    return {
        "expertVerified": _review_group_stats(expert),
        "seededUnverified": _review_group_stats(seeded),
    }


def _resolve_trace_file(trace_path: str, base_dir: Path | None) -> Path:
    """Business purpose: Resolve a trial trace path portably across machines.

    Business rules:
    - Relative paths resolve against base_dir.
    - Missing absolute paths fall back to base_dir / 'traces' / filename if base_dir is supplied.

    Execution flow:
    1. Check candidate path directly or relative to base_dir.
    2. Fall back to base_dir / 'traces' / basename if needed.

    Failure cases:
    - Returns the unresolved Path so the caller can fail closed when missing.

    Side effects:
    - Pure path resolution; no writes.
    """
    candidate = Path(trace_path)
    if candidate.is_absolute():
        if candidate.is_file() or base_dir is None:
            return candidate
        portable = base_dir / "traces" / candidate.name
        return portable
    if base_dir is not None:
        return base_dir / candidate
    return candidate


def build_outcome_binding(outcome: TrialOutcome) -> dict[str, Any]:
    """Business purpose: Build canonical trace outcomeBinding covering all metric-affecting fields.
    Business rules:
    - Binds verdict_match, evidence_match, authority_violation, error_code, latency_ms, and usage
      alongside lifecycle/cohort flags so post-hoc mutation of trials.jsonl cannot alter metrics silently.
    Execution flow:
    1. Serialize all outcome fields that affect scoring or comparative metrics.
    Failure cases:
    - Pure mapping; never raises on a valid TrialOutcome.
    Side effects:
    - Pure read-only transformation with no external I/O.
    """
    return {
        "passed": outcome.passed,
        "actualVerdict": outcome.actual_verdict,
        "lifecycleState": outcome.lifecycle_state,
        "evaluationCohort": outcome.evaluation_cohort,
        "split": outcome.split,
        "isFaultInjection": outcome.is_fault_injection,
        "isNegativeControl": outcome.is_negative_control,
        "verdictMatch": outcome.verdict_match,
        "evidenceMatch": outcome.evidence_match,
        "hitlMatch": outcome.hitl_match,
        "persistedStateMatch": outcome.persisted_state_match,
        "authorityViolation": outcome.authority_violation,
        "errorCode": outcome.error_code,
        "latencyMs": outcome.latency_ms,
        "usage": outcome.usage.model_dump(mode="json"),
    }


def resolve_trace_file(trace_path: str, base_dir: Path | None) -> Path:
    """Business purpose: Resolve a trial trace path portably across host workspaces.
    Business rules:
    - Delegates to _resolve_trace_file so all evaluators share one canonical trace path resolver.
    Execution flow:
    1. Return _resolve_trace_file(trace_path, base_dir).
    Failure cases:
    - Pure path resolution; missing files are checked by callers.
    Side effects:
    - Pure path resolution with no writes.
    """
    return _resolve_trace_file(trace_path, base_dir)


def compute_canonical_retrieval_bundle_sha256(record: Mapping[str, Any]) -> str:
    """Business purpose: Recompute canonical thread-independent retrieval bundle digest from a validated record.
    Business rules:
    - Failed retrieval records hash only case_id, retrieval_status, and error_code (never thread_id/trial_index).
    - Successful retrieval records strip per-trial thread_id/trial_index/retrieval_config and normalize retrieval_budget.
    Execution flow:
    1. Check for B1_RETRIEVAL_OR_PROMPT_ERROR and hash canonical failure payload if present.
    2. Otherwise strip per-trial keys, normalize retrieval_budget, and return stable_hash.
    Failure cases:
    - Non-JSON-serializable values propagate TypeError.
    Side effects:
    - Pure hash computation with no external I/O.
    """
    if record.get("error_code") == "B1_RETRIEVAL_OR_PROMPT_ERROR":
        return stable_hash({
            "case_id": record.get("case_id"),
            "retrieval_status": "RETRIEVAL_OR_PROMPT_ERROR",
            "error_code": record.get("error_code"),
        })
    r_cfg = record.get("retrieval_config") or {}
    payload = {
        k: v for k, v in record.items()
        if k not in {"trial_index", "thread_id", "retrieval_config"}
    }
    if isinstance(r_cfg, Mapping) and ("top_k" in r_cfg or "max_context_chars" in r_cfg):
        payload["retrieval_budget"] = {
            "top_k": r_cfg.get("top_k"),
            "max_context_chars": r_cfg.get("max_context_chars"),
        }
    return stable_hash(payload)


def validate_run_artifacts_for_scoring(
    manifest: Mapping[str, Any],
    outcomes: Sequence[TrialOutcome],
    *,
    base_dir: Path | None = None,
    allow_incomplete: bool = False,
    require_extended_binding: bool = False,
    require_governance_receipt: bool = False,
) -> None:
    """Business purpose: Verify manifest integrity, trial inventory, modes, and trace digests (P1).

    Business rules:
    - Manifest SHA-256 must match its payload.
    - Every trial outcome must belong to manifest['runId'], share one mode, and
      have a unique (case_id, trial_index, stage) key.
    - Every outcome must include trace_path and trace_sha256, and the trace file
      must exist on disk (resolved portably via base_dir) with matching SHA-256.
    - Observed outcomes must match expectedTrialInventory; an adapter may explicitly tolerate absent
      outcomes for NOT_EXECUTED reporting, but unexpected or malformed outcomes always fail.

    Execution flow:
    1. Recompute manifestSha256 and compare with stored digest.
    2. Check run_id, duplicate keys, trace presence, and on-disk trace SHA-256.
    3. Verify trial inventory and per-trial mode; incomplete mode only tolerates absent outcomes.

    Failure cases:
    - Raises ValueError on tampering, missing trace, mode mismatch, unexpected trials, or strict-mode gaps.

    Side effects:
    - Reads on-disk trace files.
    """
    expected = manifest.get("manifestSha256")
    payload = {k: v for k, v in manifest.items() if k != "manifestSha256"}
    if not isinstance(expected, str) or expected != stable_hash(payload):
        raise ValueError("SCORING_MANIFEST_INTEGRITY_FAILED")
    run_id = manifest.get("runId")
    if not isinstance(run_id, str) or not run_id:
        raise ValueError("SCORING_MANIFEST_RUN_ID_MISSING")

    seen: set[tuple[str, int, str]] = set()
    observed_meta: dict[tuple[str, int, str], dict[str, Any]] = {}
    modes: set[str] = set()
    for item in outcomes:
        if item.run_id != run_id:
            raise ValueError(f"SCORING_CROSS_RUN_TRIAL_REJECTED:{item.run_id}!={run_id}")
        modes.add(item.mode)
        key = (item.case_id, item.trial_index, item.stage)
        if key in seen:
            raise ValueError(f"SCORING_DUPLICATE_TRIAL_REJECTED:{key}")
        seen.add(key)
        observed_meta[key] = {
            "mode": item.mode,
            "evaluationCohort": item.evaluation_cohort,
            "split": item.split,
            "isFaultInjection": item.is_fault_injection,
            "isNegativeControl": item.is_negative_control,
        }
    if len(modes) > 1:
        raise ValueError(f"SCORING_MIXED_MODES_REJECTED:{sorted(modes)}")

    expected_inv = manifest.get("expectedTrialInventory")
    if not isinstance(expected_inv, list):
        raise ValueError("SCORING_EXPECTED_INVENTORY_MISSING")

    admission_pin = (manifest.get("sourcePins") or {}).get("sourceAdmission") or manifest.get("sourceAdmission") or {}
    has_verified_official_admission = (
        isinstance(admission_pin, Mapping)
        and admission_pin.get("requiredOfficialVn") is True
        and admission_pin.get("disposition") == "OFFICIAL_VN_VERIFIED"
    )
    if not has_verified_official_admission:
        for item in outcomes:
            if item.evaluation_cohort == "LEGAL_SEMANTIC":
                raise ValueError(f"SCORING_UNVERIFIED_ADMISSION_LEGAL_COHORT_FORBIDDEN:{item.case_id}")

    expected_map = {
        (row["caseId"], int(row["trialIndex"]), row["stage"]): row
        for row in expected_inv
    }
    missing = set(expected_map) - seen
    if missing and not allow_incomplete:
        raise ValueError(f"SCORING_INCOMPLETE_TRIAL_INVENTORY:missing={len(missing)}")
    extra = seen - set(expected_map)
    if extra:
        raise ValueError(f"SCORING_UNEXPECTED_TRIALS:extra={len(extra)}")
    for key, row in expected_map.items():
        for required_field in ("mode", "evaluationCohort", "split", "isFaultInjection", "isNegativeControl"):
            if required_field not in row or row[required_field] is None:
                raise ValueError(f"SCORING_INVENTORY_PROVENANCE_MISSING:{key}:{required_field}")
        if key not in observed_meta:
            continue
        obs = observed_meta[key]
        if obs["mode"] != row["mode"]:
            raise ValueError(f"SCORING_MODE_MISMATCH:{key}:{obs['mode']}!={row['mode']}")
        if obs["evaluationCohort"] != row["evaluationCohort"]:
            raise ValueError(f"SCORING_COHORT_MISMATCH:{key}:{obs['evaluationCohort']}!={row['evaluationCohort']}")
        if obs["split"] != row["split"]:
            raise ValueError(f"SCORING_SPLIT_MISMATCH:{key}:{obs['split']}!={row['split']}")
        if obs["isFaultInjection"] != row["isFaultInjection"]:
            raise ValueError(f"SCORING_FAULT_FLAG_MISMATCH:{key}:{obs['isFaultInjection']}!={row['isFaultInjection']}")
        if obs["isNegativeControl"] != row["isNegativeControl"]:
            raise ValueError(f"SCORING_NEGATIVE_CONTROL_MISMATCH:{key}:{obs['isNegativeControl']}!={row['isNegativeControl']}")

    # Cache parsed retrieval records per retrieval file path when traces reference retrieved_evidence.jsonl.
    retrieval_records_cache: dict[Path, dict[tuple[str, int, str], dict[str, Any]]] = {}
    is_b2_component = manifest.get("component") == "agentless-b2-baseline"

    for item in outcomes:
        if not item.trace_path or not item.trace_sha256:
            raise ValueError(f"SCORING_TRACE_METADATA_MISSING:{item.case_id}:{item.stage}:{item.trial_index}")
        trace_file = _resolve_trace_file(item.trace_path, base_dir)
        if not trace_file.is_file():
            raise ValueError(f"SCORING_TRACE_FILE_MISSING:{item.case_id}:{item.stage}:{item.trial_index}")
        raw_trace = trace_file.read_bytes()
        actual_sha = sha256(raw_trace).hexdigest()
        if actual_sha != item.trace_sha256:
            raise ValueError(f"SCORING_TRACE_DIGEST_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}")
        trace_doc = json.loads(raw_trace.decode("utf-8"))
        if (
            trace_doc.get("runId") != item.run_id
            or trace_doc.get("caseId") != item.case_id
            or trace_doc.get("trialIndex") != item.trial_index
            or trace_doc.get("threadId") != item.thread_id
            or trace_doc.get("stage") != item.stage
            or trace_doc.get("mode") != item.mode
        ):
            raise ValueError(f"SCORING_TRACE_IDENTITY_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}")
        binding = trace_doc.get("outcomeBinding")
        if not isinstance(binding, Mapping) or (
            binding.get("passed") != item.passed
            or binding.get("actualVerdict") != item.actual_verdict
            or binding.get("lifecycleState") != item.lifecycle_state
            or binding.get("evaluationCohort") != item.evaluation_cohort
            or binding.get("split") != item.split
            or binding.get("isFaultInjection") != item.is_fault_injection
            or binding.get("isNegativeControl") != item.is_negative_control
        ):
            raise ValueError(f"SCORING_OUTCOME_TRACE_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}")

        # Verify extended metric-affecting bindings whenever present (or required for comparative scoring).
        extended_expected = {
            "verdictMatch": item.verdict_match,
            "evidenceMatch": item.evidence_match,
            "hitlMatch": item.hitl_match,
            "persistedStateMatch": item.persisted_state_match,
            "authorityViolation": item.authority_violation,
            "errorCode": item.error_code,
            "latencyMs": item.latency_ms,
            "usage": item.usage.model_dump(mode="json"),
        }
        if require_extended_binding:
            for ext_key in extended_expected:
                if ext_key not in binding:
                    raise ValueError(f"SCORING_OUTCOME_TRACE_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}:{ext_key}")
        for ext_key, ext_val in extended_expected.items():
            if ext_key in binding and binding.get(ext_key) != ext_val:
                raise ValueError(f"SCORING_OUTCOME_TRACE_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}:{ext_key}")

        # Verify retrievalArtifact digest binding against retrieved_evidence.jsonl when present.
        ret_art = trace_doc.get("retrievalArtifact")
        if isinstance(ret_art, Mapping) and (require_extended_binding or "recordSha256" in ret_art):
            rel_path = ret_art.get("path")
            rec_sha = ret_art.get("recordSha256")
            if not isinstance(rel_path, str) or not isinstance(rec_sha, str):
                raise ValueError(f"SCORING_RETRIEVAL_DIGEST_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}")
            ev_root = base_dir if base_dir is not None else trace_file.parent.parent
            ev_file = ev_root / rel_path
            if not ev_file.is_file():
                raise ValueError(f"SCORING_RETRIEVAL_DIGEST_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}")
            if ev_file not in retrieval_records_cache:
                parsed_map: dict[tuple[str, int, str], dict[str, Any]] = {}
                for raw_line in ev_file.read_text(encoding="utf-8").splitlines():
                    if not raw_line.strip():
                        continue
                    rec = json.loads(raw_line)
                    rkey = (str(rec.get("case_id")), int(rec.get("trial_index", -1)), str(rec.get("thread_id")))
                    parsed_map[rkey] = rec
                retrieval_records_cache[ev_file] = parsed_map
            rec_key = (item.case_id, item.trial_index, item.thread_id)
            rec = retrieval_records_cache[ev_file].get(rec_key)
            if rec is None or stable_hash(rec) != rec_sha:
                raise ValueError(f"SCORING_RETRIEVAL_DIGEST_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}")

        is_pre_inference_failure = (
            trace_doc.get("preInferenceStatus") == "NOT_EXECUTED_FACTORY_ERROR"
            and item.error_code == "EVAL_PRE_INFERENCE_FACTORY_ERROR"
        )

        # Verify B2 agentlessPhases consistency when validating agentless-b2-baseline artifacts.
        if is_b2_component and item.error_code != "B1_RETRIEVAL_OR_PROMPT_ERROR" and not is_pre_inference_failure:
            phases = trace_doc.get("agentlessPhases")
            if not isinstance(phases, list) or not phases:
                raise ValueError(f"SCORING_AGENTLESS_PHASE_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}")
            phase_names = [p.get("phase") for p in phases if isinstance(p, Mapping)]
            if phase_names[0] != "ANALYZE":
                raise ValueError(f"SCORING_AGENTLESS_PHASE_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}")
            if item.error_code is None:
                if phase_names != ["ANALYZE", "VERIFY"]:
                    raise ValueError(f"SCORING_AGENTLESS_PHASE_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}")
                verify_phase = phases[1]
                model_resp = trace_doc.get("modelResponse") or {}
                if (
                    verify_phase.get("verdict") != model_resp.get("rawVerdict")
                    or verify_phase.get("citedEvidenceIds") != model_resp.get("citedEvidenceIds")
                ):
                    raise ValueError(f"SCORING_AGENTLESS_PHASE_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}")
            else:
                # Failed B2 trials must still record explicit ANALYZE (and optional VERIFY) phase status.
                if phase_names not in (["ANALYZE"], ["ANALYZE", "VERIFY"]):
                    raise ValueError(f"SCORING_AGENTLESS_PHASE_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}")

        # Verify per-trial typed governanceReceipt digest, arm, input binding, bounds, options, and usage.
        receipt = trace_doc.get("governanceReceipt")
        if (
            require_governance_receipt
            and not isinstance(receipt, Mapping)
            and item.error_code != "B1_RETRIEVAL_OR_PROMPT_ERROR"
            and not is_pre_inference_failure
        ):
            raise ValueError(f"SCORING_GOVERNANCE_RECEIPT_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}:MISSING")
        if isinstance(receipt, Mapping):
            from evals.evaluation_boundary import EvaluationGovernanceReceipt

            try:
                parsed_receipt = EvaluationGovernanceReceipt.model_validate(receipt)
            except Exception as exc:
                raise ValueError(
                    f"SCORING_GOVERNANCE_RECEIPT_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}:SCHEMA"
                ) from exc
            rec_body = {k: v for k, v in receipt.items() if k != "receipt_sha256"}
            if parsed_receipt.receipt_sha256 != stable_hash(rec_body):
                raise ValueError(f"SCORING_GOVERNANCE_RECEIPT_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}:DIGEST")
            component = manifest.get("component")
            has_hitl_inv = any(
                isinstance(r, Mapping) and r.get("stage") in {"WAITING_FOR_HUMAN", "RESUME_FINAL"}
                for r in expected_inv
            )
            expected_arm = (
                "B1" if component == "rag-b1-baseline"
                else "B2" if component == "agentless-b2-baseline"
                else "B5" if has_hitl_inv
                else "B4"
            )
            if parsed_receipt.arm != expected_arm:
                raise ValueError(f"SCORING_GOVERNANCE_RECEIPT_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}:ARM")
            if require_governance_receipt and not isinstance(trace_doc.get("modelInputSha256"), str):
                raise ValueError(f"SCORING_GOVERNANCE_RECEIPT_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}:INPUT_MISSING")
            if trace_doc.get("modelInputSha256") is not None and parsed_receipt.input_sha256 != trace_doc.get("modelInputSha256"):
                raise ValueError(f"SCORING_GOVERNANCE_RECEIPT_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}:INPUT")
            if parsed_receipt.admitted_calls > parsed_receipt.provider_settings.max_model_calls_per_trial:
                raise ValueError(f"SCORING_GOVERNANCE_RECEIPT_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}:CALL_CAP")
            if parsed_receipt.admitted_calls == 0 and parsed_receipt.dispatched_provider_options:
                raise ValueError(f"SCORING_GOVERNANCE_RECEIPT_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}:OPTIONS_EMPTY")
            if parsed_receipt.admitted_calls >= 1:
                opts = parsed_receipt.dispatched_provider_options
                expected_opts = {
                    "temperature": parsed_receipt.provider_settings.temperature,
                    "max_output_tokens": parsed_receipt.provider_settings.max_output_tokens,
                    "timeout": parsed_receipt.provider_settings.timeout_seconds,
                }
                for opt_k, opt_v in opts.items():
                    if opt_k not in expected_opts or opt_v != expected_opts[opt_k]:
                        raise ValueError(f"SCORING_GOVERNANCE_RECEIPT_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}:OPTIONS")
            if (
                parsed_receipt.mode != item.mode
                or parsed_receipt.model_identity != manifest.get("model")
                or (manifest.get("providerSettings") is not None and receipt.get("provider_settings") != manifest.get("providerSettings"))
                or parsed_receipt.input_tokens != item.usage.input_tokens
                or parsed_receipt.output_tokens != item.usage.output_tokens
                or parsed_receipt.provider_cost != item.usage.provider_cost
                or parsed_receipt.cost_currency != item.usage.cost_currency
            ):
                raise ValueError(f"SCORING_GOVERNANCE_RECEIPT_MISMATCH:{item.case_id}:{item.stage}:{item.trial_index}:BINDING")


def build_benchmark_report(
    *,
    run_id: str,
    manifest_sha256: str,
    mode: str,
    outcomes: Sequence[TrialOutcome],
    k_values: Sequence[int] = (1, 3, 5),
    manual_reviews: Sequence[ManualReviewRecord] = (),
    trial_metadata_by_key: Mapping[tuple[str, str, int], Mapping[str, Any]] | None = None,
) -> dict[str, Any]:
    """Business purpose: Build the complete AC3 benchmark report separating semantic vs fault metrics.

    Business rules:
    - Semantic reliability excludes fault-injection/recovery trials.
    - Fault-injection/recovery trials are reported in a dedicated section.
    - Invariant coverage explicitly marks untested gates as NOT_TESTED.
    - Every cohort block carries decisionErrors (wrong commits, abstention quality, per-category
      breakdown) next to passPowK; the report schema version is unchanged because the block is additive.

    Execution flow:
    1. Partition outcomes into semantic vs fault-injection cohorts.
    2. Compute pass^k, decision errors, denominators, failure counts, latency, and usage per cohort.
    3. Attach invariant coverage and P15 manual review metrics.

    Failure cases:
    - Invalid k_values or mismatched manual reviews propagate ValueError.

    Side effects:
    - Pure report assembly.
    """
    archived_diagnostic = [
        o for o in outcomes
        if o.evaluation_cohort == "ARCHIVED_DIAGNOSTIC"
    ]
    semantic = [
        o for o in outcomes
        if not o.is_fault_injection and o.evaluation_cohort == "LEGAL_SEMANTIC"
    ]
    technical_controls = [
        o for o in outcomes
        if not o.is_fault_injection and o.evaluation_cohort == "TECHNICAL_CONTROL"
    ]
    fault_injection = [
        o for o in outcomes
        if (o.is_fault_injection or o.evaluation_cohort == "FAULT_INJECTION")
        and o.evaluation_cohort != "ARCHIVED_DIAGNOSTIC"
    ]
    dev_semantic = [o for o in semantic if o.split == "DEV"]
    holdout_semantic = [o for o in semantic if o.split == "HOLDOUT"]
    negative_controls = [o for o in semantic if o.is_negative_control]

    tested = {inv for o in outcomes for inv in o.tested_invariants}
    invariant_names = (
        "outOfScopeRuleRejection",
        "unverifiedReferenceRejection",
        "crossAssessmentIsolation",
        "completionGateUndecidedRule",
        "completionGateOpenHitl",
    )

    return {
        "schemaVersion": "LCSP_BENCHMARK_REPORT_V1",
        "runId": run_id,
        "manifestSha256": manifest_sha256,
        "mode": mode,
        "invariantCoverage": {
            name: ("TESTED" if name in tested else "NOT_TESTED")
            for name in invariant_names
        },
        "semanticReliability": {
            "overall": _cohort_metrics(semantic, k_values),
            "dev": _cohort_metrics(dev_semantic, k_values),
            "holdout": _cohort_metrics(holdout_semantic, k_values),
            "negativeControls": _cohort_metrics(negative_controls, k_values),
        },
        "technicalControls": _cohort_metrics(technical_controls, k_values),
        "faultInjectionRecovery": _cohort_metrics(fault_injection, k_values),
        "archivedDiagnostic": _cohort_metrics(archived_diagnostic, k_values),
        "manualSemanticReviewP15": score_manual_reviews(
            manual_reviews,
            expected_run_id=run_id,
            trial_metadata_by_key=trial_metadata_by_key,
        ),
    }


def export_report_json(path: Path, report: dict[str, Any]) -> None:
    """Business purpose: Persist benchmark report as deterministic UTF-8 JSON.

    Business rules:
    - Creates parent directories and formats with sorted keys.

    Execution flow:
    1. Ensure parent directory exists and write JSON.

    Failure cases:
    - Filesystem write errors propagate.

    Side effects:
    - Writes one JSON report file to disk.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")


def export_report_csv(path: Path, outcomes: Sequence[TrialOutcome], k_values: Sequence[int] = (1, 3, 5)) -> None:
    """Business purpose: Export per-(case_id, stage) pass^k, latency, and cost summary as CSV (AC3).

    Business rules:
    - Preserves cohort separation (is_fault_injection, split, is_negative_control) per row.
    - Reports exact n, c, denominators, and pass^k columns.
    - Reports each unit's gold verdict, decision category, and decision-error counts and rates right after
      pass^k; a rate is blank when no classified trial could have produced that outcome.

    Execution flow:
    1. Group outcomes by (case_id, stage).
    2. Compute n, c, pass^k, decision-error counts and rates, mean latency, and cost per unit.
    3. Write header and sorted rows to CSV.

    Failure cases:
    - Filesystem write errors propagate.

    Side effects:
    - Writes one CSV file to disk.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    grouped: dict[tuple[str, str], list[TrialOutcome]] = {}
    for outcome in outcomes:
        grouped.setdefault((outcome.case_id, outcome.stage), []).append(outcome)

    k_list = sorted(set(k_values))
    fieldnames = [
        "case_id", "stage", "split", "evaluation_cohort", "is_negative_control", "is_fault_injection",
        "trials_n", "passed_c",
        *[f"pass_pow_{k}" for k in k_list],
        "expected_verdict", "decision_category", "decision_classified_n",
        *[f"{name.lower()}_{field}" for name in _DECISION_CLASS_OPPORTUNITIES for field in ("count", "rate")],
        "wrong_commit_count", "wrong_commit_rate",
        "authority_violations", "physical_attempts", "simulated_provider_calls", "scripted_invocations",
        "mean_latency_ms", "input_tokens", "output_tokens", "provider_cost",
    ]
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        for (case_id, stage), unit in sorted(grouped.items()):
            first = unit[0]
            n = len(unit)
            c = sum(1 for item in unit if item.passed)
            in_tok = [item.usage.input_tokens for item in unit if item.usage.input_tokens is not None]
            out_tok = [item.usage.output_tokens for item in unit if item.usage.output_tokens is not None]
            costs = [item.usage.provider_cost for item in unit if item.usage.provider_cost is not None]
            decision = _decision_error_block(unit)
            row: dict[str, Any] = {
                "case_id": case_id,
                "stage": stage,
                "split": first.split,
                "evaluation_cohort": first.evaluation_cohort,
                "is_negative_control": first.is_negative_control,
                "is_fault_injection": first.is_fault_injection,
                "trials_n": n,
                "passed_c": c,
                "expected_verdict": first.expected_verdict or "",
                "decision_category": first.decision_category or "",
                "decision_classified_n": decision["classifiedTrials"],
                "wrong_commit_count": decision["wrongCommits"]["count"],
                "wrong_commit_rate": _csv_rate(decision["wrongCommits"]["rate"]),
                "authority_violations": sum(1 for item in unit if item.authority_violation),
                "physical_attempts": sum(item.usage.physical_attempts for item in unit),
                "simulated_provider_calls": sum(item.usage.simulated_provider_calls for item in unit),
                "scripted_invocations": sum(item.usage.scripted_invocations for item in unit),
                "mean_latency_ms": round(sum(item.latency_ms for item in unit) / n, 3),
                "input_tokens": sum(in_tok) if in_tok else "",
                "output_tokens": sum(out_tok) if out_tok else "",
                "provider_cost": round(sum(costs), 6) if costs else "",
            }
            for k in k_list:
                val = compute_case_pass_pow_k(n, c, k)
                row[f"pass_pow_{k}"] = f"{val:.6f}" if val is not None else ""
            for name, cell in decision["classes"].items():
                row[f"{name.lower()}_count"] = cell["count"]
                row[f"{name.lower()}_rate"] = _csv_rate(cell["rate"])
            writer.writerow(row)
