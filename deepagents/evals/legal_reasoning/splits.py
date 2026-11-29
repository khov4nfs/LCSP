"""Pinned leakage-aware development and holdout membership for LCSP-400 cases."""

from __future__ import annotations

import json
import re
from hashlib import sha256
from pathlib import Path
from typing import Any

from evals.legal_reasoning.p14_cohort import canonical_digest

SPLIT_VERSION = "LCSP-400-DEV-HOLDOUT-SPLIT-V1"
VIETNAM_SPLIT_VERSION = "LCSP-400-DEV-HOLDOUT-SPLIT-V2"
RELATED_PROVISION_GROUPS = {
    "GDPR_ART_3_": "GDPR_TERRITORIAL_SCOPE",
    "GDPR_RECITAL_23": "GDPR_TERRITORIAL_SCOPE",
    "GDPR_ART_33_": "GDPR_BREACH_RESPONSE",
    "GDPR_ART_34_": "GDPR_BREACH_RESPONSE",
}


VIETNAM_EXPLICIT_SPLITS = {
    "EXPLICIT_SEMANTIC_GROUP:VN_AI_RISK_CLASSIFICATION": "DEV",
    "EXPLICIT_SEMANTIC_GROUP:VN_AI_INTERACTION_DISCLOSURE": "DEV",
    "EXPLICIT_SEMANTIC_GROUP:VN_AI_DEPLOYER_GOVERNANCE": "DEV",
    "EXPLICIT_SEMANTIC_GROUP:VN_AI_TECHNICAL_MARKING": "DEV",
    "EXPLICIT_SEMANTIC_GROUP:VN_AI_RISK_DOSSIER": "HOLDOUT",
    "EXPLICIT_SEMANTIC_GROUP:VN_AI_PUBLIC_CONTENT_TRANSPARENCY": "HOLDOUT",
}

GENERAL_CONTEXT_REFS = {"art-1", "art-2", "art-3", "art-34", "art-35", "art-45", "article-45"}


def _semantic_grouping_keys(record: dict[str, Any]) -> set[str]:
    """Business purpose: Identify every grouping constraint that must prevent split leakage.

    Business rules:
    - A counterfactual pair keeps its members strictly together in the same split.
    - Operative legal obligations and canonical propositions join related cases across split groups for Vietnam AI.
    - Explicit semantic groups do not bypass other constraints; conflicting split groups fail closed.
    - Legacy v1 cases preserve exact frozen provision-family keys for backward compatibility.
    - Near-duplicate scenarios and equivalent criteria are joined to prevent cross-split train/test contamination.

    Execution flow:
    1. For legacy v1 rows without explicit semantic groups, resolve through the stable provision-family policy.
    2. For Vietnam AI rows, collect counterfactual pair keys, canonical target rule/obligation keys, and canonical proposition keys.
    3. Collect normalized criterion signatures and scenario signatures for near-duplicate detection.
    4. Include explicit semantic group metadata and legacy provision families.
    5. Return the full set of join keys for connected-component analysis.

    Failure cases:
    - Missing source or provision references fail closed rather than receiving an ungrouped split.

    Side effects:
    - None: reads annotation metadata only.
    """
    semantic_group = record.get("semanticGroupId")
    pair = record.get("counterfactualPair")

    # Legacy v1 records: preserve exact frozen grouping keys
    if not semantic_group:
        source = record.get("legalSource") or {}
        refs = sorted(source.get("provisionRefs") or [])
        if not source.get("sourceId") or not refs:
            raise ValueError(f"SPLIT_SOURCE_REFERENCE_MISSING:{record.get('caseId')}")
        keys = [f"{source['sourceId']}:{ref}" for ref in refs]
        if pair and isinstance(pair, dict) and pair.get("pairId"):
            keys.append(f"PAIR:{pair['pairId']}")
        families = [
            family
            for ref in refs
            for prefix, family in RELATED_PROVISION_GROUPS.items()
            if ref.startswith(prefix)
        ]
        if families:
            keys.append(f"{source['sourceId']}:FAMILY:{min(set(families))}")
        return set(keys)

    # Vietnam AI records: multi-constraint grouping
    keys: set[str] = set()
    keys.add(f"EXPLICIT_SEMANTIC_GROUP:{semantic_group}")

    # 1. Counterfactual pair identity (must always stay together in the same split)
    if pair and isinstance(pair, dict) and pair.get("pairId"):
        keys.add(f"PAIR:{pair['pairId']}")

    # 2. Canonical operative target obligation / rule identity
    target_rule = (
        record.get("targetObligation", {}).get("targetRuleId")
        or record.get("targetRuleId")
    )
    if target_rule:
        keys.add(f"TARGET_RULE:{target_rule}")

    # 3. Canonical proposition identity (normalized)
    proposition = (
        record.get("targetObligation", {}).get("proposition")
        or record.get("targetObligation", {}).get("action")
        or record.get("requirement_proposition")
    )
    if proposition:
        norm_prop = re.sub(r"\s+", " ", re.sub(r"[^\w\s]", "", str(proposition).lower())).strip()
        if norm_prop:
            keys.add(f"CANONICAL_PROPOSITION:{norm_prop[:60]}")

    # 4. Executable criterion signature
    criteria = record.get("executableCriteria") or record.get("criteria") or []
    if isinstance(criteria, list) and criteria:
        first_stmt = criteria[0].get("statement", "") if isinstance(criteria[0], dict) else str(criteria[0])
        norm_crit = re.sub(r"\s+", " ", re.sub(r"[^\w\s]", "", str(first_stmt).lower())).strip()
        if norm_crit:
            keys.add(f"CRITERION_SIG:{norm_crit[:60]}")

    # 5. Near-duplicate scenario detection bound to target obligation
    scenario_fact = next(
        (f.split("=", 1)[1] for f in record.get("scenarioFacts", []) if f.startswith("scenario=")),
        None,
    )
    if not scenario_fact:
        scenario_fact = record.get("scenario")
    if scenario_fact:
        norm_scen = re.sub(r"\s+", " ", re.sub(r"[^\w\s]", "", str(scenario_fact).lower())).strip()
        if len(norm_scen) > 20 and target_rule:
            keys.add(f"SCENARIO_TARGET:{norm_scen[:40]}:{target_rule}")

    return keys


