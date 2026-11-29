"""P16 LegalBench-RAG tests on official Vietnamese Công báo corpus (lcsp-402-vn-cong-bao-v1)."""

from __future__ import annotations

import json
from pathlib import Path

from evals.cli import main as cli_main
from evals.legal_retrieval import (
    FIXTURE_PATH,
    LegalRetrievalDataset,
    RetrievedLegalSpan,
    run_legal_retrieval_benchmark,
    validate_legal_retrieval_dataset,
    validate_retrieved_citation,
)
from evals.source_admission import load_verified_vn_corpus


def test_p16_dataset_meets_ac1_size_splits_exceptions_and_provenance():
    corpus = load_verified_vn_corpus()
    dataset = LegalRetrievalDataset.model_validate_json(FIXTURE_PATH.read_bytes())

    assert len(dataset.queries) >= 30
    assert any(q.split == "DEV" for q in dataset.queries)
    assert any(q.split == "HOLDOUT" for q in dataset.queries)
    assert any(q.category == "EXCEPTION_CONDITION" for q in dataset.queries)
    assert any(q.category == "CROSS_REFERENCE" for q in dataset.queries)
    assert validate_legal_retrieval_dataset(dataset, corpus=corpus) == []

    # Exception split across point-level chunk preserves clauseLeadIn context
    exc_query = next(q for q in dataset.queries if q.queryId == "LR-10")
    assert "Các trường hợp không phải thực hiện" in exc_query.goldSpans[0].spanAnchor


def test_p16_rejects_foreign_synthetic_wrong_version_and_tampered_citation():
    corpus = load_verified_vn_corpus()
    dataset = LegalRetrievalDataset.model_validate_json(FIXTURE_PATH.read_bytes())

    # 1. Foreign jurisdiction / synthetic stub rejected
    bad_jur = dataset.model_copy(update={"jurisdiction": "EU"})
    assert any("P16_JURISDICTION_REJECTED" in e for e in validate_legal_retrieval_dataset(bad_jur, corpus=corpus))

    # 2. Wrong manifest version rejected
    bad_ver = dataset.model_copy(update={"manifestSha256": "0" * 64})
    assert any("P16_MANIFEST_SHA256_MISMATCH" in e for e in validate_legal_retrieval_dataset(bad_ver, corpus=corpus))

    # 3. Citation integrity rejects wrong version/hash or modified legal text
    sample = dataset.queries[0].goldSpans[0]
    valid_span = RetrievedLegalSpan(
        documentNumber=sample.documentNumber,
        locator=sample.locator,
        pageStart=sample.pageStart,
        pageEnd=sample.pageEnd,
        sourcePage=sample.sourcePage,
        pdfSha256=sample.pdfSha256,
        manifestSha256=corpus.manifest_sha256,
        text=sample.spanAnchor,
        textSha256=sample.spanSha256,
        score=1.0,
    )
    assert validate_retrieved_citation(valid_span, corpus=corpus) is True
    assert validate_retrieved_citation(valid_span.model_copy(update={"manifestSha256": "0" * 64}), corpus=corpus) is False
    assert validate_retrieved_citation(valid_span.model_copy(update={"text": sample.spanAnchor + " (sửa)"}), corpus=corpus) is False


def test_p16_cli_and_before_after_comparison_report(tmp_path, capsys):
    out_dir = tmp_path / "p16-out"
    rc = cli_main(["legal-retrieval", "--output-dir", str(out_dir)])
    assert rc == 0
    summary = json.loads(capsys.readouterr().out)
    assert summary["acceptanceStatus"] == "BLOCKED_UNREVIEWED_GOLD"
    assert (out_dir / "manifest.json").is_file()
    assert (out_dir / "report.json").is_file()
    assert (out_dir / "report.md").is_file()

    b_hold = summary["results"]["BASELINE_ARTICLE_BM25"]["HOLDOUT"]
    f_hold = summary["results"]["CLAUSE_LEADIN_BM25_V2"]["HOLDOUT"]
    assert f_hold["citationValidityRateAt5"] == 1.0
    assert f_hold["meanContextCharsAt5"] < b_hold["meanContextCharsAt5"]
    assert f_hold["meanSpanOverlapAt5"] > b_hold["meanSpanOverlapAt5"]
    assert f_hold["recallAtK"]["recall@5"] >= b_hold["recallAtK"]["recall@5"]
