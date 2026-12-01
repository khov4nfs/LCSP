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
    source["references"] = [
        {
            "referenceId": ref_id,
            "legalSourceVersionId": gold["legalSourceVersionId"],
            "fromNodeId": n10["nodeId"],
            "toNodeId": n19["nodeId"],
            "resolutionState": "RESOLVED",
        }
    ]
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
    projected = _project_packet(packet, source=source)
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

    # 5. Different operative object -> CHAIN_PROPOSITION_DRIFT surfaced in public report & actions group
    diff_obj = copy.deepcopy(packet)
    diff_obj["legalRequirements"][0]["operativePropositions"][0]["object"] = "tài liệu nội bộ"
    p10_obj = next(p for p in _project_packet(diff_obj, source=source) if p["predId"] == "claim-art10")
    assert "CHAIN_PROPOSITION_DRIFT" in p10_obj["chainErrors"]
    diff_obj_report = evaluate_xtrareg_chain(gold, source, diff_obj)
    assert diff_obj_report["splits"]["ALL"]["relationFidelityDiagnostics"]["errorCounts"]["actions"] >= 1
    assert any(
        "CHAIN_PROPOSITION_DRIFT" in row["errorCodes"]
        for row in diff_obj_report["failedCases"]
    )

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


def test_p04_reference_accounting_reconciliation_and_non_operative_context():
    """P1-1 (93a06bc): Reconcile referenceAccounting in both directions, validate exact
    referring/target locators, allow valid non-operative context closure, and mark
    unavailable source reference inventory as unverified."""
    gold, source, nodes, packet = _shared_vn_packet(mode="FULL_PREPARATION")
    ref_id = packet["semanticGraph"]["referenceAccounting"][0]["referenceId"]

    # 1. Deleted material edge while retaining referenceAccounting -> CHAIN_REFERENCE_DEPENDENCY_UNRESOLVED
    deleted_edge = copy.deepcopy(packet)
    deleted_edge["semanticGraph"]["relations"] = [
        r for r in deleted_edge["semanticGraph"]["relations"] if r["relationId"] != "rel-cross-10-19"
    ]
    p10_del = next(p for p in _project_packet(deleted_edge, source=source) if p["predId"] == "claim-art10")
    assert "CHAIN_REFERENCE_DEPENDENCY_UNRESOLVED" in p10_del["chainErrors"]
    assert any(d["unresolvedReason"] == "MISSING_MATERIAL_EDGE" for d in p10_del["referenceDependencies"])

    # 2. Wrong existing operative target (valid claim & span at art-11, but ref points to art-19) -> unresolved
    n11 = nodes["91-2025-QH15::art-11::cl-1"]
    s11 = _span_for(n11, "trước khi thu thập")
    wrong_target = copy.deepcopy(packet)
    wrong_target["semanticGraph"]["claims"].append({
        "claimId": "claim-wrong-op",
        "claimType": "PERMISSION",
        "state": "RELEVANT",
        "semanticAuthority": "LEGAL_NORMATIVE",
        "sourceNodeIds": [n11["nodeId"]],
        "sourceSupport": [s11],
        "operative": {"actor": "X", "modality": "PERMISSION", "action": "Y", "object": "Z"},
        "statement": "Y",
    })
    wrong_target["semanticGraph"]["relations"][0]["toClaimId"] = "claim-wrong-op"
    p10_wrong = next(p for p in _project_packet(wrong_target, source=source) if p["predId"] == "claim-art10")
    assert "CHAIN_REFERENCE_DEPENDENCY_UNRESOLVED" in p10_wrong["chainErrors"]
    assert any(d["unresolvedReason"] == "WRONG_TARGET_LOCATOR" for d in p10_wrong["referenceDependencies"])

    # 3. Missing referenceId or empty referenceAccounting -> unresolved
    no_ref_id = copy.deepcopy(packet)
    no_ref_id["semanticGraph"]["relations"][0]["referenceId"] = None
    p10_no_ref = next(p for p in _project_packet(no_ref_id, source=source) if p["predId"] == "claim-art10")
    assert "CHAIN_REFERENCE_DEPENDENCY_UNRESOLVED" in p10_no_ref["chainErrors"]

    empty_acct = copy.deepcopy(packet)
    empty_acct["semanticGraph"]["referenceAccounting"] = []
    p10_empty_acct = next(p for p in _project_packet(empty_acct, source=source) if p["predId"] == "claim-art10")
    assert "CHAIN_REFERENCE_DEPENDENCY_UNRESOLVED" in p10_empty_acct["chainErrors"]

    # 4. Valid non-operative context reference (CROSS_REFERENCE -> CONTEXT claim) must NOT trigger false positive
    ctx_packet = copy.deepcopy(packet)
    n19 = nodes["91-2025-QH15::art-19::cl-1::pt-a"]
    s19 = _span_for(n19, "không cần sự đồng ý")
    ctx_ref_id = sha256(b"ref-art10-to-ctx19").hexdigest()
    source_with_ctx = copy.deepcopy(source)
    source_with_ctx["references"].append({
        "referenceId": ctx_ref_id,
        "legalSourceVersionId": gold["legalSourceVersionId"],
        "fromNodeId": "91-2025-QH15::art-10::cl-1",
        "toNodeId": n19["nodeId"],
        "resolutionState": "RESOLVED",
    })
    ctx_packet["semanticGraph"]["claims"].append({
        "claimId": "claim-ctx-19",
        "claimType": "CONTEXT",
        "state": "RELEVANT",
        "semanticAuthority": "CONTEXT",
        "sourceNodeIds": [n19["nodeId"]],
        "sourceSupport": [s19],
        "statement": "không cần sự đồng ý",
    })
    ctx_packet["semanticGraph"]["relations"].append({
        "relationId": "rel-ctx-10-19",
        "kind": "CROSS_REFERENCE",
        "fromClaimId": "claim-art10",
        "toClaimId": "claim-ctx-19",
        "referenceId": ctx_ref_id,
    })
    ctx_packet["semanticGraph"]["referenceAccounting"].append({
        "referenceId": ctx_ref_id,
        "material": True,
        "relationIds": ["rel-ctx-10-19"],
        "nonMaterialReason": None,
    })
    p10_ctx = next(p for p in _project_packet(ctx_packet, source=source_with_ctx) if p["predId"] == "claim-art10")
    assert "CHAIN_REFERENCE_DEPENDENCY_UNRESOLVED" not in p10_ctx["chainErrors"]

    # 5. Unavailable source reference inventory -> unverified rather than claiming resolved;
    #    candidate-supplied semanticGraph.references must NEVER be treated as source authority.
    no_inv_source = copy.deepcopy(source)
    no_inv_source.pop("references", None)
    forged_pkt = copy.deepcopy(packet)
    forged_pkt["semanticGraph"]["references"] = copy.deepcopy(source["references"])
    p10_unverified = next(p for p in _project_packet(forged_pkt, source=no_inv_source) if p["predId"] == "claim-art10")
    assert p10_unverified["referenceDependencies"][0]["resolved"] is False
    assert p10_unverified["referenceDependencies"][0]["unresolvedReason"] == "UNVERIFIED_SOURCE_REFERENCE_INVENTORY"
    unverified_report = evaluate_xtrareg_chain(gold, no_inv_source, forged_pkt)
    assert unverified_report["referenceInventoryStatus"] == "UNVERIFIED_SOURCE_REFERENCE_INVENTORY"

    # 6. Simultaneous deletion of BOTH material relation edge AND referenceAccounting row
    #    must still be caught against pinned source["references"].
    both_deleted = copy.deepcopy(packet)
    both_deleted["semanticGraph"]["relations"] = [
        r for r in both_deleted["semanticGraph"]["relations"] if r["relationId"] != "rel-cross-10-19"
    ]
    both_deleted["semanticGraph"]["referenceAccounting"] = []
    p10_both_del = next(p for p in _project_packet(both_deleted, source=source) if p["predId"] == "claim-art10")
    assert "CHAIN_REFERENCE_DEPENDENCY_UNRESOLVED" in p10_both_del["chainErrors"]
    assert any(d["unresolvedReason"] == "MISSING_SOURCE_REFERENCE_ACCOUNTING" for d in p10_both_del["referenceDependencies"])

    # 7. Context closure unverified status is explicitly recorded, not silently omitted
    p10_ctx_unverified = next(p for p in _project_packet(ctx_packet, source=no_inv_source) if p["predId"] == "claim-art10")
    assert p10_ctx_unverified["contextReferenceVerification"] == "UNVERIFIED_SOURCE_REFERENCE_INVENTORY"

    # 8. Symmetric optional referenceDependencies gold comparison catches extra observed refs
    ann = {
        "action": "xử lý dữ liệu cá nhân theo quy định",
        "applicability": {"mode": "UNCONDITIONAL", "conditions": []},
        "exceptions": [],
        "referenceDependencies": [],
        "citation": {"sourceNodeIds": ["91-2025-QH15::art-10::cl-1"], "sourceQuote": "trừ trường hợp quy định tại Điều 19"},
    }
    p10_valid = next(p for p in _project_packet(packet, source=source) if p["predId"] == "claim-art10")
    assert "REFERENCE_DEPENDENCY_REVIEW_REQUIRED" in _meaning_differences(ann, p10_valid, nodes)[0]


