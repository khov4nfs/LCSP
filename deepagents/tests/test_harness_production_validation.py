"""Owner review applies to the entire corpus without forging independent review."""
import json
import shutil

import pytest

from evals.harness_production_validation import (
    ARTIFACTS, FIXTURES, load_owner_reviewed_corpus, production_inventory,
    score_production_preparation,
)


def test_full_production_inventory_has_no_split_filter():
    result = production_inventory()
    assert result["scope"] == "ALL_CASES" and result["environment"] == "PRODUCTION"
    assert result["reviewStatus"] == "OWNER_REVIEWED"
    assert (result["rootCases"], result["p19Cases"], result["preparationObligations"]) == (36, 6, 30)
    # A new corpus must not inherit review of the existing Harness inventory.
    assert result["riskCandidateCases"] == 12
    assert result["riskHitlCandidateCases"] == 8
    assert result["riskHitlCandidateExecutionStatus"] == "NOT_RUN"
    assert not result["riskHitlCandidatePromotionAllowed"]
    assert result["riskCandidateReviewStatus"] == "CANDIDATE"
    assert result["riskCandidateExecutionStatus"] == "NOT_RUN"
    assert not result["riskCandidatePromotionAllowed"]
    assert not result["independentReviewEstablished"]
    assert result["productionExecutionStatus"] == "NOT_RUN"
    assert not result["providerDispatchAllowed"] and not result["productionActivationAllowed"]


def test_owner_review_does_not_follow_changed_fixture_bytes(tmp_path):
    for name in (*ARTIFACTS, "harness_owner_review.json"):
        target = tmp_path / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(FIXTURES / name, target)
    path = tmp_path / ARTIFACTS[0]
    path.write_bytes(path.read_bytes() + b"\n")
    with pytest.raises(ValueError, match="ARTIFACT_DRIFT"):
        load_owner_reviewed_corpus(tmp_path)


def test_full_preparation_scoring_includes_all_thirty_obligations():
    gold = json.loads((FIXTURES / ARTIFACTS[2]).read_bytes())
    empty = {"semanticGraph": {"legalSourceVersionId": gold["legalSourceVersionId"], "claims": []},
             "legalRequirements": [], "assessmentRules": []}
    result = score_production_preparation(empty)
    assert result["denominators"]["totalGoldObligations"] == 30
    assert result["classifications"]["missed"] == 30
    assert result["reviewStatus"] == "OWNER_REVIEWED"
    assert not result["semanticGainClaimed"] and not result["productionActivationAllowed"]
