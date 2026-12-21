"""Deterministic validation of rule decisions and their evidence.

Derives freshness, conflict detection, criterion-level grounding, and counterevidence
verification from authoritative evidence/fact records rather than optimistic defaults.
"""

from __future__ import annotations

from dataclasses import dataclass
from difflib import get_close_matches
from itertools import combinations
import re
from typing import Any

from assessment_root.evidence_policy import (
    DECISION_DISPOSITIONS,
    EVIDENCE_SUFFICIENCY_STATUSES,
    evaluate_evidence_sufficiency,
)
from assessment_root.fact_resolution import has_conflicting_fact_polarity

_OCI_OBSERVATION_MARKER = re.compile(r"\boci\b|\bimage digest\b|\bverified image (?:inventory|observation)\b")

_NEGATIVE_RATIONALE_MARKERS = (
    "missing", "not implemented", "no implementation", "absent", "none found",
    "chưa có", "thiếu", "không tìm thấy",
)

_ENTAILMENT_STOP_WORDS = frozenset({
    "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
    "must", "shall", "should", "have", "has", "not", "rule", "criterion",
    "system", "before", "after", "when", "only", "used", "into",
})


def _stem_token(token: str) -> str:
    """Business purpose: Normalize English inflectional suffixes for criterion-to-evidence alignment.

    Business rules:
    - Strips common suffixes only when the resulting stem retains at least 4 characters.

    Execution flow:
    1. Strip punctuation and lowercase the token.
    2. Remove the first matching suffix when length permits.

    Failure cases:
    - Short or irregular tokens are returned unchanged without raising.

    Side effects:
    - Pure string computation; no state or I/O.
    """
    t = token.strip(".,;:()[]{}\"'_").lower()
    for suffix in ("ation", "ment", "ing", "ed", "es", "s"):
        if len(t) > len(suffix) + 3 and t.endswith(suffix):
            return t[: -len(suffix)]
    return t


def _normalized_stem_set(text: str) -> set[str]:
    """Business purpose: Extract normalized stems from criterion statements and evidence text.

    Business rules:
    - Excludes stop words and short tokens (< 3 characters) to avoid spurious overlap.

    Execution flow:
    1. Tokenize alphanumeric spans from lowercased text.
    2. Filter stop words and stem remaining tokens.

    Failure cases:
    - Empty input returns an empty set.

    Side effects:
    - Pure computation; no state or I/O.
    """
    import re
    raw_tokens = re.findall(r"[a-z0-9]+", text.lower())
    return {
        _stem_token(tok)
        for tok in raw_tokens
        if len(tok) > 2 and tok not in _ENTAILMENT_STOP_WORDS
    }


