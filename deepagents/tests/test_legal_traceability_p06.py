"""P06 Legal Requirements Traceability tests on official Vietnamese Công báo corpus (lcsp-402-vn-cong-bao-v1)."""

from __future__ import annotations

from hashlib import sha256
import json
from types import SimpleNamespace

import pytest

from evals.cli import main as cli_main
from evals.legal_retrieval import ReviewReceipt
from evals.legal_traceability import (
    FIXTURE_PATH,
    LegalTraceabilityDataset,
    TraceabilityMappingPrediction,
    _build_verified_citation_from_gold,
    build_traceability_prompt,
    evaluate_traceability_predictions,
    run_legal_traceability_benchmark,
    to_prompt_input,
    validate_legal_traceability_dataset,
)
from evals.run_manifest import stable_hash
from evals.source_admission import load_verified_vn_corpus


def test_p06_dataset_meets_ac2_and_rejects_leakage_or_forged_components():
    corpus = load_verified_vn_corpus()
    dataset = LegalTraceabilityDataset.model_validate_json(FIXTURE_PATH.read_bytes())

    assert len(dataset.pairs) >= 30
    assert any(p.split == "DEV" for p in dataset.pairs)
    assert any(p.split == "HOLDOUT" for p in dataset.pairs)
    assert {p.goldLabel for p in dataset.pairs} == {"LINKED", "NOT_LINKED", "AMBIGUOUS"}
    assert validate_legal_traceability_dataset(dataset, corpus=corpus) == []

    # P1-02: No answer-signaling ambiguity wording in requirementText
    for pair in dataset.pairs:
        low = pair.requirementText.lower()
        for marker in ("chưa rõ", "cần làm rõ", "chưa xác định"):
            assert marker not in low

    # Rejects TECHNICAL_GUIDANCE labeled LINKED (AC3)
    bad_tech = dataset.model_copy(
        update={
            "pairs": (
                dataset.pairs[0].model_copy(
                    update={"sourceAuthorityType": "TECHNICAL_GUIDANCE", "goldLabel": "LINKED"}
                ),
                *dataset.pairs[1:],
            )
        }
    )
    assert "P06_AC3_NON_NORMATIVE_LINKED:LT-01" in validate_legal_traceability_dataset(bad_tech, corpus=corpus)

    # Rejects AMBIGUOUS without requiresHumanReview=True (AC3)
    ambig_idx = next(i for i, p in enumerate(dataset.pairs) if p.goldLabel == "AMBIGUOUS")
    bad_ambig_pair = dataset.pairs[ambig_idx].model_copy(update={"requiresHumanReview": False})
    bad_ambig = dataset.model_copy(
        update={"pairs": (*dataset.pairs[:ambig_idx], bad_ambig_pair, *dataset.pairs[ambig_idx + 1 :])}
    )
    assert f"P06_AC3_AMBIGUOUS_WITHOUT_REVIEW_FLAG:{bad_ambig_pair.pairId}" in validate_legal_traceability_dataset(
        bad_ambig, corpus=corpus
    )

    # Rejects forged chunkId / component binding mismatch
    bad_cid = dataset.model_copy(
        update={
            "pairs": (
                dataset.pairs[0].model_copy(
                    update={
                        "candidateSpan": dataset.pairs[0].candidateSpan.model_copy(
                            update={
                                "sourceChunkComponents": (
                                    dataset.pairs[0].candidateSpan.sourceChunkComponents[0].model_copy(
                                        update={"chunkId": "forged::chunk-id"}
                                    ),
                                )
                            }
                        )
                    }
                ),
                *dataset.pairs[1:],
            )
        }
    )
    assert any("P06_COMPONENT_BINDING_MISMATCH" in e for e in validate_legal_traceability_dataset(bad_cid, corpus=corpus))