def test_p04_controlled_baseline_vs_candidate_same_workflow():
    """P1-2 (93a06bc): Controlled baseline/candidate comparison binds exact source/output hashes,
    model/settings parity, currency, finite nonnegative usage, and downgrades unverified comparisons."""
    from evals.run_manifest import stable_hash

    gold, source, _, baseline = _shared_vn_packet(mode="FULL_PREPARATION")
    candidate = copy.deepcopy(baseline)
    src_hash = stable_hash(source)
    b_out_hash = stable_hash(baseline)
    c_out_hash = stable_hash(candidate)

    def _valid_manifest(out_hash: str, prompt_sha: str, currency: str = "USD", cost: float = 0.01):
        return {
            "modelId": "gemini-test",
            "model": {"modelId": "gemini-test", "temperature": 0.0},
            "sourcePins": {
                "legalSourceVersionId": gold["legalSourceVersionId"],
                "manifestSha256": source["manifestSha256"],
                "sourceSha256": src_hash,
            },
            "outputSha256": out_hash,
            "promptSha256": prompt_sha,
            "skillSha256": "b" * 64,
            "usage": {
                "physicalAttempts": 1,
                "failedAttempts": 0,
                "inputTokens": 100,
                "cachedInputTokens": 0,
                "outputTokens": 50,
                "providerCost": cost,
                "costCurrency": currency,
            },
        }

    # 1. Positive bound offline receipt -> CONTROLLED_DIAGNOSTIC_ELIGIBLE + PROMPT_OR_SKILL_CHANGED
    paired = compare_xtrareg_baseline_vs_candidate(
        gold,
        source,
        baseline,
        candidate,
        baseline_manifest=_valid_manifest(b_out_hash, "a" * 64, cost=0.01),
        candidate_manifest=_valid_manifest(c_out_hash, "c" * 64, cost=0.012),
        unresolved_questions=["Verify effective date and art-19/art-22 legal scope with independent counsel."],
    )
    assert paired["schemaVersion"] == "XTRAREG_BASELINE_COMPARISON_V1"
    assert paired["workflowMode"] == "FULL_PREPARATION"
    assert paired["controlledComparisonStatus"] == "CONTROLLED_DIAGNOSTIC_ELIGIBLE"
    assert paired["controlledComparisonReasons"] == []
    assert paired["interventionStatus"] == "PROMPT_OR_SKILL_CHANGED"
    assert paired["usageComparability"] == "COMPARABLE"
    assert paired["costProvenanceStatus"] == "SUPPLIED_UNVERIFIED"
    assert paired["executionVerificationStatus"] == "METADATA_BOUND_DIAGNOSTIC_NOT_VERIFIED_EXECUTION"
    assert paired["usageDelta"]["providerCost"] == pytest.approx(0.002)
    assert paired["diagnosticOnly"] is True
    assert paired["promotable"] is False
    assert paired["semanticGainClaimed"] is False

    # 1b. Missing both model/modelConfig dicts (None == None) -> MUST downgrade to UNCONTROLLED_DIAGNOSTIC_ONLY
    b_no_cfg = _valid_manifest(b_out_hash, "a" * 64)
    c_no_cfg = _valid_manifest(c_out_hash, "c" * 64)
    b_no_cfg.pop("model")
    c_no_cfg.pop("model")
    res_no_cfg = compare_xtrareg_baseline_vs_candidate(
        gold, source, baseline, candidate,
        baseline_manifest=b_no_cfg,
        candidate_manifest=c_no_cfg,
    )
    assert res_no_cfg["controlledComparisonStatus"] == "UNCONTROLLED_DIAGNOSTIC_ONLY"
    assert "CONTROLLED_MODEL_CONFIG_MISSING" in res_no_cfg["controlledComparisonReasons"]

    # 1c. Incomplete usage -> INCOMPLETE_USAGE, suppresses providerCost delta, and downgrades
    b_inc_u = _valid_manifest(b_out_hash, "a" * 64)
    c_inc_u = _valid_manifest(c_out_hash, "c" * 64)
    b_inc_u["usage"] = {"costCurrency": "USD", "inputTokens": 100}
    res_inc_u = compare_xtrareg_baseline_vs_candidate(
        gold, source, baseline, candidate,
        baseline_manifest=b_inc_u,
        candidate_manifest=c_inc_u,
    )
    assert res_inc_u["controlledComparisonStatus"] == "UNCONTROLLED_DIAGNOSTIC_ONLY"
    assert res_inc_u["usageComparability"] == "INCOMPLETE_USAGE"
    assert "CONTROLLED_USAGE_INCOMPLETE" in res_inc_u["controlledComparisonReasons"]
    assert res_inc_u["usageDelta"]["providerCost"] is None

    # 1d. Missing usage -> MISSING_USAGE (N/A) and costProvenanceStatus == NOT_SUPPLIED
    b_no_u = _valid_manifest(b_out_hash, "a" * 64)
    c_no_u = _valid_manifest(c_out_hash, "c" * 64)
    b_no_u.pop("usage")
    c_no_u.pop("usage")
    res_no_u = compare_xtrareg_baseline_vs_candidate(
        gold, source, baseline, candidate,
        baseline_manifest=b_no_u,
        candidate_manifest=c_no_u,
    )
    assert res_no_u["usageComparability"] == "MISSING_USAGE"
    assert res_no_u["costProvenanceStatus"] == "NOT_SUPPLIED"
    assert res_no_u["usageDelta"]["providerCost"] is None

    # 1e. Syntactically valid nonexistent 64-char receipt hashes must NEVER claim VERIFIED_RECEIPT
    b_fake_rcpt = _valid_manifest(b_out_hash, "a" * 64)
    c_fake_rcpt = _valid_manifest(c_out_hash, "c" * 64)
    b_fake_rcpt["billingReconciliation"] = {
        "providerUsageReceiptSha256": "1" * 64,
        "billingReceiptSha256": "2" * 64,
    }
    c_fake_rcpt["billingReconciliation"] = {
        "providerUsageReceiptSha256": "3" * 64,
        "billingReceiptSha256": "4" * 64,
    }
    res_fake_rcpt = compare_xtrareg_baseline_vs_candidate(
        gold, source, baseline, candidate,
        baseline_manifest=b_fake_rcpt,
        candidate_manifest=c_fake_rcpt,
    )
    assert res_fake_rcpt["costProvenanceStatus"] == "RECEIPT_HASHES_DECLARED_UNVERIFIED"
    assert res_fake_rcpt["costProvenanceStatus"] != "VERIFIED_RECEIPT"

    # 2. Wrong snapshot/source hash -> downgraded to UNCONTROLLED_DIAGNOSTIC_ONLY
    bad_src_m = _valid_manifest(c_out_hash, "c" * 64)
    bad_src_m["sourcePins"]["sourceSha256"] = "0" * 64
    res_bad_src = compare_xtrareg_baseline_vs_candidate(
        gold, source, baseline, candidate,
        baseline_manifest=_valid_manifest(b_out_hash, "a" * 64),
        candidate_manifest=bad_src_m,
    )
    assert res_bad_src["controlledComparisonStatus"] == "UNCONTROLLED_DIAGNOSTIC_ONLY"
    assert "CONTROLLED_SOURCE_PIN_MISMATCH" in res_bad_src["controlledComparisonReasons"]

    # 3. Wrong output hash -> downgraded
    bad_out_m = _valid_manifest("f" * 64, "c" * 64)
    res_bad_out = compare_xtrareg_baseline_vs_candidate(
        gold, source, baseline, candidate,
        baseline_manifest=_valid_manifest(b_out_hash, "a" * 64),
        candidate_manifest=bad_out_m,
    )
    assert res_bad_out["controlledComparisonStatus"] == "UNCONTROLLED_DIAGNOSTIC_ONLY"
    assert "CONTROLLED_OUTPUT_HASH_MISMATCH" in res_bad_out["controlledComparisonReasons"]

    # 4. Mismatched model settings -> downgraded
    bad_cfg_m = _valid_manifest(c_out_hash, "c" * 64)
    bad_cfg_m["model"]["temperature"] = 0.7
    res_bad_cfg = compare_xtrareg_baseline_vs_candidate(
        gold, source, baseline, candidate,
        baseline_manifest=_valid_manifest(b_out_hash, "a" * 64),
        candidate_manifest=bad_cfg_m,
    )
    assert res_bad_cfg["controlledComparisonStatus"] == "UNCONTROLLED_DIAGNOSTIC_ONLY"
    assert "CONTROLLED_MODEL_OR_SETTINGS_MISMATCH" in res_bad_cfg["controlledComparisonReasons"]

    # 5. Mismatched currency -> suppresses providerCost delta and downgrades
    res_bad_cur = compare_xtrareg_baseline_vs_candidate(
        gold, source, baseline, candidate,
        baseline_manifest=_valid_manifest(b_out_hash, "a" * 64, currency="USD"),
        candidate_manifest=_valid_manifest(c_out_hash, "c" * 64, currency="EUR"),
    )
    assert res_bad_cur["controlledComparisonStatus"] == "UNCONTROLLED_DIAGNOSTIC_ONLY"
    assert res_bad_cur["usageComparability"] == "INCOMPARABLE_CURRENCY"
    assert res_bad_cur["usageDelta"]["providerCost"] is None

    # 6. Missing manifests -> UNCONTROLLED_DIAGNOSTIC_ONLY
    res_missing = compare_xtrareg_baseline_vs_candidate(gold, source, baseline, candidate)
    assert res_missing["controlledComparisonStatus"] == "UNCONTROLLED_DIAGNOSTIC_ONLY"
    assert "CONTROLLED_MANIFEST_MISSING" in res_missing["controlledComparisonReasons"]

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
