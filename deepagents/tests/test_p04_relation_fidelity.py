"""P04 source integrity and mutation controls; no inferred legal gold."""
from __future__ import annotations

import copy
import json
from hashlib import sha256
from pathlib import Path

import pytest

from rule_set_preparation.xtrareg_eval import (
    _meaning_differences,
    _project_packet,
    compare_xtrareg_baseline_vs_candidate,
    evaluate_xtrareg_chain,
)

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


def _span_for(node: dict, quote: str) -> dict:
    """Build a canonical UTF-16 support span for an exact substring of a pinned node."""
    text = node["text"]
    start = len(text[:text.index(quote)].encode("utf-16-le")) // 2
    end = start + len(quote.encode("utf-16-le")) // 2
    return {
        "nodeId": node["nodeId"],
        "startOffset": start,
        "endOffset": end,
        "contentSha256": sha256(quote.encode("utf-8")).hexdigest(),
    }


def _shared_vn_packet(mode: str = "FULL_PREPARATION"):
    """Build a structural LEGAL_GRAPH_V3 shared packet against pinned VN Công báo nodes."""
    gold = _load("xtrareg_vn_cong_bao_v1_gold.json")
    source = _load("xtrareg_vn_cong_bao_v1_source.json")
    nodes = {row["nodeId"]: row for row in source["nodes"]}

    # Use art-10::cl-1 (referring) -> art-19::cl-1::pt-a (target) and art-20::cl-3 -> art-22::cl-1
    n10 = nodes["91-2025-QH15::art-10::cl-1"]
    n19 = nodes["91-2025-QH15::art-19::cl-1::pt-a"]
    n11 = nodes["91-2025-QH15::art-11::cl-1"]

    s10 = _span_for(n10, "trừ trường hợp quy định tại Điều 19")
    s19 = _span_for(n19, "không cần sự đồng ý")
    s11 = _span_for(n11, "trước khi thu thập")

    op_10 = {
        "actor": "Bên xử lý dữ liệu",
        "modality": "PERMISSION",
        "action": "xử lý dữ liệu cá nhân theo quy định",
        "object": "dữ liệu cá nhân",
    }
    op_19 = {
        "actor": "Bên kiểm soát dữ liệu",
        "modality": "PERMISSION",
        "action": "xử lý dữ liệu cá nhân không cần sự đồng ý",
        "object": "dữ liệu cá nhân",
    }
    claims = [
        {
            "claimId": "claim-art10",
            "claimType": "PERMISSION",
            "state": "RELEVANT",
            "semanticAuthority": "LEGAL_NORMATIVE",
            "sourceNodeIds": [n10["nodeId"]],
            "sourceSupport": [s10],
            "operative": op_10,
            "statement": op_10["action"],
        },
        {
            "claimId": "claim-art19",
            "claimType": "PERMISSION",
            "state": "RELEVANT",
            "semanticAuthority": "LEGAL_NORMATIVE",
            "sourceNodeIds": [n19["nodeId"]],
            "sourceSupport": [s19],
            "operative": op_19,
            "statement": op_19["action"],
        },
        {
            "claimId": "claim-timing-11",
            "claimType": "TEMPORAL_RULE",
            "state": "RELEVANT",
            "semanticAuthority": "LEGAL_NORMATIVE",
            "sourceNodeIds": [n11["nodeId"]],
            "sourceSupport": [s11],
            "statement": "trước khi thu thập",
        },
    ]
    ref_id = sha256(b"ref-art10-to-art19").hexdigest()
    relations = [
        {
            "relationId": "rel-cross-10-19",
            "kind": "CROSS_REFERENCE",
            "fromClaimId": "claim-art10",
            "toClaimId": "claim-art19",
            "referenceId": ref_id,
        },
        {
            "relationId": "rel-temp-11-10",
            "kind": "TEMPORALLY_APPLIES_TO",
            "fromClaimId": "claim-timing-11",
            "toClaimId": "claim-art10",
            "referenceId": None,
        },
    ]
    req_10 = {
        "legalRequirementId": "req-art10",
        "operativePropositions": [copy.deepcopy(op_10)],
        "claimBindings": [
            {"claimId": "claim-art10", "role": "OPERATIVE_PROPOSITION", "index": 0},
            {"claimId": "claim-timing-11", "role": "QUALIFIER", "index": 0},
        ],
        "applicabilityMode": "UNCONDITIONAL",
        "applicabilityConditions": [],
        "qualifiers": ["trước khi thu thập"],
        "exceptions": [],
        "coverage": {"state": "COVERED_BY_ASSESSMENT_RULES"},
    }
    req_19 = {
        "legalRequirementId": "req-art19",
        "operativePropositions": [copy.deepcopy(op_19)],
        "claimBindings": [{"claimId": "claim-art19", "role": "OPERATIVE_PROPOSITION", "index": 0}],
        "applicabilityMode": "UNCONDITIONAL",
        "applicabilityConditions": [],
        "qualifiers": [],
        "exceptions": [],
        "coverage": {"state": "NON_ASSESSABLE"},
    }
    rules = [
        {
            "assessmentRuleId": "rule-art10",
            "legalRequirementIds": ["req-art10"],
            "criteria": [{"criterionId": "crit-1", "legalRequirementIds": ["req-art10"]}],
        }
    ]
    packet = {
        "mode": mode,
        "semanticGraph": {
            "contractVersion": "LEGAL_GRAPH_V3",
            "legalSourceVersionId": gold["legalSourceVersionId"],
            "claims": claims,
            "relations": relations,
            "referenceAccounting": [
                {
                    "referenceId": ref_id,
                    "material": True,
                    "relationIds": ["rel-cross-10-19"],
                    "nonMaterialReason": None,
                }
            ],
        },
        "legalRequirements": [req_10, req_19],
        "assessmentRules": rules,
    }
    return gold, source, nodes, packet