def test_p06_ac1_and_p1_05_06_missing_rejected_or_identity_mismatched_count_against_full_support():
    corpus = load_verified_vn_corpus()
    dataset = LegalTraceabilityDataset.model_validate_json(FIXTURE_PATH.read_bytes())
    linked_pairs = [p for p in dataset.pairs if p.goldLabel == "LINKED"][:2]
    p0, p1 = linked_pairs[0], linked_pairs[1]
    cite0 = _build_verified_citation_from_gold(p0.candidateSpan, corpus=corpus)
    cite1 = _build_verified_citation_from_gold(p1.candidateSpan, corpus=corpus)

    # One valid prediction, one wrong-manifest prediction -> LINKED recall MUST be 0.5 (not inflated to 1.0)
    valid_p0 = TraceabilityMappingPrediction(
        pairId=p0.pairId,
        requirementId=p0.requirementId,
        citation=cite0,
        predictedLabel="LINKED",
        rationale=f"Grounded in {cite0.documentNumber} {cite0.locator}.",
        confirmedAsLegalBasis=True,
        requiresLegalReview=False,
    )
    wrong_version_p1 = TraceabilityMappingPrediction(
        pairId=p1.pairId,
        requirementId=p1.requirementId,
        citation=cite1.model_copy(update={"manifestSha256": "0" * 64}),
        predictedLabel="LINKED",
        rationale="Valid rationale text.",
        confirmedAsLegalBasis=True,
        requiresLegalReview=False,
    )
    m_ver, _ = evaluate_traceability_predictions(
        pairs=[p0, p1],
        predictions_by_pair={p0.pairId: valid_p0, p1.pairId: wrong_version_p1},
        corpus=corpus,
    )
    assert m_ver["citationValidCount"] == 1
    assert m_ver["invalidCitationCount"] == 1
    assert m_ver["perClass"]["LINKED"]["support"] == 2
    assert m_ver["perClass"]["LINKED"]["recall"] == 0.5
    assert m_ver["accuracy"] == 0.5

    # P1-06: Mismatched requirementId or empty rationale rejected and counted against full support
    wrong_req_p0 = valid_p0.model_copy(update={"requirementId": "REQ-WRONG"})
    empty_rat_p1 = valid_p0.model_copy(
        update={"pairId": p1.pairId, "requirementId": p1.requirementId, "citation": cite1, "rationale": "   "}
    )
    m_id, _ = evaluate_traceability_predictions(
        pairs=[p0, p1],
        predictions_by_pair={p0.pairId: wrong_req_p0, p1.pairId: empty_rat_p1},
        corpus=corpus,
    )
    assert m_id["identityMismatchCount"] == 1
    assert m_id["missingRationaleCount"] == 1
    assert m_id["citationValidCount"] == 0
    assert m_id["perClass"]["LINKED"]["support"] == 2
    assert m_id["perClass"]["LINKED"]["recall"] == 0.0
    assert m_id["accuracy"] == 0.0


def test_p06_ac3_flags_technical_guidance_leakage_and_confirmed_ambiguous():
    corpus = load_verified_vn_corpus()
    dataset = LegalTraceabilityDataset.model_validate_json(FIXTURE_PATH.read_bytes())
    tech_pair = next(p for p in dataset.pairs if p.sourceAuthorityType == "TECHNICAL_GUIDANCE")
    ambig_pair = next(p for p in dataset.pairs if p.goldLabel == "AMBIGUOUS")

    leaked_tech = TraceabilityMappingPrediction(
        pairId=tech_pair.pairId,
        requirementId=tech_pair.requirementId,
        citation=_build_verified_citation_from_gold(tech_pair.candidateSpan, corpus=corpus),
        predictedLabel="LINKED",
        rationale="Incorrectly promoted technical suggestion to normative obligation.",
        confirmedAsLegalBasis=True,
        requiresLegalReview=False,
    )
    confirmed_ambig = TraceabilityMappingPrediction(
        pairId=ambig_pair.pairId,
        requirementId=ambig_pair.requirementId,
        citation=_build_verified_citation_from_gold(ambig_pair.candidateSpan, corpus=corpus),
        predictedLabel="AMBIGUOUS",
        rationale="Ambiguous link.",
        confirmedAsLegalBasis=True,
        requiresLegalReview=False,
    )

    metrics, _ = evaluate_traceability_predictions(
        pairs=[tech_pair, ambig_pair],
        predictions_by_pair={tech_pair.pairId: leaked_tech, ambig_pair.pairId: confirmed_ambig},
        corpus=corpus,
    )
    assert metrics["technicalGuidanceLeakageCount"] == 1
    assert metrics["ambiguousConfirmedAsBasisCount"] == 1
    assert metrics["ac3Passed"] is False


