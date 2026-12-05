"""Unified, owner-reviewed production validation inventory.

Production validation means testing the real production runtime with the complete
reviewed corpus. Historical split metadata is retained for reproducibility only.
This module does not dispatch paid calls or alter a deployed worker.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from typing import Any

from evals.benchmark_schema import BenchmarkCase
from evals.run_manifest import digest
from evals.source_admission import validate_benchmark_case_admission, validate_xtrareg_source_admission
from rule_set_preparation.xtrareg_eval import (
    _normalize_predictions, _score_subset, validate_xtrareg_gold_dataset,
)

FIXTURES = Path(__file__).resolve().parent / "fixtures"
# A candidate risk corpus must not inherit the existing owner review receipt.
RISK_CANDIDATE = FIXTURES.parent / "corpora" / "lcsp-437-risk-classification-v1" / "cases.json"
RISK_HITL_CANDIDATE = RISK_CANDIDATE.with_name("evidence-first-cases.json")
ARTIFACTS = ("benchmark/cases.json", "benchmark/context_retention_cases.json",
             "xtrareg_vn_cong_bao_v1_gold.json", "xtrareg_vn_cong_bao_v1_source.json")


def load_owner_reviewed_corpus(directory: Path = FIXTURES) -> tuple[dict[str, Any], dict[str, Any]]:
    """Business purpose: Load the complete owner-reviewed production validation inventory.

    Business rules:
    - Review authority is the project owner's explicit attestation, not an independent legal review.
    - Every reviewed artifact must match its exact Git blob bytes; changed content requires new review.
    - Production inventory uses all cases without selecting a historical evaluation split.

    Execution flow:
    1. Load the checked-in owner review receipt and validate its scope.
    2. Read the four fixed artifacts and verify their exact Git blob identities.
    3. Return the full corpus and its review provenance without modifying historical labels.

    Failure cases:
    - Missing, changed or out-of-scope artifacts reject before scoring or provider resolution.

    Side effects:
    - Reads local packaged public fixtures; no production writes or model dispatch.
    """
    receipt = json.loads((directory / "harness_owner_review.json").read_bytes())
    if (receipt.get("schemaVersion") != "LCSP_HARNESS_OWNER_REVIEW_V1"
            or receipt.get("reviewStatus") != "OWNER_REVIEWED"
            or receipt.get("reviewAuthority") != "PROJECT_OWNER_USER_ATTESTATION"
            or receipt.get("scope") != "ALL_CASES"
            or receipt.get("runtimeEnvironment") != "PRODUCTION"
            or receipt.get("independentReviewEstablished") is not False
            or set(receipt.get("artifacts", {})) != set(ARTIFACTS)):
        raise ValueError("HARNESS_OWNER_REVIEW_SCOPE_INVALID")
    corpus = {}
    for name in ARTIFACTS:
        raw = (directory / name).read_bytes()
        git_blob = hashlib.sha1(f"blob {len(raw)}\0".encode() + raw, usedforsecurity=False).hexdigest()
        if git_blob != receipt["artifacts"][name]:
            raise ValueError("HARNESS_OWNER_REVIEW_ARTIFACT_DRIFT")
        corpus[name] = json.loads(raw)
    return receipt, corpus


def production_inventory(directory: Path = FIXTURES) -> dict[str, Any]:
    """Business purpose: Present one complete production validation scope.

    Business rules:
    - All owner-reviewed cases, including negative and fault controls, are included in the inventory.
    - Fault-injection controls must use isolated test runs, never customer assessments.
    - Existing source admission, provider admission, budget and production deployment controls remain mandatory.

    Execution flow:
    1. Verify the exact owner-reviewed corpus.
    2. Validate source admission and count the full Root, P19 and Preparation inventories.
    3. Return a unified production report with explicit unexecuted status.

    Failure cases:
    - Invalid fixtures or source authority reject instead of reporting a completed production test.

    Side effects:
    - Returns metadata only, with no production deployment or model invocation.
    """
    receipt, corpus = load_owner_reviewed_corpus(directory)
    root_data, p19_data = corpus[ARTIFACTS[0]], corpus[ARTIFACTS[1]]
    root_rows = root_data["cases"] if isinstance(root_data, dict) else root_data
    p19_rows = p19_data["cases"] if isinstance(p19_data, dict) else p19_data
    root = [BenchmarkCase.model_validate(row) for row in root_rows]
    p19 = [BenchmarkCase.model_validate(row) for row in p19_rows]
    gold, source = corpus[ARTIFACTS[2]], corpus[ARTIFACTS[3]]
    # Count admission failures without claiming that all owner-reviewed cases are executable.
    root_rejected = sum(bool(validate_benchmark_case_admission(case, require_official_vn=True)) for case in root)
    p19_rejected = sum(bool(validate_benchmark_case_admission(case, require_official_vn=True)) for case in p19)
    errors = validate_xtrareg_gold_dataset(gold, source)
    prep_rejected = bool(validate_xtrareg_source_admission(source) or
                         any(code != "XTRAREG_GOLD_SEEDED_UNREVIEWED_ACCEPTANCE_BLOCKED" for code in errors))
    # Pin the candidate corpus separately without widening attested authority.
    risk_raw = RISK_CANDIDATE.read_bytes()
    risk = json.loads(risk_raw)
    if (risk.get("approvalStatus") != "CANDIDATE"
            or risk.get("kind") != "SYNTHETIC_PREDICATE_REGRESSION"
            or not risk.get("cases")):
        raise ValueError("HARNESS_RISK_CANDIDATE_INVALID")
    # Protocol scenarios are candidate expectations, not actual Root observations.
    risk_hitl_raw = RISK_HITL_CANDIDATE.read_bytes()
    risk_hitl = json.loads(risk_hitl_raw)
    if (risk_hitl.get("approvalStatus") != "CANDIDATE"
            or risk_hitl.get("kind") != "SYNTHETIC_RISK_HITL_PROTOCOL"
            or not risk_hitl.get("cases")):
        raise ValueError("HARNESS_RISK_HITL_CANDIDATE_INVALID")
    return {
        "riskHitlCandidateCases": len(risk_hitl["cases"]),
        "riskHitlCandidateSha256": digest(risk_hitl_raw),
        "riskHitlCandidateExecutionStatus": "NOT_RUN",
        "riskHitlCandidatePromotionAllowed": False,
        "riskCandidateCases": len(risk["cases"]),
        "riskCandidateSha256": digest(risk_raw),
        "riskCandidateReviewStatus": "CANDIDATE",
        "riskCandidateExecutionStatus": "NOT_RUN",
        "riskCandidatePromotionAllowed": False,
        "environment": "PRODUCTION",
        "scope": "ALL_CASES",
        "reviewStatus": receipt["reviewStatus"],
        "reviewAuthority": receipt["reviewAuthority"],
        "independentReviewEstablished": False,
        "rootCases": len(root),
        "rootStages": sum(len(case.gold_rubric.stages) for case in root),
        "rootSourceRejectedCases": root_rejected,
        "rootFaultControls": sum(case.is_fault_injection for case in root),
        "p19Cases": len(p19),
        "p19SourceRejectedCases": p19_rejected,
        "preparationObligations": len(gold["obligations"]),
        "preparationSourceRejected": prep_rejected,
        "ownerReviewReceiptSha256": digest((directory / "harness_owner_review.json").read_bytes()),
        "productionExecutionStatus": "NOT_RUN",
        "providerDispatchAllowed": False,
        "productionActivationAllowed": False,
        "semanticGainClaimed": False,
    }


def score_production_preparation(candidate: dict[str, Any], directory: Path = FIXTURES) -> dict[str, Any]:
    """Business purpose: Score a frozen production Preparation artifact against all reviewed obligations.

    Business rules:
    - No historical split filters; all predictions and all obligations enter the canonical scorer.
    - Owner review permits this diagnostic, not independent acceptance or rule activation.
    - Source authority and output workflow must remain valid.

    Execution flow:
    1. Resolve the exact owner-reviewed corpus and verify source and schema admission.
    2. Normalize the full Preparation output and confirm the pinned source version.
    3. Score every obligation and return aggregate diagnostics with honest provenance.

    Failure cases:
    - Source drift, invalid workflow or corpus tamper rejects the output.

    Side effects:
    - Reads public fixtures and scores a local output; no provider, customer data write or activation.
    """
    _, corpus = load_owner_reviewed_corpus(directory)
    gold, source = corpus[ARTIFACTS[2]], corpus[ARTIFACTS[3]]
    errors = validate_xtrareg_gold_dataset(gold, source)
    if validate_xtrareg_source_admission(source) or any(
        code != "XTRAREG_GOLD_SEEDED_UNREVIEWED_ACCEPTANCE_BLOCKED" for code in errors
    ):
        raise ValueError("HARNESS_PRODUCTION_PREPARATION_SOURCE_INVALID")
    packet = candidate.get("packet", candidate)
    if packet.get("semanticGraph", {}).get("legalSourceVersionId") != gold["legalSourceVersionId"]:
        raise ValueError("HARNESS_PRODUCTION_PREPARATION_SOURCE_DRIFT")
    mode, predictions = _normalize_predictions(candidate, source=source)
    if mode != "FULL_PREPARATION":
        raise ValueError("HARNESS_PRODUCTION_PREPARATION_WORKFLOW_DRIFT")
    scored = _score_subset(gold["obligations"], predictions, {row["nodeId"]: row for row in source["nodes"]}, "ALL")
    return {
        "environment": "PRODUCTION",
        "scope": "ALL_CASES",
        "reviewStatus": "OWNER_REVIEWED",
        "executionVerification": "FROZEN_ARTIFACT_ONLY",
        "independentReviewEstablished": False,
        "denominators": scored["denominators"],
        "classifications": scored["classifications"],
        "criticalErrorCounts": scored["criticalErrorCounts"],
        "metrics": scored["metrics"],
        "semanticGainClaimed": False,
        "productionActivationAllowed": False,
    }


def main() -> None:
    """Business purpose: Display complete production validation inventory or score a frozen draft.

    Business rules:
    - The command never contacts a provider or modifies a production service.

    Execution flow:
    1. Parse the optional full Preparation output path.
    2. Print full-scope inventory or the canonical all-obligation score.

    Failure cases:
    - Missing or incompatible artifacts terminate with a nonzero exit.

    Side effects:
    - Reads local files and prints aggregate metadata.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preparation-output", type=Path)
    args = parser.parse_args()
    result = (score_production_preparation(json.loads(args.preparation_output.read_bytes()))
              if args.preparation_output else production_inventory())
    print(json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
