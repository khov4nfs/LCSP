"""P06 Legal Requirements Traceability tests on official Vietnamese Công báo corpus (lcsp-402-vn-cong-bao-v1)."""

from __future__ import annotations

from hashlib import sha256
import json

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


def test_p06_ac1_rejects_wrong_version_wrong_span_and_missing_rationale():
    corpus = load_verified_vn_corpus()
    dataset = LegalTraceabilityDataset.model_validate_json(FIXTURE_PATH.read_bytes())
    p0 = dataset.pairs[0]
    p1 = dataset.pairs[1]
    valid_cite_0 = _build_verified_citation_from_gold(p0.candidateSpan, corpus=corpus)
    valid_cite_1 = _build_verified_citation_from_gold(p1.candidateSpan, corpus=corpus)

    wrong_version = TraceabilityMappingPrediction(
        pairId=p0.pairId,
        requirementId=p0.requirementId,
        citation=valid_cite_0.model_copy(update={"manifestSha256": "0" * 64}),
        predictedLabel=p0.goldLabel,
        rationale="Valid rationale text.",
        confirmedAsLegalBasis=True,
        requiresLegalReview=False,
    )
    empty_rationale = TraceabilityMappingPrediction(
        pairId=p1.pairId,
        requirementId=p1.requirementId,
        citation=valid_cite_1,
        predictedLabel=p1.goldLabel,
        rationale="   ",
        confirmedAsLegalBasis=True,
        requiresLegalReview=False,
    )

    metrics, _ = evaluate_traceability_predictions(
        pairs=[p0, p1],
        predictions_by_pair={p0.pairId: wrong_version, p1.pairId: empty_rationale},
        corpus=corpus,
    )
    assert metrics["citationValidCount"] == 0
    assert metrics["invalidCitationCount"] == 1
    assert metrics["missingRationaleCount"] == 1
    assert metrics["accuracy"] == 0.0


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


def test_p06_prompt_adapter_never_leaks_holdout_and_improves_holdout_metrics(tmp_path, capsys):
    dataset = LegalTraceabilityDataset.model_validate_json(FIXTURE_PATH.read_bytes())
    holdout_pair = next(p for p in dataset.pairs if p.split == "HOLDOUT")
    prompt_payload = build_traceability_prompt(
        holdout_pair, manifest_sha256=dataset.manifestSha256, prompt_version="PROMPT_TRACEABILITY_V2"
    )
    assert "HOLDOUT" not in prompt_payload["systemPrompt"]
    assert "HOLDOUT" not in prompt_payload["userPrompt"]
    assert holdout_pair.goldRationale not in prompt_payload["userPrompt"]
    assert len(prompt_payload["promptSha256"]) == 64

    out_dir = tmp_path / "p06-report"
    rc = cli_main(["legal-traceability", "--output-dir", str(out_dir), "--overwrite"])
    assert rc == 0
    summary = json.loads(capsys.readouterr().out)
    assert summary["acceptanceStatus"] == "BLOCKED_UNREVIEWED_GOLD"

    res = summary["results"]
    v2_hold = res["PROMPT_TRACEABILITY_V2"]["HOLDOUT"]
    v1_hold = res["PROMPT_BASELINE_V1"]["HOLDOUT"]
    lex_hold = res["SIMPLE_LEXICAL_MATCHER"]["HOLDOUT"]

    assert v2_hold["ac3Passed"] is True
    assert v2_hold["technicalGuidanceLeakageCount"] == 0
    assert v2_hold["ambiguousConfirmedAsBasisCount"] == 0
    assert v2_hold["macroF1"] > v1_hold["macroF1"]
    assert v2_hold["macroF1"] > lex_hold["macroF1"]
    assert v1_hold["ac3Passed"] is False
    assert lex_hold["ac3Passed"] is False

    manifest = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
    pq_bytes = (out_dir / "per_pair_results.jsonl").read_bytes()
    assert manifest["perPairResultsSha256"] == sha256(pq_bytes).hexdigest()
    assert len(manifest["strategyImplementationSha256"]) == 64


def test_p06_untrusted_review_receipt_stays_blocked_until_out_of_band_pin_matches(tmp_path):
    dataset = LegalTraceabilityDataset.model_validate_json(FIXTURE_PATH.read_bytes())
    no_receipt = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
    no_receipt.pop("reviewReceipt", None)
    modified_no_receipt = {**no_receipt, "goldApprovalStatus": "INDEPENDENTLY_REVIEWED"}
    content_sha = stable_hash(modified_no_receipt)

    self_signed = dataset.model_copy(
        update={
            "goldApprovalStatus": "INDEPENDENTLY_REVIEWED",
            "reviewReceipt": ReviewReceipt(
                reviewerId="self-declared-reviewer",
                reviewedAt="2026-11-29T00:00:00Z",
                datasetSha256=content_sha,
            ),
        }
    )
    fake_path = tmp_path / "self_signed_p06.json"
    fake_path.write_text(self_signed.model_dump_json(indent=2), encoding="utf-8")

    s_missing = run_legal_traceability_benchmark(tmp_path / "out-missing", dataset_path=fake_path)
    assert s_missing["acceptanceStatus"] == "BLOCKED_UNTRUSTED_OR_MISSING_REVIEW_RECEIPT"

    s_wrong = run_legal_traceability_benchmark(
        tmp_path / "out-wrong", dataset_path=fake_path, trusted_approved_dataset_sha256="0" * 64
    )
    assert s_wrong["acceptanceStatus"] == "BLOCKED_UNTRUSTED_OR_MISSING_REVIEW_RECEIPT"

    s_ready = run_legal_traceability_benchmark(
        tmp_path / "out-ready", dataset_path=fake_path, trusted_approved_dataset_sha256=content_sha
    )
    assert s_ready["acceptanceStatus"] == "READY"

    with pytest.raises(FileExistsError, match="P06_OUTPUT_ALREADY_EXISTS"):
        run_legal_traceability_benchmark(tmp_path / "out-ready", dataset_path=fake_path, overwrite=False)
