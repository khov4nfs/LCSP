"""Trusted Root instruction projection; no graph state or tool authority changes."""
from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from typing import Any


class RootInstructionPhase(StrEnum):
    INVESTIGATION = "INVESTIGATION"
    RISK_PREPARATION = "RISK_PREPARATION"
    FINAL_REPORT = "FINAL_REPORT"
    RECOVERY = "RECOVERY"


@dataclass(frozen=True)
class RootInstructionView:
    text: str
    phase: RootInstructionPhase
    playbooks: tuple[str, ...]


# Only these reviewed optional blocks may be removed from the pinned resolved
# instruction. Everything else, including overlays and statutory rule-level
# classification, is always present. Markers never originate in tool history.
_OPTIONAL = ("full-risk", "final-report")


def select_root_instruction_phase(context: dict[str, Any], assessment_id: str) -> RootInstructionPhase:
    """Business purpose: Select optional Root playbooks from canonical API coverage and lifecycle.

    Business rules:
    - A selected audit never needs the full-catalog report workflow merely because its rules are resolved.
    - Full-set risk preparation starts only when every authorized rule has a current resolved decision.
    - Unknown, incomplete, legacy, waiting or contradictory authority retains all guidance.
    Execution flow:
    1. Verify context identity, active lifecycle, request scope, selected IDs and coverage.
    2. Route complete full-set coverage to risk preparation or server-owned finalization to report.
    3. Keep investigation guidance for pending/invalidated work; otherwise retain full recovery guidance.
    Failure cases:
    - Missing or malformed metadata selects RECOVERY, never a guessed narrower phase.
    Side effects:
    - Pure projection; does not issue API requests, alter lifecycle or persist decisions.
    """
    recovery = RootInstructionPhase.RECOVERY
    if not isinstance(context, dict) or context.get("assessmentId") != assessment_id:
        return recovery
    lifecycle = context.get("lifecycleState")
    request = context.get("auditRequest")
    coverage = context.get("coverage")
    blockers = context.get("openHumanRequestIds")
    if not isinstance(request, dict) or not isinstance(coverage, list) or blockers != []:
        return recovery
    scope = request.get("scopeMode")
    ids = request.get("selectedRuleIds")
    if (not isinstance(scope, str) or scope not in {"SELECTED_RULES", "FULL_RULE_SET"} or not isinstance(ids, list)
            or not ids or any(not isinstance(item, str) or not item for item in ids)
            or len(set(ids)) != len(ids)):
        return recovery
    rows = {}
    for row in coverage:
        if not isinstance(row, dict):
            return recovery
        identity = row.get("assessmentRuleId")
        if not isinstance(identity, str) or identity not in ids or identity in rows:
            return recovery
        state = row.get("resolutionState")
        if not isinstance(state, str) or state not in {"PENDING", "INVESTIGATING", "RESOLVED", "INVALIDATED"}:
            return recovery
        if state == "RESOLVED" and (
            not isinstance(row.get("currentDecisionId"), str) or not row["currentDecisionId"]
        ):
            return recovery
        rows[identity] = row
    if set(rows) != set(ids):
        return recovery
    complete = all(row["resolutionState"] == "RESOLVED" for row in rows.values())
    if lifecycle == "FINALIZING":
        return RootInstructionPhase.FINAL_REPORT if scope == "FULL_RULE_SET" and complete else recovery
    if lifecycle != "ACTIVE":
        return recovery
    # Why: Both SELECTED_RULES and FULL_RULE_SET runs complete the persisted statutory
    # risk phase once all authorized rules in the current scope are RESOLVED.
    if complete:
        return RootInstructionPhase.RISK_PREPARATION
    return RootInstructionPhase.INVESTIGATION


def project_root_instruction(text: str, phase: RootInstructionPhase) -> RootInstructionView:
    """Business purpose: Remove only phase-inapplicable optional blocks from trusted resolved Root text.

    Business rules:
    - Preserve every non-optional byte, including safety invariants and Harness² overlays.
    - Risk classification needed for an individual selected rule is never optional.
    - Historical or malformed marker layouts retain the complete approved text.
    Execution flow:
    1. Locate the two exact nonoverlapping checked-in marker pairs.
    2. Remove the full-risk or final-report block only for the known inactive phase.
    3. Return the effective text and actual playbook selection for the invocation receipt.
    Failure cases:
    - Invalid phase or malformed marker placement selects RECOVERY and preserves the complete approved instruction; no optional guidance is discarded.
    Side effects:
    - Pure string projection; no disk reads, model calls, schema or permissions changes.
    """
    spans = {}
    for name in _OPTIONAL:
        start = f"<!-- LCSP:PHASE:{name}:BEGIN -->"
        end = f"<!-- LCSP:PHASE:{name}:END -->"
        if text.count(start) != 1 or text.count(end) != 1:
            return RootInstructionView(text, RootInstructionPhase.RECOVERY, _OPTIONAL)
        left = text.index(start)
        right = text.index(end) + len(end)
        if left >= text.index(end):
            return RootInstructionView(text, RootInstructionPhase.RECOVERY, _OPTIONAL)
        spans[name] = (left, right)
    first, second = sorted(spans.values())
    if first[1] > second[0] or not isinstance(phase, RootInstructionPhase):
        return RootInstructionView(text, RootInstructionPhase.RECOVERY, _OPTIONAL)
    if phase == RootInstructionPhase.INVESTIGATION:
        loaded = ()
    elif phase == RootInstructionPhase.RISK_PREPARATION:
        loaded = ("full-risk",)
    else:
        loaded = _OPTIONAL
    # Remove from right to left so exact byte offsets remain valid. The full
    # bundle is immutable and remains the authority for summaries and replay.
    effective = text
    for name, (left, right) in sorted(spans.items(), key=lambda item: item[1][0], reverse=True):
        if name not in loaded:
            effective = effective[:left] + effective[right:]
    return RootInstructionView(effective, phase, loaded)
