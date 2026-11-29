"""Reuse LCSP-402's frozen Preparation gate; never execute a model or create gold."""

from __future__ import annotations

import argparse
import json
import re
from hashlib import sha256
from pathlib import Path

from evals.legal_reasoning.scorer import score_dataset
from evals.legal_reasoning.validation import PACKAGE_ROOT, load_dataset
from evals.policy_baseline import _load_legal_context
from evals.run_manifest import stable_hash
from rule_set_preparation.reviewed_eval_gate import reviewed_eval_preflight
from tools.legal.sources.scripts.build_reviewed_legal_source import POINT, parse_chunks


_CONG_BAO_PAGE_FOOTER_RE = re.compile(r"^CÔNG BÁO/Số\s+\d+/.*$")


# Deterministic persisted-to-normalized ruleCode map for the 7-record production export.
# Targets 001-003 preserve their exact persisted ruleCode; targets 004-007 document the
# canonical LCSP-400 slug & UUID normalization applied during export normalization.
PRODUCTION_RULE_CODE_NORMALIZATION_MAP: dict[tuple[str, str], str] = {
    (
        "5320857b-3541-46b1-97bf-0070ff9a1b86",
        "39d40cf4-03f6-4455-8ff9-90ff04a2c3b6:check-classification-dossier",
    ): "39d40cf4-03f6-4455-8ff9-90ff04a2c3b6:check-classification-dossier",
    (
        "68603287-a900-4b39-8edc-2163bca48ee9",
        "84539e58-67f5-4278-ae01-bee143ad0cb2:check-dossier-identification",
    ): "84539e58-67f5-4278-ae01-bee143ad0cb2:check-dossier-identification",
    (
        "9912a814-6f07-42f3-8187-59a04c184986",
        "ed497d38-c043-4278-bcbf-dd7797998e0d:check-dossier-risk-management",
    ): "ed497d38-c043-4278-bcbf-dd7797998e0d:check-dossier-risk-management",
    (
        "a1ab1a0a-d2c7-4b9e-85de-fc01c02cee72",
        "18f9ef94-9b88-4e1e-a4b7-dcf392ab8a29:check-ai-transparency-marking",
    ): "8b723a35-bb85-4362-b5d4-49fef5fa6b6f:check-notice-marking-labeling",
    (
        "fbe10d38-783b-4266-9330-0ef574364090",
        "8e4d3a21-9988-4c12-bdf4-f90b21a8ccde:check-usage-instructions-limits",
    ): "babca887-8a91-4b10-a42f-dd29de945ea4:check-usage-information",
    (
        "fb1fcac6-4eb1-4537-b8c0-54ffd879ae05",
        "5170d192-34f1-4f12-a128-ee098198f120:check-machine-readable-metadata-structure",
    ): "b61f8877-5752-4b25-a547-507290564eda:check-mark-in-file-structure",
    (
        "b10fc556-ca81-45c8-8cde-31a86aff5532",
        "a0f2b381-1928-4e12-b210-dd7810aa8123:check-marking-capability-lifecycle",
    ): "ec066633-fa20-4ae8-ac0b-d7f945a4bf33:check-marking-persistence",
}


def _strip_cong_bao_footers(text: str) -> str:
    """Business purpose: Normalize away Công báo running page headers before canonical segmentation.

    Business rules:
    - Running page-number footers inserted across PDF pages are non-normative layout artifacts.
    - Normative legal lines must be preserved verbatim in original document order.

    Execution flow:
    1. Split input text into lines and drop lines matching the Công báo page footer pattern.
    2. Rejoin remaining lines with newline delimiters.

    Failure cases:
    - Non-string inputs are coerced safely to strings; returns empty string when blank.

    Side effects:
    - None: pure in-memory string normalization.
    """
    return "\n".join(
        line
        for line in str(text).splitlines()
        if not _CONG_BAO_PAGE_FOOTER_RE.match(line.strip())
    )


def _extract_canonical_article_segments(
    article_content: str, article_label: str
) -> tuple[dict[str, tuple[str, str]], dict[tuple[str, str], str]]:
    """Business purpose: Resolve an official Vietnamese article into exact canonical Clause and Point spans.

    Business rules:
    - Reuses the repository's deterministic legal source parser (`parse_chunks` and `POINT`).
    - Each Clause supports both canonical representations: lead-in text before its first point and full clause text including descendants.
    - Each Point must match its single exact canonical segment under its parent Clause.

    Execution flow:
    1. Strip non-normative Công báo running page footers and parse canonical chunks.
    2. Extract lead-in vs full whitespace-normalized strings for each Clause.
    3. Extract whitespace-normalized strings for each Point keyed by (clause_label, point_label).

    Failure cases:
    - Unparseable or missing segments omit keys so callers fail closed on lookup.

    Side effects:
    - None: pure in-memory parsing of pinned official legal text.
    """
    cleaned = _strip_cong_bao_footers(article_content)
    chunks = parse_chunks("OFFICIAL", cleaned)
    clause_segments: dict[str, tuple[str, str]] = {}
    point_segments: dict[tuple[str, str], str] = {}
    art_prefix = f"art-{article_label}::cl-"
    for chunk in chunks:
        locator = chunk.get("locator", "")
        if not locator.startswith(art_prefix):
            continue
        remainder = locator[len(art_prefix):]
        if "::pt-" in remainder:
            cl_lbl, pt_lbl = remainder.split("::pt-", 1)
            point_segments[(cl_lbl, pt_lbl.lower())] = " ".join(
                str(chunk.get("content", "")).split()
            )
        else:
            full_text = str(chunk.get("content", ""))
            lead_lines = []
            for raw_line in full_text.splitlines():
                if POINT.match(raw_line.strip()):
                    break
                lead_lines.append(raw_line)
            lead_norm = " ".join("\n".join(lead_lines).split())
            full_norm = " ".join(full_text.split())
            clause_segments[remainder] = (lead_norm, full_norm)
    return clause_segments, point_segments


