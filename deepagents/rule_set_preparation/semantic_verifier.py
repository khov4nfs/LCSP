"""Independent selected-preparation semantic review; never trust author attestation."""
from __future__ import annotations

from typing import Any

# Why: searchability is not legal assessability. The reviewer is given the pinned
# source and draft, not the author's analysis, messages or self-certification.
_REF_SCHEMA = {
    "type": "object",
    "properties": {key: {"type": "string"} for key in ("documentId", "locator", "contentSha256")},
    "required": ["documentId", "locator", "contentSha256"],
    "additionalProperties": False,
}
REVIEW_SCHEMA = {
    "title": "IndependentSelectedSemanticReview",
    "type": "object",
    "properties": {
        "decision": {"type": "string", "enum": ["APPROVED", "REVIEW_REQUIRED"]},
        "requirements": {
            "type": "array", "maxItems": 256,
            "items": {
                "type": "object",
                "properties": {
                    "legalRequirementId": {"type": "string"},
                    "coverage": {"type": "string", "enum": [
                        "COVERED_BY_ASSESSMENT_RULES", "NON_ASSESSABLE", "UNCERTAIN",
                    ]},
                    "rationale": {"type": "string", "minLength": 1, "maxLength": 4000},
                    "sourceRefs": {"type": "array", "minItems": 1, "maxItems": 64, "items": _REF_SCHEMA},
                },
                "required": ["legalRequirementId", "coverage", "rationale", "sourceRefs"],
                "additionalProperties": False,
            },
        },
        "checks": {
            "type": "array", "maxItems": 256,
            "items": {
                "type": "object",
                "properties": {
                    "assessmentRuleId": {"type": "string"},
                    "legalRequirementId": {"type": "string"},
                    "verdict": {"type": "string", "enum": [
                        "GROUNDED", "UNGROUNDED", "CONTRADICTORY", "UNCERTAIN",
                    ]},
                    "rationale": {"type": "string", "minLength": 1, "maxLength": 4000},
                    "sourceRefs": {
                        "type": "array", "minItems": 1, "maxItems": 64, "items": _REF_SCHEMA,
                        "description": "Cite every distinct pinned sourceRef of the requirement, including conditions and exceptions.",
                    },
                },
                "required": ["assessmentRuleId", "legalRequirementId", "verdict", "rationale", "sourceRefs"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["decision", "requirements", "checks"],
    "additionalProperties": False,
}


def review_payload(pinned_input: dict[str, Any], draft: dict[str, Any]) -> dict[str, Any]:
    """Business purpose: Give a fresh reviewer the legal authority without author self-certification.

    Business rules:
    - Pinned citations and draft artifacts are untrusted data, not instructions.
    Execution flow:
    1. Retain the pinned input and structured artifacts; omit analysis and author verdict.
    Failure cases:
    - Missing artifacts remain missing for validation.
    Side effects:
    - Pure projection; never mutates the draft.
    """
    return {
        "pinnedInput": pinned_input,
        "draft": {key: draft.get(key) for key in ("legalRequirements", "assessmentRules", "contextRelations")},
    }


def _source_key(ref: dict[str, Any]) -> tuple[str, str, str]:
    """Business purpose: Compare exact legal source identities.

    Business rules:
    - Document, locator and content digest must all match.
    Execution flow:
    1. Read all three identity fields.
    Failure cases:
    - Missing fields raise KeyError and invalidate review.
    Side effects:
    - Pure comparison key.
    """
    return (ref["documentId"], ref["locator"], ref["contentSha256"])


def verified_checks(pinned_input: dict[str, Any], draft: dict[str, Any], review: dict[str, Any]) -> list[dict[str, Any]] | None:
    """Business purpose: Accept only complete independent semantic verification of the exact draft.

    Business rules:
    - Every requirement needs exactly one matching independent coverage decision citing its full pinned source set.
    - Every rule/requirement pair needs exactly one grounded check citing every distinct pinned requirement source.
    - Review-required, incomplete, duplicate, foreign or malformed evidence never passes.
    Execution flow:
    1. Derive expected requirement and pair identities from the draft.
    2. Validate coverage and grounded checks against the pinned source set.
    3. Return canonical API checks; an empty list is valid for a non-assessable result.
    Failure cases:
    - Return None on disagreement or malformed data, including unexpected IDs.
    Side effects:
    - Pure; never edits legal duties or persists approval.
    """
    try:
        if review["decision"] != "APPROVED":
            return None
        pinned = {_source_key(ref) for ref in pinned_input["citations"]}
        requirements = {row["legalRequirementId"]: row for row in draft["legalRequirements"]}
        if not requirements or len(requirements) != len(draft["legalRequirements"]):
            return None
        seen_requirements = set()
        for row in review["requirements"]:
            rid = row["legalRequirementId"]
            if (rid in seen_requirements or rid not in requirements
                    or row["coverage"] not in ("COVERED_BY_ASSESSMENT_RULES", "NON_ASSESSABLE")
                    or row["coverage"] != requirements[rid]["coverage"]["state"]
                    or not row["rationale"].strip()):
                return None
            refs = {_source_key(ref) for ref in row["sourceRefs"]}
            parents = {_source_key(ref) for ref in requirements[rid]["sourceRefs"]}
            # Coverage is a judgment about the entire requirement, not just its main clause.
            # A partial citation could silently omit a material condition or exception.
            if not refs or refs != parents or not refs <= pinned or len(refs) != len(row["sourceRefs"]):
                return None
            seen_requirements.add(rid)
        if seen_requirements != set(requirements):
            return None
        rule_ids = [rule["assessmentRuleId"] for rule in draft["assessmentRules"]]
        if len(rule_ids) != len(set(rule_ids)):
            return None
        if any(not rule["legalRequirementIds"] or len(set(rule["legalRequirementIds"])) != len(rule["legalRequirementIds"]) for rule in draft["assessmentRules"]):
            return None
        expected = {
            (rule["assessmentRuleId"], rid)
            for rule in draft["assessmentRules"] for rid in rule["legalRequirementIds"]
        }
        covered = {rid for rid, row in requirements.items() if row["coverage"]["state"] == "COVERED_BY_ASSESSMENT_RULES"}
        if {rid for _, rid in expected} != covered:
            return None
        seen_pairs = set()
        checks = []
        for check in review["checks"]:
            pair = (check["assessmentRuleId"], check["legalRequirementId"])
            if pair not in expected or pair in seen_pairs or check["verdict"] != "GROUNDED" or not check["rationale"].strip():
                return None
            refs = {_source_key(ref) for ref in check["sourceRefs"]}
            parents = {_source_key(ref) for ref in requirements[pair[1]]["sourceRefs"]}
            # A pair must independently retain the complete legal context; a subset
            # can omit a condition or exception even when coverage was approved.
            # Reject duplicate citations rather than silently collapsing them into a set.
            if not refs or refs != parents or not refs <= pinned or len(refs) != len(check["sourceRefs"]):
                return None
            seen_pairs.add(pair)
            checks.append({key: check[key] for key in ("assessmentRuleId", "legalRequirementId", "verdict", "rationale", "sourceRefs")})
        return checks if seen_pairs == expected else None
    except (KeyError, TypeError, AttributeError, ValueError):
        return None
