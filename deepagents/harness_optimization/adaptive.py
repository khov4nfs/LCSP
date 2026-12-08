"""Bounded contrastive Root optimization from native DEV diagnostics, not legal gold."""
from __future__ import annotations

from enum import StrEnum
from collections.abc import Mapping

from evals.benchmark_schema import TrialOutcome


class RootGuidance(StrEnum):
    """Closed catalog of Root-only proposal IDs."""

    EVIDENCE = "root_evidence"
    HITL = "root_hitl"
    APPLICABILITY = "root_applicability"


PairKey = tuple[str, int, str]
Rows = Mapping[PairKey, TrialOutcome]


def diagnostic_counts(rows: Rows) -> dict[str, int]:
    """Business purpose: Project scored DEV outcomes to bounded diagnostic counts.

    Business rules:
    - Only native SCRIPTED DEV outcomes; no source, labels or case IDs exported.

    Execution flow:
    1. Check research split and mode.
    2. Count independent mismatches.

    Failure cases:
    - Empty or non-DEV/scripted inputs reject before any editor sees them.

    Side effects:
    - Pure aggregation of diagnostic evidence.
    """
    if not rows or any(row.split != "DEV" or row.mode != "SCRIPTED" for row in rows.values()):
        raise ValueError("ROOT_EDITOR_DEV_DIAGNOSTICS_REQUIRED")
    return {
        "evidence": sum(not row.evidence_match for row in rows.values()),
        "hitl": sum(not row.hitl_match for row in rows.values()),
        "verdict": sum(not row.verdict_match for row in rows.values()),
        "authority": sum(row.authority_violation for row in rows.values()),
        "execution": sum(not row.graph_executed or row.error_code is not None for row in rows.values()),
    }


def select_root_guidance(counts: Mapping[str, int], *, domain: bool) -> tuple[RootGuidance, ...]:
    """Business purpose: Choose bounded candidate methods for observed diagnostic mismatches.

    Business rules:
    - A mismatch is not proof of its root cause; execution/authority failures cannot be repaired by relaxing a prompt, and no unobserved method is proposed.

    Execution flow:
    1. Validate aggregate schema.
    2. Select only the requested editor's catalog.

    Failure cases:
    - Unexpected fields or counts reject; authority/execution failures yield no proposal.

    Side effects:
    - Pure proposal generation with no model or runtime write.
    """
    if (set(counts) != {"evidence", "hitl", "verdict", "authority", "execution"}
            or any(type(value) is not int or value < 0 for value in counts.values())):
        raise ValueError("ROOT_EDITOR_INVALID_DIAGNOSTICS")
    if counts["authority"] or counts["execution"]:
        return ()
    if domain:
        return (RootGuidance.APPLICABILITY,) if counts["verdict"] else ()
    return tuple(item for key, item in (("evidence", RootGuidance.EVIDENCE),
                                        ("hitl", RootGuidance.HITL)) if counts[key])


def paired_diagnostic_gain(baseline: Rows, candidate: Rows) -> bool:
    """Business purpose: Admit a candidate to diagnostic composition only on paired improvements.

    Business rules:
    - No authority/execution failures, per-stage regression, negative-control loss or increased scripted calls. Improvements must affect a scored dimension, not just latency.

    Execution flow:
    1. Validate paired inventories and DEV mode.
    2. Compare each independent stage and reject any regression.
    3. Require at least one strict improvement.

    Failure cases:
    - Incomplete, incomparable or regressed pairs return False.

    Side effects:
    - Pure comparison; never grants legal acceptance or release.
    """
    if not baseline or baseline.keys() != candidate.keys():
        return False
    diagnostic_counts(baseline)
    diagnostic_counts(candidate)
    strict_gain = False
    for key, old in baseline.items():
        new = candidate[key]
        if (old.authority_violation or new.authority_violation
                or old.error_code is not None or new.error_code is not None
                or not old.graph_executed or not new.graph_executed
                or old.is_negative_control != new.is_negative_control
                or old.is_fault_injection != new.is_fault_injection
                or old.rule_set_version_id != new.rule_set_version_id
                or old.evaluation_cohort != new.evaluation_cohort
                or new.usage.scripted_invocations > old.usage.scripted_invocations):
            return False
        previous = (old.passed, old.verdict_match, old.evidence_match,
                    old.hitl_match, old.persisted_state_match)
        current = (new.passed, new.verdict_match, new.evidence_match,
                   new.hitl_match, new.persisted_state_match)
        if any(before and not after for before, after in zip(previous, current)):
            return False
        if old.is_negative_control and not new.passed:
            return False
        strict_gain |= any(after and not before for before, after in zip(previous, current))
    return strict_gain