def _parse_vietnamese_locator_components(
    expected_locator: str, expected_article_label: str
) -> set[tuple[str | None, str | None]] | None:
    """Business purpose: Parse a Vietnamese legal locator into exact allowed (clause, point) pairs.

    Business rules:
    - Every declared Điều number must match the resolved root Article label.
    - Supports both clause-first (Điều A khoản B điểm c, d) and point-first (điểm c khoản B Điều A) compound citations.
    - Article-only citations with no khoản or điểm return None to allow any valid canonical descendant in that Article.

    Execution flow:
    1. Verify all Điều references match expected_article_label.
    2. Scan khoản and điểm tokens in order to build exact (clause, point) tuples.
    3. Return None for article-only locators or non-empty component set otherwise.

    Failure cases:
    - Missing or conflicting Điều numbers, orphaned points without a clause, or unresolvable clause/point grammar raise ValueError.

    Side effects:
    - None: pure deterministic string parsing.
    """
    articles = re.findall(r"Điều\s+(\d+)", expected_locator)
    if not articles or any(art != expected_article_label for art in articles):
        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")

    if not re.search(r"(?:khoản\s+\d+|điểm\s+[a-zđ])", expected_locator):
        return None

    components: set[tuple[str | None, str | None]] = set()
    # Check point-before-clause pattern such as "điểm a, b khoản 2 Điều 12"
    first_clause = re.search(r"khoản\s+(\d+)", expected_locator)
    first_point = re.search(r"điểm\s+([a-zđ])", expected_locator)
    if first_point is not None and (first_clause is None or first_point.start() < first_clause.start()):
        prefix = expected_locator[: first_clause.start()] if first_clause else expected_locator
        suffix = expected_locator[first_clause.start() :] if first_clause else ""
        if first_clause is None:
            raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
        leading_pts = re.findall(r"(?:điểm|[,;]|và)\s*([a-zđ])\b", prefix)
        target_clause = first_clause.group(1)
        for pt in leading_pts:
            components.add((target_clause, pt.lower()))
        scan_text = suffix
    else:
        scan_text = expected_locator

    token_re = re.compile(r"khoản\s+(\d+)|điểm\s+([a-zđ])|([,;]|và)\s*([a-zđ])\b")
    current_clause: str | None = None
    clause_bound_to_point = False
    for match in token_re.finditer(scan_text):
        if match.group(1) is not None:
            if current_clause is not None and not clause_bound_to_point:
                components.add((current_clause, None))
            current_clause = match.group(1)
            clause_bound_to_point = False
        elif match.group(2) is not None:
            if current_clause is None:
                raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
            components.add((current_clause, match.group(2).lower()))
            clause_bound_to_point = True
        elif match.group(4) is not None and clause_bound_to_point and current_clause is not None:
            components.add((current_clause, match.group(4).lower()))

    if current_clause is not None and not clause_bound_to_point:
        components.add((current_clause, None))
    if not components:
        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
    return components


def _classify_and_validate_derived_requirements(
    candidate: dict | None, report: dict
) -> None:
    """Business purpose: Enforce schema safety on derived legalRequirements while explicitly marking them unverified.

    Business rules:
    - Historical production raw exports do not persist standalone legalRequirements rows.
    - Derived requirements must still satisfy structural identity constraints (non-empty unique requirementId, rule UUID prefix, non-empty description/severity, targetObligation match).
    - Even when schema-valid, derived requirement inventory and content must be classified as UNVERIFIED_DERIVED_DATA and excluded from verified persisted evidence or approved gold.

    Execution flow:
    1. Inspect candidate.get("rules") for legalRequirements entries.
    2. Validate requirement ID uniqueness, rule UUID prefix, targetObligation, and non-empty fields.
    3. Record UNVERIFIED_DERIVED_REQUIREMENTS status and non-verified metadata flags on the report.

    Failure cases:
    - Empty requirement lists, duplicate requirement IDs, UUID prefix mismatches, or targetObligation drift append PREPARATION_NORMALIZATION_REQUIREMENT_MISMATCH and raise ValueError.

    Side effects:
    - Mutates derived requirement provenance fields and warnings on the supplied report dictionary.
    """
    if not isinstance(candidate, dict) or not isinstance(candidate.get("rules"), list) or not candidate["rules"]:
        return
    total_reqs = 0
    seen_req_ids: set[str] = set()
    for rule in candidate["rules"]:
        if not isinstance(rule, dict):
            continue
        reqs = rule.get("legalRequirements")
        if reqs is None:
            continue
        if not isinstance(reqs, list) or not reqs:
            report["artifactBlockingReasons"].append("PREPARATION_NORMALIZATION_REQUIREMENT_MISMATCH")
            raise ValueError("PREPARATION_NORMALIZATION_REQUIREMENT_MISMATCH")
        rule_uuid = str(rule.get("ruleCode", "")).split(":", 1)[0]
        for req in reqs:
            req_id = req.get("requirementId") if isinstance(req, dict) else None
            if (
                not isinstance(req_id, str)
                or not req_id.strip()
                or req_id in seen_req_ids
                or not str(req.get("description", "")).strip()
                or not str(req.get("severity", "")).strip()
                or req.get("targetObligation") != rule.get("ruleName")
                or req_id.split(":", 1)[0] != rule_uuid
            ):
                report["artifactBlockingReasons"].append("PREPARATION_NORMALIZATION_REQUIREMENT_MISMATCH")
                raise ValueError("PREPARATION_NORMALIZATION_REQUIREMENT_MISMATCH")
            seen_req_ids.add(req_id)
            total_reqs += 1
    if total_reqs > 0:
        report["derivedRequirementProvenanceStatus"] = "UNVERIFIED_DERIVED_REQUIREMENTS"
        report["derivedRequirementClassification"] = {
            "status": "UNVERIFIED_DERIVED_DATA",
            "persistedHistoricalRequirementsPresent": False,
            "inventoryVerified": False,
            "contentVerified": False,
            "schemaSafetyChecked": True,
            "usableAsVerifiedLegalEvidence": False,
            "usableAsReviewedGold": False,
            "derivedRequirementCount": total_reqs,
            "reason": "HISTORICAL_RAW_EXPORT_LACKS_STANDALONE_REQUIREMENTS",
        }
        report.setdefault("artifactWarnings", [])
        if "DERIVED_REQUIREMENTS_UNVERIFIED_NOT_PERSISTED_IN_RAW_EXPORT" not in report["artifactWarnings"]:
            report["artifactWarnings"].append("DERIVED_REQUIREMENTS_UNVERIFIED_NOT_PERSISTED_IN_RAW_EXPORT")


