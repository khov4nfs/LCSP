"""P04 source integrity and mutation controls; no inferred legal gold."""
from __future__ import annotations

import copy
import json
from hashlib import sha256
from pathlib import Path

import pytest

from rule_set_preparation.xtrareg_eval import _meaning_differences, _project_packet

FIXTURES = Path(__file__).resolve().parents[1] / "evals" / "fixtures"


def _load(name):
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def test_p04_review_candidates_are_pinned_source_excerpts():
    source = _load("xtrareg_vn_cong_bao_v1_source.json")
    review = _load("p04_vn_relation_review_candidates.json")
    corpus = json.loads((FIXTURES.parent / "corpora" / "lcsp-402-vn-cong-bao-v1" /
                         "manifest.json").read_text(encoding="utf-8"))
    assert review["status"] == "UNREVIEWED_NOT_GOLD"
    assert review["legalSourceVersionId"] == source["legalSourceVersionId"]
    assert review["manifestSha256"] == source["manifestSha256"]
    assert review["asOfDate"] == source["asOfDate"]
    docs = {row["number"]: row for row in corpus["documents"]}
    nodes = {row["nodeId"]: row for row in source["nodes"]}
    assert len(review["cases"]) == 6
    for row in review["cases"]:
        node = nodes[row["nodeId"]]
        for key in ("documentNumber", "locator", "pageStart", "pageEnd", "sourcePage",
                    "pdfSha256", "contentSha256"):
            assert row[key] == node[key]
        assert row["quote"] in node["text"]
        assert row["contentSha256"] == sha256(node["text"].encode()).hexdigest()
        assert docs[row["documentNumber"]]["sha256"] == row["pdfSha256"]
        assert docs[row["documentNumber"]]["sourcePage"] == row["sourcePage"]
        assert "expectedVerdict" not in row


def _mechanical_packet():
    # Real pinned text, deliberately scripted claim objects to test structural
    # projection only. No gold or expected legal interpretation is asserted.
    source = _load("xtrareg_vn_cong_bao_v1_source.json")
    nodes = {row["nodeId"]: row for row in source["nodes"]}
    node = nodes["91-2025-QH15::art-11::cl-1"]
    node_id, content = node["nodeId"], node["text"]
    quote = "trước khi thu thập"
    start = len(content[:content.index(quote)].encode("utf-16-le")) // 2
    end = start + len(quote.encode("utf-16-le")) // 2
    support = {"nodeId": node_id, "startOffset": start, "endOffset": end,
               "contentSha256": sha256(quote.encode()).hexdigest()}
    op = {"actor": "fixture actor", "modality": "DUTY", "action": "fixture action"}
    base = {"state": "RELEVANT", "semanticAuthority": "LEGAL_NORMATIVE",
            "sourceNodeIds": [node_id], "sourceSupport": [support]}
    claims = [
        {**copy.deepcopy(base), "claimId": "anchor", "claimType": "DUTY",
         "operative": op, "statement": "fixture action"},
        {**copy.deepcopy(base), "claimId": "timing", "claimType": "TEMPORAL_RULE",
         "statement": quote},
    ]
    req = {"legalRequirementId": "req", "operativePropositions": [op],
           "claimBindings": [{"claimId": "anchor", "role": "OPERATIVE_PROPOSITION", "index": 0},
                             {"claimId": "timing", "role": "QUALIFIER", "index": 0}],
           "applicabilityMode": "UNCONDITIONAL", "applicabilityConditions": [],
           "qualifiers": [quote], "exceptions": [], "coverage": {"state": "NON_ASSESSABLE"}}
    packet = {"semanticGraph": {"claims": claims, "relations": [
        {"relationId": "edge", "fromClaimId": "timing", "toClaimId": "anchor",
         "kind": "TEMPORALLY_APPLIES_TO"}]},
        "legalRequirements": [req], "assessmentRules": []}
    annotation = {"action": op["action"], "applicability": {"mode": "UNCONDITIONAL", "conditions": []},
                  "exceptions": [], "qualifiers": [quote],
                  "citation": {"sourceNodeIds": [node_id], "sourceQuote": quote}}
    return packet, annotation, nodes


def test_p04_temporal_qualifier_survives_projection_and_mutations_are_detected():
    packet, annotation, nodes = _mechanical_packet()
    prediction = _project_packet(packet)[0]
    assert prediction["chainErrors"] == []
    assert _meaning_differences(annotation, prediction, nodes)[0] == []
    packet["legalRequirements"][0]["qualifiers"] = []
    mutated = _project_packet(packet)[0]
    assert "CHAIN_CONTEXT_DRIFT" in mutated["chainErrors"]
    assert "QUALIFIER_REVIEW_REQUIRED" in _meaning_differences(annotation, mutated, nodes)[0]


def test_p04_corrupt_modifier_support_not_hidden_by_valid_operative_citation():
    packet, annotation, nodes = _mechanical_packet()
    packet["semanticGraph"]["claims"][1]["sourceSupport"][0]["contentSha256"] = "0" * 64
    pred = _project_packet(packet)[0]
    assert "CHAIN_CONTEXT_SUPPORT_INVALID" in _meaning_differences(annotation, pred, nodes)[0]


@pytest.mark.parametrize("mutation", ["extra-row", "extra-binding", "duplicate-binding"])
def test_p04_surplus_modifier_binding_is_not_a_valid_closure(mutation):
    packet, _, _ = _mechanical_packet()
    req = packet["legalRequirements"][0]
    if mutation == "extra-row":
        req["qualifiers"].append("unrelated qualifier")
    elif mutation == "extra-binding":
        req["qualifiers"].append("unrelated qualifier")
        req["claimBindings"].append({"claimId": "unrelated", "role": "QUALIFIER", "index": 1})
    else:
        req["claimBindings"].append(copy.deepcopy(req["claimBindings"][1]))
    assert "CHAIN_MODIFIER_BINDING_EXCESS" in _project_packet(packet)[0]["chainErrors"]


def test_p04_historical_annotation_without_qualifiers_stays_backward_compatible():
    packet, annotation, nodes = _mechanical_packet()
    del annotation["qualifiers"]
    pred = _project_packet(packet)[0]
    assert "QUALIFIER_REVIEW_REQUIRED" not in _meaning_differences(annotation, pred, nodes)[0]
