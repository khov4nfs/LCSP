"""XTRAREG (IEEE RE 2025) atomic obligation, chain, and holdout scorer for Rule Set Preparation.

Evaluates the semantic chain:
    semanticClaims -> LegalRequirements -> AssessmentRules
across both FULL_PREPARATION (discovery + authoring) and DIRECT_DRAFT modes
against an independently reviewed gold annotation set (>= 30 obligations).
"""

from __future__ import annotations

from hashlib import sha256
from math import isfinite
import re
from types import SimpleNamespace
from typing import Any

from evals.run_manifest import stable_hash
from rule_set_preparation.claim_inventory import (
    ROLE_FIELDS,
    canonical_support,
    utf16_slice,
)
from rule_set_preparation.semantic_closure import operative, semantic_closure

XTRAREG_GOLD_SCHEMA = "XTRAREG_PREPARATION_GOLD_V1"
XTRAREG_SOURCE_SCHEMA = "XTRAREG_PINNED_LEGAL_SOURCE_V1"
CRITICAL_ERROR_CODES = frozenset({
    "ACTION_REVIEW_REQUIRED",
    "CITATION_REVIEW_REQUIRED",
    "DUPLICATE_PREDICTION",
    "UNGROUNDED_OBLIGATION",
    "MISSING_EXCEPTION",
    "MODALITY_INVERSION",
    "MISSING_OBLIGATION",
    "CHAIN_CONTEXT_SUPPORT_INVALID",
    "CHAIN_MODIFIER_BINDING_EXCESS",
    "QUALIFIER_REVIEW_REQUIRED",
})
_TOKEN_RE = re.compile(r"[a-z0-9]+")


def _norm_text(value: Any) -> str:
    """Business purpose: Normalize free text for deterministic token and substring comparisons.

    Business rules:
    - Lowercases and collapses whitespace without altering semantic tokens or inventing content.

    Execution flow:
    1. Coerce non-string inputs safely to an empty string.
    2. Lowercase and normalize whitespace.

    Failure cases:
    - None or non-string values return an empty string.

    Side effects:
    - None: pure string normalization.
    """
    if not isinstance(value, str):
        return ""
    return " ".join(value.lower().split())


def _token_jaccard(left: str, right: str) -> float:
    """Business purpose: Measure lexical overlap between expected and predicted obligation text.

    Business rules:
    - Uses token-set Jaccard similarity strictly for candidate-to-gold alignment, never as legal proof.

    Execution flow:
    1. Extract alphanumeric lowercase tokens from both strings.
    2. Return intersection size divided by union size (or 0.0 if either is empty).

    Failure cases:
    - Empty token sets return 0.0 instead of raising ZeroDivisionError.

    Side effects:
    - None: pure in-memory calculation.
    """
    a = set(_TOKEN_RE.findall(_norm_text(left)))
    b = set(_TOKEN_RE.findall(_norm_text(right)))
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def validate_xtrareg_gold_dataset(
    gold: dict[str, Any],
    pinned_source: dict[str, Any],
) -> list[str]:
    """Business purpose: Enforce AC1 quality and provenance invariants on an XTRAREG gold dataset.

    Business rules:
    - Must match XTRAREG_PREPARATION_GOLD_V1 and share legalSourceVersionId with the pinned source.
    - Must contain at least 30 atomic obligations/conditions/exceptions split across DEV and HOLDOUT.
    - Every gold item must carry pinned citations, actor, modality, applicability, dual-reviewer provenance, and non-LLM-only review status.

    Execution flow:
    1. Validate top-level schemas, source version alignment, and approval status.
    2. Validate minimum count (>= 30), unique IDs, and presence of both DEV and HOLDOUT splits.
    3. Validate per-obligation citations, reviewer provenance and source leakage across splits.

    Failure cases:
    - Returns explicit validation error strings for every missing or ungrounded gold field.

    Side effects:
    - None: read-only validation of caller-supplied structures.
    """
    errors: list[str] = []
    if not isinstance(gold, dict) or gold.get("schemaVersion") != XTRAREG_GOLD_SCHEMA:
        return ["XTRAREG_INVALID_GOLD_SCHEMA"]
    if not isinstance(pinned_source, dict) or pinned_source.get("schemaVersion") != XTRAREG_SOURCE_SCHEMA:
        return ["XTRAREG_INVALID_SOURCE_SCHEMA"]
    if gold.get("legalSourceVersionId") != pinned_source.get("legalSourceVersionId"):
        errors.append("XTRAREG_SOURCE_VERSION_MISMATCH")
    # Accept INDEPENDENTLY_REVIEWED (required for acceptance), SYNTHETIC_NOT_REVIEWED
    # (diagnostic/smoke-test), and SEEDED_UNREVIEWED (official VN diagnostic before human review).
    # Any absent or unrecognised status is always a hard error.
    approval_status = gold.get("goldApprovalStatus")
    if approval_status not in {"INDEPENDENTLY_REVIEWED", "SYNTHETIC_NOT_REVIEWED", "SEEDED_UNREVIEWED"}:
        errors.append("XTRAREG_GOLD_NOT_INDEPENDENTLY_REVIEWED")
    elif approval_status == "SYNTHETIC_NOT_REVIEWED":
        # Diagnostic corpus: scoring is allowed but acceptance cannot be claimed.
        errors.append("XTRAREG_GOLD_SYNTHETIC_NOT_REVIEWED_ACCEPTANCE_BLOCKED")
    elif approval_status == "SEEDED_UNREVIEWED":
        # Why: Official VN seeded gold is unreviewed and must remain non-promotable,
        # while still permitting offline diagnostic scoring without relabeling.
        errors.append("XTRAREG_GOLD_SEEDED_UNREVIEWED_ACCEPTANCE_BLOCKED")

    obligations = gold.get("obligations")
    if not isinstance(obligations, list) or len(obligations) < 30:
        errors.append("XTRAREG_GOLD_MINIMUM_30_OBLIGATIONS_REQUIRED")
        return errors

    source_nodes = {
        n["nodeId"]: n
        for n in pinned_source.get("nodes", [])
        if isinstance(n, dict) and isinstance(n.get("nodeId"), str)
    }
    seen_ids: set[str] = set()
    split_content: dict[str, set[str]] = {"DEV": set(), "HOLDOUT": set()}
    splits: set[str] = set()
    for idx, item in enumerate(obligations):
        oid = item.get("obligationId") if isinstance(item, dict) else None
        if not isinstance(oid, str) or not oid:
            errors.append(f"XTRAREG_GOLD_MISSING_ID:{idx}")
            continue
        if oid in seen_ids:
            errors.append(f"XTRAREG_GOLD_DUPLICATE_ID:{oid}")
        seen_ids.add(oid)

        split = item.get("split")
        if split not in {"DEV", "HOLDOUT"}:
            errors.append(f"XTRAREG_GOLD_INVALID_SPLIT:{oid}")
        else:
            splits.add(split)

        citation = item.get("citation") or {}
        node_ids = citation.get("sourceNodeIds") or []
        quote = citation.get("sourceQuote")
        if not node_ids or not isinstance(quote, str) or not quote.strip():
            errors.append(f"XTRAREG_GOLD_MISSING_CITATION:{oid}")
        else:
            missing_nodes = [nid for nid in node_ids if nid not in source_nodes]
            if missing_nodes:
                errors.append(f"XTRAREG_GOLD_UNKNOWN_SOURCE_NODE:{oid}")
            else:
                combined_text = " ".join(_norm_text(source_nodes[nid].get("text")) for nid in node_ids)
                if _norm_text(quote) not in combined_text:
                    errors.append(f"XTRAREG_GOLD_QUOTE_NOT_IN_SOURCE:{oid}")
                if split in split_content:
                    # Source IDs can differ while exposing the same legal text.
                    split_content[split].update(_norm_text(source_nodes[nid]["text"]) for nid in node_ids)
                    split_content[split].add(_norm_text(quote))

        if not isinstance(item.get("actor"), str) or not item["actor"].strip():
            errors.append(f"XTRAREG_GOLD_MISSING_ACTOR:{oid}")
        if not isinstance(item.get("modality"), str) or not item["modality"].strip():
            errors.append(f"XTRAREG_GOLD_MISSING_MODALITY:{oid}")
        applicability = item.get("applicability")
        if not isinstance(applicability, dict) or applicability.get("mode") not in {"UNCONDITIONAL", "CONDITIONAL"}:
            errors.append(f"XTRAREG_GOLD_INVALID_APPLICABILITY:{oid}")
        if approval_status == "INDEPENDENTLY_REVIEWED":
            if not item.get("reviewerId") or not item.get("secondReviewerId") or not item.get("annotationVersion"):
                errors.append(f"XTRAREG_GOLD_MISSING_REVIEWER_PROVENANCE:{oid}")
            if item.get("adjudicationStatus") not in {"AGREED", "ADJUDICATED"}:
                errors.append(f"XTRAREG_GOLD_INVALID_ADJUDICATION_STATUS:{oid}")
        else:
            if not item.get("annotationVersion"):
                errors.append(f"XTRAREG_GOLD_MISSING_REVIEWER_PROVENANCE:{oid}")
            if item.get("adjudicationStatus") not in {"UNREVIEWED", "AGREED", "ADJUDICATED"}:
                errors.append(f"XTRAREG_GOLD_INVALID_ADJUDICATION_STATUS:{oid}")

    if not {"DEV", "HOLDOUT"}.issubset(splits):
        errors.append("XTRAREG_GOLD_DEV_AND_HOLDOUT_SPLITS_REQUIRED")
    if split_content["DEV"] & split_content["HOLDOUT"]:
        errors.append("XTRAREG_SPLIT_SOURCE_CONTENT_OVERLAP")
    return errors