def _resolve_and_verify_source_node_lineage(
    node_id: str,
    nodes: dict[str, dict],
    source: dict,
    original_context: dict,
    *,
    expected_provision_refs: list[str] | None = None,
    expected_locator: str | None = None,
    expected_clause_label: str | None = None,
    expected_point_label: str | None = None,
) -> tuple[str, list[dict]]:
    """Business purpose: Verify a source-graph node's full Article/Clause/Point lineage against official Công báo law.

    Business rules:
    - Every node must belong to the pinned official document and form an acyclic parent-child DAG.
    - Root node must be ARTICLE (parentNodeId is None); POINT must descend from CLAUSE -> ARTICLE, and CLAUSE from ARTICLE.
    - Child content must be non-empty and contained in its parent's content, and the root article must match official Công báo bytes.
    - Expected article, clause, point, and provision references must correspond exactly to the resolved lineage.

    Execution flow:
    1. Walk parentNodeId pointers from leaf node to root while detecting cycles and document mismatches.
    2. Enforce strict ARTICLE <- CLAUSE <- POINT parent hierarchy and content containment.
    3. Verify article provision existence and exact content SHA-256 against official context.
    4. Validate expected provisionRefs, Vietnamese locator (Điều/khoản/điểm), and explicit clause/point labels.

    Failure cases:
    - Cycles raise ValueError("PREPARATION_P15_SOURCE_GRAPH_CYCLE").
    - Any missing node, invalid hierarchy, content mismatch, or locator/clause/point mismatch raises ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH").

    Side effects:
    - None: pure in-memory DAG and content verification.
    """
    node = nodes.get(node_id)
    if node is None or node.get("documentId") != source["documentNumber"]:
        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")

    lineage: list[dict] = []
    seen: set[str] = set()
    cursor: dict | None = node
    while cursor is not None:
        cid = cursor.get("nodeId")
        if cid in seen or cursor.get("documentId") != source["documentNumber"]:
            raise ValueError("PREPARATION_P15_SOURCE_GRAPH_CYCLE" if cid in seen else "PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
        seen.add(cid)
        lineage.append(cursor)
        parent_id = cursor.get("parentNodeId")
        if parent_id is not None and parent_id not in nodes:
            raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
        cursor = nodes.get(parent_id) if parent_id is not None else None

    leaf_type = lineage[0].get("nodeType")
    if leaf_type == "POINT":
        if len(lineage) != 3 or lineage[1].get("nodeType") != "CLAUSE" or lineage[2].get("nodeType") != "ARTICLE":
            raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
    elif leaf_type == "CLAUSE":
        if len(lineage) != 2 or lineage[1].get("nodeType") != "ARTICLE":
            raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
    elif leaf_type == "ARTICLE":
        if len(lineage) != 1:
            raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
    else:
        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")

    article = lineage[-1]
    clause_node = next((item for item in lineage if item.get("nodeType") == "CLAUSE"), None)
    point_node = next((item for item in lineage if item.get("nodeType") == "POINT"), None)

    ref = f"article-{article['label']}"
    if ref not in source["provisions"]:
        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
    if expected_provision_refs is not None and ref not in expected_provision_refs:
        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")

    original = original_context.get(
        ("law-" if source["documentNumber"] == "134-2025-QH15" else "decree-")
        + str(article["label"])
    )
    leaf_content = " ".join(str(lineage[0].get("content", "")).split())
    if (
        original is None
        or not leaf_content
        or article.get("content") != original.content
        or original.content_sha256 != source["provisions"][ref]["contentSha256"]
    ):
        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")

    clause_segments, point_segments = _extract_canonical_article_segments(
        original.content, str(article["label"])
    )
    if clause_node is not None:
        c_lbl = str(clause_node.get("label", ""))
        allowed_clauses = clause_segments.get(c_lbl)
        if not allowed_clauses:
            raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
        supplied_clause = " ".join(
            _strip_cong_bao_footers(clause_node.get("content", "")).split()
        )
        if not supplied_clause or supplied_clause not in allowed_clauses:
            raise ValueError(
                "PREPARATION_P15_CLAIM_PROVISION_MISMATCH:CANONICAL_SEGMENT_MISMATCH"
            )
    if point_node is not None:
        c_lbl = str(clause_node.get("label", "")) if clause_node is not None else ""
        p_lbl = str(point_node.get("label", ""))
        expected_point = point_segments.get((c_lbl, p_lbl.lower()))
        if not expected_point or p_lbl != p_lbl.lower():
            raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
        supplied_point = " ".join(
            _strip_cong_bao_footers(point_node.get("content", "")).split()
        )
        if not supplied_point or supplied_point != expected_point:
            raise ValueError(
                "PREPARATION_P15_CLAIM_PROVISION_MISMATCH:CANONICAL_SEGMENT_MISMATCH"
            )

    if expected_locator:
        components = _parse_vietnamese_locator_components(
            expected_locator, str(article.get("label"))
        )
        if components is not None:
            actual_pair = (
                str(clause_node.get("label")) if clause_node is not None else None,
                str(point_node.get("label")) if point_node is not None else None,
            )
            if actual_pair not in components:
                raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")

    if expected_clause_label is not None and (
        clause_node is None or str(clause_node.get("label")) != str(expected_clause_label)
    ):
        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
    if expected_point_label is not None and (
        point_node is None or str(point_node.get("label")) != str(expected_point_label)
    ):
        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")

    return ref, lineage


def integrate_preparation_artifacts(
    *,
    output_path: Path | None,
    manifest_path: Path | None,
    gold_path: Path | None,
    approved_gold_sha256: str | None,
    expected_output_sha256: str | None,
    expected_manifest_sha256: str | None = None,
    expected_source_graph_sha256: str | None = None,
    annotations_path: Path | None = None,
    judgments_path: Path | None = None,
    rubric_path: Path | None = None,
    source_graph_path: Path | None = None,
    normalization_receipt_path: Path | None = None,
) -> dict:
    """Business purpose: Import frozen source-pinned Preparation evidence through LCSP-402's own gate.

    Business rules:
    - Preparation output and independently approved gold are distinct input files.
    - Actual output bytes must match an externally supplied frozen output digest and its signed manifest.
    - Artifact validation (Gate A) and reviewed-gold scoring eligibility (Gate B) are strictly separate.
    - Scoring is authorized only when both Gate A and Gate B positively succeed; fail closed otherwise.
    - An actual unreviewed artifact can reach artifact validation without approved gold, but cannot score.
    - Semantic scoring requires independently approved human gold; unapproved gold yields NOT_SCORED.
    - The shared P15 scorer consumes independent annotations and output-bound human judgments.
    - Corpus/document hashes must match the official Vietnamese package; stage is always Preparation.
    - Non-empty unique claim IDs, unique graph node IDs, unique target bindings, and exact inventories are enforced.
    - Production normalization receipts are verified against declared records, run IDs, and digests.
    - A normalized historical production export is never promoted into original frozen model execution evidence.

    Execution flow:
    1. Report absent required artifacts and verify mandatory independent digests and pins.
    2. Check Gate B: gold approval status and reviewed_eval_preflight requirements.
    3. Check Gate A: validate manifest, source pins, source graph nodes, claims, and claim-to-provision DAG resolution.
    4. Enforce exact inventory correspondence across candidate claims, annotations, and judgments.
    5. Evaluate Gate A and Gate B independently; invoke shared P15 scorer only when both succeed.

    Failure cases:
    - Missing pins, duplicate identities, empty source bindings, changed bytes, or unapproved gold yield NOT_SCORED with blockers.
    - If Gate A fails, the scorer is never invoked regardless of gold eligibility.

    Side effects:
    - Reads explicit local artifacts only; no network, model execution or production writes.
    """
    report = {
        "integrationVersion": "LCSP-400-PREPARATION-ARTIFACT-V3",
        "evaluationTarget": "RULE_SET_PREPARATION_OUTPUT",
        "stage": "RULE_SET_PREPARATION",
        "artifactValidationStatus": "UNVALIDATED",
        "scoringStatus": "NOT_SCORED",
        "scoringReason": "NO_APPROVED_INDEPENDENT_LEGAL_GOLD",
        "reviewAuthenticityStatus": "NOT_AUTHENTICATED_BY_TOOL",
        "verifiedSemanticMetrics": False,
        "artifactBlockingReasons": [],
        "goldBlockingReasons": [],
        "blockingReasons": [],
        "inputProvenance": {},
        "targetCaseCount": 0,
        "goldApprovalStatus": "UNREVIEWED_CANDIDATE",
        "persistedLineageVerificationStatus": "NOT_VERIFIED",
        "derivedRequirementProvenanceStatus": "NOT_PRESENT",
        "derivedRequirementClassification": {
            "status": "NOT_PRESENT",
            "persistedHistoricalRequirementsPresent": False,
            "inventoryVerified": False,
            "contentVerified": False,
            "schemaSafetyChecked": False,
            "usableAsVerifiedLegalEvidence": False,
            "usableAsReviewedGold": False,
            "derivedRequirementCount": 0,
            "reason": "NO_DERIVED_REQUIREMENTS_IN_ARTIFACT",
        },
        "artifactWarnings": [],
    }

    # 1. Gate A preflight: Check required artifact files and mandatory output digest pin
    if output_path is None or not output_path.is_file():
        report["artifactBlockingReasons"].append("FROZEN_PREPARATION_OUTPUT_REQUIRED")
        candidate = None
    else:
        raw_output = output_path.read_bytes()
        report["inputProvenance"]["outputSha256"] = sha256(raw_output).hexdigest()
        candidate = json.loads(raw_output)

    if manifest_path is None or not manifest_path.is_file():
        report["artifactBlockingReasons"].append("FROZEN_PREPARATION_MANIFEST_REQUIRED")
        manifest = None
    else:
        raw_manifest = manifest_path.read_bytes()
        report["inputProvenance"]["manifestSha256"] = sha256(raw_manifest).hexdigest()
        manifest = json.loads(raw_manifest)

    source_graph = None
    if source_graph_path is None or not source_graph_path.is_file():
        report["artifactBlockingReasons"].append("PREPARATION_PINNED_SOURCE_GRAPH_REQUIRED")
    else:
        raw_source_graph = source_graph_path.read_bytes()
        report["inputProvenance"]["sourceGraphSha256"] = sha256(raw_source_graph).hexdigest()
        source_graph = json.loads(raw_source_graph)

    # Mandatory expected output digest check when output file is present
    if output_path is not None and output_path.is_file():
        if not expected_output_sha256 or not isinstance(expected_output_sha256, str) or not expected_output_sha256.strip():
            report["artifactBlockingReasons"].append("FROZEN_PREPARATION_OUTPUT_DIGEST_REQUIRED")
        elif report["inputProvenance"].get("outputSha256") != expected_output_sha256:
            report["artifactBlockingReasons"].append("FROZEN_PREPARATION_OUTPUT_DIGEST_MISMATCH")

    # Mandatory expected manifest digest check when manifest file is present
    if manifest_path is not None and manifest_path.is_file():
        if (
            not expected_manifest_sha256
            or not isinstance(expected_manifest_sha256, str)
            or not expected_manifest_sha256.strip()
        ):
            report["artifactBlockingReasons"].append("FROZEN_PREPARATION_MANIFEST_DIGEST_REQUIRED")
        elif report["inputProvenance"].get("manifestSha256") != expected_manifest_sha256:
            report["artifactBlockingReasons"].append("FROZEN_PREPARATION_MANIFEST_DIGEST_MISMATCH")

    # 2. Gate B: Check independently approved gold eligibility
    if gold_path is None or not gold_path.is_file():
        report["goldBlockingReasons"].append("FROZEN_PREPARATION_GOLD_REQUIRED")
        gold = None
    else:
        raw_gold = gold_path.read_bytes()
        report["inputProvenance"]["goldSha256"] = sha256(raw_gold).hexdigest()
        gold = json.loads(raw_gold)
        report["goldApprovalStatus"] = gold.get("goldApprovalStatus", "UNREVIEWED_CANDIDATE")
        if candidate and manifest:
            gold_failures = reviewed_eval_preflight(
                gold,
                raw_gold,
                candidate,
                manifest,
                approved_gold_sha256 or "",
            )
            report["goldBlockingReasons"].extend(gold_failures)
        else:
            report["goldBlockingReasons"].append("PREPARATION_ARTIFACT_REQUIRED_FOR_GOLD_PREFLIGHT")
            if gold.get("goldApprovalStatus") != "HUMAN_APPROVED":
                report["goldBlockingReasons"].append("REVIEWED_EVAL_GOLD_NOT_APPROVED")

    # 3. Gate A: Validate source graph, pins, claims, and claim-to-provision DAG resolution
    validated_target_count = 0
    if candidate and manifest and source_graph:
        is_norm_export = (
            manifest.get("provenanceClassification")
            == "PRODUCTION_DERIVED_NORMALIZED_EXPORT"
        )
        manifest_identity_valid = (
            isinstance(manifest.get("runId"), str)
            and bool(manifest.get("runId", "").strip())
            and isinstance(manifest.get("manifestSha256"), str)
            and bool(manifest.get("manifestSha256", "").strip())
            and manifest.get("evaluationTarget") == "RULE_SET_PREPARATION_OUTPUT"
            and isinstance(manifest.get("targetCaseCount"), int)
            and manifest.get("targetCaseCount", 0) > 0
        )
        if manifest_identity_valid:
            if is_norm_export:
                manifest_identity_valid = (
                    isinstance(manifest.get("historicalDeploymentCommit"), str)
                    and len(manifest.get("historicalDeploymentCommit", "")) == 40
                    and isinstance(manifest.get("normalizationCommit"), str)
                    and len(manifest.get("normalizationCommit", "")) == 40
                    and manifest.get("goldApprovalStatus") == "UNREVIEWED_CANDIDATE"
                )
            else:
                expected_canonical_sha = stable_hash(
                    {k: v for k, v in manifest.items() if k != "manifestSha256"}
                )
                manifest_identity_valid = (
                    manifest.get("manifestSha256") == expected_canonical_sha
                )
        if not manifest_identity_valid:
            report["artifactBlockingReasons"].append("PREPARATION_MANIFEST_IDENTITY_INVALID")

        pins = manifest.get("sourcePins", {})
        if (
            candidate.get("evaluationTarget") != "RULE_SET_PREPARATION_OUTPUT"
            or candidate.get("promptManifestSha256") != manifest.get("manifestSha256")
            or candidate.get("semanticGraph", {}).get("legalSourceVersionId")
            != pins.get("legalSourceVersionId")
        ):
            report["artifactBlockingReasons"].append("PREPARATION_OUTPUT_MANIFEST_BINDING_MISMATCH")

        official = json.loads(
            (PACKAGE_ROOT / "source-pins.vn-ai.v1.json").read_text(encoding="utf-8")
        )
        pinned_official_source = next(
            (
                row
                for row in official["sources"]
                if row["pdfSha256"] == pins.get("legalSourceDocumentSha256")
                and row["documentNumber"] in str(pins.get("legalSourceVersionId", ""))
            ),
            None,
        )
        if (
            pins.get("legalCorpusDigestSha256")
            != official["officialCorpus"]["corpusDigestSha256"]
            or pinned_official_source is None
        ):
            report["artifactBlockingReasons"].append(
                "FROZEN_PREPARATION_OFFICIAL_VN_SOURCE_BINDING_REQUIRED"
            )

        # Source graph pin validation
        pinned_source_graph_sha = pins.get("sourceGraphSha256")
        if not pinned_source_graph_sha:
            report["artifactBlockingReasons"].append("PREPARATION_PINNED_SOURCE_GRAPH_PIN_MISSING")
            raise ValueError("PREPARATION_PINNED_SOURCE_GRAPH_PIN_MISSING")
        if pinned_source_graph_sha != report["inputProvenance"]["sourceGraphSha256"]:
            report["artifactBlockingReasons"].append("PREPARATION_PINNED_SOURCE_GRAPH_DIGEST_MISMATCH")
            raise ValueError("PREPARATION_PINNED_SOURCE_GRAPH_DIGEST_MISMATCH")

        if (
            not expected_source_graph_sha256
            or not isinstance(expected_source_graph_sha256, str)
            or not expected_source_graph_sha256.strip()
        ):
            report["artifactBlockingReasons"].append("PREPARATION_SOURCE_GRAPH_DIGEST_REQUIRED")
            raise ValueError("PREPARATION_SOURCE_GRAPH_DIGEST_REQUIRED")
        if report["inputProvenance"]["sourceGraphSha256"] != expected_source_graph_sha256:
            report["artifactBlockingReasons"].append("PREPARATION_SOURCE_GRAPH_DIGEST_MISMATCH")
            raise ValueError("PREPARATION_SOURCE_GRAPH_DIGEST_MISMATCH")

        if source_graph.get("legalSourceVersionId") != pins.get("legalSourceVersionId"):
            report["artifactBlockingReasons"].append("PREPARATION_PINNED_SOURCE_GRAPH_VERSION_MISMATCH")
            raise ValueError("PREPARATION_PINNED_SOURCE_GRAPH_VERSION_MISMATCH")

        # Check unique node identities in source graph
        raw_nodes = source_graph.get("nodes", [])
        node_ids = [n["nodeId"] for n in raw_nodes if isinstance(n, dict) and "nodeId" in n]
        if len(node_ids) != len(set(node_ids)):
            report["artifactBlockingReasons"].append("PREPARATION_SOURCE_GRAPH_DUPLICATE_NODE_IDS")
            raise ValueError("PREPARATION_SOURCE_GRAPH_DUPLICATE_NODE_IDS")
        nodes = {node["nodeId"]: node for node in raw_nodes}

        # Check unique claim identities in candidate
        raw_claims = candidate.get("semanticGraph", {}).get("claims", [])
        claim_ids = [c["claimId"] for c in raw_claims if isinstance(c, dict) and "claimId" in c]
        if len(claim_ids) != len(set(claim_ids)):
            report["artifactBlockingReasons"].append("PREPARATION_CLAIMS_DUPLICATE_CLAIM_IDS")
            raise ValueError("PREPARATION_CLAIMS_DUPLICATE_CLAIM_IDS")
        if not raw_claims:
            report["artifactBlockingReasons"].append("PREPARATION_CLAIMS_EMPTY")

        claims = {row["claimId"]: row for row in raw_claims}
        original_context, _ = _load_legal_context()

        # Check production normalization receipt if applicable
        receipt_file = normalization_receipt_path or (
            manifest_path.parent / "actual_preparation_normalization_receipt.json"
            if manifest_path
            else None
        )
        if manifest.get("provenanceClassification") == "PRODUCTION_DERIVED_NORMALIZED_EXPORT":
            if not receipt_file or not receipt_file.is_file():
                report["artifactBlockingReasons"].append("PREPARATION_NORMALIZATION_RECEIPT_REQUIRED")
                raise ValueError("PREPARATION_NORMALIZATION_RECEIPT_REQUIRED")
            receipt = json.loads(receipt_file.read_text(encoding="utf-8"))
            receipt_integrity = receipt.get("integrity", {})
            if (
                receipt.get("retrievedRecordsCount") != manifest.get("targetCaseCount")
                or len(receipt.get("productionRecordIds", [])) != receipt.get("retrievedRecordsCount")
                or len(receipt.get("preparationRunIds", [])) != receipt.get("retrievedRecordsCount")
                or receipt_integrity.get("manifestSha256") != manifest.get("manifestSha256")
                or receipt_integrity.get("outputSha256") != report["inputProvenance"].get("outputSha256")
                or receipt_integrity.get("sourceGraphSha256") != report["inputProvenance"].get("sourceGraphSha256")
            ):
                report["artifactBlockingReasons"].append("PREPARATION_NORMALIZATION_RECEIPT_INVALID")
                raise ValueError("PREPARATION_NORMALIZATION_RECEIPT_INVALID")

            raw_export_file = (
                manifest_path.parent / "actual_preparation_raw_sanitized_export.json"
                if manifest_path
                else None
            )
            if not raw_export_file or not raw_export_file.is_file():
                report["artifactBlockingReasons"].append("PREPARATION_RAW_EXPORT_REQUIRED")
                raise ValueError("PREPARATION_RAW_EXPORT_REQUIRED")
            raw_export_bytes = raw_export_file.read_bytes()
            report["inputProvenance"]["rawExportSha256"] = sha256(raw_export_bytes).hexdigest()
            expected_raw_sha = receipt_integrity.get("rawExportSha256")
            if not expected_raw_sha or not isinstance(expected_raw_sha, str) or not expected_raw_sha.strip():
                report["artifactBlockingReasons"].append("PREPARATION_RAW_EXPORT_DIGEST_REQUIRED")
                raise ValueError("PREPARATION_RAW_EXPORT_DIGEST_REQUIRED")
            if report["inputProvenance"]["rawExportSha256"] != expected_raw_sha:
                report["artifactBlockingReasons"].append("PREPARATION_RAW_EXPORT_DIGEST_MISMATCH")
                raise ValueError("PREPARATION_RAW_EXPORT_DIGEST_MISMATCH")

            raw_export = json.loads(raw_export_bytes.decode("utf-8"))
            raw_records = raw_export.get("records", [])
            if (
                not isinstance(raw_records, list)
                or len(raw_records) != receipt.get("retrievedRecordsCount")
                or len(raw_records) != manifest.get("targetCaseCount")
            ):
                report["artifactBlockingReasons"].append("PREPARATION_RAW_EXPORT_INVENTORY_MISMATCH")
                raise ValueError("PREPARATION_RAW_EXPORT_INVENTORY_MISMATCH")

            mappings = receipt.get("recordToClaimMappings")
            if not isinstance(mappings, list) or not mappings:
                report["artifactBlockingReasons"].append("PREPARATION_NORMALIZATION_MAPPINGS_EMPTY")
                raise ValueError("PREPARATION_NORMALIZATION_MAPPINGS_EMPTY")

            mapping_rec_ids = [m.get("productionRecordId") for m in mappings]
            mapping_run_ids = [m.get("preparationRunId") for m in mappings]
            mapping_claim_ids = [m.get("normalizedClaimId") for m in mappings]
            mapping_rule_ids = [m.get("normalizedRuleId") for m in mappings]
            raw_by_id = {r.get("recordId"): r for r in raw_records if isinstance(r, dict)}
            if (
                len(mappings) != len(raw_records)
                or len(mappings) != len(claim_ids)
                or len(set(mapping_rec_ids)) != len(mappings)
                or len(set(mapping_run_ids)) != len(mappings)
                or len(set(mapping_claim_ids)) != len(mappings)
                or len(set(mapping_rule_ids)) != len(mappings)
                or set(mapping_rec_ids) != set(receipt.get("productionRecordIds", []))
                or set(mapping_rec_ids) != set(raw_by_id)
                or set(mapping_run_ids) != set(receipt.get("preparationRunIds", []))
                or set(mapping_claim_ids) != set(claim_ids)
            ):
                report["artifactBlockingReasons"].append("PREPARATION_NORMALIZATION_MAPPING_MISMATCH")
                raise ValueError("PREPARATION_NORMALIZATION_MAPPING_MISMATCH")

            raw_rules = candidate.get("rules", [])
            rule_ids = [r.get("ruleId") for r in raw_rules if isinstance(r, dict) and r.get("ruleId")]
            if (
                not isinstance(raw_rules, list)
                or len(raw_rules) != len(mappings)
                or len(rule_ids) != len(raw_rules)
                or len(set(rule_ids)) != len(raw_rules)
            ):
                report["artifactBlockingReasons"].append("PREPARATION_NORMALIZATION_RULE_INVENTORY_MISMATCH")
                raise ValueError("PREPARATION_NORMALIZATION_RULE_INVENTORY_MISMATCH")
            rules_by_id = {r["ruleId"]: r for r in raw_rules}
            if set(mapping_rule_ids) != set(rules_by_id):
                report["artifactBlockingReasons"].append("PREPARATION_NORMALIZATION_MAPPING_MISMATCH")
                raise ValueError("PREPARATION_NORMALIZATION_MAPPING_MISMATCH")

            for m in mappings:
                rec_id = m.get("productionRecordId")
                raw_rec = raw_by_id.get(rec_id)
                claim = claims.get(m.get("normalizedClaimId"))
                rule = rules_by_id.get(m.get("normalizedRuleId"))
                node_id = m.get("sourceNodeId")
                node = nodes.get(node_id)
                if (
                    raw_rec is None
                    or claim is None
                    or rule is None
                    or node is None
                    or raw_rec.get("ruleSetPreparationRunId") != m.get("preparationRunId")
                    or raw_rec.get("legalSourceVersionId") != pins.get("legalSourceVersionId")
                    or raw_rec.get("sourceNodeId") != node_id
                    or raw_rec.get("locator") != m.get("locator")
                    or node_id not in claim.get("sourceNodeIds", [])
                    or rule.get("claimId") != m.get("normalizedClaimId")
                ):
                    report["artifactBlockingReasons"].append("PREPARATION_NORMALIZATION_LINEAGE_MISMATCH")
                    raise ValueError("PREPARATION_NORMALIZATION_LINEAGE_MISMATCH")

                persisted_claim = raw_rec.get("persistedClaim", {})
                persisted_rule = raw_rec.get("persistedRule", {})
                persisted_rule_code = str(persisted_rule.get("ruleCode", ""))
                expected_rule_code = PRODUCTION_RULE_CODE_NORMALIZATION_MAP.get(
                    (str(rec_id), persisted_rule_code),
                    persisted_rule_code,
                )
                if (
                    claim.get("targetObligation") != m.get("targetObligation")
                    or claim.get("targetObligation") != persisted_claim.get("targetObligation")
                    or claim.get("targetObligation") != persisted_rule.get("ruleName")
                    or rule.get("ruleName") != m.get("targetObligation")
                    or rule.get("ruleCode") != expected_rule_code
                    or claim.get("subject") != persisted_claim.get("subject")
                    or claim.get("predicate") != persisted_claim.get("predicate")
                    or claim.get("sourceNodeIds") != persisted_claim.get("sourceNodeIds")
                ):
                    report["artifactBlockingReasons"].append("PREPARATION_NORMALIZED_CONTENT_MISMATCH")
                    raise ValueError("PREPARATION_NORMALIZED_CONTENT_MISMATCH")

            _classify_and_validate_derived_requirements(candidate, report)

            if pinned_official_source is None:
                raise ValueError("FROZEN_PREPARATION_OFFICIAL_VN_SOURCE_BINDING_REQUIRED")
            for m in mappings:
                try:
                    _resolve_and_verify_source_node_lineage(
                        m.get("sourceNodeId"),
                        nodes,
                        pinned_official_source,
                        original_context,
                        expected_locator=m.get("locator"),
                    )
                except ValueError as exc:
                    report["artifactBlockingReasons"].append("PREPARATION_NORMALIZATION_LOCATOR_MISMATCH")
                    if "CANONICAL_SEGMENT_MISMATCH" in str(exc):
                        report["artifactBlockingReasons"].append("PREPARATION_CANONICAL_SEGMENT_MISMATCH")
                        raise ValueError("PREPARATION_NORMALIZATION_LOCATOR_MISMATCH:CANONICAL_SEGMENT_MISMATCH") from exc
                    raise ValueError("PREPARATION_NORMALIZATION_LOCATOR_MISMATCH") from exc

        # Enforce non-empty unique sourceNodeIds on every claim
        for claim in raw_claims:
            claim_nodes = claim.get("sourceNodeIds")
            if (
                not isinstance(claim_nodes, list)
                or not claim_nodes
                or len(claim_nodes) != len(set(claim_nodes))
            ):
                report["artifactBlockingReasons"].append("PREPARATION_CLAIM_EMPTY_OR_DUPLICATE_SOURCE_NODES")
                raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")

        if judgments_path and judgments_path.is_file() and annotations_path and annotations_path.is_file():
            annotations = load_dataset(annotations_path)
            if any(
                row.get("stage") != "RULE_SET_PREPARATION"
                or row.get("evaluationTarget") != "RULE_SET_PREPARATION_OUTPUT"
                for row in annotations
            ):
                raise ValueError("PREPARATION_P15_TARGET_MISMATCH")
            predictions = json.loads(judgments_path.read_text(encoding="utf-8"))

            # Enforce unique case IDs in predictions and annotations
            pred_cases = [r["caseId"] for r in predictions.get("casePredictions", []) if isinstance(r, dict) and "caseId" in r]
            if len(pred_cases) != len(set(pred_cases)):
                report["artifactBlockingReasons"].append("PREPARATION_PREDICTIONS_DUPLICATE_CASE_IDS")
                raise ValueError("PREPARATION_PREDICTIONS_DUPLICATE_CASE_IDS")
            anno_cases = [r["caseId"] for r in annotations if isinstance(r, dict) and "caseId" in r]
            if len(anno_cases) != len(set(anno_cases)):
                report["artifactBlockingReasons"].append("PREPARATION_ANNOTATIONS_DUPLICATE_CASE_IDS")
                raise ValueError("PREPARATION_ANNOTATIONS_DUPLICATE_CASE_IDS")

            # Enforce exact target inventory coverage
            pred_claims = {r.get("targetBinding", {}).get("claimId") for r in predictions.get("casePredictions", [])}
            declared_target_count = manifest.get("targetCaseCount")
            if declared_target_count is not None and len(pred_claims) != declared_target_count:
                report["artifactBlockingReasons"].append("PREPARATION_TARGET_INVENTORY_MISMATCH")
                raise ValueError("PREPARATION_TARGET_INVENTORY_MISMATCH")
            if not pred_claims.issubset(set(claim_ids)):
                report["artifactBlockingReasons"].append("PREPARATION_TARGET_INVENTORY_MISMATCH")
                raise ValueError("PREPARATION_TARGET_INVENTORY_MISMATCH")
            if declared_target_count is not None and set(claim_ids) != pred_claims:
                report["artifactBlockingReasons"].append("PREPARATION_TARGET_INVENTORY_MISMATCH")
                raise ValueError("PREPARATION_TARGET_INVENTORY_MISMATCH")

            for row in predictions.get("casePredictions", []):
                binding = row.get("targetBinding", {})
                claim = claims.get(binding.get("claimId"))
                manifest_bundle = manifest.get("instructionBundle")
                expected_bundle_digest = (
                    manifest_bundle.get("enRuntimeBundleDigest")
                    if isinstance(manifest_bundle, dict)
                    else None
                )
                expected_skill_digest = (
                    stable_hash(
                        {
                            "available": manifest.get("availableSkillsSha256", {}),
                            "selected": manifest.get("selectedSkillsSha256", {}),
                        }
                    )
                    if manifest.get("availableSkillsSha256") is not None
                    else None
                )
                if (
                    claim is None
                    or binding.get("bindingKind") != "RULE_SET_PREPARATION_OUTPUT"
                    or binding.get("manifestSha256") != manifest.get("manifestSha256")
                    or binding.get("outputSha256") != report["inputProvenance"].get("outputSha256")
                    or binding.get("claimSha256") != stable_hash(claim)
                    or binding.get("runId") != manifest.get("runId")
                    or binding.get("sourceVersion") != pins.get("legalSourceVersionId")
                    or binding.get("instructionBundleDigest") != expected_bundle_digest
                    or binding.get("skillVersionDigest") != expected_skill_digest
                ):
                    raise ValueError("PREPARATION_P15_OUTPUT_CLAIM_BINDING_MISMATCH")
                annotation = next(
                    (r for r in annotations if r["caseId"] == row["caseId"]), None
                )
                if (
                    annotation is None
                    or binding.get("sourceId") != annotation["legalSource"]["sourceId"]
                    or binding.get("sourceVersion")
                    != annotation["legalSource"]["sourceVersion"]
                    or binding.get("provisionRefs")
                    != annotation["legalSource"]["provisionRefs"]
                ):
                    raise ValueError("PREPARATION_P15_ANNOTATION_SOURCE_MISMATCH")
                source = next(
                    (
                        item
                        for item in official["sources"]
                        if item["sourceId"] == binding["sourceId"]
                    ),
                    None,
                )
                if source is None or source["documentNumber"] not in binding["sourceVersion"]:
                    raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
                claim_nodes = claim.get("sourceNodeIds")
                if (
                    not isinstance(claim_nodes, list)
                    or not claim_nodes
                    or len(claim_nodes) != len(set(claim_nodes))
                ):
                    raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
                for node_id in claim_nodes:
                    _resolve_and_verify_source_node_lineage(
                        node_id,
                        nodes,
                        source,
                        original_context,
                        expected_provision_refs=binding["provisionRefs"],
                        expected_locator=claim.get("locator") or binding.get("locator"),
                        expected_clause_label=claim.get("clauseLabel"),
                        expected_point_label=claim.get("pointLabel"),
                    )
                validated_target_count += 1
                for key, value in binding.items():
                    if key not in {"bindingKind", "candidateCaseId"}:
                        row[key] = value
        else:
            # Validate claims directly against source graph and pinned official source
            if pinned_official_source is None:
                raise ValueError("FROZEN_PREPARATION_OFFICIAL_VN_SOURCE_BINDING_REQUIRED")
            source = pinned_official_source
            for claim in claims.values():
                claim_nodes = claim.get("sourceNodeIds")
                if (
                    not isinstance(claim_nodes, list)
                    or not claim_nodes
                    or len(claim_nodes) != len(set(claim_nodes))
                ):
                    report["artifactBlockingReasons"].append("PREPARATION_CLAIM_EMPTY_OR_DUPLICATE_SOURCE_NODES")
                    raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
                for node_id in claim_nodes:
                    _resolve_and_verify_source_node_lineage(
                        node_id,
                        nodes,
                        source,
                        original_context,
                        expected_provision_refs=claim.get("provisionRefs"),
                        expected_locator=claim.get("locator"),
                        expected_clause_label=claim.get("clauseLabel"),
                        expected_point_label=claim.get("pointLabel"),
                    )
                validated_target_count += 1
            declared_target_count = manifest.get("targetCaseCount")
            if declared_target_count is None or validated_target_count != declared_target_count:
                report["artifactBlockingReasons"].append("PREPARATION_TARGET_INVENTORY_MISMATCH")
                raise ValueError("PREPARATION_TARGET_INVENTORY_MISMATCH")

    if report["derivedRequirementClassification"]["status"] == "NOT_PRESENT":
        _classify_and_validate_derived_requirements(candidate, report)

    report["targetCaseCount"] = validated_target_count

    # Evaluate Gate A status positively
    artifact_gate_passed = (
        len(report["artifactBlockingReasons"]) == 0
        and validated_target_count > 0
        and candidate is not None
        and manifest is not None
        and source_graph is not None
    )
    if artifact_gate_passed:
        report["artifactValidationStatus"] = "VALIDATED"
        report["persistedLineageVerificationStatus"] = (
            "VERIFIED_CLAIMS_AND_RULES_ONLY"
            if normalization_receipt_path is not None
            else "VERIFIED_CLAIMS_ONLY"
        )
        provenance = manifest.get("provenanceClassification") if manifest else None
        if provenance == "PRODUCTION_DERIVED_NORMALIZED_EXPORT":
            report["artifactClassification"] = "VALIDATED_PRODUCTION_DERIVED_EXPORT"
        elif isinstance(provenance, str) and provenance.startswith("SYNTHETIC_"):
            report["artifactClassification"] = "VALIDATED_SYNTHETIC_TEST_ARTIFACT"
        else:
            report["artifactClassification"] = "VALIDATED_UNCLASSIFIED_ARTIFACT"
    else:
        report["artifactValidationStatus"] = "INVALID" if report["artifactBlockingReasons"] else "UNVALIDATED"
        report["persistedLineageVerificationStatus"] = "NOT_VERIFIED"

    # Evaluate Gate B status positively
    gold_gate_passed = (
        len(report["goldBlockingReasons"]) == 0
        and report.get("goldApprovalStatus") == "HUMAN_APPROVED"
    )

    report["blockingReasons"] = list(report["artifactBlockingReasons"]) + list(report["goldBlockingReasons"])

    # 4. Score dataset ONLY when both Gate A and Gate B positively succeed
    inputs_complete = (
        annotations_path is not None
        and annotations_path.is_file()
        and judgments_path is not None
        and judgments_path.is_file()
        and rubric_path is not None
        and rubric_path.is_file()
    )

    if artifact_gate_passed and gold_gate_passed and inputs_complete:
        rubric = json.loads(rubric_path.read_text(encoding="utf-8"))
        report["rubricReport"] = score_dataset(annotations, predictions, rubric, official)
        report["rubricReport"]["persistedLineageVerificationStatus"] = report["persistedLineageVerificationStatus"]
        report["rubricReport"]["derivedRequirementProvenanceStatus"] = report["derivedRequirementProvenanceStatus"]
        report["rubricReport"]["derivedRequirementClassification"] = dict(report["derivedRequirementClassification"])
        report["scoringStatus"] = report["rubricReport"]["scoringStatus"]
        report["scoringReason"] = None
        report["artifactClassification"] = "FROZEN_PREPARATION_BYTES_REVIEW_AUTHENTICITY_UNVERIFIED"
    else:
        report["scoringStatus"] = "NOT_SCORED"
        if not artifact_gate_passed:
            report["scoringReason"] = "ARTIFACT_VALIDATION_FAILED"
        elif not gold_gate_passed:
            report["scoringReason"] = "NO_APPROVED_INDEPENDENT_LEGAL_GOLD"
        else:
            report["scoringReason"] = "EVALUATION_INPUTS_INCOMPLETE"
        report["rubricReport"] = {
            "evaluationTarget": "RULE_SET_PREPARATION_OUTPUT",
            "coverage": {"targetCaseCount": validated_target_count},
            "scoringStatus": "NOT_SCORED",
            "persistedLineageVerificationStatus": report["persistedLineageVerificationStatus"],
            "derivedRequirementProvenanceStatus": report["derivedRequirementProvenanceStatus"],
            "derivedRequirementClassification": dict(report["derivedRequirementClassification"]),
        }

    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-artifact", type=Path)
    parser.add_argument("--manifest", type=Path)
    parser.add_argument("--gold", type=Path)
    parser.add_argument("--approved-gold-sha256")
    parser.add_argument("--expected-output-sha256")
    parser.add_argument("--expected-manifest-sha256")
    parser.add_argument("--expected-source-graph-sha256")
    parser.add_argument("--annotations", type=Path)
    parser.add_argument("--judgments", type=Path)
    parser.add_argument("--rubric", type=Path)
    parser.add_argument("--source-graph", type=Path)
    parser.add_argument("--normalization-receipt", type=Path)
    args = parser.parse_args()
    print(
        json.dumps(
            integrate_preparation_artifacts(
                output_path=args.output_artifact,
                manifest_path=args.manifest,
                gold_path=args.gold,
                approved_gold_sha256=args.approved_gold_sha256,
                expected_output_sha256=args.expected_output_sha256,
                expected_manifest_sha256=args.expected_manifest_sha256,
                expected_source_graph_sha256=args.expected_source_graph_sha256,
                annotations_path=args.annotations,
                judgments_path=args.judgments,
                rubric_path=args.rubric,
                source_graph_path=args.source_graph,
                normalization_receipt_path=args.normalization_receipt,
            ),
            indent=2,
        )
    )
