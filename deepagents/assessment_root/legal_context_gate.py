"""Structural legal-context gate; never a legal interpretation or new authority."""
from __future__ import annotations

from typing import Any, Callable

from assessment_root.client import AssessmentApiError


# Mirror the closed LEGAL_SOURCE_CHUNK_STATUSES contract; a missing or unknown
# source effect must not become structural readiness through truthiness.
_LEGAL_EFFECTS = frozenset(("EFFECTIVE", "REPEALED", "FUTURE", "UNKNOWN"))


def inspect_legal_context(
    rule_set: dict[str, Any],
    rule: dict[str, Any],
    requirements: list[dict[str, Any]],
    relations: list[dict[str, Any]],
    read_source: Callable[[str, str], dict[str, Any]],
) -> dict[str, Any]:
    """Business purpose: Establish whether a pinned rule has a usable legal-context closure.

    Business rules:
    - Rule-first is the fast path: use resolved, versioned structural authority without a legal search.
    - Missing dependency targets, invalid bindings and conflicting provenance fail closed.
    - A historical gap or source-only dependency triggers exact pinned provision reads, never a global search.
    - Structural readiness does not establish semantic correctness, legal effect or a criterion verdict.

    Execution flow:
    1. Check linked requirements, criterion bindings, conditions, modifiers, and explicit dependency IDs.
    2. Collect pinned source coordinates and validate claim-graph bindings when supplied.
    3. Read only exact unresolved provision dependencies and compare their pinned hashes.
    4. Return structural status, reasons and verified fallback text for Root and independent verification.

    Failure cases:
    - Missing or inconsistent authority, unresolved original references, or unavailable pinned source return BLOCKED.
    Side effects:
    - Read-only pinned provision calls when required; no changes to rule authority, evidence or decisions.
    """
    issues: list[str] = []
    fallback_reasons: list[str] = []
    sources: dict[tuple[str, str], dict[str, Any]] = {}
    required_reads: set[tuple[str, str]] = set()
    linked = set(rule.get("legalRequirementIds") or [])
    by_id = {row.get("legalRequirementId"): row for row in requirements}
    relation_ids = {row.get("relationId") for row in relations}
    graph = rule_set.get("semanticGraph") or {}
    claims = {row.get("claimId"): row for row in graph.get("claims") or []}

    if not linked or not linked.issubset(by_id) or len(by_id) != len(requirements):
        issues.append("MISSING_OR_DUPLICATE_LEGAL_REQUIREMENT")
    if not set(rule.get("contextRelationIds") or []).issubset(relation_ids):
        issues.append("MISSING_CONTEXT_RELATION")
    # The directed closure may not silently collapse repeated relation identities.
    if None in relation_ids or len(relation_ids) != len(relations):
        issues.append("MISSING_OR_DUPLICATE_CONTEXT_RELATION")
    criteria = rule.get("criteria") or []
    if not criteria or len({row.get("criterionId") for row in criteria}) != len(criteria):
        issues.append("MISSING_OR_DUPLICATE_CRITERION")
    for criterion in criteria:
        if not criterion.get("criterionId") or not str(criterion.get("statement") or "").strip():
            issues.append("MALFORMED_CRITERION")
        parents = criterion.get("legalRequirementIds")
        if parents is None:
            fallback_reasons.append("LEGACY_CRITERION_BINDING")
        elif not parents or not set(parents).issubset(linked):
            issues.append("INVALID_CRITERION_BINDING")

    # Deduplicate exact original references, but never hide conflicting hashes.
    for owner in [rule, *requirements, *relations]:
        refs = owner.get("sources") or []
        if owner.get("toSourceRef"):
            refs = [*refs, owner["toSourceRef"]]
        for source in refs:
            coordinate = (source.get("documentId"), source.get("locator"))
            digest = source.get("contentSha256")
            if not all(isinstance(value, str) and value.strip() for value in (*coordinate, digest)):
                issues.append("INVALID_LEGAL_SOURCE_REFERENCE")
                continue
            effect = source.get("legalEffectStatus")
            if effect is not None and (not isinstance(effect, str) or effect not in _LEGAL_EFFECTS):
                issues.append("INVALID_LEGAL_SOURCE_EFFECT")
                continue
            old = sources.get(coordinate)
            if old and (old.get("contentSha256") != digest or (
                old.get("legalEffectStatus") and source.get("legalEffectStatus")
                and old["legalEffectStatus"] != source["legalEffectStatus"]
            )):
                issues.append("CONFLICTING_LEGAL_SOURCE_HASH")
                continue
            if old is None or effect is not None:
                sources[coordinate] = source
            if effect in (None, "UNKNOWN"):
                required_reads.add(coordinate)

    for relation in relations:
        target, source = relation.get("toLegalRequirementId"), relation.get("toSourceRef")
        if relation.get("fromLegalRequirementId") not in by_id:
            issues.append("INVALID_CONTEXT_RELATION_ORIGIN")
        if target and target not in by_id:
            issues.append("MISSING_CONTEXT_REQUIREMENT")
        if bool(target) == bool(source):
            issues.append("INVALID_CONTEXT_RELATION_TARGET")
        if source and source.get("documentId") and source.get("locator"):
            # A source-only dependency has no materialized normative proposition in this packet.
            required_reads.add((source["documentId"], source["locator"]))

    for requirement in requirements:
        for field in ("applicabilityConditions", "qualifiers", "exceptions"):
            if not isinstance(requirement.get(field), list):
                fallback_reasons.append("MISSING_" + field.upper())
        operative = requirement.get("operativePropositions") or []
        if not operative or any(not item.get("actor") or not item.get("action") or not item.get("modality") for item in operative):
            fallback_reasons.append("MISSING_OPERATIVE_SCOPE")
        conditions = requirement.get("applicabilityConditions") or []
        logic = requirement.get("applicabilityLogic")
        if len(conditions) > 1 and not logic:
            fallback_reasons.append("UNRESOLVED_CONDITION_CONNECTOR")
        if logic:
            if logic.get("conditionLogic") not in {"ALL", "ANY"} or any(
                not isinstance(index, int) or isinstance(index, bool) or not 0 <= index < len(conditions)
                for index in logic.get("materialConditionIndices") or []
            ):
                issues.append("INVALID_APPLICABILITY_LOGIC")
        bindings = requirement.get("claimBindings") or []
        if bindings:
            if not claims:
                fallback_reasons.append("CLAIM_GRAPH_UNAVAILABLE")
            elif any(
                binding.get("claimId") not in claims
                or claims[binding["claimId"]].get("legalSourceVersionId") != rule_set.get("legalSourceVersionId")
                or not claims[binding["claimId"]].get("sourceNodeIds")
                for binding in bindings
            ):
                issues.append("INVALID_CLAIM_BINDING")
        elif not requirement.get("sources"):
            issues.append("MISSING_REQUIREMENT_PROVENANCE")

    # Legacy packets lacking the normalized fields need source review, not guessed defaults.
    if fallback_reasons:
        if not sources:
            issues.append("ORIGINAL_PROVISION_UNAVAILABLE")
        required_reads.update(sources)
    if not sources and not all(row.get("claimBindings") for row in requirements):
        issues.append("MISSING_LEGAL_PROVENANCE")
    if issues:
        return {"status": "BLOCKED", "issues": sorted(set(issues)), "sourceReads": []}

    verified_sources = []
    for document_id, locator in sorted(required_reads):
        pinned = sources.get((document_id, locator))
        if pinned is None:
            issues.append("ORIGINAL_PROVISION_UNBOUND")
            continue
        try:
            original = read_source(document_id, locator)
        except AssessmentApiError:
            issues.append("ORIGINAL_PROVISION_UNAVAILABLE")
            continue
        if (
            original.get("documentId") != document_id
            or original.get("locator") != locator
            or original.get("contentSha256") != pinned["contentSha256"]
            or not str(original.get("content") or "").strip()
            or not isinstance(original.get("legalEffectStatus"), str)
            or original["legalEffectStatus"] not in _LEGAL_EFFECTS
            or (pinned.get("legalEffectStatus") not in (None, "UNKNOWN")
                and original.get("legalEffectStatus") != pinned["legalEffectStatus"])
        ):
            issues.append("ORIGINAL_PROVISION_PROVENANCE_MISMATCH")
            continue
        # A successful read does not resolve an unknown legal effect; never turn it into readiness.
        if original.get("legalEffectStatus") == "UNKNOWN":
            issues.append("LEGAL_SOURCE_EFFECT_UNRESOLVED")
            continue
        # Return the actual original text and source effect, not a synthesized duty.
        verified_sources.append({key: original.get(key) for key in (
            "documentId", "locator", "contentSha256", "content", "hierarchy",
            "legalEffectStatus", "legalStatusSourceRef", "sourceEffectStatus",
        )})
    return {
        "status": "BLOCKED" if issues else ("PINNED_SOURCE_REVIEW" if verified_sources else "STRUCTURED_READY"),
        "issues": sorted(set(issues)),
        "fallbackReasons": sorted(set(fallback_reasons)),
        "sourceReads": verified_sources,
    }