def _node_matches_pin(
    claim_nodes: list[str],
    pin_node_id: str | None,
    source_nodes_map: dict[str, dict[str, Any]],
) -> bool:
    """Business purpose: Check whether a claim's pinned source nodes satisfy a reference endpoint locator.

    Business rules:
    - Matches exact nodeId equality or structural descendant containment when structuralPath metadata is present.

    Execution flow:
    1. Return False when pin_node_id or claim_nodes is empty.
    2. Check exact nodeId membership, then structuralPath prefix containment if available.

    Failure cases:
    - Missing nodes or mismatched documents return False.

    Side effects:
    - None: pure read-only structural check.
    """
    if not pin_node_id or not claim_nodes:
        return False
    if pin_node_id in claim_nodes:
        return True
    ancestor = source_nodes_map.get(pin_node_id)
    if not ancestor or not ancestor.get("structuralPath"):
        return False
    for nid in claim_nodes:
        node = source_nodes_map.get(nid)
        if (
            node
            and node.get("documentId") == ancestor.get("documentId")
            and str(node.get("structuralPath", "")).startswith(ancestor["structuralPath"] + "/")
        ):
            return True
    return False


def _project_packet(
    packet: dict[str, Any],
    *,
    source: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Business purpose: Score the chain emitted by Rule Set Preparation and Direct Draft.

    Business rules:
    - Only canonical operative claims anchor an obligation.
    - Requirement bindings must preserve propositions (actor, modality, action, object) and the typed claim closure, including exact context support, reference dependencies, and no surplus condition/qualifier/exception bindings.
    - AssessmentRule linkage uses the canonical plural parent IDs.

    Execution flow:
    1. Index operative owners, rule parents, and optional reference accounting rows.
    2. Project each operative claim, its closure relations, reference dependencies, conditions, qualifiers, exceptions, and chain evidence.

    Failure cases:
    - Missing, duplicate, unresolved reference, and inconsistent bindings remain visible as chain errors.
    - An invalid typed graph fails projection through the canonical closure validator.

    Side effects:
    - Read-only projection of the supplied packet.
    """
    graph = packet["semanticGraph"]
    claims = {claim["claimId"]: claim for claim in graph["claims"]}
    relations_by_id = {
        rel["relationId"]: rel
        for rel in graph.get("relations", [])
        if isinstance(rel, dict) and isinstance(rel.get("relationId"), str)
    }
    ref_accounting = {
        row["referenceId"]: row
        for row in graph.get("referenceAccounting", [])
        if isinstance(row, dict) and isinstance(row.get("referenceId"), str)
    }
    # Why: Candidate-supplied semanticGraph.references is untrusted self-declared data
    # and must never serve as authoritative source reference inventory.
    raw_source_refs = (source or {}).get("references")
    has_source_ref_inventory = isinstance(raw_source_refs, list)
    source_refs = {
        row["referenceId"]: row
        for row in (raw_source_refs or [])
        if isinstance(row, dict) and isinstance(row.get("referenceId"), str)
    }
    source_nodes_map = {
        n["nodeId"]: n
        for n in (source or {}).get("nodes", [])
        if isinstance(n, dict) and isinstance(n.get("nodeId"), str)
    }
    owners: dict[str, list[tuple[dict[str, Any], int]]] = {}
    for requirement in packet.get("legalRequirements", []):
        for binding in requirement["claimBindings"]:
            if binding["role"] == "OPERATIVE_PROPOSITION":
                owners.setdefault(binding["claimId"], []).append((requirement, binding["index"]))
    rules: dict[str, list[dict[str, Any]]] = {}
    for rule in packet.get("assessmentRules", []):
        for requirement_id in rule["legalRequirementIds"]:
            rules.setdefault(requirement_id, []).append(rule)

    # The canonical closure keeps typed context distinct from free-text modifiers.
    predictions = []
    for claim_id, claim in claims.items():
        if not operative(claim):
            continue
        frame = claim.get("frame") or claim.get("semanticFrame") or {}
        proposition = claim.get("operative") or frame
        prop_object = proposition.get("object") if "object" in proposition else frame.get("object")
        bindings = owners.get(claim_id, [])
        requirement, index = bindings[0] if bindings else ({}, 0)
        coverage = requirement.get("coverage", {})
        related_rules = rules.get(requirement.get("legalRequirementId"), [])
        closure = semantic_closure(graph, claim_id)
        closure_claim_ids = {entry["claimId"] for entry in closure["claims"]}
        chain_errors = []
        context_claims = [
            claims[entry["claimId"]] for entry in closure["claims"]
            if entry["role"] != "OPERATIVE_PROPOSITION"
        ]
        if not bindings:
            chain_errors.append("CHAIN_MISSING_REQUIREMENT")
        if len(bindings) > 1:
            chain_errors.append("CHAIN_MULTIPLE_REQUIREMENTS")
        if requirement:
            propositions = requirement["operativePropositions"]
            bound = propositions[index] if 0 <= index < len(propositions) else {}
            # Why: Changing operative object can alter who/what is regulated without changing actor/modality/action.
            # How: Compare actor, modality, action, and object (when present on either side).
            if any(bound.get(key) != proposition.get(key) for key in ("actor", "modality", "action")) or (
                bound.get("object") != prop_object
            ):
                chain_errors.append("CHAIN_PROPOSITION_DRIFT")
            # An extra condition, qualifier or exception can silently narrow/broaden
            # a duty even when all required closure members are still present.
            # Compare the modifier profile, not unrelated definitions/context of
            # another compatible aggregated anchor.
            modifier_roles = {"APPLICABILITY_CONDITION", "QUALIFIER", "EXCEPTION"}
            expected_modifiers = {
                (entry["claimId"], entry["role"]) for entry in closure["claims"]
                if entry["role"] in modifier_roles
            }
            actual_modifiers = [
                (binding["claimId"], binding["role"]) for binding in requirement["claimBindings"]
                if binding["role"] in modifier_roles
            ]
            if set(actual_modifiers) - expected_modifiers or len(actual_modifiers) != len(set(actual_modifiers)):
                chain_errors.append("CHAIN_MODIFIER_BINDING_EXCESS")
            for role in modifier_roles:
                indices = [binding["index"] for binding in requirement["claimBindings"] if binding["role"] == role]
                if sorted(indices) != list(range(len(requirement.get(ROLE_FIELDS[role], [])))):
                    chain_errors.append("CHAIN_MODIFIER_BINDING_EXCESS")
            for entry in closure["claims"]:
                role = entry["role"]
                if role == "OPERATIVE_PROPOSITION":
                    continue
                context_id = entry["claimId"]
                matches = [
                    binding for binding in requirement["claimBindings"]
                    if binding["claimId"] == context_id and binding["role"] == role
                ]
                rows = requirement.get(ROLE_FIELDS[role], [])
                if len(matches) != 1 or not 0 <= matches[0]["index"] < len(rows) or rows[matches[0]["index"]] != claims[context_id]["statement"]:
                    chain_errors.append("CHAIN_CONTEXT_DRIFT")
                    break

        conditions = requirement.get("applicabilityConditions", [])
        applicability = {
            "mode": requirement.get("applicabilityMode") or frame.get("applicabilityMode")
                    or ("CONDITIONAL" if conditions else "UNCONDITIONAL"),
            "conditions": conditions,
        }
        if requirement.get("applicabilityLogic") is not None:
            applicability["logic"] = requirement["applicabilityLogic"]
        if coverage.get("state") not in {None, "COVERED_BY_ASSESSMENT_RULES", "NON_ASSESSABLE"}:
            chain_errors.append("CHAIN_COVERAGE_REVIEW_REQUIRED")
        # Rule criteria inherit their meaning from legal parents. An explicit
        # rendering needs semantic verification against the canonical parent set.
        for rule in related_rules:
            criteria = rule.get("criteria", [])
            parent_ids = set(rule["legalRequirementIds"])
            criterion_parents = [set(criterion.get("legalRequirementIds", [])) for criterion in criteria]
            if not any(requirement["legalRequirementId"] in parents for parents in criterion_parents) or any(
                not parents or not parents <= parent_ids for parents in criterion_parents
            ):
                chain_errors.append("CHAIN_RULE_CRITERION_BINDING_INVALID")
            if rule.get("applicabilityGuidance") or any(criterion.get("statement") for criterion in criteria):
                chain_errors.append("CHAIN_RULE_SEMANTICS_REVIEW_REQUIRED")
        # Why: Distinguish valid non-operative context closure (CROSS_REFERENCE/INCORPORATES
        # to a RELEVANT non-operative claim in closure_claim_ids) from operative referenceDependencies,
        # and reconcile material referenceAccounting in both directions against source reference inventory.
        ref_dependency_edges = list(closure["referenceDependencies"])
        seen_dep_ids = {dep["relationId"] for dep in ref_dependency_edges}
        context_ref_edges: list[dict[str, Any]] = []
        for rel in graph.get("relations", []):
            if (
                isinstance(rel, dict)
                and rel.get("relationId") not in seen_dep_ids
                and rel.get("fromClaimId") in closure_claim_ids
                and rel.get("kind") in {"INCORPORATES", "CROSS_REFERENCE", "PRESERVES"}
            ):
                to_cid = rel.get("toClaimId")
                to_c = claims.get(to_cid)
                if to_cid in closure_claim_ids and to_cid != claim_id and to_c is not None and not operative(to_c):
                    # Valid non-operative context closure edge: still verify its reference binding,
                    # but never reject it as NON_OPERATIVE_OR_NON_RELEVANT_TARGET.
                    context_ref_edges.append(rel)
                else:
                    ref_dependency_edges.append(rel)

        def _validate_ref_binding(rel: dict[str, Any], *, allow_non_operative: bool = False) -> str | None:
            """Business purpose: Validate one reference-bearing edge against claims, referenceAccounting, and source inventory.

            Business rules:
            - Rejects self-targets, missing targets, missing referenceIds, and referenceAccounting mismatches.
            - Distinguishes valid non-operative context closure from operative dependency targets.
            - Marks missing source reference inventory as unverified rather than claiming resolved.

            Execution flow:
            1. Check endpoint claim existence, state, and operativeness.
            2. Reconcile referenceId against material referenceAccounting.
            3. Verify referring and target locators against pinned source reference inventory.

            Failure cases:
            - Returns a non-None reason string on any missing, unverified, or mismatched binding.

            Side effects:
            - None: pure read-only structural validation.
            """
            from_c = claims.get(rel.get("fromClaimId"))
            to_c = claims.get(rel.get("toClaimId"))
            ref_id = rel.get("referenceId")
            if rel.get("toClaimId") == claim_id:
                return "SELF_TARGET"
            if to_c is None:
                return "MISSING_TARGET_CLAIM"
            if to_c.get("state") != "RELEVANT" or (not allow_non_operative and not operative(to_c)):
                return "NON_OPERATIVE_OR_NON_RELEVANT_TARGET"
            if not ref_id:
                return "MISSING_REFERENCE_ID"
            acct_row = ref_accounting.get(ref_id)
            if not ref_accounting or acct_row is None or not acct_row.get("material") or rel.get("relationId") not in acct_row.get("relationIds", []):
                return "REFERENCE_ACCOUNTING_MISMATCH"
            if not has_source_ref_inventory:
                return "UNVERIFIED_SOURCE_REFERENCE_INVENTORY"
            s_ref = source_refs.get(ref_id)
            if s_ref is None:
                return "UNKNOWN_SOURCE_REFERENCE"
            if s_ref.get("resolutionState") != "RESOLVED" or not s_ref.get("toNodeId"):
                return "UNRESOLVED_SOURCE_REFERENCE"
            if from_c is None or not _node_matches_pin(from_c.get("sourceNodeIds") or [], s_ref.get("fromNodeId"), source_nodes_map):
                return "WRONG_REFERRING_LOCATOR"
            if not _node_matches_pin(to_c.get("sourceNodeIds") or [], s_ref.get("toNodeId"), source_nodes_map):
                return "WRONG_TARGET_LOCATOR"
            return None

        context_ref_statuses: list[str] = []
        for ctx_rel in context_ref_edges:
            ctx_reason = _validate_ref_binding(ctx_rel, allow_non_operative=True)
            if ctx_reason is None:
                context_ref_statuses.append("VERIFIED")
            else:
                context_ref_statuses.append(ctx_reason)
                if ctx_reason != "UNVERIFIED_SOURCE_REFERENCE_INVENTORY":
                    chain_errors.append("CHAIN_REFERENCE_DEPENDENCY_UNRESOLVED")

        projected_deps: list[dict[str, Any]] = []
        covered_ref_ids: set[str] = set()
        for dep in ref_dependency_edges:
            from_claim = claims.get(dep.get("fromClaimId"))
            to_claim = claims.get(dep.get("toClaimId"))
            ref_id = dep.get("referenceId")
            if isinstance(ref_id, str) and ref_id:
                covered_ref_ids.add(ref_id)
            unresolved_reason = _validate_ref_binding(dep, allow_non_operative=False)
            if unresolved_reason is not None and unresolved_reason != "UNVERIFIED_SOURCE_REFERENCE_INVENTORY":
                chain_errors.append("CHAIN_REFERENCE_DEPENDENCY_UNRESOLVED")
            projected_deps.append({
                "relationId": dep.get("relationId"),
                "kind": dep.get("kind"),
                "fromClaimId": dep.get("fromClaimId"),
                "toClaimId": dep.get("toClaimId"),
                "referenceId": ref_id,
                "sourceReferenceVerification": (
                    "VERIFIED" if unresolved_reason is None else unresolved_reason
                ),
                "referringSupport": (
                    {"sourceNodeIds": from_claim["sourceNodeIds"], "sourceSupport": from_claim.get("sourceSupport")}
                    if from_claim else None
                ),
                "targetSupport": (
                    {"sourceNodeIds": to_claim["sourceNodeIds"], "sourceSupport": to_claim.get("sourceSupport")}
                    if to_claim else None
                ),
                "resolved": unresolved_reason is None,
                "unresolvedReason": unresolved_reason,
            })

        for ctx_rel in context_ref_edges:
            if isinstance(ctx_rel.get("referenceId"), str):
                covered_ref_ids.add(ctx_rel["referenceId"])

        # Direction 2 (Accounting -> Edges): any material referenceAccounting row belonging
        # to this claim (or dangling with no valid relation) must have an active edge.
        for ref_id, acct_row in ref_accounting.items():
            if not acct_row.get("material") or ref_id in covered_ref_ids:
                continue
            s_ref = source_refs.get(ref_id)
            belongs_to_claim = bool(
                s_ref and _node_matches_pin(claim.get("sourceNodeIds") or [], s_ref.get("fromNodeId"), source_nodes_map)
            )
            rel_ids_for_row = acct_row.get("relationIds") or []
            if not belongs_to_claim and rel_ids_for_row:
                belongs_to_claim = any(
                    relations_by_id.get(rid, {}).get("fromClaimId") in closure_claim_ids
                    for rid in rel_ids_for_row
                )
            has_live_edge = any(
                rid in relations_by_id and (rid in closure["relationIds"] or any(d["relationId"] == rid for d in projected_deps))
                for rid in rel_ids_for_row
            )
            if belongs_to_claim and not has_live_edge:
                chain_errors.append("CHAIN_REFERENCE_DEPENDENCY_UNRESOLVED")
                projected_deps.append({
                    "relationId": rel_ids_for_row[0] if rel_ids_for_row else None,
                    "kind": "MATERIAL_REFERENCE",
                    "fromClaimId": claim_id,
                    "toClaimId": None,
                    "referenceId": ref_id,
                    "sourceReferenceVerification": "MISSING_MATERIAL_EDGE",
                    "referringSupport": {
                        "sourceNodeIds": claim["sourceNodeIds"],
                        "sourceSupport": claim.get("sourceSupport"),
                    },
                    "targetSupport": None,
                    "resolved": False,
                    "unresolvedReason": "MISSING_MATERIAL_EDGE",
                })

        # Direction 3 (Pinned Source References -> Edges/Accounting): when independent
        # source reference inventory is available, deleting BOTH the relation edge AND
        # the referenceAccounting row must still be surfaced unless an explicit
        # non-material accounting reason is present.
        if has_source_ref_inventory:
            for ref_id, s_ref in source_refs.items():
                if ref_id in covered_ref_ids or s_ref.get("resolutionState") != "RESOLVED":
                    continue
                if not _node_matches_pin(claim.get("sourceNodeIds") or [], s_ref.get("fromNodeId"), source_nodes_map):
                    continue
                acct_row = ref_accounting.get(ref_id)
                if acct_row and not acct_row.get("material") and acct_row.get("nonMaterialReason"):
                    continue
                chain_errors.append("CHAIN_REFERENCE_DEPENDENCY_UNRESOLVED")
                projected_deps.append({
                    "relationId": None,
                    "kind": "SOURCE_REFERENCE",
                    "fromClaimId": claim_id,
                    "toClaimId": None,
                    "referenceId": ref_id,
                    "sourceReferenceVerification": "MISSING_SOURCE_REFERENCE_ACCOUNTING",
                    "referringSupport": {
                        "sourceNodeIds": claim["sourceNodeIds"],
                        "sourceSupport": claim.get("sourceSupport"),
                    },
                    "targetSupport": None,
                    "resolved": False,
                    "unresolvedReason": "MISSING_SOURCE_REFERENCE_ACCOUNTING",
                })

        all_relation_ids = sorted({
            *closure["relationIds"],
            *(dep["relationId"] for dep in projected_deps if dep.get("relationId")),
        })
        relation_order = [
            {
                "relationId": rid,
                "kind": relations_by_id[rid]["kind"],
                "fromClaimId": relations_by_id[rid]["fromClaimId"],
                "toClaimId": relations_by_id[rid]["toClaimId"],
            }
            for rid in all_relation_ids
            if rid in relations_by_id
        ]

        predictions.append({
            "predId": claim_id,
            "sourceNodeIds": claim["sourceNodeIds"],
            "sourceSupport": claim.get("sourceSupport"),
            "actor": proposition.get("actor"),
            "action": proposition.get("action"),
            "object": prop_object,
            "modality": proposition.get("modality") or claim["claimType"],
            "applicability": applicability,
            "exceptions": requirement.get("exceptions", []),
            "qualifiers": requirement.get("qualifiers", []),
            "contextSupport": [
                {"sourceNodeIds": context["sourceNodeIds"], "sourceSupport": context.get("sourceSupport")}
                for context in context_claims
            ],
            "closureRelationIds": all_relation_ids,
            "contextReferenceVerification": (
                "UNVERIFIED_SOURCE_REFERENCE_INVENTORY"
                if "UNVERIFIED_SOURCE_REFERENCE_INVENTORY" in context_ref_statuses
                else ("VERIFIED" if context_ref_statuses and all(s == "VERIFIED" for s in context_ref_statuses) else (context_ref_statuses[0] if context_ref_statuses else None))
            ),
            "referenceDependencies": projected_deps,
            "relationOrder": relation_order,
            "hasClaim": True,
            "hasRequirement": bool(bindings),
            "hasAssessmentRule": bool(related_rules),
            "coverageState": coverage.get("state"),
            "chainErrors": sorted(set(chain_errors)),
        })
    return predictions


def _normalize_predictions(
    candidate: dict[str, Any],
    *,
    source: dict[str, Any] | None = None,
) -> tuple[str, list[dict[str, Any]]]:
    """Business purpose: Project either FULL_PREPARATION or DIRECT_DRAFT output into unified chain records.

    Business rules:
    - Supports FULL_PREPARATION (semanticGraph + legalRequirements + assessmentRules) and DIRECT_DRAFT (candidates + assessmentRules).
    - Preserves missing downstream links explicitly so chain integrity gaps are never hidden.

    Execution flow:
    1. Detect candidate mode from explicit mode marker or payload structure.
    2. Normalize each predicted obligation with sourceNodeIds, sourceQuote, actor, modality, action, applicability, exceptions, and downstream requirement/rule status.

    Failure cases:
    - Unsupported or missing payload shapes raise ValueError rather than inventing predictions.

    Side effects:
    - None: pure in-memory projection.
    """
    if not isinstance(candidate, dict):
        raise ValueError("XTRAREG_CANDIDATE_MUST_BE_DICT")

    # Both production workflows share the packet shape. Legacy flattened
    # diagnostic fixtures remain readable for historical metric comparisons.
    packet = candidate.get("packet", candidate)
    mode = candidate.get("mode") or packet.get("mode")
    graph = packet.get("semanticGraph")
    if isinstance(graph, dict) and (packet is not candidate or graph.get("contractVersion") == "LEGAL_GRAPH_V3"):
        return mode or "FULL_PREPARATION", _project_packet(packet, source=source)
    if mode == "DIRECT_DRAFT" or ("candidates" in candidate and "semanticGraph" not in candidate):
        raw_items = candidate.get("candidates")
        if not isinstance(raw_items, list):
            raise ValueError("XTRAREG_DIRECT_DRAFT_CANDIDATES_REQUIRED")
        rules_by_req = {
            r.get("legalRequirementId"): r
            for r in candidate.get("assessmentRules", [])
            if isinstance(r, dict) and r.get("legalRequirementId")
        }
        normalized = []
        for idx, item in enumerate(raw_items):
            cid = item.get("candidateId") or f"direct-{idx}"
            req = item.get("legalRequirement") or item
            rule = item.get("assessmentRule") or rules_by_req.get(cid)
            normalized.append({
                "predId": cid,
                "obligationId": item.get("obligationId"),
                "sourceNodeIds": list(item.get("sourceNodeIds") or []),
                "sourceQuote": item.get("sourceQuote") or "",
                "actor": item.get("actor") or req.get("actor") or "",
                "modality": item.get("modality") or req.get("requirementType") or "",
                "action": item.get("action") or req.get("action") or "",
                "applicability": item.get("applicability") or req.get("applicability") or {"mode": "UNCONDITIONAL", "conditions": []},
                "exceptions": list(item.get("exceptions") or req.get("exceptions") or []),
                "qualifiers": list(item.get("qualifiers") or req.get("qualifiers") or []),
                "hasClaim": bool(item.get("sourceNodeIds")),
                "hasRequirement": bool(req),
                "requirementType": req.get("requirementType") or item.get("modality") or "",
                "coverageState": req.get("coverageState") or ("ASSESSABLE" if rule else "NON_ASSESSABLE"),
                "hasAssessmentRule": rule is not None,
                "nonAssessableReason": req.get("nonAssessableReason"),
            })
        return "DIRECT_DRAFT", normalized

    if "semanticGraph" in candidate:
        graph = candidate["semanticGraph"]
        claims = [c for c in graph.get("claims", []) if isinstance(c, dict)]
        reqs = [r for r in candidate.get("legalRequirements", []) if isinstance(r, dict)]
        rules = [r for r in candidate.get("assessmentRules", []) if isinstance(r, dict)]

        req_by_claim: dict[str, dict[str, Any]] = {}
        for req in reqs:
            for cid in req.get("operativeClaimIds", []):
                req_by_claim[cid] = req
        rule_by_req = {r.get("legalRequirementId"): r for r in rules if r.get("legalRequirementId")}

        normalized = []
        for claim in claims:
            cid = claim.get("claimId") or ""
            op = claim.get("operative") or {}
            frame = claim.get("frame") or {}
            req = req_by_claim.get(cid)
            rule = rule_by_req.get(req.get("legalRequirementId")) if req else None
            normalized.append({
                "predId": cid,
                "obligationId": claim.get("obligationId"),
                "sourceNodeIds": list(claim.get("sourceNodeIds") or []),
                "sourceQuote": claim.get("sourceQuote") or "",
                "actor": op.get("actor") or frame.get("actor") or claim.get("actor") or "",
                "modality": claim.get("claimType") or op.get("modality") or "",
                "action": op.get("action") or frame.get("action") or claim.get("action") or "",
                "applicability": (
                    (req.get("applicability") if req else None)
                    or claim.get("applicability")
                    or {"mode": "CONDITIONAL" if frame.get("trigger") else "UNCONDITIONAL", "conditions": [frame["trigger"]] if frame.get("trigger") else []}
                ),
                "exceptions": list(claim.get("exceptions") or ([frame["exception"]] if frame.get("exception") else [])),
                "qualifiers": list((req or {}).get("qualifiers") or claim.get("qualifiers") or []),
                "hasClaim": True,
                "hasRequirement": req is not None,
                "requirementType": (req.get("requirementType") if req else None) or claim.get("claimType") or "",
                "coverageState": (req.get("coverageState") if req else None) or "UNMAPPED",
                "hasAssessmentRule": rule is not None,
                "nonAssessableReason": req.get("nonAssessableReason") if req else None,
            })
        return "FULL_PREPARATION", normalized

    raise ValueError("XTRAREG_CANDIDATE_MODE_UNRECOGNIZED")


def _is_grounded(pred: dict[str, Any], source_nodes: dict[str, dict[str, Any]]) -> bool:
    """Business purpose: Verify that a predicted obligation cites valid pinned source nodes and optional verbatim quote.

    Business rules:
    - Empty sourceNodeIds or unknown nodeIds fail grounding immediately.
    - Evidence requires canonical source spans or a quote matching the pinned source.

    Execution flow:
    1. Check non-empty sourceNodeIds and existence in pinned source.
    2. Validate exact production spans or verify containment of the legacy quote.

    Failure cases:
    - Returns False for missing, fabricated, or misquoted citations.

    Side effects:
    - None: read-only check.
    """
    node_ids = pred.get("sourceNodeIds") or []
    if not node_ids or any(nid not in source_nodes for nid in node_ids):
        return False
    # Production claims carry exact UTF-16 spans rather than a joined quote.
    if "sourceSupport" in pred:
        spans = pred["sourceSupport"]
        try:
            source = SimpleNamespace(nodes={nid: {"content": source_nodes[nid]["text"]} for nid in node_ids})
            verified = canonical_support(source, node_ids, spans)
            return sorted(spans, key=lambda span: (span["nodeId"], span["startOffset"], span["endOffset"])) == verified
        except (AttributeError, KeyError, TypeError, ValueError):
            return False
    quote = _norm_text(pred.get("sourceQuote"))
    if not quote:
        return False
    combined = " ".join(_norm_text(source_nodes[nid].get("text")) for nid in node_ids)
    return quote in combined


def _has_invalid_context_support(
    prediction: dict[str, Any], source_nodes: dict[str, dict[str, Any]],
) -> bool:
    """Business purpose: Verify structural source grounding for all non-operative context and reference dependency supports.

    Business rules:
    - Every contextSupport span/node must resolve against pinned source_nodes.
    - Every referenceDependencies referringSupport and targetSupport (when present) must also resolve against pinned source_nodes.
    - Applies to all canonical predictions (aligned or unmatched), without changing operative-only citationIntegrityRate.

    Execution flow:
    1. Check every entry in prediction.get("contextSupport", []).
    2. Check referringSupport and targetSupport for every entry in prediction.get("referenceDependencies", []).
    3. Return True if any support entry is ungrounded.

    Failure cases:
    - Missing or corrupt sourceSupport/sourceNodeIds returns True (invalid).

    Side effects:
    - None: pure read-only grounding check.
    """
    if any(not _is_grounded(context, source_nodes) for context in prediction.get("contextSupport", [])):
        return True
    for dep in prediction.get("referenceDependencies", []):
        referring = dep.get("referringSupport")
        target = dep.get("targetSupport")
        if referring is not None and not _is_grounded(referring, source_nodes):
            return True
        if target is not None and not _is_grounded(target, source_nodes):
            return True
    return False


def _meaning_differences(
    gold: dict[str, Any], prediction: dict[str, Any], source_nodes: dict[str, dict[str, Any]],
) -> tuple[list[str], int]:
    """Business purpose: Detect unresolved changes to an aligned legal proposition.

    Business rules:
    - Diagnostic agreement requires exact action, applicability and exception fields.
    - Extra conditions and exceptions can change who is subject to the obligation. Optional reviewed qualifiers, object, relationOrder, and referenceDependencies are compared only when annotated in gold; absent annotations are not assumed empty. Canonical modifier and reference support must resolve independently of the operative citation.

    Execution flow:
    1. Compare the action, optional object, and complete applicability structure.
    2. Count exactly retained exception conditions and flag missing or extra ones.
    3. Compare optional reviewed qualifiers, relationOrder, and referenceDependencies when annotated.
    4. Validate context/reference support and require the annotated citation to be supported by the prediction's validated evidence.

    Failure cases:
    - Unresolved action text requires review, including empty predictions.

    Side effects:
    - None. The comparison does not adjudicate legal paraphrases.
    """
    errors = []
    action = " ".join((prediction.get("action") or "").split())
    if not action or action != " ".join(gold["action"].split()):
        errors.append("ACTION_REVIEW_REQUIRED")
    if "object" in gold and _norm_text(prediction.get("object")) != _norm_text(gold.get("object")):
        errors.append("OBJECT_REVIEW_REQUIRED")
    if prediction.get("applicability") != gold["applicability"]:
        errors.append("APPLICABILITY_MISMATCH")
    expected = set(gold["exceptions"])
    observed = set(prediction.get("exceptions") or [])
    if expected - observed:
        errors.append("MISSING_EXCEPTION")
    if observed - expected:
        errors.append("EXCEPTION_REVIEW_REQUIRED")
    # Compare only explicitly annotated qualifier/relationOrder/reference fields;
    # absence of an annotation is unknown rather than an empty expectation.
    if "qualifiers" in gold and prediction.get("qualifiers", []) != gold["qualifiers"]:
        errors.append("QUALIFIER_REVIEW_REQUIRED")
    if "relationOrder" in gold and prediction.get("relationOrder", []) != gold["relationOrder"]:
        errors.append("RELATION_TIMING_ORDER_REVIEW_REQUIRED")
    if "referenceDependencies" in gold:
        observed_deps = prediction.get("referenceDependencies", [])
        expected_deps = gold["referenceDependencies"]
        # Why: Subset-only matching hides extra observed references or unresolved attachments.
        # How: Require bidirectional agreement between expected and observed dependencies.
        matched_observed_indices: set[int] = set()
        ref_mismatch = any(not dep.get("resolved") for dep in observed_deps)
        if not ref_mismatch:
            for expected_dep in expected_deps:
                exp_kind = expected_dep.get("kind")
                exp_nodes = set(expected_dep.get("targetNodeIds") or [])
                match_idx = next(
                    (
                        idx
                        for idx, dep in enumerate(observed_deps)
                        if dep.get("kind") == exp_kind
                        and exp_nodes.issubset(set((dep.get("targetSupport") or {}).get("sourceNodeIds") or []))
                    ),
                    None,
                )
                if match_idx is None:
                    ref_mismatch = True
                    break
                matched_observed_indices.add(match_idx)
        if ref_mismatch or len(matched_observed_indices) != len(observed_deps):
            errors.append("REFERENCE_DEPENDENCY_REVIEW_REQUIRED")
    if _has_invalid_context_support(prediction, source_nodes):
        errors.append("CHAIN_CONTEXT_SUPPORT_INVALID")
    # An existing node establishes reference integrity. The annotated quote
    # must also be present in the supplied evidence before it receives credit.
    citation = gold["citation"]
    expected_nodes = set(citation["sourceNodeIds"])
    support_quote = prediction.get("sourceQuote", "")
    if "sourceSupport" in prediction:
        support_quote = " ".join(
            utf16_slice(source_nodes[span["nodeId"]]["text"], span["startOffset"], span["endOffset"])
            for span in prediction["sourceSupport"] if span["nodeId"] in expected_nodes
        )
    if not expected_nodes.issubset(prediction["sourceNodeIds"]) or _norm_text(citation["sourceQuote"]) not in _norm_text(support_quote):
        errors.append("CITATION_REVIEW_REQUIRED")
    return errors, len(expected & observed)


def _score_subset(
    obligations: list[dict[str, Any]],
    predictions: list[dict[str, Any]],
    source_nodes: dict[str, dict[str, Any]],
    split_name: str,
) -> dict[str, Any]:
    """Business purpose: Score one split (DEV, HOLDOUT, or ALL) across all XTRAREG Table III dimensions.

    Business rules:
    - Separates FULL, PARTIAL, INCORRECT, and MISSED atomic obligations with explicit denominators.
    - Tracks grounding, duplication, source coverage, actor accuracy, applicability accuracy, exception preservation, and chain integrity.
    - Counts missed assessable gold in end-to-end coverage and uses matched gold for conditional conversion.
    - Citation integrity is mechanical; semantic grounding requires independent review.
    - Flags critical errors (UNGROUNDED_OBLIGATION, MISSING_EXCEPTION, MODALITY_INVERSION, MISSING_OBLIGATION) in failedCases.

    Execution flow:
    1. Filter predictions relevant to the split's source nodes (or all predictions for ALL).
    2. Check grounding of every prediction and align grounded predictions to atomic gold obligations.
    3. Detect duplicates and classify each gold obligation as FULL, PARTIAL, INCORRECT, or MISSED.
    4. Aggregate precision, recall, coverage, grounding, duplication, actor/applicability/exception rates, and chain integrity.

    Failure cases:
    - New rates return None when their denominator is empty or semantic review is unavailable.

    Side effects:
    - None: pure evaluation calculation.
    """
    gold_by_id = {item["obligationId"]: item for item in obligations}
    split_nodes = {nid for item in obligations for nid in item["citation"]["sourceNodeIds"]}

    if split_name == "ALL":
        scoped_preds = list(predictions)
    else:
        scoped_preds = [
            p for p in predictions
            if (p.get("obligationId") in gold_by_id)
            or bool(split_nodes.intersection(p.get("sourceNodeIds") or []))
            or not _is_grounded(p, source_nodes)
        ]
        # Only count predictions belonging to this split (explicit obligationId in gold_by_id,
        # or untagged grounded predictions overlapping this split's source nodes).
        if split_name in {"DEV", "HOLDOUT"}:
            scoped_preds = [
                p for p in predictions
                if (p.get("obligationId") in gold_by_id)
                or (
                    p.get("obligationId") is None
                    and bool(split_nodes.intersection(p.get("sourceNodeIds") or []))
                    and _is_grounded(p, source_nodes)
                )
                or (not _is_grounded(p, source_nodes) and split_name == "HOLDOUT" and not p.get("obligationId"))
            ]

    ungrounded_preds: list[dict[str, Any]] = []
    grounded_preds: list[dict[str, Any]] = []
    for pred in scoped_preds:
        if _is_grounded(pred, source_nodes):
            grounded_preds.append(pred)
        else:
            ungrounded_preds.append(pred)

    matches: dict[str, list[dict[str, Any]]] = {oid: [] for oid in gold_by_id}
    for pred in grounded_preds:
        explicit_oid = pred.get("obligationId")
        # Explicit alignment is only a scoring hint. Evidence is verified
        # against this obligation's annotated citation before awarding credit.
        if explicit_oid in gold_by_id:
            matches[explicit_oid].append(pred)
            continue
        # Align by shared sourceNodeId + highest action/modality/actor overlap.
        p_nodes = set(pred.get("sourceNodeIds") or [])
        best_oid = None
        best_score = -1.0
        for oid, item in gold_by_id.items():
            g_nodes = set(item["citation"]["sourceNodeIds"])
            if not p_nodes.intersection(g_nodes):
                continue
            score = _token_jaccard(pred.get("action", ""), item["action"])
            if _norm_text(pred.get("modality")) == _norm_text(item["modality"]):
                score += 0.35
            if _norm_text(pred.get("actor")) == _norm_text(item["actor"]):
                score += 0.25
            if score > best_score:
                best_score = score
                best_oid = oid
        if best_oid is not None and best_score >= 0.2:
            matches[best_oid].append(pred)

    full_count = 0
    partial_count = 0
    incorrect_count = 0
    missed_count = 0
    duplicate_count = 0
    actor_correct = 0
    applicability_correct = 0
    matched_count = 0
    gold_exception_total = 0
    preserved_exception_total = 0
    claims_to_reqs = 0
    reqs_to_rules = 0
    matched_assessable_gold = 0
    non_assessable_correct = 0
    covered_nodes: set[str] = set()
    failed_cases: list[dict[str, Any]] = []
    critical_counts = {code: 0 for code in sorted(CRITICAL_ERROR_CODES)}

    for pred in ungrounded_preds:
        critical_counts["UNGROUNDED_OBLIGATION"] += 1
        failed_cases.append({
            "obligationId": pred.get("obligationId") or pred["predId"],
            "split": split_name,
            "classification": "INCORRECT",
            "errorCodes": ["UNGROUNDED_OBLIGATION"],
            "details": f"Predicted obligation '{pred['predId']}' lacks valid pinned sourceNodeIds or matching sourceQuote.",
        })

    for item in obligations:
        oid = item["obligationId"]
        gold_exception_total += len(set(item["exceptions"]))

        preds = matches[oid]
        if not preds:
            missed_count += 1
            critical_counts["MISSING_OBLIGATION"] += 1
            failed_cases.append({
                "obligationId": oid,
                "split": item["split"],
                "classification": "MISSED",
                "errorCodes": ["MISSING_OBLIGATION"],
                "details": f"Gold obligation {oid} ({item['citation']['locator']}) was not extracted.",
            })
            continue

        if len(preds) > 1:
            duplicate_count += len(preds) - 1

        # Evaluate primary matched prediction for this atomic obligation.
        primary = preds[0]
        matched_count += 1
        covered_nodes.update(set(item["citation"]["sourceNodeIds"]) & set(primary.get("sourceNodeIds") or []))

        case_errors = list(primary.get("chainErrors", []))
        modality_match = _norm_text(primary.get("modality")) == _norm_text(item["modality"])
        if not modality_match:
            # Why: Append MODALITY_INVERSION to case_errors and count once per observation
            # after all chain/semantic errors are assembled (fixes P05 double-counting).
            case_errors.append("MODALITY_INVERSION")

        actor_match = _norm_text(primary.get("actor")) == _norm_text(item["actor"])
        if actor_match:
            actor_correct += 1
        else:
            case_errors.append("ACTOR_MISMATCH")

        # Lexical overlap aligns candidates only. Exact field agreement is a
        # conservative diagnostic; any unresolved action blocks a FULL result.
        semantic_errors, preserved_here = _meaning_differences(item, primary, source_nodes)
        case_errors.extend(semantic_errors)
        if "APPLICABILITY_MISMATCH" not in semantic_errors:
            applicability_correct += 1
        preserved_exception_total += preserved_here

        # Score every duplicate for review while retaining one metric row per
        # atomic obligation. A duplicate cannot hide a contradictory proposition.
        for duplicate in preds[1:]:
            duplicate_errors, _ = _meaning_differences(item, duplicate, source_nodes)
            duplicate_errors.extend(["DUPLICATE_PREDICTION", *duplicate.get("chainErrors", [])])
            if _norm_text(duplicate.get("actor")) != _norm_text(item["actor"]):
                duplicate_errors.append("ACTOR_MISMATCH")
            if _norm_text(duplicate.get("modality")) != _norm_text(item["modality"]):
                duplicate_errors.append("MODALITY_INVERSION")
            for code in CRITICAL_ERROR_CODES.intersection(duplicate_errors):
                critical_counts[code] += 1
            failed_cases.append({
                "obligationId": oid,
                "predictionId": duplicate["predId"],
                "split": item["split"],
                "classification": "REVIEW_REQUIRED",
                "errorCodes": sorted(set(duplicate_errors)),
                "details": "Additional prediction aligned to the same atomic obligation.",
            })

        # Chain integrity: semanticClaim -> LegalRequirement -> AssessmentRule
        has_claim_and_requirement = primary.get("hasClaim") and primary.get("hasRequirement")
        if has_claim_and_requirement:
            claims_to_reqs += 1
        expected_assessable = bool(item["expectedAssessmentRule"]["expectedAssessable"])
        if expected_assessable:
            matched_assessable_gold += 1
            if primary.get("hasAssessmentRule"):
                # Coverage requires the complete structural chain.
                if has_claim_and_requirement:
                    reqs_to_rules += 1
            else:
                case_errors.append("CHAIN_MISSING_ASSESSMENT_RULE")
        else:
            if not primary.get("hasAssessmentRule") and primary.get("coverageState") == "NON_ASSESSABLE":
                non_assessable_correct += 1
            elif primary.get("hasAssessmentRule"):
                case_errors.append("CHAIN_SPURIOUS_ASSESSMENT_RULE")

        # Count each critical error code at most once per primary observation after
        # all chain, semantic, and rule-linkage errors are assembled.
        for code in CRITICAL_ERROR_CODES.intersection(case_errors):
            critical_counts[code] += 1

        # An unverified action does not receive lenient recall credit.
        if not modality_match or not actor_match or any(
            code in case_errors for code in ("ACTION_REVIEW_REQUIRED", "CITATION_REVIEW_REQUIRED")
        ):
            incorrect_count += 1
            classification = "INCORRECT"
        elif case_errors:
            partial_count += 1
            classification = "PARTIAL"
        else:
            full_count += 1
            classification = "FULL"

        if case_errors:
            failed_cases.append({
                "obligationId": oid,
                "split": item["split"],
                "classification": classification,
                "errorCodes": sorted(set(case_errors)),
                "details": f"Predicted '{primary['predId']}' classified as {classification} with errors: {', '.join(sorted(set(case_errors)))}.",
            })

    total_gold = len(obligations)
    total_predicted = len(scoped_preds)
    non_assessable_gold = sum(1 for item in obligations if not item["expectedAssessmentRule"]["expectedAssessable"])
    # Count gold directly so an extraction miss still lowers end-to-end coverage.
    assessable_gold = total_gold - non_assessable_gold
    matched_to_rules_rate = reqs_to_rules / matched_assessable_gold if matched_assessable_gold else None
    citation_integrity_rate = len(grounded_preds) / total_predicted if total_predicted else None

    # P1-03: Report grounded predictions that were not matched to any gold obligation.
    # Why: Unmatched grounded predictions can still carry invalid contextSupport or
    # structural chain/reference errors; check them across all canonical predictions
    # while keeping citationIntegrityRate strictly operative-only.
    matched_predictions = {id(p) for oid_preds in matches.values() for p in oid_preds}
    for pred in grounded_preds:
        if id(pred) not in matched_predictions:
            unmatched_errors = ["UNMATCHED_GROUNDED_PREDICTION", *pred.get("chainErrors", [])]
            if _has_invalid_context_support(pred, source_nodes):
                unmatched_errors.append("CHAIN_CONTEXT_SUPPORT_INVALID")
            for code in CRITICAL_ERROR_CODES.intersection(unmatched_errors):
                critical_counts[code] += 1
            failed_cases.append({
                "obligationId": pred.get("obligationId") or pred["predId"],
                "split": split_name,
                "classification": "UNMATCHED_GROUNDED_PREDICTION",
                "errorCodes": sorted(set(unmatched_errors)),
                "details": (
                    f"Grounded prediction '{pred['predId']}' was not matched to any gold obligation "
                    f"in the {split_name} split. Gold corpus may be incomplete."
                ),
            })

    # Count affected observation rows per group; one row may belong to multiple
    # groups. These are diagnostic errors, not independently reviewed accuracy.
    relation_groups = {
        "conditions": {"APPLICABILITY_MISMATCH", "MISSING_EXCEPTION", "EXCEPTION_REVIEW_REQUIRED"},
        "actions": {
            "ACTION_REVIEW_REQUIRED",
            "ACTOR_MISMATCH",
            "MODALITY_INVERSION",
            "MISSING_OBLIGATION",
            "OBJECT_REVIEW_REQUIRED",
            "CHAIN_PROPOSITION_DRIFT",
        },
        "temporalState": {"QUALIFIER_REVIEW_REQUIRED", "RELATION_TIMING_ORDER_REVIEW_REQUIRED"},
        "referencesAndClosure": {
            "CITATION_REVIEW_REQUIRED",
            "UNGROUNDED_OBLIGATION",
            "CHAIN_CONTEXT_SUPPORT_INVALID",
            "CHAIN_CONTEXT_DRIFT",
            "CHAIN_MODIFIER_BINDING_EXCESS",
            "CHAIN_REFERENCE_DEPENDENCY_UNRESOLVED",
            "CHAIN_RULE_CRITERION_BINDING_INVALID",
            "CHAIN_MISSING_ASSESSMENT_RULE",
            "REFERENCE_DEPENDENCY_REVIEW_REQUIRED",
        },
    }
    qualifier_annotated_count = sum("qualifiers" in item for item in obligations)
    relation_order_annotated_count = sum("relationOrder" in item for item in obligations)
    object_annotated_count = sum("object" in item for item in obligations)
    reference_annotated_count = sum("referenceDependencies" in item for item in obligations)
    relation_errors: dict[str, int | None] = {
        group: sum(bool(codes.intersection(row["errorCodes"])) for row in failed_cases)
        for group, codes in relation_groups.items()
    }
    # Why: Reporting 0 for temporalState when no gold obligation has qualifier or
    # relation-timing annotations falsely implies zero timing/state errors.
    if qualifier_annotated_count == 0 and relation_order_annotated_count == 0 and relation_errors["temporalState"] == 0:
        relation_errors["temporalState"] = None
    return {
        "split": split_name,
        "relationFidelityDiagnostics": {
            "unit": "FAILED_OBSERVATION_ROWS",
            "errorCounts": relation_errors,
            "qualifierAnnotatedGoldCount": qualifier_annotated_count,
            "annotationCoverage": {
                "object": object_annotated_count,
                "qualifiers": qualifier_annotated_count,
                "relationOrder": relation_order_annotated_count,
                "referenceDependencies": reference_annotated_count,
                "totalGoldObligations": total_gold,
            },
            "semanticAcceptance": "NOT_ESTABLISHED",
        },
        "denominators": {
            "totalGoldObligations": total_gold,
            "totalPredictedObligations": total_predicted,
            "totalGoldSourceNodes": len(split_nodes),
            "totalGoldExceptions": gold_exception_total,
            "matchedObligations": matched_count,
            # Retain the V1 conditional denominator for existing report readers.
            "expectedAssessableRules": matched_assessable_gold,
            "matchedAssessableGoldObligations": matched_assessable_gold,
            "expectedAssessableGoldObligations": assessable_gold,
            "expectedNonAssessableRequirements": non_assessable_gold,
        },
        "classifications": {
            "full": full_count,
            "partial": partial_count,
            "incorrect": incorrect_count,
            "missed": missed_count,
        },
        "metrics": {
            "strictPrecision": full_count / total_predicted if total_predicted else 0.0,
            "lenientPrecision": (full_count + partial_count) / total_predicted if total_predicted else 0.0,
            "strictRecall": full_count / total_gold if total_gold else 0.0,
            "lenientRecall": (full_count + partial_count) / total_gold if total_gold else 0.0,
            "sourceUnitCoverage": len(covered_nodes) / len(split_nodes) if split_nodes else 0.0,
            "obligationCoverage": (full_count + partial_count) / total_gold if total_gold else 0.0,
            # Preserve the V1 citation alias while exposing its measured scope.
            "groundingRate": citation_integrity_rate if citation_integrity_rate is not None else 1.0,
            "citationIntegrityRate": citation_integrity_rate,
            "semanticGroundingRate": None,
            # Every mechanically valid citation is pending semantic review.
            "groundingReviewRequiredCount": len(grounded_preds),
            "ungroundedCount": len(ungrounded_preds),
            "duplicateCount": duplicate_count,
            "duplicationRate": duplicate_count / total_predicted if total_predicted else 0.0,
            "actorAccuracy": actor_correct / matched_count if matched_count else 0.0,
            "applicabilityAccuracy": applicability_correct / matched_count if matched_count else 0.0,
            "exceptionPreservationRate": preserved_exception_total / gold_exception_total if gold_exception_total else 1.0,
            "claimsToRequirementsRate": claims_to_reqs / matched_count if matched_count else 0.0,
            "requirementsToRulesRate": matched_to_rules_rate if matched_to_rules_rate is not None else 1.0,
            "matchedAssessableToRulesRate": matched_to_rules_rate,
            "endToEndAssessableRuleCoverage": reqs_to_rules / assessable_gold if assessable_gold else None,
            "nonAssessableAccuracy": non_assessable_correct / non_assessable_gold if non_assessable_gold else 1.0,
        },
        "criticalErrorCounts": critical_counts,
        "failedCases": failed_cases,
    }


def evaluate_xtrareg_chain(
    gold: dict[str, Any],
    pinned_source: dict[str, Any],
    candidate: dict[str, Any],
) -> dict[str, Any]:
    """Business purpose: Evaluate a Preparation or Direct-Draft output across the full XTRAREG semantic chain.

    Business rules:
    - Enforces diagnostic gold structure before scoring predictions.
    - Reports ALL, DEV, and HOLDOUT splits separately with explicit denominators (AC3).
    - Fails closed on critical regressions such as ungrounded obligations or dropped exceptions (AC2).

    Execution flow:
    1. Validate gold dataset and pinned source provenance (AC1).
    2. Normalize candidate predictions (FULL_PREPARATION or DIRECT_DRAFT).
    3. Score ALL, DEV, and HOLDOUT splits and keep reviewed acceptance blocked.

    Failure cases:
    - Invalid gold/source raises ValueError; semantic or chain errors are reported in criticalErrorCounts and failedCases.

    Side effects:
    - None: pure offline evaluation without LLM calls or persistence.
    """
    gold_errors = validate_xtrareg_gold_dataset(gold, pinned_source)
    # SYNTHETIC_NOT_REVIEWED and SEEDED_UNREVIEWED are soft acceptance-blocking warnings:
    # offline diagnostic scoring is permitted while promotion/acceptance remains blocked.
    acceptance_blocked_errors = {
        e for e in gold_errors
        if e in {
            "XTRAREG_GOLD_SYNTHETIC_NOT_REVIEWED_ACCEPTANCE_BLOCKED",
            "XTRAREG_GOLD_SEEDED_UNREVIEWED_ACCEPTANCE_BLOCKED",
        }
    }
    hard_errors = [e for e in gold_errors if e not in acceptance_blocked_errors]
    if hard_errors:
        raise ValueError("XTRAREG_GOLD_VALIDATION_FAILED:" + ",".join(hard_errors))
    # Carry acceptance-blocking warnings into the report for transparency.
    acceptance_warnings = list(acceptance_blocked_errors)

    mode, predictions = _normalize_predictions(candidate, source=pinned_source)
    source_nodes = {n["nodeId"]: n for n in pinned_source["nodes"]}
    obligations = gold["obligations"]
    dev_obligations = [o for o in obligations if o["split"] == "DEV"]
    holdout_obligations = [o for o in obligations if o["split"] == "HOLDOUT"]

    all_report = _score_subset(obligations, predictions, source_nodes, "ALL")
    dev_report = _score_subset(dev_obligations, predictions, source_nodes, "DEV")
    holdout_report = _score_subset(holdout_obligations, predictions, source_nodes, "HOLDOUT")

    approval_status = gold.get("goldApprovalStatus")
    ref_inventory_status = (
        "PINNED_SOURCE_REFERENCES"
        if isinstance(pinned_source.get("references"), list)
        else "UNVERIFIED_SOURCE_REFERENCE_INVENTORY"
    )
    return {
        "schemaVersion": "XTRAREG_EVAL_REPORT_V1",
        "legalSourceVersionId": gold["legalSourceVersionId"],
        "annotationVersion": gold["annotationVersion"],
        "goldApprovalStatus": approval_status,
        "referenceInventoryStatus": ref_inventory_status,
        "diagnosticOnly": approval_status != "INDEPENDENTLY_REVIEWED",
        "promotable": False,
        "mode": mode,
        # XTRAREG's annotation label is caller data. No verified XTRAREG
        # evidence package currently authorizes this scorer to grant acceptance.
        "passedCriticalGate": False,
        "acceptanceWarnings": [*acceptance_warnings, "XTRAREG_REVIEWED_EVIDENCE_REQUIRED"],
        "splits": {
            "ALL": all_report,
            "DEV": dev_report,
            "HOLDOUT": holdout_report,
        },
        "failedCases": all_report["failedCases"],
    }


def _compute_holdout_deltas(
    baseline_report: dict[str, Any],
    candidate_report: dict[str, Any],
) -> dict[str, Any]:
    """Business purpose: Compute deterministic holdout metric and error deltas between two scored XTRAREG reports.

    Business rules:
    - Preserves None (N/A) when either side lacks a defined citationIntegrityRate or relation-group count.
    - Reports raw diagnostic deltas without claiming semantic gain.

    Execution flow:
    1. Extract HOLDOUT metrics, critical error sums, and relation error counts from both reports.
    2. Compute candidate-minus-baseline deltas with None propagation for N/A fields.

    Failure cases:
    - Missing HOLDOUT split keys raise KeyError.

    Side effects:
    - None: pure in-memory arithmetic.
    """
    b_hold = baseline_report["splits"]["HOLDOUT"]["metrics"]
    c_hold = candidate_report["splits"]["HOLDOUT"]["metrics"]
    c_crit = sum(candidate_report["splits"]["HOLDOUT"]["criticalErrorCounts"].values())
    b_crit = sum(baseline_report["splits"]["HOLDOUT"]["criticalErrorCounts"].values())
    c_citation_rate = c_hold["citationIntegrityRate"]
    b_citation_rate = b_hold["citationIntegrityRate"]
    b_rel_errors = baseline_report["splits"]["HOLDOUT"]["relationFidelityDiagnostics"]["errorCounts"]
    c_rel_errors = candidate_report["splits"]["HOLDOUT"]["relationFidelityDiagnostics"]["errorCounts"]

    return {
        "strictRecallDelta": c_hold["strictRecall"] - b_hold["strictRecall"],
        "lenientRecallDelta": c_hold["lenientRecall"] - b_hold["lenientRecall"],
        "groundingRateDelta": c_hold["groundingRate"] - b_hold["groundingRate"],
        "citationIntegrityRateDelta": (
            c_citation_rate - b_citation_rate
            if c_citation_rate is not None and b_citation_rate is not None
            else None
        ),
        "exceptionPreservationDelta": c_hold["exceptionPreservationRate"] - b_hold["exceptionPreservationRate"],
        "duplicationRateDelta": c_hold["duplicationRate"] - b_hold["duplicationRate"],
        "criticalErrorDelta": c_crit - b_crit,
        "relationErrorCountDeltas": {
            group: (
                count - b_rel_errors[group]
                if count is not None and b_rel_errors.get(group) is not None
                else None
            )
            for group, count in c_rel_errors.items()
        },
    }


def compare_direct_draft_vs_preparation(
    gold: dict[str, Any],
    pinned_source: dict[str, Any],
    direct_draft_candidate: dict[str, Any],
    preparation_candidate: dict[str, Any],
) -> dict[str, Any]:
    """Business purpose: Compare DIRECT_DRAFT versus FULL_PREPARATION on the exact same pinned source and holdout.

    Business rules:
    - Evaluates both modes using identical gold and pinned source definitions.
    - P1-05: Requires both candidates share the same legalSourceVersionId as gold.
    - Warns when model identity is missing or differs between the candidates.
    - Deltas are diagnostic until an independently verified paired execution is available.

    Execution flow:
    1. Verify source version identity and optional model version parity.
    2. Run evaluate_xtrareg_chain on both DIRECT_DRAFT and FULL_PREPARATION outputs.
    3. Compute holdout deltas including citation integrity when both arms have predictions.
    4. Emit deltas with an explicit diagnostic status.

    Failure cases:
    - Mismatched legalSourceVersionId raises ValueError to prevent cross-corpus comparisons.
    - Gold/source/candidate validation errors propagate from evaluate_xtrareg_chain.

    Side effects:
    - None: pure comparison report.
    """
    # Compare graph pins in both packet formats. Missing identity cannot
    # establish that both executions used the same reviewed text.
    gold_source_version = gold.get("legalSourceVersionId")
    for label, candidate in (("DIRECT_DRAFT", direct_draft_candidate), ("FULL_PREPARATION", preparation_candidate)):
        packet = candidate.get("packet", candidate)
        version = packet.get("semanticGraph", packet).get("legalSourceVersionId")
        if not version or version != gold_source_version:
            raise ValueError(f"XTRAREG_SOURCE_VERSION_IDENTITY_FAILED:{label}:{version}!={gold_source_version}")

    dd_model = direct_draft_candidate.get("modelId")
    prep_model = preparation_candidate.get("modelId")
    model_parity_warning = None
    if not dd_model or not prep_model:
        model_parity_warning = "MODEL_ID_MISSING"
    elif dd_model != prep_model:
        model_parity_warning = "MODEL_ID_MISMATCH"

    # Production packets share one schema, so the paired slot supplies the
    # diagnostic role when the Direct Draft artifact has no outer mode label.
    direct_report = evaluate_xtrareg_chain(
        gold, pinned_source, {"mode": "DIRECT_DRAFT", **direct_draft_candidate},
    )
    prep_report = evaluate_xtrareg_chain(gold, pinned_source, preparation_candidate)
    if direct_report["mode"] != "DIRECT_DRAFT" or prep_report["mode"] != "FULL_PREPARATION":
        raise ValueError("XTRAREG_PAIRED_MODE_MISMATCH")

    deltas = _compute_holdout_deltas(direct_report, prep_report)

    # Deltas describe the supplied artifacts. A diagnostic comparison cannot
    # promote them to an independently reviewed result.
    reason = "NOT_EVALUATED: independently verified XTRAREG paired execution evidence is required."
    return {
        "schemaVersion": "XTRAREG_MODE_COMPARISON_V1",
        "legalSourceVersionId": gold_source_version,
        "directDraft": direct_report,
        "fullPreparation": prep_report,
        "holdoutDeltas": deltas,
        "semanticGainClaimed": False,
        "gainAssessmentReason": reason,
        **({"modelParityWarning": model_parity_warning} if model_parity_warning else {}),
    }


_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")


def compare_xtrareg_baseline_vs_candidate(
    gold: dict[str, Any],
    pinned_source: dict[str, Any],
    baseline_candidate: dict[str, Any],
    candidate: dict[str, Any],
    *,
    baseline_manifest: dict[str, Any] | None = None,
    candidate_manifest: dict[str, Any] | None = None,
    source_bytes: bytes | None = None,
    baseline_bytes: bytes | None = None,
    candidate_bytes: bytes | None = None,
    unresolved_questions: list[str] | None = None,
) -> dict[str, Any]:
    """Business purpose: Evaluate a controlled baseline vs candidate comparison of the same XTRAREG workflow.

    Business rules:
    - Enforces identical legalSourceVersionId across gold, pinned_source, baseline, and candidate.
    - Enforces identical workflow mode (FULL_PREPARATION vs FULL_PREPARATION, or DIRECT_DRAFT vs DIRECT_DRAFT); DD-vs-Full is a mode comparison, not a pre/post instruction comparison.
    - Verifies controlled provenance: non-empty manifests, exact source/output hash bindings, model and config parity, prompt/skill intervention tracking, and finite nonnegative usage with matched currency.
    - Downgrades missing/mismatched provenance to UNCONTROLLED_DIAGNOSTIC_ONLY and suppresses incomparable cost deltas while preserving explicit non-promotable status.

    Execution flow:
    1. Verify legalSourceVersionId identity across gold and both artifacts.
    2. Score both artifacts with evaluate_xtrareg_chain and require identical workflowMode.
    3. Verify manifest source/output bindings, model/config parity, prompt/skill intervention, and usage/currency comparability.
    4. Return a non-promotable XTRAREG_BASELINE_COMPARISON_V1 report with explicit controlledComparisonStatus.

    Failure cases:
    - Mismatched legalSourceVersionId or workflowMode raises ValueError.

    Side effects:
    - None: pure offline diagnostic evaluation.
    """
    gold_source_version = gold.get("legalSourceVersionId")
    for label, artifact in (("BASELINE", baseline_candidate), ("CANDIDATE", candidate)):
        packet = artifact.get("packet", artifact)
        version = packet.get("semanticGraph", packet).get("legalSourceVersionId")
        if not version or version != gold_source_version:
            raise ValueError(f"XTRAREG_SOURCE_VERSION_IDENTITY_FAILED:{label}:{version}!={gold_source_version}")

    baseline_report = evaluate_xtrareg_chain(gold, pinned_source, baseline_candidate)
    candidate_report = evaluate_xtrareg_chain(gold, pinned_source, candidate)
    if baseline_report["mode"] != candidate_report["mode"]:
        raise ValueError(
            f"XTRAREG_WORKFLOW_MODE_MISMATCH:{baseline_report['mode']}!={candidate_report['mode']}"
        )

    b_manifest = dict(baseline_manifest or {})
    c_manifest = dict(candidate_manifest or {})
    controlled_reasons: list[str] = []

    if not b_manifest or not c_manifest:
        controlled_reasons.append("CONTROLLED_MANIFEST_MISSING")

    # Why: Version strings alone can alias different snapshots; bind manifests to exact
    # source and output digests so uncontrolled or swapped artifacts are downgraded.
    canonical_source_hash = stable_hash(pinned_source)
    valid_source_hashes = {canonical_source_hash}
    if source_bytes is not None:
        valid_source_hashes.add(sha256(source_bytes).hexdigest())

    expected_b_outputs = {stable_hash(baseline_candidate)}
    if baseline_bytes is not None:
        expected_b_outputs.add(sha256(baseline_bytes).hexdigest())
    expected_c_outputs = {stable_hash(candidate)}
    if candidate_bytes is not None:
        expected_c_outputs.add(sha256(candidate_bytes).hexdigest())

    for manifest, expected_outputs in ((b_manifest, expected_b_outputs), (c_manifest, expected_c_outputs)):
        if not manifest:
            continue
        pins = manifest.get("sourcePins") or {}
        if (
            pins.get("legalSourceVersionId") != gold_source_version
            or pins.get("manifestSha256") != pinned_source.get("manifestSha256")
            or pins.get("sourceSha256") not in valid_source_hashes
        ):
            controlled_reasons.append("CONTROLLED_SOURCE_PIN_MISMATCH")
        out_sha = manifest.get("outputSha256")
        if not isinstance(out_sha, str) or not _SHA256_RE.fullmatch(out_sha) or out_sha not in expected_outputs:
            controlled_reasons.append("CONTROLLED_OUTPUT_HASH_MISMATCH")

    # Why: Require explicit, non-empty modelId and model/modelConfig dicts on BOTH
    # manifests rather than falling back to artifact IDs or letting None == None pass.
    b_model = b_manifest.get("modelId")
    c_model = c_manifest.get("modelId")
    b_cfg = b_manifest.get("model") or b_manifest.get("modelConfig")
    c_cfg = c_manifest.get("model") or c_manifest.get("modelConfig")
    model_parity_warning = None
    if not b_model or not c_model:
        model_parity_warning = "MODEL_ID_MISSING"
        controlled_reasons.append("CONTROLLED_MODEL_MISSING")
    elif b_model != c_model:
        model_parity_warning = "MODEL_ID_MISMATCH"
        controlled_reasons.append("CONTROLLED_MODEL_OR_SETTINGS_MISMATCH")
    elif not isinstance(b_cfg, dict) or not b_cfg or not isinstance(c_cfg, dict) or not c_cfg:
        model_parity_warning = "MODEL_CONFIG_MISSING"
        controlled_reasons.append("CONTROLLED_MODEL_CONFIG_MISSING")
    elif b_cfg != c_cfg:
        model_parity_warning = "MODEL_SETTINGS_MISMATCH"
        controlled_reasons.append("CONTROLLED_MODEL_OR_SETTINGS_MISMATCH")

    b_prompt, b_skill = b_manifest.get("promptSha256"), b_manifest.get("skillSha256")
    c_prompt, c_skill = c_manifest.get("promptSha256"), c_manifest.get("skillSha256")
    if any(not isinstance(h, str) or not _SHA256_RE.fullmatch(h) for h in (b_prompt, b_skill, c_prompt, c_skill)):
        intervention_status = "INSTRUCTION_PROVENANCE_MISSING"
        controlled_reasons.append("CONTROLLED_INSTRUCTION_PROVENANCE_MISSING")
    elif (b_prompt, b_skill) != (c_prompt, c_skill):
        intervention_status = "PROMPT_OR_SKILL_CHANGED"
    else:
        intervention_status = "NO_INSTRUCTION_INTERVENTION"

    usage_keys = ("physicalAttempts", "failedAttempts", "inputTokens", "cachedInputTokens", "outputTokens", "providerCost")
    b_usage = b_manifest.get("usage") or {}
    c_usage = c_manifest.get("usage") or {}

    def _valid_num(val: Any) -> bool:
        """Business purpose: Verify that a usage metric is a finite nonnegative number.

        Business rules:
        - Rejects booleans, NaN, infinity, and negative numbers.

        Execution flow:
        1. Check numeric type excluding bool, finiteness, and >= 0.

        Failure cases:
        - Returns False for any non-numeric, boolean, non-finite, or negative value.

        Side effects:
        - None: pure predicate.
        """
        return isinstance(val, (int, float)) and not isinstance(val, bool) and isfinite(val) and val >= 0

    if not b_usage or not c_usage:
        usage_comparability = "MISSING_USAGE"
        cost_provenance_status = "NOT_SUPPLIED"
    elif any(
        (key in u and not _valid_num(u[key]))
        for u in (b_usage, c_usage)
        for key in usage_keys
    ):
        usage_comparability = "INVALID_NONFINITE_OR_NEGATIVE_USAGE"
        controlled_reasons.append("CONTROLLED_USAGE_INVALID")
        cost_provenance_status = "SUPPLIED_UNVERIFIED"
    elif any(
        key not in u
        for u in (b_usage, c_usage)
        for key in (*usage_keys, "costCurrency")
    ):
        usage_comparability = "INCOMPLETE_USAGE"
        controlled_reasons.append("CONTROLLED_USAGE_INCOMPLETE")
        cost_provenance_status = "SUPPLIED_UNVERIFIED"
    elif (
        not isinstance(b_usage.get("costCurrency"), str)
        or not b_usage.get("costCurrency")
        or b_usage.get("costCurrency") != c_usage.get("costCurrency")
    ):
        usage_comparability = "INCOMPARABLE_CURRENCY"
        controlled_reasons.append("CONTROLLED_CURRENCY_MISMATCH")
        cost_provenance_status = "SUPPLIED_UNVERIFIED"
    else:
        usage_comparability = "COMPARABLE"
        # Why: Offline manifest comparison does not read or verify provider receipt bytes;
        # syntactically valid SHA-256 strings must never be labeled VERIFIED_RECEIPT.
        has_declared_receipt_hashes = all(
            isinstance((m.get("billingReconciliation") or {}).get(k), str)
            and _SHA256_RE.fullmatch((m.get("billingReconciliation") or {}).get(k, ""))
            for m in (b_manifest, c_manifest)
            for k in ("providerUsageReceiptSha256", "billingReceiptSha256")
        )
        cost_provenance_status = (
            "RECEIPT_HASHES_DECLARED_UNVERIFIED"
            if has_declared_receipt_hashes
            else "SUPPLIED_UNVERIFIED"
        )

    usage_delta = {
        key: (
            c_usage[key] - b_usage[key]
            if _valid_num(b_usage.get(key))
            and _valid_num(c_usage.get(key))
            and (key != "providerCost" or usage_comparability == "COMPARABLE")
            else None
        )
        for key in usage_keys
    }
    unique_reasons = sorted(set(controlled_reasons))
    controlled_status = "CONTROLLED_DIAGNOSTIC_ELIGIBLE" if not unique_reasons else "UNCONTROLLED_DIAGNOSTIC_ONLY"

    return {
        "schemaVersion": "XTRAREG_BASELINE_COMPARISON_V1",
        "workflowMode": baseline_report["mode"],
        "legalSourceVersionId": gold_source_version,
        "manifestSha256": pinned_source.get("manifestSha256"),
        "asOfDate": pinned_source.get("asOfDate"),
        "goldApprovalStatus": gold.get("goldApprovalStatus"),
        "controlledComparisonStatus": controlled_status,
        "controlledComparisonReasons": unique_reasons,
        "interventionStatus": intervention_status,
        "usageComparability": usage_comparability,
        "costProvenanceStatus": cost_provenance_status,
        "executionVerificationStatus": "METADATA_BOUND_DIAGNOSTIC_NOT_VERIFIED_EXECUTION",
        "diagnosticOnly": True,
        "promotable": False,
        "passedCriticalGate": False,
        "semanticGainClaimed": False,
        "gainAssessmentReason": "NOT_EVALUATED: independent legal review and authorized live execution are required.",
        "manifests": {
            "baseline": {
                "modelId": b_model,
                "model": b_manifest.get("model"),
                "sourcePins": b_manifest.get("sourcePins"),
                "outputSha256": b_manifest.get("outputSha256"),
                "promptSha256": b_prompt,
                "skillSha256": b_skill,
                "usage": b_usage or None,
            },
            "candidate": {
                "modelId": c_model,
                "model": c_manifest.get("model"),
                "sourcePins": c_manifest.get("sourcePins"),
                "outputSha256": c_manifest.get("outputSha256"),
                "promptSha256": c_prompt,
                "skillSha256": c_skill,
                "usage": c_usage or None,
            },
        },
        "usageDelta": usage_delta,
        "baseline": baseline_report,
        "candidate": candidate_report,
        "holdoutDeltas": _compute_holdout_deltas(baseline_report, candidate_report),
        "unresolvedQuestions": list(unresolved_questions or []),
        **({"modelParityWarning": model_parity_warning} if model_parity_warning else {}),
    }