@pytest.mark.parametrize("mode", ["FULL_PREPARATION", "DIRECT_DRAFT"])
def test_p04_shared_packet_relation_fidelity_end_to_end_both_modes(mode):
    """P1-2/P1-3: Both modes use the shared LEGAL_GRAPH_V3 packet and expose referenceDependencies,
    object drift, reversed/dropped relations, mixed-stage leakage, rule linkage, and unmatched context."""
    gold, source, _, packet = _shared_vn_packet(mode=mode)

    # 1. Baseline valid VN diagnostic run: SEEDED_UNREVIEWED is admitted for diagnostic scoring only.
    report = evaluate_xtrareg_chain(gold, source, packet)
    assert report["mode"] == mode
    assert report["passedCriticalGate"] is False
    assert report["diagnosticOnly"] is True
    assert report["promotable"] is False
    assert "XTRAREG_GOLD_SEEDED_UNREVIEWED_ACCEPTANCE_BLOCKED" in report["acceptanceWarnings"]
    # Unannotated temporalState must report None (N/A) rather than 0.
    assert report["splits"]["ALL"]["relationFidelityDiagnostics"]["errorCounts"]["temporalState"] is None

    # 2. Projected packet must expose closureRelationIds and referenceDependencies with referring/target support.
    projected = _project_packet(packet)
    p10 = next(p for p in projected if p["predId"] == "claim-art10")
    assert "rel-cross-10-19" in p10["closureRelationIds"]
    assert len(p10["referenceDependencies"]) == 1
    dep = p10["referenceDependencies"][0]
    assert dep["resolved"] is True
    assert dep["referringSupport"]["sourceNodeIds"] == ["91-2025-QH15::art-10::cl-1"]
    assert dep["targetSupport"]["sourceNodeIds"] == ["91-2025-QH15::art-19::cl-1::pt-a"]

    # 3. Wrong/missing reference target -> CHAIN_REFERENCE_DEPENDENCY_UNRESOLVED
    bad_ref = copy.deepcopy(packet)
    bad_ref["semanticGraph"]["relations"][0]["toClaimId"] = "claim-missing"
    p10_bad_ref = next(p for p in _project_packet(bad_ref) if p["predId"] == "claim-art10")
    assert "CHAIN_REFERENCE_DEPENDENCY_UNRESOLVED" in p10_bad_ref["chainErrors"]

    # 4. Reversed typed relation (TEMPORALLY_APPLIES_TO reversed) -> drops timing from closure & triggers excess
    reversed_rel = copy.deepcopy(packet)
    reversed_rel["semanticGraph"]["relations"][1] = {
        "relationId": "rel-temp-11-10",
        "kind": "TEMPORALLY_APPLIES_TO",
        "fromClaimId": "claim-art10",
        "toClaimId": "claim-timing-11",
        "referenceId": None,
    }
    p10_rev = next(p for p in _project_packet(reversed_rel) if p["predId"] == "claim-art10")
    assert "CHAIN_MODIFIER_BINDING_EXCESS" in p10_rev["chainErrors"]

    # 5. Different operative object -> CHAIN_PROPOSITION_DRIFT
    diff_obj = copy.deepcopy(packet)
    diff_obj["legalRequirements"][0]["operativePropositions"][0]["object"] = "tài liệu nội bộ"
    p10_obj = next(p for p in _project_packet(diff_obj) if p["predId"] == "claim-art10")
    assert "CHAIN_PROPOSITION_DRIFT" in p10_obj["chainErrors"]

    # 6. Mixed-stage modifier leakage (unrelated qualifier bound) -> CHAIN_MODIFIER_BINDING_EXCESS
    leak = copy.deepcopy(packet)
    leak["legalRequirements"][0]["qualifiers"].append("leaked stage qualifier")
    leak["legalRequirements"][0]["claimBindings"].append({"claimId": "claim-leaked", "role": "QUALIFIER", "index": 1})
    p10_leak = next(p for p in _project_packet(leak) if p["predId"] == "claim-art10")
    assert "CHAIN_MODIFIER_BINDING_EXCESS" in p10_leak["chainErrors"]

    # 7. Rule linkage invalid -> CHAIN_RULE_CRITERION_BINDING_INVALID
    bad_rule = copy.deepcopy(packet)
    bad_rule["assessmentRules"][0]["criteria"][0]["legalRequirementIds"] = ["req-other"]
    p10_rule = next(p for p in _project_packet(bad_rule) if p["predId"] == "claim-art10")
    assert "CHAIN_RULE_CRITERION_BINDING_INVALID" in p10_rule["chainErrors"]

    # 8. Unmatched grounded prediction with invalid contextSupport -> CHAIN_CONTEXT_SUPPORT_INVALID flagged
    #    while citationIntegrityRate remains operative-only!
    bad_ctx = copy.deepcopy(packet)
    bad_ctx["semanticGraph"]["claims"][2]["sourceSupport"][0]["contentSha256"] = "0" * 64
    # Attach the corrupt context claim to claim-art19 (which is unmatched in VN gold).
    bad_ctx["semanticGraph"]["relations"][1]["toClaimId"] = "claim-art19"
    bad_ctx["legalRequirements"][0]["qualifiers"] = []
    bad_ctx["legalRequirements"][0]["claimBindings"] = [
        {"claimId": "claim-art10", "role": "OPERATIVE_PROPOSITION", "index": 0},
    ]
    bad_ctx["legalRequirements"][1]["qualifiers"] = ["trước khi thu thập"]
    bad_ctx["legalRequirements"][1]["claimBindings"].append(
        {"claimId": "claim-timing-11", "role": "QUALIFIER", "index": 0},
    )
    ctx_report = evaluate_xtrareg_chain(gold, source, bad_ctx)
    assert ctx_report["splits"]["ALL"]["criticalErrorCounts"]["CHAIN_CONTEXT_SUPPORT_INVALID"] >= 1
    assert any(
        row["classification"] == "UNMATCHED_GROUNDED_PREDICTION"
        and "CHAIN_CONTEXT_SUPPORT_INVALID" in row["errorCodes"]
        for row in ctx_report["failedCases"]
        if row["obligationId"] == "claim-art19"
    )
    # Operative predictions are still grounded -> citationIntegrityRate == 1.0
    assert ctx_report["splits"]["ALL"]["metrics"]["citationIntegrityRate"] == 1.0


