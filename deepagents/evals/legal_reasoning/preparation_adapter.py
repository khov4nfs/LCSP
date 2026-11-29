"""Reuse LCSP-402's frozen Preparation gate; never execute a model or create gold."""

from __future__ import annotations

import argparse
import json
from hashlib import sha256
from pathlib import Path

from evals.legal_reasoning.scorer import score_dataset
from evals.legal_reasoning.validation import PACKAGE_ROOT, load_dataset
from evals.policy_baseline import _load_legal_context
from evals.run_manifest import stable_hash
from rule_set_preparation.reviewed_eval_gate import reviewed_eval_preflight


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
        if (
            not isinstance(manifest.get("runId"), str)
            or not manifest.get("runId", "").strip()
            or not isinstance(manifest.get("manifestSha256"), str)
            or not manifest.get("manifestSha256", "").strip()
            or manifest.get("evaluationTarget") != "RULE_SET_PREPARATION_OUTPUT"
            or not isinstance(manifest.get("targetCaseCount"), int)
            or manifest.get("targetCaseCount", 0) <= 0
        ):
            report["artifactBlockingReasons"].append("PREPARATION_MANIFEST_IDENTITY_INVALID")

        official = json.loads(
            (PACKAGE_ROOT / "source-pins.vn-ai.v1.json").read_text(encoding="utf-8")
        )
        pins = manifest.get("sourcePins", {})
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

            for m in mappings:
                rec_id = m.get("productionRecordId")
                raw_rec = raw_by_id.get(rec_id)
                claim = claims.get(m.get("normalizedClaimId"))
                node_id = m.get("sourceNodeId")
                node = nodes.get(node_id)
                if (
                    raw_rec is None
                    or claim is None
                    or node is None
                    or raw_rec.get("ruleSetPreparationRunId") != m.get("preparationRunId")
                    or raw_rec.get("legalSourceVersionId") != pins.get("legalSourceVersionId")
                    or raw_rec.get("sourceNodeId") != node_id
                    or raw_rec.get("locator") != m.get("locator")
                    or node_id not in claim.get("sourceNodeIds", [])
                ):
                    report["artifactBlockingReasons"].append("PREPARATION_NORMALIZATION_LINEAGE_MISMATCH")
                    raise ValueError("PREPARATION_NORMALIZATION_LINEAGE_MISMATCH")

                persisted_claim = raw_rec.get("persistedClaim", {})
                persisted_rule = raw_rec.get("persistedRule", {})
                if (
                    claim.get("targetObligation") != m.get("targetObligation")
                    or claim.get("targetObligation") != persisted_claim.get("targetObligation")
                    or claim.get("targetObligation") != persisted_rule.get("ruleName")
                    or claim.get("subject") != persisted_claim.get("subject")
                    or claim.get("predicate") != persisted_claim.get("predicate")
                    or claim.get("sourceNodeIds") != persisted_claim.get("sourceNodeIds")
                ):
                    report["artifactBlockingReasons"].append("PREPARATION_NORMALIZED_CONTENT_MISMATCH")
                    raise ValueError("PREPARATION_NORMALIZED_CONTENT_MISMATCH")

                cursor = node
                seen_lineage: set[str] = set()
                lineage_nodes: list[dict[str, Any]] = []
                while cursor is not None:
                    if cursor["nodeId"] in seen_lineage:
                        raise ValueError("PREPARATION_P15_SOURCE_GRAPH_CYCLE")
                    seen_lineage.add(cursor["nodeId"])
                    lineage_nodes.append(cursor)
                    cursor = nodes.get(cursor.get("parentNodeId"))
                art_node = next((item for item in lineage_nodes if item.get("nodeType") == "ARTICLE"), None)
                if not art_node or f"Điều {art_node['label']}" not in str(m.get("locator", "")):
                    report["artifactBlockingReasons"].append("PREPARATION_NORMALIZATION_LOCATOR_MISMATCH")
                    raise ValueError("PREPARATION_NORMALIZATION_LOCATOR_MISMATCH")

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
                    or (expected_output_sha256 and binding.get("outputSha256") != expected_output_sha256)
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
                    node = nodes.get(node_id)
                    if node is None or node.get("documentId") != source["documentNumber"]:
                        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
                    lineage = []
                    seen = set()
                    while node is not None:
                        if node["nodeId"] in seen:
                            raise ValueError("PREPARATION_P15_SOURCE_GRAPH_CYCLE")
                        seen.add(node["nodeId"])
                        lineage.append(node)
                        node = nodes.get(node.get("parentNodeId"))
                    article = next(
                        (item for item in lineage if item.get("nodeType") == "ARTICLE"), None
                    )
                    ref = f"article-{article['label']}" if article else None
                    if ref not in binding["provisionRefs"] or ref not in source["provisions"]:
                        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
                    original = original_context.get(
                        ("law-" if source["documentNumber"] == "134-2025-QH15" else "decree-")
                        + str(article["label"])
                    )
                    content = lineage[0].get("content", "")
                    if (
                        original is None
                        or not content
                        or content not in original.content
                        or original.content_sha256 != source["provisions"][ref]["contentSha256"]
                    ):
                        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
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
                    node = nodes.get(node_id)
                    if node is None or node.get("documentId") != source["documentNumber"]:
                        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
                    lineage = []
                    seen = set()
                    while node is not None:
                        if node["nodeId"] in seen:
                            raise ValueError("PREPARATION_P15_SOURCE_GRAPH_CYCLE")
                        seen.add(node["nodeId"])
                        lineage.append(node)
                        node = nodes.get(node.get("parentNodeId"))
                    article = next(
                        (item for item in lineage if item.get("nodeType") == "ARTICLE"), None
                    )
                    ref = f"article-{article['label']}" if article else None
                    if ref not in source["provisions"]:
                        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
                    if claim.get("provisionRefs") and ref not in claim["provisionRefs"]:
                        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
                    if claim.get("locator") and f"Điều {article['label']}" not in str(claim["locator"]):
                        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
                    clause_node = next((item for item in lineage if item.get("nodeType") == "CLAUSE"), None)
                    if claim.get("clauseLabel") is not None and (
                        clause_node is None or str(clause_node.get("label")) != str(claim["clauseLabel"])
                    ):
                        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
                    point_node = next((item for item in lineage if item.get("nodeType") == "POINT"), None)
                    if claim.get("pointLabel") is not None and (
                        point_node is None or str(point_node.get("label")) != str(claim["pointLabel"])
                    ):
                        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
                    original = original_context.get(
                        ("law-" if source["documentNumber"] == "134-2025-QH15" else "decree-")
                        + str(article["label"])
                    )
                    content = lineage[0].get("content", "")
                    if (
                        original is None
                        or not content
                        or content not in original.content
                        or original.content_sha256 != source["provisions"][ref]["contentSha256"]
                    ):
                        raise ValueError("PREPARATION_P15_CLAIM_PROVISION_MISMATCH")
                validated_target_count += 1
            declared_target_count = manifest.get("targetCaseCount")
            if declared_target_count is None or validated_target_count != declared_target_count:
                report["artifactBlockingReasons"].append("PREPARATION_TARGET_INVENTORY_MISMATCH")
                raise ValueError("PREPARATION_TARGET_INVENTORY_MISMATCH")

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
        provenance = manifest.get("provenanceClassification") if manifest else None
        if provenance == "PRODUCTION_DERIVED_NORMALIZED_EXPORT":
            report["artifactClassification"] = "VALIDATED_PRODUCTION_DERIVED_EXPORT"
        elif isinstance(provenance, str) and provenance.startswith("SYNTHETIC_"):
            report["artifactClassification"] = "VALIDATED_SYNTHETIC_TEST_ARTIFACT"
        else:
            report["artifactClassification"] = "VALIDATED_UNCLASSIFIED_ARTIFACT"
    else:
        report["artifactValidationStatus"] = "INVALID" if report["artifactBlockingReasons"] else "UNVALIDATED"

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