@dataclass(frozen=True)
class SemanticVerificationResult:
    """Outcome of independent semantic verification on an agent decision proposal."""

    verified: bool
    disposition: str
    issues: tuple[str, ...]
    repair_hints: tuple[str, ...]
    recovery_options: tuple[str, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        """Business purpose: Serialize semantic verification outcome into the tool contract shape.

        Business rules:
        - Preserves verification status, disposition, issues, repairHints, and recoveryOptions.

        Execution flow:
        1. Project dataclass fields into JSON-serializable lists and primitives.

        Failure cases:
        - Pure projection; no failure modes on valid SemanticVerificationResult instances.

        Side effects:
        - Read-only in-memory dictionary projection.
        """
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
    authoritative_rule_context: dict[str, Any] | None = None,
    pinned_commit: str | None = None,
    pinned_repositories: dict[str, str] | None = None,
    counterevidence_checked: bool | None = None,
    observed_violation_evidence_by_criterion: dict[str, str] | None = None,
    require_authoritative_evidence: bool = False,
) -> SemanticVerificationResult:
    """Business purpose: Independently verify a proposed RuleDecision before server submission.

    Business rules:
    - Never hardcodes is_fresh=True or has_material_conflict=False.
    - Freshness is derived from evidence acceptance state and pinned_commit match.
    - Runtime decisions require accepted and hydrated evidence.
    - Conflict is derived from opposite-polarity referenced facts or contradictory criterion rationales.
    - Counterevidence is derived from explicit receipt or presence of ACCEPTED SEARCH_COVERAGE evidence.
    - Read receipts for cited source spans cannot establish absence outside those spans. A repository witness label cannot substitute for recorded alternative searches.
    - Never returns AUTO_ACCEPT disposition when verification issues remain.
    - A NOT_DETERMINED criterion is an abstention: it must name its gap and cite complete recorded search coverage, and the rule outcome must follow from the criteria (any NOT_MET is NON_COMPLIANT, else any NOT_DETERMINED is INSUFFICIENT_EVIDENCE). A clean abstention is accepted as a deferral, never as an auto-accepted conclusion.

    Execution flow:
    1. Validate evidence and confirmed-fact references, legal-context IDs against the rule's linked requirements, freshness, and excerpt hashes.
    2. Check criterion-level entailment, rationale consistency, and reachability where required by the pinned criterion.
    3. Verify bound SEARCH_COVERAGE and evaluate overall evidence sufficiency.

    Failure cases:
    - Missing or mistyped references (a near-miss ID is answered with the closest accepted one), legal-context IDs outside the rule's linked requirements, stale commits, hash mismatches, or unsupported verdicts record structured issues and recovery_options.
    - An abstention without a gap, without a cited search coverage, contradicting a NOT_MET criterion is rejected with a correction.

    Side effects:
    - Read-only validation against supplied snapshots.
    """
    issues: list[str] = []
    repair_hints: list[str] = []
    # Loose fixtures keep their diagnostics. A real decision cannot trade provenance for a faster run.
    strict_evidence = require_authoritative_evidence

    applicability = str(decision.get("applicability") or "")
    compliance = str(decision.get("compliance") or "")
    criteria = decision.get("criteria") or []
    rationale = str(decision.get("rationale") or "").strip()

    all_refs: list[dict[str, Any]] = list(decision.get("references") or [])
    for crit in criteria:
        all_refs.extend(crit.get("references") or [])
    # Applicability findings carry authority-bearing references too; never leave
    # their evidence outside the decision's validated closure.
    for basis in decision.get("applicabilityBasis") or []:
        all_refs.extend(basis.get("references") or [])

    evidence_ids = list(dict.fromkeys(r["evidenceId"] for r in all_refs if r.get("type") == "ASSESSMENT_EVIDENCE" and r.get("evidenceId")))
    fact_ids = list(dict.fromkeys(r["factId"] for r in all_refs if r.get("type") == "CONFIRMED_FACT" and r.get("factId")))

    # Validate the evidence closure of referenced confirmed facts as well as
    # direct citations, without letting fact-support coverage replace the
    # decision's explicit counterevidence reference.
    fact_support_ids = {
        str(eid)
        for fid in fact_ids if fid in fact_by_id
        for eid in (fact_by_id[fid].get("evidenceIds") or [])
    }
    review_evidence_ids = list(dict.fromkeys([*evidence_ids, *sorted(fact_support_ids)]))
    missing_ev = [eid for eid in review_evidence_ids if eid not in evidence_by_id]
    missing_facts = [fid for fid in fact_ids if fid not in fact_by_id]
    if missing_ev:
        issues.append(f"UNKNOWN_EVIDENCE_REFS:{','.join(missing_ev)}")
        repair_hints.append("Cite only accepted evidence IDs returned by cite_repository_source or record_search_coverage.")
        repair_hints.extend(
            f"{eid} does not exist; the closest accepted evidence ID is {close[0]}, check that it is the one you mean."
            for eid in missing_ev
            if (close := get_close_matches(eid, list(evidence_by_id), n=1, cutoff=0.8))
        )
    if missing_facts:
        issues.append(f"UNKNOWN_FACT_REFS:{','.join(missing_facts)}")
        repair_hints.append("Reference only accepted fact IDs from get_assessment_context_page or accept_case_fact.")
        repair_hints.extend(
            f"{fid} does not exist; the closest accepted fact ID is {close[0]}. "
            "Copy it exactly as get_assessment_context_page returned it, in every reference that cites it."
            for fid in missing_facts
            if (close := get_close_matches(fid, list(fact_by_id), n=1, cutoff=0.8))
        )

    # legal_context_ids name the LegalRequirements linked to the rule (the IDs applicability_basis already uses), never
    # provision locators. Checked here, before any judge call, so a wrong ID costs no metered call and no server round trip.
    linked_requirement_ids = [
        str(lr["legalRequirementId"])
        for lr in (authoritative_rule_context or {}).get("legalRequirements") or []
        if isinstance(lr, dict) and lr.get("legalRequirementId")
    ]
    unknown_legal_context = list(dict.fromkeys(
        str(ref.get("legalContextId")) for ref in decision.get("legalContextRefs") or []
        if linked_requirement_ids and ref.get("legalContextId") not in linked_requirement_ids
    ))
    if unknown_legal_context:
        issues.append(f"UNKNOWN_LEGAL_CONTEXT:{','.join(unknown_legal_context)}")
        repair_hints.append(
            "legal_context_ids must be LegalRequirement IDs linked to this rule: the legalRequirementId values returned by "
            "get_assessment_rule (the same IDs applicability_basis uses), never provision locators or article references. "
            f"Valid IDs: {', '.join(linked_requirement_ids[:12])}."
        )

    # Reused facts must remain accepted at this case revision, including facts
    # cited only by applicability conditions. Older accepted facts remain valid
    # until superseded; a future or unbound revision cannot authorize a verdict.
    if decision.get("caseRevision") is not None:
        current_revision = decision["caseRevision"]
        for fid in fact_ids:
            fact = fact_by_id.get(fid)
            if fact is None:
                continue
            revision = fact.get("caseRevision")
            if (
                fact.get("state") != "ACCEPTED"
                or not isinstance(revision, int)
                or isinstance(revision, bool)
                or not 0 <= revision <= current_revision
                or not fact.get("authority")
                or (fact.get("authority") == "EVIDENCE_CITED" and not fact.get("evidenceIds"))
            ):
                issues.append(f"STALE_OR_INVALID_FACT:{fid}")
                repair_hints.append("Reload current accepted facts with verified authority and evidence links.")

    def _source_pin_matches(ev: dict[str, Any]) -> bool:
        """Business purpose: Verify source evidence against its own immutable repository pin.
        Business rules:
        - Multi-repository evidence must name the exact authorized repository key and commit.
        - OCI evidence is bound to the source commit of the inspected image. Human evidence has separate authority.
        Execution flow:
        1. Select the repository pin for source/coverage records. 2. Compare the actual commit.
        Failure cases:
        - Missing or foreign repository pins reject source evidence.
        Side effects:
        - Pure inspection of server-owned records.
        """
        if ev.get("type") not in ("REPOSITORY_SOURCE", "REPOSITORY_DOCUMENT", "SEARCH_COVERAGE", "OCI_ARTIFACT"):
            return True
        if pinned_repositories:
            key = ev.get("repositoryKey") or (ev.get("payload") or {}).get("repositoryKey")
            expected = pinned_repositories.get(key)
            return bool(expected and ev.get("repositoryCommit") == expected)
        return not pinned_commit or ev.get("repositoryCommit") == pinned_commit

    # The runtime always requires explicit acceptance and source hydration on the referenced evidence closure.
    stale_or_invalid_ev = [
        eid for eid in review_evidence_ids
        if eid in evidence_by_id and (
            evidence_by_id[eid].get("state") not in (None, "ACCEPTED")
            or (strict_evidence and evidence_by_id[eid].get("state") != "ACCEPTED")
            or not _source_pin_matches(evidence_by_id[eid])
            or (evidence_by_id[eid].get("type") == "REPOSITORY_DOCUMENT"
                and (evidence_by_id[eid].get("documentVerified") is not True
                     or not (evidence_by_id[eid].get("payload") or {}).get("excerpt")))
            or (
                strict_evidence
                and evidence_by_id[eid].get("type") == "REPOSITORY_SOURCE"
                and not (evidence_by_id[eid].get("payload") or {}).get("excerpt")
            )
        )
    ]
    hash_mismatched_ev = [
        eid for eid in review_evidence_ids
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
    conflicting_pair = next(
        (pair for pair in combinations(referenced_facts, 2) if has_conflicting_fact_polarity(list(pair))), None
    )
    has_material_conflict = conflicting_pair is not None
    if conflicting_pair:
        ids = ",".join(str(fact.get("factId") or fact.get("id")) for fact in conflicting_pair)
        issues.append(f"CONFLICTING_REFERENCED_FACTS:{ids}")
        repair_hints.append("Resolve contradictory accepted facts before concluding; the two that disagree are named above.")

    ev_types = [evidence_by_id[eid].get("type") for eid in evidence_ids if eid in evidence_by_id]
    has_positive_source = bool(fact_ids) or any(t != "SEARCH_COVERAGE" for t in ev_types)

    # OCI observations are already persisted. Resolve only accepted records on the current pin.
    oci_digests = {
        eid: str((ev.get("payload") or {}).get("imageDigest") or "").lower()
        for eid, ev in evidence_by_id.items()
        if ev.get("type") == "OCI_ARTIFACT" and ev.get("state") == "ACCEPTED" and _source_pin_matches(ev)
    }

    if applicability == "APPLICABLE":
        if oci_digests and _OCI_OBSERVATION_MARKER.search(rationale.casefold()) and not any(
            ref.get("type") == "ASSESSMENT_EVIDENCE" and ref.get("evidenceId") in oci_digests
            for criterion in criteria for ref in criterion.get("references") or []
        ):
            # Only Root can identify which criterion the rule summary's observation supports.
            issues.append("OCI_EVIDENCE_REFERENCE_REQUIRED")
            repair_hints.append(
                "The rule rationale uses OCI observations. Identify the affected criterion and cite the exact "
                "matching OCI evidenceId in that criterion's references. Use get_assessment_context if needed."
            )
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
            if oci_digests:
                gap = crit.get("gap") or {}
                observation = " ".join([crit_rationale, *(gap.get("attempts") or [])]).casefold()
                digests = set(re.findall(r"\bsha256:[a-f0-9]{64}\b", observation))
                named = {eid for eid, digest in oci_digests.items() if eid.casefold() in observation or digest in digests}
                explicit_oci = _OCI_OBSERVATION_MARKER.search(observation)
                cited = {
                    ref.get("evidenceId") for ref in crit_refs
                    if ref.get("type") == "ASSESSMENT_EVIDENCE"
                }
                # A rule-level citation does not identify which criterion used an image observation.
                cited_oci = oci_digests.keys() & cited
                if (named and not named <= cited) or (
                    explicit_oci and (
                        not cited_oci or (digests and not digests <= {oci_digests[eid] for eid in cited_oci})
                    )
                ):
                    issues.append(f"OCI_EVIDENCE_REFERENCE_REQUIRED:{crit_id}")
                    candidates = ", ".join(
                        f"{eid} ({oci_digests[eid]})" for eid in sorted(named or oci_digests.keys())
                    )
                    repair_hints.append(
                        f"Criterion {crit_id} uses OCI observations. Add their exact evidence IDs to this criterion's "
                        f"references, retaining its other evidence. Matching accepted OCI records: {candidates}."
                    )
            if crit_outcome == "MET" and crit_id == "third-party-license-tracking":
                # An inventory and package declarations cannot prove the right to use the components.
                declaration_names = {
                    "package.json", "pnpm-lock.yaml", "package-lock.json", "yarn.lock",
                    "pyproject.toml", "uv.lock", "poetry.lock", "requirements.txt",
                }
                records = [evidence_by_id.get(ref.get("evidenceId"), {}) for ref in crit_refs
                           if ref.get("type") == "ASSESSMENT_EVIDENCE"]
                if records and not any(ref.get("type") == "CONFIRMED_FACT" for ref in crit_refs) and all(
                    row.get("type") in {"OCI_ARTIFACT", "SEARCH_COVERAGE"} or (
                        row.get("type") == "REPOSITORY_SOURCE"
                        and str((row.get("payload") or {}).get("path", "")).rsplit("/", 1)[-1] in declaration_names
                    ) for row in records
                ):
                    issues.append(f"LICENSE_DECLARATIONS_ONLY:{crit_id}")
                    repair_hints.append(
                        f"{crit_id}: package declarations identify license labels only. If the missing permission "
                        "cannot be established from pinned sources, keep the existing citations, add relevant "
                        "recorded coverage and a concrete gap, set NOT_DETERMINED and resubmit this criterion "
                        "with the corresponding aggregate. Reuse matching accepted coverage."
                    )
            if crit_outcome in {"MET", "NOT_MET"} and not crit_refs:
                issues.append(f"CRITERION_MISSING_EVIDENCE:{crit_id}")
                repair_hints.append(f"Attach concrete evidence/fact references to criterion {crit_id}.")
            if crit_outcome == "NOT_DETERMINED":
                # An abstention is the auditor's own conclusion that bounded investigation could not settle the
                # criterion: it must say what is missing and what was tried, and cite the recorded search that
                # proves the search happened. The server enforces the same two conditions.
                gap = crit.get("gap") if isinstance(crit.get("gap"), dict) else {}
                attempts = gap.get("attempts")
                if (
                    gap.get("kind") not in {"NOT_OBSERVABLE", "NOT_FOUND"}
                    or not str(gap.get("missingInformation") or "").strip()
                    or not isinstance(attempts, list)
                    or not any(str(a).strip() for a in attempts)
                ):
                    issues.append(f"ABSTENTION_GAP_REQUIRED:{crit_id}")
                    repair_hints.append(
                        f"Criterion {crit_id} is NOT_DETERMINED: add a gap with kind NOT_OBSERVABLE (the repository cannot show it) "
                        "or NOT_FOUND (the recorded search found nothing either way), the concrete missing information and at least one attempt."
                    )
                cites_coverage = any(
                    ref.get("type") == "ASSESSMENT_EVIDENCE"
                    and (evidence_by_id.get(ref.get("evidenceId") or "") or {}).get("type") == "SEARCH_COVERAGE"
                    for ref in crit_refs
                )
                # An unknown evidence ID is already reported as UNKNOWN_EVIDENCE_REFS; do not report it twice.
                if not cites_coverage and not any(ref.get("evidenceId") in missing_ev for ref in crit_refs):
                    issues.append(f"ABSTENTION_COVERAGE_REQUIRED:{crit_id}")
                    repair_hints.append(
                        f"Criterion {crit_id} is NOT_DETERMINED but cites no recorded search coverage. Add an existing relevant "
                        "complete coverage evidenceId to this criterion's references. If none exists, run the searches that bear "
                        "on it and call record_search_coverage with known_gaps=[] and no truncated query."
                    )
            if not strict_evidence and crit_outcome == "MET" and any(
                m in crit_rationale.lower() for m in _NEGATIVE_RATIONALE_MARKERS
            ):
                has_material_conflict = True
                issues.append(f"CRITERION_MET_CONTRADICTS_RATIONALE:{crit_id}")
                repair_hints.append(f"Criterion {crit_id} is marked MET but rationale states missing/absent implementation.")
            # Relevance-floor check against ACTUAL evidence/fact content ONLY (P1-04):
            # morphological stem overlap serves strictly as a minimum relevance filter to reject
            # completely off-topic evidence, never as semantic proof of compliance.
            is_placeholder_stmt = crit_statement.lower() in {
                f"criterion {crit_id.lower()} statement",
                f"criterion {crit_id.lower()}",
            }
            if (
                not strict_evidence and crit_statement and not is_placeholder_stmt
                and crit_refs and crit_outcome in {"MET", "NOT_MET"}
            ):
                stmt_stems = _normalized_stem_set(crit_statement)
                ev_texts: list[str] = []
                for ref in crit_refs:
                    eid = ref.get("evidenceId")
                    if eid and eid in evidence_by_id:
                        payload = evidence_by_id[eid].get("payload") or {}
                        if isinstance(payload, dict):
                            ev_texts.append(
                                " ".join(
                                    str(payload.get(k) or "")
                                    for k in ("excerpt", "content", "claim", "path", "symbol")
                                ).lower()
                            )
                    fid = ref.get("factId")
                    if fid and fid in fact_by_id:
                        ev_texts.append(str(fact_by_id[fid].get("statement") or "").lower())
                # Include decision-level confirmed facts bound to this packet so cross-rule
                # applicability facts (e.g. commercial hiring) contribute to criterion grounding.
                for fid in fact_ids:
                    if fid in fact_by_id:
                        ev_texts.append(str(fact_by_id[fid].get("statement") or "").lower())
                combined_ev = " ".join(ev_texts).strip()
                ev_stems = _normalized_stem_set(combined_ev)
                has_human_fact = any(
                    fact_by_id.get(fid, {}).get("authority") in {"HUMAN_PROVIDED", "HUMAN_CONFIRMED"}
                    for fid in fact_ids
                )
                # Lexical overlap is an offline diagnostic and does not override authoritative human facts.
                if (
                    combined_ev
                    and stmt_stems
                    and crit_statement.isascii()
                    and combined_ev.isascii()
                    and not has_human_fact
                ):
                    overlap_count = sum(1 for stem in stmt_stems if stem in ev_stems)
                    required_overlap = min(2, len(stmt_stems))
                    if overlap_count < required_overlap:
                        issues.append(f"CRITERION_EVIDENCE_LACKS_ENTAILMENT:{crit_id}")
                        repair_hints.append(
                            f"Cite source code or accepted fact content that directly addresses criterion {crit_id} obligations."
                        )

        if compliance == "COMPLIANT":
            if any(c.get("outcome") != "MET" for c in criteria):
                issues.append("COMPLIANT_REQUIRES_ALL_CRITERIA_MET")
                repair_hints.append(
                    "Do not mark rule COMPLIANT while any criterion is NOT_MET (the rule is NON_COMPLIANT) or NOT_DETERMINED "
                    "(the rule is INSUFFICIENT_EVIDENCE)."
                )
            if not has_positive_source:
                issues.append("COMPLIANT_CANNOT_RELY_ONLY_ON_SEARCH_COVERAGE")
                repair_hints.append("Cite positive REPOSITORY_SOURCE, REPOSITORY_DOCUMENT or HUMAN_ANSWER evidence proving the control is implemented.")
        elif compliance == "NON_COMPLIANT":
            if not any(c.get("outcome") == "NOT_MET" for c in criteria):
                issues.append("NON_COMPLIANT_REQUIRES_NOT_MET_CRITERION")
                repair_hints.append("At least one criterion must be NOT_MET with supporting evidence or bounded search coverage.")
            # Legacy offline heuristics do not establish violations for runtime decisions.
            _CALLER_CONCEPT_STEMS = frozenset({
                "caller", "call", "invoc", "invok", "wire", "wir", "connect",
                "entrypoint", "endpoint", "integrat", "rout", "sink",
            })
            _ABSENCE_CONCEPT_STEMS = frozenset({
                "no", "not", "never", "absent", "without", "lack", "missing",
                "does", "did", "unverified", "establish", "demonstrat",
            })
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
                rat_stems = _normalized_stem_set(c_rat)
                argues_absence_of_caller = bool(rat_stems & _CALLER_CONCEPT_STEMS) and bool(
                    rat_stems & _ABSENCE_CONCEPT_STEMS
                )
                # Only actual source excerpts (never agent rationale) can demonstrate a code defect.
                excerpt_shows_defect = bool(
                    re.search(r"\b(notimplementederror|raw_pii|plaintext|unencrypted)\b", c_excerpts)
                    or ("raise " not in c_excerpts and "if " not in c_excerpts and "def " in c_excerpts and "pass" in c_excerpts)
                )
                if not strict_evidence and argues_absence_of_caller and not excerpt_shows_defect:
                    issues.append("UNSUPPORTED_NON_COMPLIANT_FROM_ABSENCE_OF_CALLER")
                    repair_hints.append(
                        "A missing caller or entrypoint alone does not prove NON_COMPLIANT. "
                        "If source code implements the technical control required by the criterion, mark MET/COMPLIANT; "
                        "if reachability is genuinely uncertain, trace the callers and entry points further, decide from what the source shows, and mark NON_COMPLIANT only with concrete violating code."
                    )
                    break
            # Multi-source reachability check: if NON_COMPLIANT cites a disabled-flag path while another
            # accepted REPOSITORY_SOURCE in evidence_by_id implements the same criterion concept as enabled,
            # require explicit call-path/entry-point/configuration reconciliation.
            cited_disabled_source = any(
                evidence_by_id.get(eid, {}).get("type") == "REPOSITORY_SOURCE"
                and bool(re.search(r"=\s*false\b", str((evidence_by_id.get(eid, {}).get("payload") or {}).get("excerpt") or "").lower()))
                for eid in evidence_ids
            )
            other_enabled_source = any(
                oeid not in evidence_ids
                and oev.get("type") == "REPOSITORY_SOURCE"
                and oev.get("state") in (None, "ACCEPTED")
                and bool(re.search(r"=\s*true\b", str((oev.get("payload") or {}).get("excerpt") or "").lower()))
                for oeid, oev in evidence_by_id.items()
            )
            if not strict_evidence and cited_disabled_source and other_enabled_source and not any(
                m in rationale.lower() for m in ("reachable", "entry point", "imported by", "wired in", "active path")
            ):
                issues.append("REACHABILITY_VERIFICATION_REQUIRED")
                repair_hints.append(
                    "Distinguish active implementation from disabled/unreachable code by verifying imports, call paths, entry points, route registration, DI, or feature flags before concluding NON_COMPLIANT."
                )

        elif compliance == "INSUFFICIENT_EVIDENCE":
            # The rule outcome is derived from its criteria; a proven violation is never hidden by an unrelated gap.
            if not any(c.get("outcome") == "NOT_DETERMINED" for c in criteria):
                issues.append("INSUFFICIENT_EVIDENCE_REQUIRES_NOT_DETERMINED_CRITERION")
                repair_hints.append(
                    "INSUFFICIENT_EVIDENCE needs at least one NOT_DETERMINED criterion with its gap; "
                    "when every criterion is MET the rule is COMPLIANT."
                )
            if any(c.get("outcome") == "NOT_MET" for c in criteria):
                issues.append("INSUFFICIENT_EVIDENCE_FORBIDS_NOT_MET_CRITERION")
                repair_hints.append(
                    "A NOT_MET criterion makes the rule NON_COMPLIANT even when another criterion is NOT_DETERMINED; "
                    "set compliance to NON_COMPLIANT and keep the NOT_DETERMINED criterion with its gap."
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
            repair_hints.append("Investigate indicators for NOT_ESTABLISHED applicability elements; if they stay silent, presume the condition holds, decide APPLICABLE and state the assumption. Never force NOT_APPLICABLE.")

    # Bind counterevidence verification to SEARCH_COVERAGE referenced by THIS decision/criteria,
    # matching current pinned commit. COMPLIANT and NOT_APPLICABLE require zero knownGaps and
    # zero truncated queries; NON_COMPLIANT backed by a positive REPOSITORY_SOURCE violation
    # remains valid even if unrelated search areas record metadata/coverage notes.
    allow_nonempty_gaps = (
        not strict_evidence and applicability == "APPLICABLE"
        and compliance == "NON_COMPLIANT" and has_positive_source
    )

    def _is_valid_bound_coverage(ev: dict[str, Any]) -> bool:
        """Business purpose: Verify that a referenced SEARCH_COVERAGE record supports bounded completeness.

        Business rules:
        - Coverage must be ACCEPTED and match pinned_commit when provided.
        - Truncated queries or non-empty knownGaps invalidate completeness unless positive violation evidence overrides.

        Execution flow:
        1. Check evidence type, acceptance state, and commit pin.
        2. Inspect knownGaps and query truncation flags.

        Failure cases:
        - Returns False when coverage is stale, truncated, or retains unresolved gaps.

        Side effects:
        - Pure inspection; no state mutation.
        """
        if ev.get("type") != "SEARCH_COVERAGE" or ev.get("state") not in (None, "ACCEPTED"):
            return False
        # Missing pin/coverage metadata is not an affirmative completeness receipt.
        if not _source_pin_matches(ev):
            return False
        payload = ev.get("payload")
        if not isinstance(payload, dict) or not isinstance(payload.get("knownGaps"), list):
            return False
        if not allow_nonempty_gaps and payload["knownGaps"]:
            return False
        queries = payload.get("queries")
        if not isinstance(queries, list) or any(
            not isinstance(q, dict) or q.get("truncated") is not False for q in queries
        ):
            return False
        return True

    # Why: apps/api rejects ANY referenced SEARCH_COVERAGE with truncated queries or unresolved
    # gaps (SEARCH_COVERAGE_INCOMPLETE), even if another complete SEARCH_COVERAGE is also cited.
    # How: Require all referenced SEARCH_COVERAGE records to be valid before passing locally.
    has_invalid_referenced_coverage = any(
        eid in evidence_by_id
        and evidence_by_id[eid].get("type") == "SEARCH_COVERAGE"
        and not _is_valid_bound_coverage(evidence_by_id[eid])
        for eid in evidence_ids
    )
    has_bound_search_coverage = not has_invalid_referenced_coverage and any(
        eid in evidence_by_id and _is_valid_bound_coverage(evidence_by_id[eid])
        for eid in evidence_ids
    )
    # Span receipts establish what was read, not which alternatives were searched.
    # Classify the persisted shape as well, so a later run cannot widen old receipts.
    bound_coverages = {
        eid: evidence_by_id[eid].get("payload") or {}
        for eid in evidence_ids if eid in evidence_by_id and _is_valid_bound_coverage(evidence_by_id[eid])
    }
    span_coverage_ids = {
        eid for eid, payload in bound_coverages.items()
        if not payload.get("queries")
        and payload.get("scopes")
        and all(scope.get("kind") == "SOURCE_FILE" for scope in payload["scopes"])
    }
    if span_coverage_ids and applicability == "APPLICABLE" and compliance == "NON_COMPLIANT":
        for criterion in criteria:
            if criterion.get("outcome") != "NOT_MET":
                continue
            criterion_id = str(criterion.get("criterionId") or "")
            cited_ids = {
                ref.get("evidenceId") for ref in (criterion.get("references") or [])
                if ref.get("type") == "ASSESSMENT_EVIDENCE"
            }
            # A broader search must be cited by this criterion, not another criterion
            # or the overall decision. Its scope still limits any absence claim.
            if any(bound_coverages.get(eid, {}).get("queries") for eid in cited_ids):
                continue
            observed_id = (observed_violation_evidence_by_criterion or {}).get(criterion_id)
            observed = evidence_by_id.get(observed_id or "", {})
            if (
                observed_id in cited_ids
                # Direct human evidence can establish the failure independently. A source or
                # document excerpt still needs authenticated search coverage for alternatives.
                and observed.get("type") == "HUMAN_ANSWER"
                and observed.get("state") == "ACCEPTED"
            ):
                continue
            issues.append(f"SPAN_COVERAGE_CANNOT_ESTABLISH_ABSENCE:{criterion_id}")
            repair_hints.append(
                f"Criterion {criterion_id}: the receipt verifies only cited source files or spans. "
                "An observed_violation_evidence_id on a repository excerpt does not extend this receipt. "
                "For NOT_MET based on repository evidence, inspect material alternatives and cite the "
                "authenticated query coverage in this criterion. Use NOT_DETERMINED with the exact unresolved "
                "capability and investigation attempts if the investigation cannot settle it."
            )

    # Why: A span-only coverage receipt (queries=[]) only records that specific source spans were read;
    # it never proves a repository search was run and returned nothing.
    # How: Reject NOT_DETERMINED with gap.kind == "NOT_FOUND" unless the criterion cites at least one
    # bound coverage record with non-empty untruncated queries.
    # Invariant: NOT_OBSERVABLE gaps (e.g. external operational facts) remain eligible with span-only receipts.
    if span_coverage_ids and applicability == "APPLICABLE":
        for criterion in criteria:
            if criterion.get("outcome") != "NOT_DETERMINED":
                continue
            gap = criterion.get("gap") or {}
            if gap.get("kind") != "NOT_FOUND":
                continue
            criterion_id = str(criterion.get("criterionId") or "")
            cited_ids = {
                ref.get("evidenceId") for ref in (criterion.get("references") or [])
                if ref.get("type") == "ASSESSMENT_EVIDENCE"
            }
            if any(bound_coverages.get(eid, {}).get("queries") for eid in cited_ids):
                continue
            issues.append(f"SPAN_COVERAGE_CANNOT_ESTABLISH_NOT_FOUND:{criterion_id}")
            repair_hints.append(
                f"Criterion {criterion_id}: gap.kind=NOT_FOUND requires a recorded untruncated search, not a "
                "span-only receipt (queries=[]). Run a narrow, untruncated search for the missing files/handlers "
                "and call record_search_coverage(known_gaps=[]) without source_evidence_ids; then decide MET, "
                "NOT_MET, or NOT_DETERMINED from the actual search results."
            )

    # Why: Prevent two real-run INSUFFICIENT_EVIDENCE failure modes observed in MZpE:
    # 1. Cross-rule laziness: citing an earlier rule's SEARCH_COVERAGE (e.g. biometric queries)
    #    to punt an unrelated rule (e.g. cloud-encryption, delete-on-request) to NOT_FOUND.
    # 2. Assumed applicability + NOT_FOUND: assuming a repo has a specialized capability
    #    ("Assumption: ...") with zero positive source evidence and punting to NOT_FOUND
    #    instead of refuting the capability (NOT_APPLICABLE) after a 0-hit bounded search.
    if applicability == "APPLICABLE":
        _GENERIC_RULE_TOKENS = frozenset({
            "check", "rule", "without", "with", "from", "that", "this",
            "data", "system", "user", "users", "info", "information",
            "when", "must", "only", "consent", "access", "request",
        })
        rule_slug = str(decision.get("assessmentRuleId") or "").split(":")[-1]
        basis_entries = decision.get("applicabilityBasis") or []
        has_assumed_basis = any(
            str(b.get("rationale") or "").strip().lower().startswith(("assumption:", "giả định:", "assumption ", "giả định "))
            for b in basis_entries
            if isinstance(b, dict)
        )
        not_found_criteria = [
            c for c in criteria
            if c.get("outcome") == "NOT_DETERMINED" and (c.get("gap") or {}).get("kind") == "NOT_FOUND"
        ]
        if (
            not strict_evidence
            and compliance == "INSUFFICIENT_EVIDENCE"
            and not has_positive_source
            and has_assumed_basis
            and not_found_criteria
        ):
            issues.append("ASSUMED_APPLICABILITY_WITH_NOT_FOUND")
            repair_hints.append(
                "You assumed applicability ('Assumption:') with zero positive repository evidence and "
                "marked criteria NOT_DETERMINED (gap.kind=NOT_FOUND). Do NOT assume an unverified "
                "domain capability (e.g. credit scoring, biometrics, hiring) applies and punt to "
                "INSUFFICIENT_EVIDENCE. If a complete untruncated search across the actual codebase "
                "found 0 hits while README/controllers show a different domain, mark that capability "
                "condition REFUTED and submit NOT_APPLICABLE (criteria=[]). Otherwise, search the "
                "actual implementation directories (ls('/') first) and cite concrete REPOSITORY_SOURCE files."
            )
        for criterion in not_found_criteria:
            gap = criterion.get("gap") or {}
            criterion_id = str(criterion.get("criterionId") or "")
            cited_ids = {
                ref.get("evidenceId") for ref in (criterion.get("references") or [])
                if ref.get("type") == "ASSESSMENT_EVIDENCE"
            }
            cited_queries = [
                q
                for eid in cited_ids
                for q in (bound_coverages.get(eid, {}).get("queries") or [])
                if isinstance(q, dict)
            ]
            if not cited_queries:
                continue
            domain_tokens = {
                tok for tok in re.findall(r"[a-z]{4,}", f"{rule_slug} {criterion_id}".lower())
                if tok not in _GENERIC_RULE_TOKENS
            }
            query_patterns = [
                str(q.get("pattern") or q.get("query") or "").strip().lower()
                for q in cited_queries
                if str(q.get("pattern") or q.get("query") or "").strip()
            ]
            if domain_tokens and query_patterns and len(query_patterns) == len(cited_queries):
                attempts_text = " ".join(str(a) for a in (gap.get("attempts") or [])).lower()
                has_domain_overlap = any(
                    dt[:4] in pat or pat[:4] in dt
                    for dt in domain_tokens
                    for pat in query_patterns
                    if len(pat) >= 4
                )
                has_synonym_attempt = any(
                    len(pat) >= 3 and pat in attempts_text
                    for pat in query_patterns
                )
                if not has_domain_overlap and not has_synonym_attempt:
                    issues.append(f"UNRELATED_SEARCH_COVERAGE_FOR_NOT_FOUND:{criterion_id}")
                    repair_hints.append(
                        f"Criterion {criterion_id}: cited SEARCH_COVERAGE only contains queries "
                        f"({', '.join(query_patterns[:5])}) from an unrelated investigation. "
                        "If an earlier complete SEARCH_COVERAGE in `availableCompleteCoverageIds` already covers THIS rule's domain, "
                        "cite that matching ID; if you already searched THIS rule's domain in this wave, call record_search_coverage(known_gaps=[]) "
                        "(without source_evidence_ids); otherwise inspect the real implementation/LICENSE/manifests and decide "
                        "MET/NOT_MET (COMPLIANT/NON_COMPLIANT) whenever observable in the repository."
                    )

    # When NOT_APPLICABLE is established via decisive applicability refutation backed
    # solely by HUMAN_PROVIDED confirmed facts (e.g., private entity identity vs state agency)
    # without citing repository source evidence, repository SEARCH_COVERAGE is not required.
    pure_human_na_refutation = (
        applicability == "NOT_APPLICABLE"
        and not any(
            evidence_by_id.get(eid, {}).get("type") in {"REPOSITORY_SOURCE", "REPOSITORY_DOCUMENT"}
            for eid in evidence_ids
        )
        and bool(fact_ids)
        and all(
            fact_by_id.get(fid, {}).get("authority") == "HUMAN_PROVIDED"
            and fact_by_id.get(fid, {}).get("state") in (None, "ACCEPTED")
            for fid in fact_ids
        )
        and any(
            (b.get("kind") in {"APPLICABILITY_CONDITION", "OPERATIVE_SCOPE"} and b.get("finding") == "REFUTED")
            or (b.get("kind") == "EXCEPTION" and b.get("finding") == "ESTABLISHED")
            for b in (decision.get("applicabilityBasis") or [])
        )
    )
    resolved_counterevidence = (
        counterevidence_checked
        if counterevidence_checked is not None
        else (has_bound_search_coverage or pure_human_na_refutation)
    )
    if not resolved_counterevidence:
        issues.append("COUNTEREVIDENCE_NOT_CHECKED")
        referenced_cov = [
            evidence_by_id[eid]
            for eid in evidence_ids
            if eid in evidence_by_id and evidence_by_id[eid].get("type") == "SEARCH_COVERAGE"
        ]
        bad_cov_ids = [
            str(eid)
            for eid in evidence_ids
            if eid in evidence_by_id
            and evidence_by_id[eid].get("type") == "SEARCH_COVERAGE"
            and isinstance(evidence_by_id[eid].get("payload"), dict)
            and (
                (not allow_nonempty_gaps and evidence_by_id[eid]["payload"].get("knownGaps"))
                or any(
                    isinstance(q, dict) and q.get("truncated")
                    for q in (evidence_by_id[eid]["payload"].get("queries") or [])
                )
            )
        ]
        if bad_cov_ids:
            # Why: Name the exact incomplete coverage IDs and explain why completed negative searches or
            # off-repo operational gaps do not belong in `known_gaps`, preventing infinite retry loops.
            repair_hints.append(
                f"Referenced SEARCH_COVERAGE ({', '.join(bad_cov_ids)}) contains known gaps or truncated queries; "
                "the server requires complete cited investigation. Do NOT put '0 hits / absent README / complete search' "
                "prose inside known_gaps, and do NOT keep citing old incomplete coverage IDs once a complete "
                "record_search_coverage(known_gaps=[]) is recorded. If complete bounded investigation cannot settle "
                "an external criterion, mark it NOT_DETERMINED and record the gap. Ask only about decisive missing "
                "business fact about intended users, workflow or use of the output. An applicability assumption cannot settle a criterion."
            )
            # Why: Steer the agent to record a fresh narrow untruncated search for this rule rather than
            # taking the span-only source_evidence_ids shortcut that blocks NOT_MET/NOT_FOUND and forces NOT_DETERMINED.
            repair_hints.append(
                "To get complete coverage for THIS rule, run a narrow, untruncated search (scoped to the relevant "
                "directory/files or pattern) and call record_search_coverage(known_gaps=[]) WITHOUT source_evidence_ids, "
                "then cite that new evidenceId. Use source_evidence_ids ONLY when a single verified file span settles "
                "a MET criterion and you do not need query coverage for NOT_MET, NOT_FOUND, or NOT_APPLICABLE."
            )
        else:
            # Why: "record coverage" alone made the model record again and resubmit without citing it.
            repair_hints.append(
                "This decision cites no complete SEARCH_COVERAGE record. Add the evidenceId returned by "
                "record_search_coverage to this decision's `references`; recording coverage without citing it "
                "does not count. If no complete record exists (known_gaps empty, no truncated query), run the "
                "searches and record one first."
            )

    # An abstention names what it could not settle; those gaps are the material information the policy sees as missing.
    # It is a deferral only when nothing else is wrong with the packet, so it is "permanently unverifiable" only while
    # no other issue stands (the same proof the server gate requires before it accepts a deferral).
    abstains = applicability == "APPLICABLE" and compliance == "INSUFFICIENT_EVIDENCE"
    missing_material_info = [
        str((c.get("gap") or {}).get("missingInformation") or c.get("criterionId") or "").strip()
        for c in criteria
        if abstains and c.get("outcome") == "NOT_DETERMINED"
    ]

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
        missing_material_info=missing_material_info,
        can_investigate_further=bool(issues),
        is_permanently_unverifiable=abstains and not issues,
        rationale=rationale or "Semantic verification check",
    )

    # An abstention is accepted only as a deferral whose single unmet sufficiency criterion is the material
    # information its gaps name; it can never pass as an auto-accepted conclusion.
    abstention_accepted = (
        abstains
        and not issues
        and sufficiency.status == EVIDENCE_SUFFICIENCY_STATUSES["UNVERIFIABLE"]
        and sufficiency.disposition == DECISION_DISPOSITIONS["DEFER_AS_UNKNOWN"]
        and sufficiency.failed_criteria == ("MATERIALITY",)
    )
    verified = len(issues) == 0 and (
        sufficiency.disposition == DECISION_DISPOSITIONS["AUTO_ACCEPT"] or abstention_accepted
    )
    # Never emit AUTO_ACCEPT when semantic verification failed; coerce to INVESTIGATE_FURTHER.
    effective_disposition = (
        sufficiency.disposition
        if verified
        else (
            DECISION_DISPOSITIONS["INVESTIGATE_FURTHER"]
            if sufficiency.disposition == DECISION_DISPOSITIONS["AUTO_ACCEPT"]
            else sufficiency.disposition
        )
    )
    recovery_options: tuple[str, ...] = ()
    # Offer recovery only when deterministic validation found a repairable issue.
    if not verified and not any(issue.startswith("ABSTENTION_COVERAGE_REQUIRED:") for issue in issues):
        recovery_options = tuple([
            "COMPLIANT: when cited evidence and accepted facts support every applicable pinned criterion.",
            "NON_COMPLIANT: only when cited source/facts prove a concrete violation of the obligation.",
            "NOT_APPLICABLE: when operative scope or applicability conditions are refuted (criteria=[]).",
            "INSUFFICIENT_EVIDENCE: only when bounded investigation could not settle a criterion and no plain customer fact would; mark that criterion NOT_DETERMINED with its gap (what is missing, what you tried) and cite the complete SEARCH_COVERAGE.",
            "RECOVER_EVIDENCE: reuse accepted facts and investigate only the missing material lead. A stated assumption may support applicability, never a criterion outcome. Ask only for decisive missing business fact about the real workflow, enabled external integration or use of the output.",
        ])
    return SemanticVerificationResult(
        verified=verified,
        disposition=effective_disposition,
        issues=tuple(issues),
        repair_hints=tuple(repair_hints),
        recovery_options=recovery_options,
    )