def test_p04_controlled_baseline_vs_candidate_same_workflow():
    """P1-3: Controlled baseline/candidate comparison of the same workflow binds manifest/model/prompt/skill,
    rejects cross-mode comparison, and keeps SEEDED_UNREVIEWED non-promotable."""
    gold, source, _, baseline = _shared_vn_packet(mode="FULL_PREPARATION")
    candidate = copy.deepcopy(baseline)
    baseline_manifest = {
        "modelId": "gemini-test",
        "promptSha256": "a" * 64,
        "skillSha256": "b" * 64,
        "usage": {"inputTokens": 100, "outputTokens": 50, "providerCost": 0.01},
    }
    candidate_manifest = {
        "modelId": "gemini-test",
        "promptSha256": "c" * 64,
        "skillSha256": "b" * 64,
        "usage": {"inputTokens": 120, "outputTokens": 60, "providerCost": 0.012},
    }

    paired = compare_xtrareg_baseline_vs_candidate(
        gold,
        source,
        baseline,
        candidate,
        baseline_manifest=baseline_manifest,
        candidate_manifest=candidate_manifest,
        unresolved_questions=["Verify effective date and art-19/art-22 legal scope with independent counsel."],
    )
    assert paired["schemaVersion"] == "XTRAREG_BASELINE_COMPARISON_V1"
    assert paired["workflowMode"] == "FULL_PREPARATION"
    assert paired["diagnosticOnly"] is True
    assert paired["promotable"] is False
    assert paired["semanticGainClaimed"] is False
    assert paired["manifests"]["baseline"]["promptSha256"] == "a" * 64
    assert paired["manifests"]["candidate"]["promptSha256"] == "c" * 64
    assert paired["usageDelta"]["inputTokens"] == 20
    assert len(paired["unresolvedQuestions"]) == 1

    # Cross-mode comparison must fail closed (DD-vs-Full is not a pre/post instruction comparison).
    dd_candidate = copy.deepcopy(baseline)
    dd_candidate["mode"] = "DIRECT_DRAFT"
    with pytest.raises(ValueError, match="XTRAREG_WORKFLOW_MODE_MISMATCH"):
        compare_xtrareg_baseline_vs_candidate(gold, source, baseline, dd_candidate)


