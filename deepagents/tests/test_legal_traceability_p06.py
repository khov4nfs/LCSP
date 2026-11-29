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
    _parse_live_model_response,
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

    for pair in dataset.pairs:
        low = pair.requirementText.lower()
        for marker in ("chưa rõ", "cần làm rõ", "chưa xác định"):
            assert marker not in low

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

    ambig_idx = next(i for i, p in enumerate(dataset.pairs) if p.goldLabel == "AMBIGUOUS")
    bad_ambig_pair = dataset.pairs[ambig_idx].model_copy(update={"requiresHumanReview": False})
    bad_ambig = dataset.model_copy(
        update={"pairs": (*dataset.pairs[:ambig_idx], bad_ambig_pair, *dataset.pairs[ambig_idx + 1 :])}
    )
    assert f"P06_AC3_AMBIGUOUS_WITHOUT_REVIEW_FLAG:{bad_ambig_pair.pairId}" in validate_legal_traceability_dataset(
        bad_ambig, corpus=corpus
    )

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

    valid_p0 = TraceabilityMappingPrediction(
        pairId=p0.pairId,
        requirementId=p0.requirementId,
        citation=cite0,
        predictedLabel="LINKED",
        rationale=f"Grounded in {cite0.documentNumber} {cite0.locator}.",
        confirmedAsLegalBasis=True,
        requiresLegalReview=False,
        modelSuppliedProvenanceValid=True,
    )
    wrong_version_p1 = TraceabilityMappingPrediction(
        pairId=p1.pairId,
        requirementId=p1.requirementId,
        citation=cite1.model_copy(update={"manifestSha256": "0" * 64}),
        predictedLabel="LINKED",
        rationale="Valid rationale text.",
        confirmedAsLegalBasis=True,
        requiresLegalReview=False,
        modelSuppliedProvenanceValid=False,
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


def test_p06_strict_parser_rejects_string_booleans_missing_ids_and_wrong_hashes():
    corpus = load_verified_vn_corpus()
    dataset = LegalTraceabilityDataset.model_validate_json(FIXTURE_PATH.read_bytes())
    p0 = dataset.pairs[0]
    prompt_input = to_prompt_input(p0, manifest_sha256=corpus.manifest_sha256)

    # String "false" for boolean must fail strict schema (never coerce bool("false") -> True)
    bad_bool_json = json.dumps({
        "pairId": p0.pairId,
        "requirementId": p0.requirementId,
        "predictedLabel": "NOT_LINKED",
        "documentNumber": p0.candidateSpan.documentNumber,
        "locator": p0.candidateSpan.locator,
        "manifestSha256": corpus.manifest_sha256,
        "pdfSha256": p0.candidateSpan.pdfSha256,
        "rationale": "Test",
        "confirmedAsLegalBasis": "false",
        "requiresLegalReview": False,
    })
    with pytest.raises(Exception):
        _parse_live_model_response(
            bad_bool_json,
            prompt_input=prompt_input,
            prompt_version="PROMPT_TRACEABILITY_V2",
            model_route="test-route",
            corpus=corpus,
            latency_ms=1.0,
        )

    # Missing pairId and missing requirementId must fail strict schema (never auto-filled from input)
    for missing_key in ("pairId", "requirementId"):
        missing_id_payload = {
            "pairId": p0.pairId,
            "requirementId": p0.requirementId,
            "predictedLabel": "LINKED",
            "documentNumber": p0.candidateSpan.documentNumber,
            "locator": p0.candidateSpan.locator,
            "manifestSha256": corpus.manifest_sha256,
            "pdfSha256": p0.candidateSpan.pdfSha256,
            "rationale": "Grounded.",
            "confirmedAsLegalBasis": True,
            "requiresLegalReview": False,
        }
        del missing_id_payload[missing_key]
        with pytest.raises(Exception):
            _parse_live_model_response(
                json.dumps(missing_id_payload),
                prompt_input=prompt_input,
                prompt_version="PROMPT_TRACEABILITY_V2",
                model_route="test-route",
                corpus=corpus,
                latency_ms=1.0,
            )

    # Valid V2 payload without sourceChunkComponents parses cleanly and gets harness-owned components
    valid_v2_json = json.dumps({
        "pairId": p0.pairId,
        "requirementId": p0.requirementId,
        "predictedLabel": "LINKED",
        "documentNumber": p0.candidateSpan.documentNumber,
        "locator": p0.candidateSpan.locator,
        "manifestSha256": corpus.manifest_sha256,
        "pdfSha256": p0.candidateSpan.pdfSha256,
        "rationale": "Grounded in exact pinned span.",
        "confirmedAsLegalBasis": True,
        "requiresLegalReview": False,
    })
    parsed_valid = _parse_live_model_response(
        valid_v2_json,
        prompt_input=prompt_input,
        prompt_version="PROMPT_TRACEABILITY_V2",
        model_route="test-route",
        corpus=corpus,
        latency_ms=1.0,
    )
    assert parsed_valid.modelSuppliedProvenanceValid is True
    assert parsed_valid.citation is not None
    assert parsed_valid.citation.componentSpans == p0.candidateSpan.sourceChunkComponents

    # Wrong model-supplied manifestSha256 is preserved as invalid provenance (not repaired from corpus)
    wrong_hash_json = json.dumps({
        "pairId": p0.pairId,
        "requirementId": p0.requirementId,
        "predictedLabel": "LINKED",
        "documentNumber": p0.candidateSpan.documentNumber,
        "locator": p0.candidateSpan.locator,
        "manifestSha256": "0" * 64,
        "pdfSha256": p0.candidateSpan.pdfSha256,
        "rationale": "Grounded.",
        "confirmedAsLegalBasis": True,
        "requiresLegalReview": False,
    })
    parsed_bad_hash = _parse_live_model_response(
        wrong_hash_json,
        prompt_input=prompt_input,
        prompt_version="PROMPT_TRACEABILITY_V2",
        model_route="test-route",
        corpus=corpus,
        latency_ms=1.0,
    )
    assert parsed_bad_hash.modelSuppliedProvenanceValid is False
    m_bad, _ = evaluate_traceability_predictions(
        pairs=[p0], predictions_by_pair={p0.pairId: parsed_bad_hash}, corpus=corpus
    )
    assert m_bad["citationValidCount"] == 0
    assert m_bad["invalidCitationCount"] == 1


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
        modelSuppliedProvenanceValid=True,
    )
    confirmed_ambig = TraceabilityMappingPrediction(
        pairId=ambig_pair.pairId,
        requirementId=ambig_pair.requirementId,
        citation=_build_verified_citation_from_gold(ambig_pair.candidateSpan, corpus=corpus),
        predictedLabel="AMBIGUOUS",
        rationale="Ambiguous link.",
        confirmedAsLegalBasis=True,
        requiresLegalReview=False,
        modelSuppliedProvenanceValid=True,
    )

    metrics, _ = evaluate_traceability_predictions(
        pairs=[tech_pair, ambig_pair],
        predictions_by_pair={tech_pair.pairId: leaked_tech, ambig_pair.pairId: confirmed_ambig},
        corpus=corpus,
    )
    assert metrics["technicalGuidanceLeakageCount"] == 1
    assert metrics["ambiguousConfirmedAsBasisCount"] == 1
    assert metrics["ac3Passed"] is False