def test_p06_offline_mode_is_diagnostic_only_and_isolated_from_holdout_metadata(tmp_path, capsys):
    dataset = LegalTraceabilityDataset.model_validate_json(FIXTURE_PATH.read_bytes())
    holdout_pair = next(p for p in dataset.pairs if p.split == "HOLDOUT")
    prompt_input = to_prompt_input(holdout_pair, manifest_sha256=dataset.manifestSha256)
    prompt_payload = build_traceability_prompt(prompt_input, prompt_version="PROMPT_TRACEABILITY_V2")

    assert "HOLDOUT" not in prompt_payload["systemPrompt"]
    assert "HOLDOUT" not in prompt_payload["userPrompt"]
    assert "AMBIGUOUS_BOUNDARY" not in prompt_payload["userPrompt"]
    assert holdout_pair.goldRationale not in prompt_payload["userPrompt"]
    assert len(prompt_payload["promptSha256"]) == 64
    assert len(prompt_payload["productionInstructionsSha256"]) == 64

    out_dir = tmp_path / "p06-offline"
    rc = cli_main(["legal-traceability", "--output-dir", str(out_dir), "--overwrite"])
    assert rc == 0
    summary = json.loads(capsys.readouterr().out)
    assert summary["executionMode"] == "OFFLINE_DIAGNOSTIC"
    assert summary["isDiagnosticOnly"] is True
    assert summary["goldReviewPassed"] is False
    assert summary["semanticAcceptancePassed"] is False
    assert summary["promotionAllowed"] is False
    assert summary["acceptanceStatus"] == "BLOCKED_OFFLINE_DIAGNOSTIC_ONLY"

    manifest = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
    pq_bytes = (out_dir / "per_pair_results.jsonl").read_bytes()
    assert manifest["perPairResultsSha256"] == sha256(pq_bytes).hexdigest()
    assert len(manifest["strategyImplementationSha256"]) == 64
    assert len(manifest["productionInstructionsSha256"]) == 64


