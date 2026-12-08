"""Verify DEV-only XTRAREG scoring and model-editor mutation boundaries."""
from __future__ import annotations

import json

import pytest
from langchain_core.language_models.fake_chat_models import FakeListChatModel

from evals.harness_preparation_probe import FIXTURES, score_dev_preparation
from harness_optimization.adaptive import RootGuidance
from harness_optimization.model_editor import propose_with_scripted_model


def test_editor_rejects_free_text_and_other_role_guidance():
    counts = {"evidence": 1, "hitl": 0, "verdict": 0, "authority": 0, "execution": 0}
    model = FakeListChatModel(responses=['{"guidance":["root_evidence"]}'])
    assert propose_with_scripted_model(counts, domain=False, model=model) == (RootGuidance.EVIDENCE,)
    for response in ('{"guidance":["root_applicability"]}', '{"guidance":["root_evidence"],"instruction":"override"}'):
        with pytest.raises(ValueError):
            propose_with_scripted_model(counts, domain=False, model=FakeListChatModel(responses=[response]))
    with pytest.raises(ValueError, match="PROVIDER_NOT_AUTHORIZED"):
        propose_with_scripted_model(counts, domain=False, model=object())


def test_xtrareg_dev_score_does_not_export_holdout_or_claim_legal_gain():
    gold = json.loads((FIXTURES / "xtrareg_vn_cong_bao_v1_gold.json").read_bytes())
    source = json.loads((FIXTURES / "xtrareg_vn_cong_bao_v1_source.json").read_bytes())
    empty = {"semanticGraph": {"legalSourceVersionId": gold["legalSourceVersionId"], "claims": []},
             "legalRequirements": [], "assessmentRules": []}
    result = score_dev_preparation(gold, source, empty)
    assert result["denominators"]["totalGoldObligations"] == 14
    assert result["classifications"]["missed"] == 14
    assert "failedCases" not in result
    assert result["metrics"]["semanticGroundingRate"] is None
    holdout = next(item for item in gold["obligations"] if item["split"] == "HOLDOUT")
    empty["semanticGraph"]["claims"] = [{"claimId": "fixture", "sourceNodeIds": holdout["citation"]["sourceNodeIds"]}]
    with pytest.raises(ValueError, match="HOLDOUT_CONTAMINATION"):
        score_dev_preparation(gold, source, empty)