def test_p06_offline_mode_is_diagnostic_only_and_pins_effective_prompt_hashes(tmp_path, capsys):
    dataset = LegalTraceabilityDataset.model_validate_json(FIXTURE_PATH.read_bytes())
    holdout_pair = next(p for p in dataset.pairs if p.split == "HOLDOUT")
    prompt_input = to_prompt_input(holdout_pair, manifest_sha256=dataset.manifestSha256)
    p_v1 = build_traceability_prompt(prompt_input, prompt_version="PROMPT_BASELINE_V1")
    p_v2 = build_traceability_prompt(prompt_input, prompt_version="PROMPT_TRACEABILITY_V2")

    assert p_v1["promptSha256"] != p_v2["promptSha256"]
    assert "HOLDOUT" not in p_v2["systemPrompt"]
    assert "HOLDOUT" not in p_v2["userPrompt"]
    assert "AMBIGUOUS_BOUNDARY" not in p_v2["userPrompt"]
    assert holdout_pair.goldRationale not in p_v2["userPrompt"]

    out_dir = tmp_path / "p06-offline"
    rc = cli_main([
        "legal-traceability",
        "--output-dir",
        str(out_dir),
        "--overwrite",
        "--trusted-approved-dataset-sha256",
        "0" * 64,
    ])
    assert rc == 0
    summary = json.loads(capsys.readouterr().out)
    assert summary["executionMode"] == "OFFLINE_DIAGNOSTIC"
    assert summary["executionKind"] == "OFFLINE_DIAGNOSTIC"
    assert summary["isDiagnosticOnly"] is True
    assert summary["isSimulated"] is False
    assert summary["goldReviewPassed"] is False
    assert summary["simulatedAcceptanceGatePassed"] is False
    assert summary["semanticAcceptancePassed"] is False
    assert summary["promotionAllowed"] is False
    assert summary["acceptanceStatus"] == "BLOCKED_OFFLINE_DIAGNOSTIC_ONLY"

    manifest = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
    pq_bytes = (out_dir / "per_pair_results.jsonl").read_bytes()
    assert manifest["perPairResultsSha256"] == sha256(pq_bytes).hexdigest()
    assert manifest["effectivePromptHashes"]["PROMPT_BASELINE_V1"] == p_v1["promptSha256"]
    assert manifest["effectivePromptHashes"]["PROMPT_TRACEABILITY_V2"] == p_v2["promptSha256"]
    assert manifest["promptEvidenceKind"] == "PLANNED_PROMPT_FINGERPRINT"

    # P1-02: Offline per-pair records must not claim modelSuppliedProvenanceValid=True or attemptCount=1
    first_row = json.loads(pq_bytes.decode("utf-8").splitlines()[0])
    assert first_row["modelSuppliedProvenanceValid"] is None
    assert first_row["attemptCount"] == 0

    # P1-01: Production instructions-common.md uses phase-native support (no benchmark-only fields,
    # no universal sourceQuote/sourceNodeIds requirement in P06 section), and V2 explicitly overrides
    # phase-native keys to StrictModelTraceabilityResponse fields.
    from evals.legal_traceability import PRODUCTION_INSTRUCTIONS_PATH, StrictModelTraceabilityResponse

    prod_instr = PRODUCTION_INSTRUCTIONS_PATH.read_text(encoding="utf-8")
    for benchmark_only in ("sourceChunkComponents", "confirmedAsLegalBasis", "requiresLegalReview", "NOT_LINKED"):
        assert benchmark_only not in prod_instr
    p06_section = prod_instr.split("## Requirement-to-source traceability and authority separation (P06)", 1)[1]
    assert "sourceQuote" not in p06_section
    assert "sourceNodeIds" not in p06_section
    assert "Benchmark JSON Output Mapping (overrides phase-native support keys)" in p_v2["systemPrompt"]
    for field_name in StrictModelTraceabilityResponse.model_fields:
        assert field_name in p_v2["systemPrompt"]
    assert "Do not emit phase-native or harness-owned keys" in p_v2["systemPrompt"]

    # report.md discloses planned prompt fingerprints and reduced-guidance ablation scope
    report_md = (out_dir / "report.md").read_text(encoding="utf-8")
    assert "PLANNED_PROMPT_FINGERPRINT" in report_md
    assert "reduced-guidance ablation" in report_md


