"""P16 LegalBench-RAG tests on official Vietnamese Công báo corpus (lcsp-402-vn-cong-bao-v1)."""

from __future__ import annotations

from hashlib import sha256
import json
from pathlib import Path

import pytest

from evals.cli import main as cli_main
from evals.legal_retrieval import (
    FIXTURE_PATH,
    LegalRetrievalDataset,
    RetrievedLegalSpan,
    evaluate_retrieval_hits,
    product_search_pinned_legal_source,
    run_legal_retrieval_benchmark,
    search_terms_of,
    validate_legal_retrieval_dataset,
    validate_retrieved_citation,
)
from evals.source_admission import load_verified_vn_corpus


def _make_hit(
    *,
    doc_num: str,
    locator: str,
    text: str,
    source_start: int,
    source_end: int,
    page_start: int,
    page_end: int,
    source_page: str,
    pdf_sha256: str,
    manifest_sha256: str,
) -> RetrievedLegalSpan:
    return RetrievedLegalSpan(
        documentNumber=doc_num,
        locator=locator,
        chunkIds=(f"{doc_num}::{locator}",),
        sourceStart=source_start,
        sourceEnd=source_end,
        pageStart=page_start,
        pageEnd=page_end,
        sourcePage=source_page,
        pdfSha256=pdf_sha256,
        manifestSha256=manifest_sha256,
        text=text,
        textSha256=sha256(text.encode("utf-8")).hexdigest(),
        score=1.0,
    )


def test_p16_dataset_meets_ac1_size_splits_exceptions_and_provenance():
    corpus = load_verified_vn_corpus()
    dataset = LegalRetrievalDataset.model_validate_json(FIXTURE_PATH.read_bytes())

    assert len(dataset.queries) >= 30
    assert any(q.split == "DEV" for q in dataset.queries)
    assert any(q.split == "HOLDOUT" for q in dataset.queries)
    assert any(q.category == "EXCEPTION_CONDITION" for q in dataset.queries)
    assert any(q.category == "CROSS_REFERENCE" for q in dataset.queries)
    assert validate_legal_retrieval_dataset(dataset, corpus=corpus) == []

    # Cross-reference LR-09 includes Điều 14(2), Điều 19(1), and Điều 4(3)
    lr09 = next(q for q in dataset.queries if q.queryId == "LR-09")
    assert len(lr09.goldSpans) == 3

    # Exception split across point-level chunk preserves clauseLeadIn context
    exc_query = next(q for q in dataset.queries if q.queryId == "LR-10")
    assert "Các trường hợp không phải thực hiện" in exc_query.goldSpans[0].assembledContext
    assert exc_query.goldSpans[0].sourceChunkComponents[0].locator == "art-20::cl-6::pt-a"


def test_p16_hand_calculated_scorer_invariants_and_invalid_citation_isolation():
    corpus = load_verified_vn_corpus()
    dataset = LegalRetrievalDataset.model_validate_json(FIXTURE_PATH.read_bytes())
    q = next(q for q in dataset.queries if q.queryId == "LR-01")
    gold = q.goldSpans[0]
    full_text = gold.assembledContext
    n = len(full_text)
    assert n >= 100

    # 1. Invalid citation with exact matching text: raw recall = 1.0, citationValid = 0.0
    invalid_hit = _make_hit(
        doc_num=gold.documentNumber,
        locator=gold.locator,
        text=full_text,
        source_start=0,
        source_end=n,
        page_start=gold.pageStart,
        page_end=gold.pageEnd,
        source_page=gold.sourcePage,
        pdf_sha256=gold.pdfSha256,
        manifest_sha256="0" * 64,  # wrong manifest version
    )
    m_inv, _ = evaluate_retrieval_hits(queries=[q], hits_by_query={q.queryId: [invalid_hit]}, corpus=corpus)
    assert m_inv["rawRecallAtK"]["recall@1"] == 1.0
    assert m_inv["citationValidRecallAtK"]["recall@1"] == 0.0
    assert m_inv["citationValidSpanUnionCoverageAt5"] == 0.0
    assert m_inv["citationValidityRateAtK"]["validity@1"] == 0.0
    assert m_inv["citationValidityRateAtK"]["validity@10"] == 0.0

    # 2. 1-character overlap -> 1/n span coverage, NOT 1.0
    one_char = _make_hit(
        doc_num=gold.documentNumber,
        locator=gold.locator,
        text=full_text[0:1],
        source_start=0,
        source_end=1,
        page_start=gold.pageStart,
        page_end=gold.pageEnd,
        source_page=gold.sourcePage,
        pdf_sha256=gold.pdfSha256,
        manifest_sha256=corpus.manifest_sha256,
    )
    m_1c, _ = evaluate_retrieval_hits(queries=[q], hits_by_query={q.queryId: [one_char]}, corpus=corpus)
    assert m_1c["citationValidSpanUnionCoverageAt5"] == pytest.approx(round(1 / n, 4), abs=1e-4)
    assert m_1c["citationValidSpanUnionCoverageAt5"] < 0.05

    # 3. Complementary fragments [0, mid) + [mid, n) -> union coverage == 1.0
    mid = n // 2
    frag1 = _make_hit(
        doc_num=gold.documentNumber, locator=gold.locator, text=full_text[:mid],
        source_start=0, source_end=mid, page_start=gold.pageStart, page_end=gold.pageEnd,
        source_page=gold.sourcePage, pdf_sha256=gold.pdfSha256, manifest_sha256=corpus.manifest_sha256,
    )
    frag2 = _make_hit(
        doc_num=gold.documentNumber, locator=gold.locator, text=full_text[mid:],
        source_start=mid, source_end=n, page_start=gold.pageStart, page_end=gold.pageEnd,
        source_page=gold.sourcePage, pdf_sha256=gold.pdfSha256, manifest_sha256=corpus.manifest_sha256,
    )
    m_comp, _ = evaluate_retrieval_hits(queries=[q], hits_by_query={q.queryId: [frag1, frag2]}, corpus=corpus)
    assert m_comp["citationValidSpanUnionCoverageAt5"] == 1.0

    # 4. Repeated overlapping hits deduplicated (never > 1.0, exact prefix ratio)
    m_dup, _ = evaluate_retrieval_hits(queries=[q], hits_by_query={q.queryId: [frag1, frag1]}, corpus=corpus)
    assert m_dup["citationValidSpanUnionCoverageAt5"] == pytest.approx(round(mid / n, 4), abs=1e-4)

    # 5. No relevant result -> 0.0 across all metrics
    m_empty, _ = evaluate_retrieval_hits(queries=[q], hits_by_query={q.queryId: []}, corpus=corpus)
    assert m_empty["citationValidRecallAtK"]["recall@5"] == 0.0
    assert m_empty["citationValidSpanUnionCoverageAt5"] == 0.0


