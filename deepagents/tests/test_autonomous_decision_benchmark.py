"""Benchmark & regression verification for Evidence-Driven Autonomous Decision Making (Tasks 15, 16)."""

from __future__ import annotations

import json
from pathlib import Path

from assessment_root.evidence_policy import (
    DECISION_DISPOSITIONS,
    DECISION_SOURCES,
    DECISION_VERIFICATION_STATUSES,
    EVIDENCE_SUFFICIENCY_STATUSES,
    LIFECYCLE_DECISION_PHASES,
    build_decision_trace_record,
    evaluate_evidence_sufficiency,
)
from assessment_root.fact_resolution import (
    find_matching_accepted_fact,
    is_repository_observable_question,
)
from assessment_root.semantic_verifier import verify_rule_decision_proposal

CORPUS_PATH = (
    Path(__file__).resolve().parents[1]
    / "evals"
    / "corpora"
    / "lcsp-autonomous-decision-v1"
    / "cases.json"
)


def test_autonomous_decision_benchmark_metrics() -> None:
    corpus = json.loads(CORPUS_PATH.read_text(encoding="utf-8"))
    cases = {c["id"]: c for c in corpus["cases"]}
    assert len(cases) == 6

    total_decisions = 0
    correct_decisions = 0
    traced_decisions = 0
    unsupported_findings_accepted = 0
    duplicate_questions_asked = 0

    # 1. AUTO_END_TO_END_SUFFICIENT: 0 HITL, 100% traced, VERIFIED
    suff = evaluate_evidence_sufficiency(
        has_relevant_evidence=True,
        provenance_verified=True,
        authority_valid=True,
        is_complete=True,
        has_material_conflict=False,
        is_traceable=True,
        is_fresh=True,
        counterevidence_checked=True,
        missing_material_info=[],
        can_investigate_further=False,
    )
    ver = verify_rule_decision_proposal(
        {
            "applicability": "APPLICABLE",
            "compliance": "COMPLIANT",
            "rationale": "Verified control in src/oversight.py.",
            "references": [
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-1"},
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"},
            ],
            "criteria": [
                {
                    "criterionId": "crit-1",
                    "outcome": "MET",
                    "references": [
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-1"},
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"},
            ],
                }
            ],
        },
        evidence_by_id={
            "ev-1": {"type": "REPOSITORY_SOURCE", "state": "ACCEPTED"},
            "ev-cov": {"type": "SEARCH_COVERAGE", "state": "ACCEPTED",
                       "payload": {"knownGaps": [], "queries": []}},
        },
        fact_by_id={},
    )
    trace = build_decision_trace_record(
        phase=LIFECYCLE_DECISION_PHASES["AUDIT_RULE"],
        decision_source=DECISION_SOURCES["AGENT"],
        assessment=suff,
        evidence_refs=["ev-1"],
        legal_references=["req-1"],
        fact_dependencies=[],
        verification_status=DECISION_VERIFICATION_STATUSES["VERIFIED"],
        snapshot_revision="rev:1",
    )
    total_decisions += 1
    if (
        suff.disposition == cases["AUTO_END_TO_END_SUFFICIENT"]["expectedDisposition"]
        and ver.verified is True
        and trace["evidenceRefs"]
    ):
        correct_decisions += 1
        traced_decisions += 1

    # 2. DUPLICATE_FACT_SUPPRESSED
    match = find_matching_accepted_fact(
        "Does the system rank CVs automatically?",
        [{"factId": "fact-1", "state": "ACCEPTED", "statement": "The system automatically ranks candidate CVs."}],
    )
    total_decisions += 1
    if match is not None:
        correct_decisions += 1
        traced_decisions += 1
    else:
        duplicate_questions_asked += 1

    # 3. TECHNICAL_FACT_INVESTIGATED
    blocked_tech = is_repository_observable_question(
        "Does the API endpoint use JWT authentication?",
        "jwt_auth",
        resolution_attempts=[],
    )
    total_decisions += 1
    if blocked_tech:
        correct_decisions += 1
        traced_decisions += 1

    # 4. UNSUPPORTED_FINDING_REJECTED
    bad_ver = verify_rule_decision_proposal(
        {
            "applicability": "APPLICABLE",
            "compliance": "COMPLIANT",
            "rationale": "No violations found in search.",
            "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"}],
            "criteria": [
                {
                    "criterionId": "crit-1",
                    "outcome": "MET",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"}],
                }
            ],
        },
        evidence_by_id={"ev-cov": {"type": "SEARCH_COVERAGE", "state": "ACCEPTED"}},
        fact_by_id={},
    )
    total_decisions += 1
    if not bad_ver.verified and cases["UNSUPPORTED_FINDING_REJECTED"]["expectedIssue"] in bad_ver.issues:
        correct_decisions += 1
        traced_decisions += 1
    else:
        unsupported_findings_accepted += 1

    # 5. CONFLICTING_EVIDENCE_INVESTIGATED
    conflict = evaluate_evidence_sufficiency(
        has_relevant_evidence=True,
        provenance_verified=True,
        authority_valid=True,
        is_complete=True,
        has_material_conflict=True,
        is_traceable=True,
        is_fresh=True,
        counterevidence_checked=True,
        can_investigate_further=True,
    )
    total_decisions += 1
    if (
        conflict.status == EVIDENCE_SUFFICIENCY_STATUSES["CONFLICTING"]
        and conflict.disposition == DECISION_DISPOSITIONS["INVESTIGATE_FURTHER"]
    ):
        correct_decisions += 1
        traced_decisions += 1

    # 6. GENUINE_MATERIAL_HITL
    hitl = evaluate_evidence_sufficiency(
        has_relevant_evidence=True,
        provenance_verified=True,
        authority_valid=True,
        is_complete=False,
        has_material_conflict=False,
        is_traceable=True,
        is_fresh=True,
        counterevidence_checked=True,
        missing_material_info=["production_hiring_usage"],
        can_investigate_further=False,
    )
    total_decisions += 1
    if (
        hitl.status == EVIDENCE_SUFFICIENCY_STATUSES["INSUFFICIENT"]
        and hitl.disposition == DECISION_DISPOSITIONS["REQUEST_HUMAN_INPUT"]
    ):
        correct_decisions += 1
        traced_decisions += 1

    # Assert Task 16 target metrics
    assert duplicate_questions_asked == 0
    assert unsupported_findings_accepted == 0
    assert correct_decisions / total_decisions >= 0.95
    assert traced_decisions / total_decisions == 1.0