def build_split_manifest(
    candidate_records: list[dict[str, Any]], cohort: dict[str, Any]
) -> dict[str, Any]:
    """Business purpose: Freeze repeatable development and holdout groups without semantic leakage.

    Business rules:
    - Candidate cases sharing legal provisions or a counterfactual pair stay in one split group.
    - Mapped P14 cases share the candidate's split; standalone engineering cases remain separate.
    - Split membership derives from a versioned stable hash rule and is fully enumerated in the artifact.

    Execution flow:
    1. Group canonical candidate records and mapped P14 cases by provision, pair, and explicit group keys.
    2. Assign joined groups using the fixed SHA-256 bucket rule and record every member.
    3. Pin dataset/cohort inputs, group counts, assignments, and the full artifact digest.

    Failure cases:
    - Duplicate cases, malformed pair links, or missing provision references raise ValueError.

    Side effects:
    - None: returns a reproducible in-memory manifest.
    """
    groups: dict[str, list[str]] = {}
    parent: dict[str, str] = {}
    row_keys: dict[str, set[str]] = {}

    def find(case_id: str) -> str:
        """Business purpose: Resolve the current component for one candidate case.

        Business rules:
        - Every candidate case is initialized before any grouping key joins it to another case.
        - Root selection remains deterministic under sorted union operations.

        Execution flow:
        1. Follow parent links to the component root.
        2. Compress the traversed path to that root.
        3. Return the root case identifier.

        Failure cases:
        - An uninitialized case identifier raises KeyError and stops split construction.

        Side effects:
        - Updates only the local parent map for path compression.
        """
        root = case_id
        while parent[root] != root:
            root = parent[root]
        while parent[case_id] != case_id:
            next_case_id = parent[case_id]
            parent[case_id] = root
            case_id = next_case_id
        return root

    def union(left: str, right: str) -> None:
        """Business purpose: Join cases that share a counterfactual or legal-source grouping key.

        Business rules:
        - Related cases must remain in the same split group before DEV/HOLDOUT assignment.
        - The lexicographically smaller root wins to make component construction stable.

        Execution flow:
        1. Resolve each case's current root.
        2. Return immediately when both cases already share a root.
        3. Link the greater root identifier to the lesser root identifier.

        Failure cases:
        - Uninitialized case identifiers raise KeyError and stop split construction.

        Side effects:
        - Mutates the local parent map used to build this in-memory split manifest.
        """
        left_root = find(left)
        right_root = find(right)
        if left_root != right_root:
            first, second = sorted((left_root, right_root))
            parent[second] = first

    key_owner: dict[str, str] = {}
    candidate_ids: set[str] = set()
    for record in candidate_records:
        case_id = record["caseId"]
        if case_id in candidate_ids:
            raise ValueError(f"SPLIT_DUPLICATE_CASE:{case_id}")
        candidate_ids.add(case_id)
        parent[case_id] = case_id
        keys = _semantic_grouping_keys(record)
        row_keys[case_id] = keys
        for key in sorted(keys):
            owner = key_owner.setdefault(key, case_id)
            union(case_id, owner)

    cohort_ids: set[str] = set()
    cohort_group_owner: dict[str, str] = {}
    for record in cohort.get("cases", []):
        case_id = record["cohortCaseId"]
        if case_id in cohort_ids or case_id in candidate_ids:
            raise ValueError(f"SPLIT_DUPLICATE_COHORT_CASE:{case_id}")
        cohort_ids.add(case_id)
        parent[case_id] = case_id
        group_id = record.get("splitGroupId")
        if not isinstance(group_id, str) or not group_id:
            raise ValueError(f"SPLIT_COHORT_GROUP_ID_INVALID:{case_id}")
        row_keys[case_id] = {group_id}
        owner = cohort_group_owner.setdefault(group_id, case_id)
        if owner != case_id:
            union(case_id, owner)
        candidate_id = record.get("candidateCaseId")
        if candidate_id is not None:
            if candidate_id not in candidate_ids:
                raise ValueError(f"SPLIT_COHORT_CANDIDATE_UNKNOWN:{case_id}")
            union(case_id, candidate_id)

    component_keys: dict[str, set[str]] = {}
    for case_id, keys in row_keys.items():
        component_keys.setdefault(find(case_id), set()).update(keys)
    for case_id in sorted(candidate_ids | cohort_ids):
        root = find(case_id)
        explicit_groups = [k for k in sorted(component_keys[root]) if k in VIETNAM_EXPLICIT_SPLITS]
        group_id = explicit_groups[0] if explicit_groups else min(component_keys[root])
        groups.setdefault(group_id, []).append(case_id)

    grouped_rows = []
    for group_id, case_ids in sorted(groups.items()):
        is_cohort = all(case_id in cohort_ids for case_id in case_ids)
        root = find(case_ids[0])
        explicit_splits = {
            VIETNAM_EXPLICIT_SPLITS[k]
            for k in component_keys[root]
            if k in VIETNAM_EXPLICIT_SPLITS
        }
        if len(explicit_splits) > 1:
            raise ValueError(f"CONTRADICTORY_SPLIT_GROUPING:{sorted(explicit_splits)}:{case_ids}")
        if group_id in VIETNAM_EXPLICIT_SPLITS:
            split = VIETNAM_EXPLICIT_SPLITS[group_id]
        elif explicit_splits:
            split = next(iter(explicit_splits))
        elif is_cohort:
            split = "DEV"
        else:
            bucket = int(sha256(group_id.encode("utf-8")).hexdigest()[:8], 16) % 5
            split = "HOLDOUT" if bucket == 0 else "DEV"
        grouped_rows.append(
            {"groupId": group_id, "split": split, "caseIds": sorted(case_ids)}
        )
    is_vietnam = any(
        record.get("datasetVersion") == "LCSP-400-VIETNAM-AI-CANDIDATES-V1"
        for record in candidate_records
    )
    body = {
        "splitVersion": VIETNAM_SPLIT_VERSION if is_vietnam else SPLIT_VERSION,
        "splitId": "lcsp400-legal-reasoning-v2-frozen"
        if is_vietnam
        else "lcsp400-legal-reasoning-v1-frozen",
        "assignmentRule": (
            "Explicit semantic groups preserve predeclared DEV/HOLDOUT assignment; otherwise SHA256(groupId)[0:8] mod 5 == 0 => HOLDOUT; mapped P14 execution cases inherit their candidate group"
            if is_vietnam
            else "SHA256(groupId)[0:8] mod 5 == 0 => HOLDOUT; otherwise DEV; shared SCRIPTED engineering cohort => DEV"
        ),
        "candidateDatasetSha256": canonical_digest(candidate_records),
        "sharedCohortSha256": cohort.get("cohortSha256"),
        "candidateCaseCount": len(candidate_ids),
        "sharedCohortCaseCount": len(cohort_ids),
        "groups": grouped_rows,
        "splitCaseCounts": {
            split: sum(
                len(row["caseIds"]) for row in grouped_rows if row["split"] == split
            )
            for split in ("DEV", "HOLDOUT")
        },
        "splitGroupCounts": {
            split: sum(1 for row in grouped_rows if row["split"] == split)
            for split in ("DEV", "HOLDOUT")
        },
    }
    return {**body, "splitDigest": canonical_digest(body)}


