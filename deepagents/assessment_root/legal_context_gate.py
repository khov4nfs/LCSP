"""Structural legal-context gate; never a legal interpretation or new authority."""
from __future__ import annotations

from typing import Any, Callable

from assessment_root.client import AssessmentApiError


# Mirror the closed LEGAL_SOURCE_CHUNK_STATUSES contract; a missing or unknown
# source effect must not become structural readiness through truthiness.
_LEGAL_EFFECTS = frozenset(("EFFECTIVE", "REPEALED", "FUTURE", "UNKNOWN"))


def _claim_closure_issues(graph: dict[str, Any], bindings: list[dict[str, Any]]) -> list[str]:
    """Business purpose: Revalidate the committed V3 normative claim closure for a requirement.

    Business rules:
    - Only the canonical preparation closure algorithm determines required claim IDs and roles.
    - A binding to a real claim is insufficient when its role is wrong, unrelated, or a
      source-defined modifier is omitted.
    - This structural check does not establish the truth or legal effect of source text.
    Execution flow:
    1. Compare the supplied claim-role pairs and identify operative anchors.
    2. Compute the canonical closure for those anchors using the pinned graph.
    3. Reject missing, unrelated or duplicate pairs and invalid anchors.
    Failure cases:
    - Malformed graph or absent normative anchor returns an explicit blocking issue instead of guessing legal context.
    Side effects:
    - Pure in-memory validation; does not query the source, invoke a model or change authority.
    """
    from rule_set_preparation.semantic_closure import semantic_closure

    supplied = {(binding.get("claimId"), binding.get("role")) for binding in bindings}
    if len(supplied) != len(bindings):
        return ["DUPLICATE_CLAIM_BINDING"]
    anchors = sorted(claim_id for claim_id, role in supplied if role == "OPERATIVE_PROPOSITION")
    if not anchors:
        return ["LEGAL_NORMATIVE_ANCHOR_REQUIRED"]
    try:
        expected = {
            (item["claimId"], item["role"])
            for anchor in anchors
            for item in semantic_closure(graph, anchor)["claims"]
        }
    except (ValueError, KeyError, TypeError):
        return ["INVALID_SEMANTIC_CLOSURE"]
    issues = []
    if supplied - expected:
        issues.append("BINDING_OUTSIDE_SEMANTIC_CLOSURE")
    if expected - supplied:
        issues.append("INCOMPLETE_SEMANTIC_CLOSURE")
    return issues


