"""Tests for Unified Evidence Sufficiency Policy and Three-Valued Applicability Logic."""

from assessment_root.evidence_policy import (
    DECISION_DISPOSITIONS,
    DECISION_SOURCES,
    DECISION_VERIFICATION_STATUSES,
    EVIDENCE_SUFFICIENCY_STATUSES,
    LIFECYCLE_DECISION_PHASES,
    build_decision_trace_record,
    evaluate_applicability_expression,
    evaluate_evidence_sufficiency,
)


def test_sufficient_evidence_auto_accepts() -> None:
    assessment = evaluate_evidence_sufficiency(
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
    assert assessment.status == EVIDENCE_SUFFICIENCY_STATUSES["SUFFICIENT"]
    assert assessment.disposition == DECISION_DISPOSITIONS["AUTO_ACCEPT"]
    assert assessment.failed_criteria == ()


def test_conflicting_evidence_routes_to_investigate_or_hitl() -> None:
    investigate = evaluate_evidence_sufficiency(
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
    assert investigate.status == EVIDENCE_SUFFICIENCY_STATUSES["CONFLICTING"]
    assert investigate.disposition == DECISION_DISPOSITIONS["INVESTIGATE_FURTHER"]

    hitl = evaluate_evidence_sufficiency(
        has_relevant_evidence=True,
        provenance_verified=True,
        authority_valid=True,
        is_complete=True,
        has_material_conflict=True,
        is_traceable=True,
        is_fresh=True,
        counterevidence_checked=True,
        can_investigate_further=False,
    )
    assert hitl.disposition == DECISION_DISPOSITIONS["REQUEST_HUMAN_INPUT"]


def test_applicability_three_valued_logic_never_turns_unknown_into_not_applicable() -> None:
    # ALL(SUPPORTED, UNKNOWN) -> UNKNOWN (not REFUTED)
    expr_all = {
        "op": "ALL",
        "children": [
            {"leaf": "scope_ai_system"},
            {"leaf": "is_high_risk_provider"},
        ],
    }
    assert evaluate_applicability_expression(
        expr_all,
        {"scope_ai_system": "SUPPORTED", "is_high_risk_provider": "UNKNOWN"},
    ) == "UNKNOWN"

    # ALL(REFUTED, UNKNOWN) -> REFUTED (irrelevant unknown does not block NOT_APPLICABLE)
    assert evaluate_applicability_expression(
        expr_all,
        {"scope_ai_system": "REFUTED", "is_high_risk_provider": "UNKNOWN"},
    ) == "REFUTED"

    # ANY(SUPPORTED, UNKNOWN) -> SUPPORTED
    expr_any = {
        "op": "ANY",
        "children": [
            {"leaf": "biometric_use"},
            {"leaf": "credit_scoring"},
        ],
    }
    assert evaluate_applicability_expression(
        expr_any,
        {"biometric_use": "SUPPORTED", "credit_scoring": "UNKNOWN"},
    ) == "SUPPORTED"

    # Nested: ALL(SUPPORTED, NOT(exception_supported)) -> REFUTED
    expr_exception = {
        "op": "ALL",
        "children": [
            {"leaf": "scope_ai_system"},
            {"op": "NOT", "children": [{"leaf": "research_only_exception"}]},
        ],
    }
    assert evaluate_applicability_expression(
        expr_exception,
        {"scope_ai_system": "SUPPORTED", "research_only_exception": "SUPPORTED"},
    ) == "REFUTED"


def test_build_decision_trace_record_deduplicates_refs() -> None:
    assessment = evaluate_evidence_sufficiency(
        has_relevant_evidence=True,
        provenance_verified=True,
        authority_valid=True,
        is_complete=True,
        has_material_conflict=False,
        is_traceable=True,
        is_fresh=True,
        counterevidence_checked=True,
    )
    record = build_decision_trace_record(
        phase=LIFECYCLE_DECISION_PHASES["AUDIT_RULE"],
        decision_source=DECISION_SOURCES["AGENT"],
        assessment=assessment,
        evidence_refs=["ev-1", "ev-1", "ev-2"],
        legal_references=["req-1"],
        fact_dependencies=["fact-1"],
        verification_status=DECISION_VERIFICATION_STATUSES["VERIFIED"],
        snapshot_revision="rev:4",
    )
    assert record["evidenceRefs"] == ["ev-1", "ev-2"]
    assert record["disposition"] == "AUTO_ACCEPT"
    assert record["evidenceSufficiency"] == "SUFFICIENT"