def test_p04_eval_cli_vn_diagnostic_route(tmp_path, capsys):
    """P1-3: eval_cli admits official VN source + SEEDED_UNREVIEWED gold for diagnostic
    baseline-vs-candidate scoring without --allow-archived-diagnostic and stays non-promotable."""
    from rule_set_preparation.eval_cli import main as eval_cli_main

    _, _, _, baseline = _shared_vn_packet(mode="FULL_PREPARATION")
    candidate = copy.deepcopy(baseline)
    b_path = tmp_path / "baseline.json"
    c_path = tmp_path / "candidate.json"
    bm_path = tmp_path / "baseline_manifest.json"
    cm_path = tmp_path / "candidate_manifest.json"
    b_path.write_text(json.dumps(baseline), encoding="utf-8")
    c_path.write_text(json.dumps(candidate), encoding="utf-8")
    bm_path.write_text(json.dumps({"modelId": "gemini-test", "promptSha256": "a" * 64}), encoding="utf-8")
    cm_path.write_text(json.dumps({"modelId": "gemini-test", "promptSha256": "b" * 64}), encoding="utf-8")

    rc = eval_cli_main([
        "--xtrareg-gold", str(FIXTURES / "xtrareg_vn_cong_bao_v1_gold.json"),
        "--xtrareg-source", str(FIXTURES / "xtrareg_vn_cong_bao_v1_source.json"),
        "--xtrareg-baseline", str(b_path),
        "--xtrareg-candidate", str(c_path),
        "--xtrareg-baseline-manifest", str(bm_path),
        "--xtrareg-candidate-manifest", str(cm_path),
    ])
    assert rc == 2
    out = json.loads(capsys.readouterr().out)
    assert out["schemaVersion"] == "XTRAREG_BASELINE_COMPARISON_V1"
    assert out["sourceAdmission"]["passed"] is True
    assert out["diagnosticOnly"] is True
    assert out["promotable"] is False
    assert out["reviewedEvidenceGate"]["status"] == "BLOCKED"
    assert "XTRAREG_GOLD_SEEDED_UNREVIEWED_ACCEPTANCE_BLOCKED" in out["reviewedEvidenceGate"]["blockingReasons"]