def load_split_manifest(path: str | Path) -> dict[str, Any]:
    """Business purpose: Load and integrity-check the exact frozen split passed into a P14 run.

    Business rules:
    - Only the versioned split identity, digest, unique groups, and DEV/HOLDOUT values are accepted.
    - A digest pins assignments but does not establish dataset representativeness.

    Execution flow:
    1. Parse the JSON artifact.
    2. Recompute the digest and validate group membership and counts.
    3. Return the validated manifest for run-manifest binding.

    Failure cases:
    - Missing, stale, duplicate, or invalid split metadata raises ValueError.

    Side effects:
    - Reads the selected local split file.
    """
    manifest = json.loads(Path(path).read_text(encoding="utf-8"))
    if (
        not isinstance(manifest, dict)
        or manifest.get("splitVersion") not in {SPLIT_VERSION, VIETNAM_SPLIT_VERSION}
        or manifest.get("splitDigest")
        != canonical_digest(
            {key: value for key, value in manifest.items() if key != "splitDigest"}
        )
        or not isinstance(manifest.get("groups"), list)
    ):
        raise ValueError("EVALUATION_SPLIT_MANIFEST_INVALID")
    seen: set[str] = set()
    for group in manifest["groups"]:
        if not isinstance(group, dict) or group.get("split") not in {"DEV", "HOLDOUT"}:
            raise ValueError("EVALUATION_SPLIT_GROUP_INVALID")
        ids = group.get("caseIds")
        if not isinstance(ids, list) or not ids or len(ids) != len(set(ids)):
            raise ValueError("EVALUATION_SPLIT_MEMBERSHIP_INVALID")
        if seen.intersection(ids):
            raise ValueError("EVALUATION_SPLIT_DUPLICATE_MEMBER")
        seen.update(ids)
    return manifest


