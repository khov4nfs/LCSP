"""Offline XTRAREG-VN DEV-only preparation comparison for frozen output artifacts.

This scorer has no model, production client, HOLDOUT output or activation path.
Artifacts are supplied by a trusted research operator, not a customer assessment.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

from evals.run_manifest import digest, stable_hash
from evals.source_admission import validate_xtrareg_source_admission
from rule_set_preparation.xtrareg_eval import (
    _normalize_predictions, _score_subset, validate_xtrareg_gold_dataset,
)

FIXTURES = Path(__file__).resolve().parent / "fixtures"
ARMS = ("H0", "H1", "H2", "H3")


def score_dev_preparation(
    gold: dict[str, Any], source: dict[str, Any], candidate: dict[str, Any],
) -> dict[str, Any]:
    """Business purpose: Score a frozen Preparation draft against DEV obligations only.

    Business rules:
    - Use official VN source admission and existing XTRAREG validation; reject HOLDOUT predictions, never expose gold, failure text or labels to editors.

    Execution flow:
    1. Admit source and validate dataset.
    2. Normalize the DEV draft.
    3. Score every prediction against DEV, including ungrounded predictions.

    Failure cases:
    - Invalid gold/source, workflow/version drift or HOLDOUT contamination rejects.

    Side effects:
    - Pure offline scoring; no model dispatch, legal acceptance or rule mutation.
    """
    if validate_xtrareg_source_admission(source):
        raise ValueError("HARNESS_PREPARATION_SOURCE_NOT_ADMITTED")
    errors = validate_xtrareg_gold_dataset(gold, source)
    if any(error != "XTRAREG_GOLD_SEEDED_UNREVIEWED_ACCEPTANCE_BLOCKED" for error in errors):
        raise ValueError("HARNESS_PREPARATION_GOLD_INVALID")
    packet = candidate.get("packet", candidate)
    if packet.get("semanticGraph", {}).get("legalSourceVersionId") != gold["legalSourceVersionId"]:
        raise ValueError("HARNESS_PREPARATION_SOURCE_VERSION_DRIFT")
    mode, predictions = _normalize_predictions(candidate, source=source)
    if mode != "FULL_PREPARATION":
        raise ValueError("HARNESS_PREPARATION_WORKFLOW_DRIFT")
    dev = [item for item in gold["obligations"] if item["split"] == "DEV"]
    holdout = [item for item in gold["obligations"] if item["split"] == "HOLDOUT"]
    held_ids = {item["obligationId"] for item in holdout}
    held_nodes = {node for item in holdout for node in item["citation"]["sourceNodeIds"]}
    if any(item.get("obligationId") in held_ids or held_nodes.intersection(item.get("sourceNodeIds") or [])
           for item in predictions):
        raise ValueError("HARNESS_PREPARATION_HOLDOUT_CONTAMINATION")
    nodes = {item["nodeId"]: item for item in source["nodes"]}
    # ALL means all supplied predictions, not all gold; the only gold passed is DEV.
    # This avoids dropping ungrounded, untagged predictions in the legacy DEV projection.
    report = _score_subset(dev, predictions, nodes, "ALL")
    return {
        "denominators": report["denominators"],
        "classifications": report["classifications"],
        "criticalErrorCounts": report["criticalErrorCounts"],
        "metrics": report["metrics"],
    }


def run_preparation_probe(artifact_dir: Path) -> dict[str, Any]:
    """Business purpose: Compare four matched, frozen DEV-only Preparation output artifacts.

    Business rules:
    - Require exact source/output hashes and matched declared model/config/skills; receipt metadata is not independently verified execution or legal review.

    Execution flow:
    1. Load the checked-in gold/source and four fixed arm files.
    2. Verify immutable receipt provenance.
    3. Score DEV only and return aggregate diagnostics.

    Failure cases:
    - Missing artifacts, mixed pins, invalid receipt or non-DEV output rejects.

    Side effects:
    - Reads local artifacts only; never evaluates HOLDOUT or activates a version.
    """
    gold_raw = (FIXTURES / "xtrareg_vn_cong_bao_v1_gold.json").read_bytes()
    source_raw = (FIXTURES / "xtrareg_vn_cong_bao_v1_source.json").read_bytes()
    gold, source = json.loads(gold_raw), json.loads(source_raw)
    results = {}
    common = None
    seen_runs = set()
    for arm in ARMS:
        raw = (artifact_dir / arm / "output.json").read_bytes()
        manifest = json.loads((artifact_dir / arm / "manifest.json").read_bytes())
        payload = {key: value for key, value in manifest.items() if key != "manifestSha256"}
        if manifest.get("manifestSha256") != stable_hash(payload):
            raise ValueError("HARNESS_PREPARATION_MANIFEST_TAMPER")
        if manifest.get("arm") != arm or manifest.get("split") != "DEV":
            raise ValueError("HARNESS_PREPARATION_ARM_OR_SPLIT_DRIFT")
        run_id = manifest.get("runId")
        if not isinstance(run_id, str) or not run_id or run_id in seen_runs:
            raise ValueError("HARNESS_PREPARATION_RUN_ID_INVALID")
        seen_runs.add(run_id)
        if manifest.get("outputSha256") != digest(raw) or manifest.get("sourceSha256") != digest(source_raw):
            raise ValueError("HARNESS_PREPARATION_ARTIFACT_DRIFT")
        if manifest.get("goldSha256") != digest(gold_raw):
            raise ValueError("HARNESS_PREPARATION_GOLD_PIN_DRIFT")
        matched = {key: manifest.get(key) for key in (
            "modelId", "modelConfig", "skillSha256", "evaluationConfigSha256", "sourceSha256", "goldSha256",
        )}
        if not isinstance(matched["modelId"], str) or not matched["modelId"] or not isinstance(matched["modelConfig"], dict) or not matched["modelConfig"]:
            raise ValueError("HARNESS_PREPARATION_MODEL_REQUIRED")
        for value in (matched["skillSha256"], matched["evaluationConfigSha256"], manifest.get("promptSha256")):
            if not isinstance(value, str) or len(value) != 64 or any(char not in "0123456789abcdef" for char in value):
                raise ValueError("HARNESS_PREPARATION_INSTRUCTION_PIN_REQUIRED")
        if common is None:
            common = matched
        elif common != matched:
            raise ValueError("HARNESS_PREPARATION_COMPARISON_PIN_DRIFT")
        results[arm] = {
            "manifestSha256": manifest["manifestSha256"],
            "promptSha256": manifest["promptSha256"],
            "outputSha256": digest(raw),
            "diagnostics": score_dev_preparation(gold, source, json.loads(raw)),
        }
    return {
        "mode": "XTRAREG_VN_DEV_FROZEN_ARTIFACT_DIAGNOSTIC",
        "executionVerification": "DECLARED_METADATA_ONLY",
        "commonPinsSha256": stable_hash(common),
        "holdoutEvaluated": False,
        "semanticGainClaimed": False,
        "selectedArm": "H0",
        "releaseStatus": "BLOCKED",
        "arms": results,
    }


def main() -> None:
    """Business purpose: Expose a trusted operator's frozen DEV artifact comparison.

    Business rules:
    - Accept only four local arm artifact directories; no provider or promotion options exist.

    Execution flow:
    1. Resolve the supplied artifact directory.
    2. Run the DEV-only scorer and print aggregate diagnostics.

    Failure cases:
    - Missing or incompatible artifacts propagate to a nonzero process exit.

    Side effects:
    - Reads frozen local files and writes the diagnostic report to stdout.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--artifact-dir", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(run_preparation_probe(args.artifact_dir), indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