def _verified_claim_sources(
    rule_set: dict[str, Any], graph: dict[str, Any],
    claims: dict[str, Any], requirements: list[dict[str, Any]],
) -> tuple[list[str], list[dict[str, Any]]]:
    """Business purpose: Require server-recomputed node integrity and effect for the selected claim closure.

    Business rules:
    - Bind the receipt to the exact Rule Set, source version, materialization and target date.
    - Every bound claim needs matching node identities, verified status and source provenance.
    - V3 and node-only historical claims require exact source-support span verification.
    Execution flow:
    1. Resolve only claim IDs bound to the selected directed Requirement closure.
    2. Validate receipt identity and each claim's complete node list and span status.
    3. Return the verified selected receipts and blocking issues for Root and semantic review.
    Failure cases:
    - Missing, stale, incomplete or non-effective verification blocks the verdict.
    Side effects:
    - Pure validation of leased API data; no model calls or source mutations.
    """
    bound_ids = {b["claimId"] for row in requirements for b in row.get("claimBindings") or []}
    if not bound_ids:
        return [], []
    receipt = rule_set.get("claimSourceVerification")
    if not isinstance(receipt, dict) or any(
        receipt.get(key) != value for key, value in (
            ("ruleSetVersionId", rule_set.get("ruleSetVersionId")),
            ("legalSourceVersionId", rule_set.get("legalSourceVersionId")),
            ("materializationId", graph.get("materializationId")),
            ("targetDate", graph.get("targetDate")),
        )
    ) or not receipt.get("ruleSetVersionId") or not receipt.get("materializationId"):
        return ["CLAIM_SOURCE_VERIFICATION_UNAVAILABLE"], []
    rows = receipt.get("claims")
    if not isinstance(rows, list) or not isinstance(receipt.get("effectIssues"), list):
        return ["INVALID_CLAIM_SOURCE_VERIFICATION"], []
    by_id = {row.get("claimId"): row for row in rows}
    if len(by_id) != len(rows):
        return ["INVALID_CLAIM_SOURCE_VERIFICATION"], []
    issues = list(receipt["effectIssues"])
    selected = []
    for identity in sorted(bound_ids):
        claim = claims.get(identity) or {}
        row = by_id.get(identity)
        if not row or not isinstance(row.get("issues"), list) or not isinstance(row.get("nodes"), list):
            issues.append("MISSING_CLAIM_SOURCE_VERIFICATION")
            continue
        issues.extend(row["issues"])
        nodes = row["nodes"]
        node_ids = [node.get("nodeId") for node in nodes]
        if not node_ids or len(set(node_ids)) != len(node_ids) or set(node_ids) != set(claim.get("sourceNodeIds") or []):
            issues.append("INCOMPLETE_CLAIM_NODE_VERIFICATION")
        requires_span = graph.get("contractVersion") == "LEGAL_GRAPH_V3" or any(
            not req.get("sources") and any(b["claimId"] == identity for b in req.get("claimBindings") or [])
            for req in requirements
        )
        if requires_span and row.get("spanVerified") is not True:
            issues.append("CLAIM_SOURCE_SPAN_UNVERIFIED")
        for node in nodes:
            raw_states = {"RAW_WINDOWS_VERIFIED", "STRUCTURAL_IDENTITY_ONLY"}
            if graph.get("contractVersion") != "LEGAL_GRAPH_V3":
                raw_states.add("HISTORICAL_WINDOWS_UNAVAILABLE")
            if node.get("rawContentVerification") not in raw_states:
                issues.append("CLAIM_NODE_RAW_CONTENT_UNVERIFIED")
            if node.get("effectiveStatus") != "EFFECTIVE":
                issues.append("CLAIM_SOURCE_NOT_EFFECTIVE")
            if not node.get("legalStatusSourceRefs"):
                issues.append("SOURCE_STATUS_PROVENANCE_MISSING")
            if any(not isinstance(node.get(key), str) or len(node[key]) != 64
                   or any(char not in "0123456789abcdef" for char in node[key])
                   for key in ("nodeId", "contentFingerprint", "contentSha256")):
                issues.append("INVALID_CLAIM_NODE_HASH")
        selected.append(row)
    return issues, selected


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
    claim_rows = graph.get("claims") or []
    claims = {row.get("claimId"): row for row in claim_rows}
    v3_graph = graph.get("contractVersion") == "LEGAL_GRAPH_V3"
    claim_derived = rule.get("semanticAuthority") == "CLAIM_DERIVED"
    if v3_graph:
        graph_relations = graph.get("relations") or []
        graph_relation_ids = {row.get("relationId") for row in graph_relations}
        if (
            graph.get("legalSourceVersionId") != rule_set.get("legalSourceVersionId")
            or None in claims or len(claims) != len(claim_rows)
            or None in graph_relation_ids or len(graph_relation_ids) != len(graph_relations)
        ):
            issues.append("INVALID_PINNED_SEMANTIC_GRAPH")
    elif claim_derived and not claims:
        issues.append("CLAIM_GRAPH_UNAVAILABLE")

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
            elif v3_graph:
                # Reuse the same typed closure as Rule Set Preparation; a valid ID
                # alone cannot substitute for a missing exception or definition.
                issues.extend(_claim_closure_issues(graph, bindings))
        elif claim_derived and v3_graph and requirement.get("legalRequirementId") in linked:
            issues.append("MISSING_CLAIM_BINDINGS")
        elif not requirement.get("sources"):
            issues.append("MISSING_REQUIREMENT_PROVENANCE")

    # Claim provenance is independently checked against persisted source nodes,
    # even when a claim has no legacy chunk citation.
    claim_issues, claim_verification = _verified_claim_sources(rule_set, graph, claims, requirements)
    issues.extend(claim_issues)
    # Legacy packets lacking the normalized fields need source review, not guessed defaults.
    if fallback_reasons:
        if not sources:
            issues.append("ORIGINAL_PROVISION_UNAVAILABLE")
        required_reads.update(sources)
    if not sources and not all(row.get("claimBindings") for row in requirements):
        issues.append("MISSING_LEGAL_PROVENANCE")
    if issues:
        return {"status": "BLOCKED", "issues": sorted(set(issues)), "sourceReads": [],
                **({"claimSourceVerification": claim_verification} if claim_verification else {})}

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
        **({"claimSourceVerification": claim_verification} if claim_verification else {}),
    }