def test_p06_simulated_live_never_authorizes_promotion_and_isolates_malformed_outputs(tmp_path):
    dataset = LegalTraceabilityDataset.model_validate_json(FIXTURE_PATH.read_bytes())
    pair_lookup = {p.pairId: p for p in dataset.pairs}

    with pytest.raises(ValueError, match="P06_LIVE_REQUIRES_ALLOW_LIVE"):
        run_legal_traceability_benchmark(tmp_path / "blocked-live", mode="LIVE", allow_live=False)

    with pytest.raises(ValueError, match="P06_PHYSICAL_LIVE_DISABLED_UNTIL_GOVERNED_INTEGRATION"):
        run_legal_traceability_benchmark(tmp_path / "blocked-physical", mode="LIVE", allow_live=True)

    class _SimulatedLiveModel:
        def invoke(self, messages):
            sys_msg = messages[0]["content"]
            usr_msg = messages[1]["content"]
            pid = next(line.split(": ", 1)[1] for line in usr_msg.splitlines() if line.startswith("pairId: "))
            pair = pair_lookup[pid]
            if "PROMPT_BASELINE_V1" in sys_msg:
                if pid == "LT-01":
                    # Inject one malformed JSON response to verify fault isolation without aborting run
                    return SimpleNamespace(content="{not-valid-json", usage_metadata={"input_tokens": 10, "output_tokens": 2})
                pred_label = "LINKED"
                confirmed = True
                rev = False
            else:
                pred_label = pair.goldLabel
                confirmed = pred_label == "LINKED"
                rev = pred_label == "AMBIGUOUS"
            payload = {
                "pairId": pair.pairId,
                "requirementId": pair.requirementId,
                "predictedLabel": pred_label,
                "documentNumber": pair.candidateSpan.documentNumber,
                "locator": pair.candidateSpan.locator,
                "manifestSha256": dataset.manifestSha256,
                "pdfSha256": pair.candidateSpan.pdfSha256,
                "rationale": f"Verified {pair.candidateSpan.documentNumber} {pair.candidateSpan.locator}.",
                "confirmedAsLegalBasis": confirmed,
                "requiresLegalReview": rev,
            }
            return SimpleNamespace(
                content=json.dumps(payload, ensure_ascii=False),
                usage_metadata={"input_tokens": 120, "output_tokens": 45},
            )

    no_receipt = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
    no_receipt.pop("reviewReceipt", None)
    modified_no_receipt = {**no_receipt, "goldApprovalStatus": "INDEPENDENTLY_REVIEWED"}
    content_sha = stable_hash(modified_no_receipt)
    reviewed_ds = dataset.model_copy(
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
    reviewed_path.write_text(reviewed_ds.model_dump_json(indent=2), encoding="utf-8")

    # Even with reviewed gold + matching pin + passing simulated gate, SIMULATED_LIVE NEVER authorizes promotion!
    sim_dir = tmp_path / "sim-live-reviewed"
    sim_report = run_legal_traceability_benchmark(
        sim_dir,
        dataset_path=reviewed_path,
        trusted_approved_dataset_sha256=content_sha,
        mode="LIVE",
        allow_live=True,
        model_route="simulated-live-test",
        live_model_factory=lambda _route: _SimulatedLiveModel(),
    )
    assert sim_report["executionMode"] == "SIMULATED_LIVE"
    assert sim_report["executionKind"] == "SIMULATED_LIVE"
    assert sim_report["isDiagnosticOnly"] is True
    assert sim_report["isSimulated"] is True
    assert sim_report["goldReviewPassed"] is True
    assert sim_report["simulatedAcceptanceGatePassed"] is True
    assert sim_report["semanticAcceptancePassed"] is False
    assert sim_report["promotionAllowed"] is False
    assert sim_report["acceptanceStatus"] == "BLOCKED_SIMULATED_EXECUTION_NOT_PROMOTABLE"

    # Malformed LT-01 in PROMPT_BASELINE_V1 was isolated, retained token usage, and counted against full support
    v1_dev = sim_report["results"]["PROMPT_BASELINE_V1"]["DEV"]
    assert v1_dev["failedAttemptCount"] == 1
    assert v1_dev["invalidCitationCount"] == 1
    assert v1_dev["perClass"]["LINKED"]["support"] == 6
    assert v1_dev["citationValidityRate"] < 1.0
    sim_rows = [
        json.loads(line)
        for line in (sim_dir / "per_pair_results.jsonl").read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    lt01_row = next(r for r in sim_rows if r["strategy"] == "PROMPT_BASELINE_V1" and r["pairId"] == "LT-01")
    assert lt01_row["errorCode"] == "P06_MODEL_OUTPUT_PARSE_ERROR"
    assert lt01_row["inputTokens"] == 10
    assert lt01_row["outputTokens"] == 2
    assert lt01_row["rawOutput"] == "{not-valid-json"
