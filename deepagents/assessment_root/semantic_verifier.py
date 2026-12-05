"""Independent Semantic & Finding Verifier (Tasks 08, 09, P0-02).

Derives freshness, conflict detection, criterion-level grounding, and counterevidence
verification from authoritative evidence/fact records rather than optimistic defaults.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from assessment_root.evidence_policy import (
    DECISION_DISPOSITIONS,
    evaluate_evidence_sufficiency,
)
from assessment_root.fact_resolution import has_conflicting_fact_polarity

_NEGATIVE_RATIONALE_MARKERS = (
    "missing", "not implemented", "no implementation", "absent", "none found",
    "chưa có", "thiếu", "không tìm thấy",
)

_ENTAILMENT_STOP_WORDS = frozenset({
    "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
    "must", "shall", "should", "have", "has", "not", "rule", "criterion",
})


@dataclass(frozen=True)
class SemanticVerificationResult:
    """Outcome of independent semantic verification on an agent decision proposal."""

    verified: bool
    disposition: str
    issues: tuple[str, ...]
    repair_hints: tuple[str, ...]
    recovery_options: tuple[str, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        return {
            "verified": self.verified,
            "disposition": self.disposition,
            "issues": list(self.issues),
            "repairHints": list(self.repair_hints),
            "recoveryOptions": list(self.recovery_options),
        }


def verify_rule_decision_proposal(
    decision: dict[str, Any],
    *,
    evidence_by_id: dict[str, dict[str, Any]],
    fact_by_id: dict[str, dict[str, Any]],
    authoritative_criteria_by_id: dict[str, dict[str, Any]] | None = None,
    pinned_commit: str | None = None,
    counterevidence_checked: bool | None = None,
) -> SemanticVerificationResult:
    """Business purpose: Independently verify a proposed RuleDecision before server submission.

    Business rules:
    - Never hardcodes is_fresh=True or has_material_conflict=False.
    - Freshness is derived from evidence acceptance state and pinned_commit match.
    - Conflict is derived from opposite-polarity referenced facts or contradictory criterion rationales.
    - Counterevidence is derived from explicit receipt or presence of ACCEPTED SEARCH_COVERAGE evidence.
    """
    issues: list[str] = []
    repair_hints: list[str] = []

    applicability = str(decision.get("applicability") or "")
    compliance = str(decision.get("compliance") or "")
    criteria = decision.get("criteria") or []
    rationale = str(decision.get("rationale") or "").strip()

    all_refs: list[dict[str, Any]] = list(decision.get("references") or [])
    for crit in criteria:
        all_refs.extend(crit.get("references") or [])

    evidence_ids = list(dict.fromkeys(r["evidenceId"] for r in all_refs if r.get("type") == "ASSESSMENT_EVIDENCE" and r.get("evidenceId")))
    fact_ids = list(dict.fromkeys(r["factId"] for r in all_refs if r.get("type") == "CONFIRMED_FACT" and r.get("factId")))

    missing_ev = [eid for eid in evidence_ids if eid not in evidence_by_id]
    missing_facts = [fid for fid in fact_ids if fid not in fact_by_id]
    if missing_ev:
        issues.append(f"UNKNOWN_EVIDENCE_REFS:{','.join(missing_ev)}")
        repair_hints.append("Cite only accepted evidence IDs returned by cite_repository_source or record_search_coverage.")
    if missing_facts:
        issues.append(f"UNKNOWN_FACT_REFS:{','.join(missing_facts)}")
        repair_hints.append("Reference only accepted fact IDs from get_assessment_context_page or accept_case_fact.")

    # Derive freshness & acceptance state from actual records.
    stale_or_invalid_ev = [
        eid for eid in evidence_ids
        if eid in evidence_by_id and (
            (evidence_by_id[eid].get("state") not in (None, "ACCEPTED"))
            or (
                pinned_commit
                and evidence_by_id[eid].get("repositoryCommit")
                and evidence_by_id[eid].get("repositoryCommit") != pinned_commit
            )
        )
    ]
    hash_mismatched_ev = [
        eid for eid in evidence_ids
        if eid in evidence_by_id and evidence_by_id[eid].get("excerptHashMismatch")
    ]
    if hash_mismatched_ev:
        issues.append(f"EVIDENCE_EXCERPT_HASH_MISMATCH:{','.join(hash_mismatched_ev)}")
        repair_hints.append("Re-cite the repository source range so excerptSha256 matches the pinned sandbox file.")
    if stale_or_invalid_ev:
        issues.append(f"STALE_OR_INVALID_EVIDENCE:{','.join(stale_or_invalid_ev)}")
        repair_hints.append("Re-cite evidence from the current pinned repository commit.")
    is_fresh = not stale_or_invalid_ev

    # Derive material conflict from referenced facts and criterion rationale alignment.
    referenced_facts = [fact_by_id[fid] for fid in fact_ids if fid in fact_by_id]
    has_material_conflict = has_conflicting_fact_polarity(referenced_facts)
    if has_material_conflict:
        issues.append("CONFLICTING_REFERENCED_FACTS")
        repair_hints.append("Resolve contradictory accepted facts before concluding.")

    ev_types = [evidence_by_id[eid].get("type") for eid in evidence_ids if eid in evidence_by_id]
    has_positive_source = bool(fact_ids) or any(t != "SEARCH_COVERAGE" for t in ev_types)

    if applicability == "APPLICABLE":
        if not criteria:
            issues.append("APPLICABLE_REQUIRES_CRITERIA")
            repair_hints.append("Provide criterion-level outcomes for every criterion of the applicable rule.")
        for crit in criteria:
            crit_id = str(crit.get("criterionId") or "")
            crit_outcome = str(crit.get("outcome") or "")
            crit_rationale = str(crit.get("rationale") or "").strip()
            # Resolve criterion statement ONLY from the pinned AssessmentRule (authoritative_criteria_by_id),
            # never from agent-authored criterion fields.
            auth_crit = (authoritative_criteria_by_id or {}).get(crit_id) or {}
            crit_statement = str(
                auth_crit.get("statement") or auth_crit.get("description") or auth_crit.get("requirement") or ""
            ).strip()
            crit_refs = crit.get("references") or []
            if crit_outcome in {"MET", "NOT_MET"} and not crit_refs:
                issues.append(f"CRITERION_MISSING_EVIDENCE:{crit_id}")
                repair_hints.append(f"Attach concrete evidence/fact references to criterion {crit_id}.")
            if crit_outcome == "MET" and any(m in crit_rationale.lower() for m in _NEGATIVE_RATIONALE_MARKERS):
                has_material_conflict = True
                issues.append(f"CRITERION_MET_CONTRADICTS_RATIONALE:{crit_id}")
                repair_hints.append(f"Criterion {crit_id} is marked MET but rationale states missing/absent implementation.")
            # Criterion-level legal entailment check against ACTUAL evidence/fact content ONLY
            # (never allow agent's own crit_rationale to self-certify).
            is_placeholder_stmt = crit_statement.lower() in {
                f"criterion {crit_id.lower()} statement",
                f"criterion {crit_id.lower()}",
            }
            if crit_statement and not is_placeholder_stmt and crit_refs and crit_outcome in {"MET", "NOT_MET"}:
                stmt_terms = {
                    t.strip(".,;:()[]{}\"'")
                    for t in crit_statement.lower().split()
                }
                stmt_terms = {
                    t for t in stmt_terms
                    if len(t) > 3 and t not in _ENTAILMENT_STOP_WORDS
                }
                ev_texts: list[str] = []
                for ref in crit_refs:
                    eid = ref.get("evidenceId")
                    if eid and eid in evidence_by_id:
                        payload = evidence_by_id[eid].get("payload") or {}
                        if isinstance(payload, dict):
                            ev_texts.append(
                                " ".join(
                                    str(payload.get(k) or "")
                                    for k in ("excerpt", "claim", "path", "symbol")
                                ).lower()
                            )
                    fid = ref.get("factId")
                    if fid and fid in fact_by_id:
                        ev_texts.append(str(fact_by_id[fid].get("statement") or "").lower())
                combined_ev = " ".join(ev_texts).strip()
                if combined_ev and stmt_terms:
                    overlap_count = sum(1 for term in stmt_terms if term in combined_ev)
                    required_overlap = min(2, len(stmt_terms))
                    if overlap_count < required_overlap:
                        issues.append(f"CRITERION_EVIDENCE_LACKS_ENTAILMENT:{crit_id}")
                        repair_hints.append(
                            f"Cite source code or accepted fact content that directly addresses criterion {crit_id} obligations."
                        )

        if compliance == "COMPLIANT":
            if any(c.get("outcome") != "MET" for c in criteria):
                issues.append("COMPLIANT_REQUIRES_ALL_CRITERIA_MET")
                repair_hints.append("Do not mark rule COMPLIANT while any criterion is NOT_MET or UNKNOWN.")
            if not has_positive_source:
                issues.append("COMPLIANT_CANNOT_RELY_ONLY_ON_SEARCH_COVERAGE")
                repair_hints.append("Cite positive REPOSITORY_SOURCE or HUMAN_ANSWER evidence proving the control is implemented.")
        elif compliance == "NON_COMPLIANT":
            if not any(c.get("outcome") == "NOT_MET" for c in criteria):
                issues.append("NON_COMPLIANT_REQUIRES_NOT_MET_CRITERION")
                repair_hints.append("At least one criterion must be NOT_MET with supporting evidence or bounded search coverage.")
            # P0: Distinguish evidence of non-compliance from absence of compliance/caller evidence.
            # Under DEVELOPMENT_ONLY scope, finding an implemented control without a caller/entrypoint
            # does not prove a legal violation (NON_COMPLIANT).
            _ABSENCE_CALLER_MARKERS = (
                "no caller", "no invocation", "not invoked", "never called", "not wired",
                "not connected", "no entrypoint", "no entry point", "does not demonstrate",
                "does not establish", "did not establish", "no evidence establishes",
                "invoke it", "not integrated", "no sink", "not routed",
            )
            _VIOLATION_CODE_MARKERS = (
                "raw_pii", "raw email", "plaintext", "unencrypted", "no human review",
                "without human", "without review", "skips", "bypass", "disables",
                "enable_auth = false", "no check", "prints", "print(", "write(",
            )
            for crit in criteria:
                if crit.get("outcome") != "NOT_MET":
                    continue
                c_rat = f"{rationale} {crit.get('rationale') or ''}".lower()
                c_refs = crit.get("references") or []
                c_excerpts = " ".join(
                    str((evidence_by_id.get(r.get("evidenceId") or "") or {}).get("payload", {}).get("excerpt") or "")
                    for r in c_refs
                    if r.get("evidenceId")
                ).lower()
                argues_absence_of_caller = any(m in c_rat for m in _ABSENCE_CALLER_MARKERS)
                has_concrete_violation = any(
                    m in c_rat or m in c_excerpts for m in _VIOLATION_CODE_MARKERS
                )
                if argues_absence_of_caller and not has_concrete_violation:
                    issues.append("UNSUPPORTED_NON_COMPLIANT_FROM_ABSENCE_OF_CALLER")
                    repair_hints.append(
                        "Absence of a caller or entrypoint in a DEVELOPMENT_ONLY repository does not prove NON_COMPLIANT. "
                        "If source code implements the technical control required by the criterion, mark MET/COMPLIANT; "
                        "if reachability is genuinely uncertain and material, mark UNKNOWN; only mark NON_COMPLIANT with concrete violating code."
                    )
                    break
            # Runtime reachability guard (Task 03): if cited NON_COMPLIANT evidence looks
            # legacy/deprecated/disabled while another accepted REPOSITORY_SOURCE shows an active
            # enabled implementation (and rationale hasn't reconciled reachability/entry points),
            # require explicit active-implementation verification.
            cited_legacy = False
            other_active_ev = False
            for eid in evidence_ids:
                ev = evidence_by_id.get(eid) or {}
                if ev.get("type") != "REPOSITORY_SOURCE":
                    continue
                p = ev.get("payload") or {}
                txt = f"{p.get('path', '')} {p.get('excerpt', '')}".lower()
                if any(m in txt for m in ("legacy", "deprecated", "unused", "disabled")):
                    cited_legacy = True
            for oeid, oev in evidence_by_id.items():
                if oev.get("type") == "REPOSITORY_SOURCE" and oev.get("state") in (None, "ACCEPTED"):
                    op = oev.get("payload") or {}
                    otxt = f"{op.get('path', '')} {op.get('excerpt', '')}".lower()
                    if ("v2" in otxt or "enable_auth = true" in otxt or "active" in otxt) and not any(
                        m in otxt for m in ("legacy", "deprecated", "unused")
                    ):
                        other_active_ev = True
            if cited_legacy and other_active_ev and not any(
                m in rationale.lower() for m in ("reachable", "entry point", "imported by", "wired in", "active path")
            ):
                issues.append("REACHABILITY_VERIFICATION_REQUIRED")
                repair_hints.append(
                    "Distinguish active implementation from deprecated/unreachable code by verifying imports, call paths, entry points, route registration, DI, or feature flags before concluding NON_COMPLIANT."
                )

    elif applicability == "NOT_APPLICABLE":
        if criteria:
            issues.append("NOT_APPLICABLE_MUST_HAVE_EMPTY_CRITERIA")
            repair_hints.append("Set criteria to [] when applicability is NOT_APPLICABLE.")
        basis_entries = decision.get("applicabilityBasis") or []
        has_not_established = any(b.get("finding") == "NOT_ESTABLISHED" for b in basis_entries)
        has_decisive_refutation = any(
            (b.get("kind") in {"APPLICABILITY_CONDITION", "OPERATIVE_SCOPE"} and b.get("finding") == "REFUTED")
            or (b.get("kind") == "EXCEPTION" and b.get("finding") == "ESTABLISHED")
            for b in basis_entries
        )
        if has_not_established and not has_decisive_refutation:
            issues.append("NOT_APPLICABLE_CANNOT_REST_ON_NOT_ESTABLISHED_BASIS")
            repair_hints.append("Investigate or open HITL for NOT_ESTABLISHED applicability elements instead of forcing NOT_APPLICABLE.")

    # Bind counterevidence verification to SEARCH_COVERAGE referenced by THIS decision/criteria,
    # matching current pinned commit. COMPLIANT and NOT_APPLICABLE require zero knownGaps and
    # zero truncated queries; NON_COMPLIANT backed by a positive REPOSITORY_SOURCE violation
    # remains valid even if unrelated search areas record metadata/coverage notes.
    allow_nonempty_gaps = (
        applicability == "APPLICABLE" and compliance == "NON_COMPLIANT" and has_positive_source
    )

    def _is_valid_bound_coverage(ev: dict[str, Any]) -> bool:
        if ev.get("type") != "SEARCH_COVERAGE" or ev.get("state") not in (None, "ACCEPTED"):
            return False
        if pinned_commit and ev.get("repositoryCommit") and ev.get("repositoryCommit") != pinned_commit:
            return False
        payload = ev.get("payload")
        if isinstance(payload, dict):
            if not allow_nonempty_gaps and payload.get("knownGaps"):
                return False
            queries = payload.get("queries")
            if isinstance(queries, list) and any(isinstance(q, dict) and q.get("truncated") for q in queries):
                return False
        return True

    has_bound_search_coverage = any(
        eid in evidence_by_id and _is_valid_bound_coverage(evidence_by_id[eid])
        for eid in evidence_ids
    )
    resolved_counterevidence = (
        counterevidence_checked if counterevidence_checked is not None else has_bound_search_coverage
    )
    if not resolved_counterevidence:
        issues.append("COUNTEREVIDENCE_NOT_CHECKED")
        referenced_cov = [
            evidence_by_id[eid]
            for eid in evidence_ids
            if eid in evidence_by_id and evidence_by_id[eid].get("type") == "SEARCH_COVERAGE"
        ]
        if referenced_cov and any(
            isinstance(ev.get("payload"), dict) and (ev["payload"].get("knownGaps") or any(isinstance(q, dict) and q.get("truncated") for q in (ev["payload"].get("queries") or [])))
            for ev in referenced_cov
        ):
            repair_hints.append(
                "Referenced SEARCH_COVERAGE has unresolved knownGaps or truncated queries. Actually investigate and resolve material gaps (never clear knownGaps without investigating), or conclude UNKNOWN if a material gap cannot be resolved."
            )
        else:
            repair_hints.append("Record bounded search coverage or alternative-implementation checks before concluding.")

    sufficiency = evaluate_evidence_sufficiency(
        has_relevant_evidence=bool(evidence_ids or fact_ids),
        provenance_verified=not missing_ev and not missing_facts and is_fresh,
        authority_valid=not any("SEARCH_COVERAGE" in issue for issue in issues),
        is_complete=not any(
            i in issues
            for i in (
                "APPLICABLE_REQUIRES_CRITERIA",
                "COMPLIANT_REQUIRES_ALL_CRITERIA_MET",
                "NOT_APPLICABLE_CANNOT_REST_ON_NOT_ESTABLISHED_BASIS",
            )
        ) and not any(i.startswith("CRITERION_MISSING_EVIDENCE:") for i in issues),
        has_material_conflict=has_material_conflict,
        is_traceable=bool(evidence_ids or fact_ids) and bool(rationale),
        is_fresh=is_fresh,
        counterevidence_checked=resolved_counterevidence,
        missing_material_info=[],
        can_investigate_further=bool(issues),
        rationale=rationale or "Semantic verification check",
    )

    verified = len(issues) == 0 and sufficiency.disposition == DECISION_DISPOSITIONS["AUTO_ACCEPT"]
    # Never emit AUTO_ACCEPT when semantic verification failed; coerce to INVESTIGATE_FURTHER.
    effective_disposition = (
        DECISION_DISPOSITIONS["AUTO_ACCEPT"]
        if verified
        else (
            DECISION_DISPOSITIONS["INVESTIGATE_FURTHER"]
            if sufficiency.disposition == DECISION_DISPOSITIONS["AUTO_ACCEPT"]
            else sufficiency.disposition
        )
    )
    recovery_options: tuple[str, ...] = ()
    if not verified:
        recovery_options = (
            "COMPLIANT: when cited source/facts support the actual criterion obligation under DEVELOPMENT_ONLY scope.",
            "NON_COMPLIANT: only when cited source/facts prove a concrete violation of the obligation.",
            "NOT_APPLICABLE: when operative scope or applicability conditions are refuted (criteria=[]).",
            "UNKNOWN: when material evidence or reachability remains insufficient after bounded investigation.",
        )
    return SemanticVerificationResult(
        verified=verified,
        disposition=effective_disposition,
        issues=tuple(issues),
        repair_hints=tuple(repair_hints),
        recovery_options=recovery_options,
    )