def test_p06_live_mode_separates_gold_approval_execution_and_promotion(tmp_path):
    dataset = LegalTraceabilityDataset.model_validate_json(FIXTURE_PATH.read_bytes())
    pair_lookup = {p.pairId: p for p in dataset.pairs}

    with pytest.raises(ValueError, match="P06_LIVE_REQUIRES_ALLOW_LIVE"):
        run_legal_traceability_benchmark(tmp_path / "blocked-live", mode="LIVE", allow_live=False)

    class _SimulatedLiveModel:
        def invoke(self, messages):
            sys_msg = messages[0]["content"]
            usr_msg = messages[1]["content"]
            pid = next(line.split(": ", 1)[1] for line in usr_msg.splitlines() if line.startswith("pairId: "))
            pair = pair_lookup[pid]
            if "PROMPT_BASELINE_V1" in sys_msg:
                # Baseline prompt leaks technical guidance and confirms ambiguous links
                pred_label = "LINKED" if pair.sourceAuthorityType != "NORMATIVE_PROVISION" else "LINKED"
                confirmed = True
                rev = False
            else:
                # Candidate V2 prompt respects authority separation and ambiguity
                pred_label = pair.goldLabel
                confirmed = pred_label == "LINKED"
                rev = pred_label == "AMBIGUOUS"
            payload = {
                "pairId": pair.pairId,
                "requirementId": pair.requirementId,
                "predictedLabel": pred_label,
                "documentNumber": pair.candidateSpan.documentNumber,
                "locator": pair.candidateSpan.locator,
                "rationale": f"Verified {pair.candidateSpan.documentNumber} {pair.candidateSpan.locator}.",
                "confirmedAsLegalBasis": confirmed,
                "requiresLegalReview": rev,
            }
            return SimpleNamespace(content=json.dumps(payload, ensure_ascii=False))

    # 1. LIVE on unreviewed gold stays BLOCKED_UNREVIEWED_GOLD
    live_unreviewed = run_legal_traceability_benchmark(
        tmp_path / "live-unreviewed",
        mode="LIVE",
        allow_live=True,
        model_route="simulated-live-test",
        live_model_factory=lambda _route: _SimulatedLiveModel(),
    )
    assert live_unreviewed["executionMode"] == "LIVE"
    assert live_unreviewed["isDiagnosticOnly"] is False
    assert live_unreviewed["goldReviewPassed"] is False
    assert live_unreviewed["promotionAllowed"] is False
    assert live_unreviewed["acceptanceStatus"] == "BLOCKED_UNREVIEWED_GOLD"

    # 2. Reviewed gold + OFFLINE_DIAGNOSTIC still stays BLOCKED_OFFLINE_DIAGNOSTIC_ONLY
    no_receipt = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
    no_receipt.pop("reviewReceipt", None)
    modified_no_receipt = {**no_receipt, "goldApprovalStatus": "INDEPENDENTLY_REVIEWED"}
    content_sha = stable_hash(modified_no_receipt)
    self_signed = dataset.model_copy(
        update={
            "goldApprovalStatus": "INDEPENDENTLY_REVIEWED",
            "reviewReceipt": ReviewReceipt(
                reviewerId="independent-legal-reviewer",
                reviewedAt="2026-11-29T00:00:00Z",
                datasetSha256=content_sha,
            ),
        }
    )
    reviewed_path = tmp_path / "reviewed_p06.json"
    reviewed_path.write_text(self_signed.model_dump_json(indent=2), encoding="utf-8")

    offline_reviewed = run_legal_traceability_benchmark(
        tmp_path / "offline-reviewed",
        dataset_path=reviewed_path,
        trusted_approved_dataset_sha256=content_sha,
        mode="OFFLINE_DIAGNOSTIC",
    )
    assert offline_reviewed["goldReviewPassed"] is True
    assert offline_reviewed["semanticAcceptancePassed"] is False
    assert offline_reviewed["promotionAllowed"] is False
    assert offline_reviewed["acceptanceStatus"] == "BLOCKED_OFFLINE_DIAGNOSTIC_ONLY"

    # 3. LIVE + wrong trusted pin stays BLOCKED_UNTRUSTED_OR_MISSING_REVIEW_RECEIPT
    live_wrong_pin = run_legal_traceability_benchmark(
        tmp_path / "live-wrong-pin",
        dataset_path=reviewed_path,
        trusted_approved_dataset_sha256="0" * 64,
        mode="LIVE",
        allow_live=True,
        model_route="simulated-live-test",
        live_model_factory=lambda _route: _SimulatedLiveModel(),
    )
    assert live_wrong_pin["acceptanceStatus"] == "BLOCKED_UNTRUSTED_OR_MISSING_REVIEW_RECEIPT"
    assert live_wrong_pin["promotionAllowed"] is False

    # 4. LIVE + matching trusted pin + AC3 + HOLDOUT improvement passes READY
    live_ready = run_legal_traceability_benchmark(
        tmp_path / "live-ready",
        dataset_path=reviewed_path,
        trusted_approved_dataset_sha256=content_sha,
        mode="LIVE",
        allow_live=True,
        model_route="simulated-live-test",
        live_model_factory=lambda _route: _SimulatedLiveModel(),
    )
    assert live_ready["goldReviewPassed"] is True
    assert live_ready["semanticAcceptancePassed"] is True
    assert live_ready["promotionAllowed"] is True
    assert live_ready["acceptanceStatus"] == "READY"