def validate_split_membership(
    manifest: dict[str, Any],
    candidate_records: list[dict[str, Any]],
    cohort: dict[str, Any],
    p14_cases: list[dict[str, Any]],
) -> dict[str, str]:
    """Business purpose: Prove every current candidate, cohort, and executed P14 case retains its frozen group.

    Business rules:
    - Candidate and cohort snapshot digests must match the frozen split inputs.
    - P14 case split strings must agree with cohort assignment, and each run case must be assigned.

    Execution flow:
    1. Check input pins and construct a unique case-to-split inventory.
    2. Require exact candidate/cohort membership and P14 split correspondence.
    3. Return deterministic memberships for artifact reporting.

    Failure cases:
    - Changed inputs, missing memberships, or split drift raise ValueError.

    Side effects:
    - None: validates in-memory evaluation artifacts.
    """
    expected_manifest = build_split_manifest(candidate_records, cohort)
    if manifest.get("splitDigest") != expected_manifest.get("splitDigest"):
        raise ValueError("EVALUATION_SPLIT_ASSIGNMENT_OR_GROUPING_DRIFT")
    if manifest.get("candidateDatasetSha256") != canonical_digest(candidate_records):
        raise ValueError("EVALUATION_SPLIT_CANDIDATE_SNAPSHOT_MISMATCH")
    if manifest.get("sharedCohortSha256") != cohort.get("cohortSha256"):
        raise ValueError("EVALUATION_SPLIT_COHORT_SNAPSHOT_MISMATCH")
    membership = {
        case_id: group["split"]
        for group in manifest["groups"]
        for case_id in group["caseIds"]
    }
    expected_ids = {row["caseId"] for row in candidate_records} | {
        row["cohortCaseId"] for row in cohort.get("cases", [])
    }
    if {key for key in membership if not key.startswith("CASE-")} != expected_ids:
        raise ValueError("EVALUATION_SPLIT_MEMBERSHIP_SNAPSHOT_MISMATCH")
    cohort_by_p14 = {row["p14CaseId"]: row for row in cohort.get("cases", [])}
    for row in p14_cases:
        cohort_row = cohort_by_p14.get(row.get("case_id"))
        if cohort_row is None:
            raise ValueError(f"EVALUATION_SPLIT_P14_CASE_UNMAPPED:{row.get('case_id')}")
        if row.get("split") != cohort_row["split"]:
            raise ValueError(
                f"EVALUATION_SPLIT_P14_SPLIT_MISMATCH:{row.get('case_id')}"
            )
    for row in cohort.get("cases", []):
        candidate_id = row.get("candidateCaseId")
        if candidate_id is not None and membership.get(candidate_id) != membership.get(
            row["cohortCaseId"]
        ):
            raise ValueError(
                f"EVALUATION_SPLIT_CANDIDATE_COHORT_MISMATCH:{candidate_id}"
            )
    return dict(sorted(membership.items()))