def test_p16_product_baseline_parity_and_exception_leadin_preservation():
    # Verify NFKC + 6-term bound parity with SearchPinnedLegalSourceHandler
    assert search_terms_of("a Dữ  liệu cá nhân nhạy cảm 1 2 3 4") == ["dữ", "liệu", "cá", "nhân", "nhạy", "cảm"]

    corpus = load_verified_vn_corpus()
    doc = corpus.documents["91-2025-QH15"]
    raw_chunk = next(c for c in doc.chunks if c["locator"] == "art-20::cl-6::pt-a")
    # Raw chunk omits parent clauseLeadIn ("không phải thực hiện ... đánh giá tác động")
    assert "không phải thực hiện" not in raw_chunk["content"].lower()
    # Product AND-search for "không phải thực hiện đánh giá tác động" misses raw point chunk without lead-in
    hits = product_search_pinned_legal_source(
        "không phải thực hiện đánh giá tác động",
        [{
            "documentNumber": "91-2025-QH15",
            "locator": raw_chunk["locator"],
            "chunkIds": ("91-2025-QH15::art-20::cl-6::pt-a",),
            "pageStart": raw_chunk["pageStart"],
            "pageEnd": raw_chunk["pageEnd"],
            "sourcePage": doc.source_page,
            "pdfSha256": doc.pdf_sha256,
            "manifestSha256": corpus.manifest_sha256,
            "text": raw_chunk["content"],
            "textSha256": sha256(raw_chunk["content"].encode("utf-8")).hexdigest(),
        }],
    )
    assert hits == []


def test_p16_review_receipt_gate_overwrite_guard_and_per_query_output(tmp_path, capsys):
    corpus = load_verified_vn_corpus()
    dataset = LegalRetrievalDataset.model_validate_json(FIXTURE_PATH.read_bytes())

    # Changing goldApprovalStatus alone without a valid bound reviewReceipt stays BLOCKED
    fake_reviewed = dataset.model_copy(update={"goldApprovalStatus": "INDEPENDENTLY_REVIEWED", "reviewReceipt": None})
    fake_path = tmp_path / "fake_reviewed.json"
    fake_path.write_text(fake_reviewed.model_dump_json(indent=2), encoding="utf-8")

    out_dir = tmp_path / "p16-out"
    rc = cli_main(["legal-retrieval", "--dataset", str(fake_path), "--output-dir", str(out_dir)])
    assert rc == 0
    summary = json.loads(capsys.readouterr().out)
    assert summary["acceptanceStatus"] == "BLOCKED_REVIEW_RECEIPT_INVALID"
    assert "PRODUCT_SEARCH_PINNED_LEGAL_SOURCE" in summary["results"]
    assert "BASELINE_ARTICLE_BM25" in summary["results"]
    assert "CLAUSE_LEADIN_BM25_V2" in summary["results"]
    assert (out_dir / "per_query_results.jsonl").is_file()

    # Overwrite protection refuses silent reuse of output_dir
    with pytest.raises(FileExistsError, match="P16_OUTPUT_ALREADY_EXISTS"):
        run_legal_retrieval_benchmark(out_dir, dataset_path=fake_path, overwrite=False)

    # Foreign/wrong-version dataset fails admission
    bad_jur = dataset.model_copy(update={"jurisdiction": "EU"})
    assert any("P16_JURISDICTION_REJECTED" in e for e in validate_legal_retrieval_dataset(bad_jur, corpus=corpus))
