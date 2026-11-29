"""P16 LegalBench-RAG tests on official Vietnamese Công báo corpus (lcsp-402-vn-cong-bao-v1)."""

from __future__ import annotations

from hashlib import sha256
import json

import pytest

from evals.cli import main as cli_main
from evals.legal_retrieval import (
    FIXTURE_PATH,
    LegalRetrievalDataset,
    RetrievedLegalSpan,
    ReviewReceipt,
    _bm25_retrieve,
    _build_corpus_units,
    evaluate_retrieval_hits,
    product_search_pinned_legal_source,
    run_legal_retrieval_benchmark,
    search_terms_of,
    validate_legal_retrieval_dataset,
)
from evals.run_manifest import stable_hash
from evals.source_admission import load_verified_vn_corpus


def test_p16_dataset_meets_ac1_and_rejects_forged_or_incomplete_components():
    corpus = load_verified_vn_corpus()
    dataset = LegalRetrievalDataset.model_validate_json(FIXTURE_PATH.read_bytes())

    assert len(dataset.queries) >= 30
    assert any(q.split == "DEV" for q in dataset.queries)
    assert any(q.split == "HOLDOUT" for q in dataset.queries)
    assert any(q.category == "EXCEPTION_CONDITION" for q in dataset.queries)
    assert any(q.category == "CROSS_REFERENCE" for q in dataset.queries)
    assert validate_legal_retrieval_dataset(dataset, corpus=corpus) == []

    # Forged chunkId rejected even if rawTextSha256 matches
    bad_cid = dataset.model_copy(
        update={
            "queries": (
                dataset.queries[0].model_copy(
                    update={
                        "goldSpans": (
                            dataset.queries[0].goldSpans[0].model_copy(
                                update={
                                    "sourceChunkComponents": (
                                        dataset.queries[0].goldSpans[0].sourceChunkComponents[0].model_copy(
                                            update={"chunkId": "forged::chunk-id"}
                                        ),
                                    )
                                }
                            ),
                        )
                    }
                ),
                *dataset.queries[1:],
            )
        }
    )
    assert any("P16_FORGED_CHUNK_ID" in e for e in validate_legal_retrieval_dataset(bad_cid, corpus=corpus))


def test_p16_component_interval_union_ancestor_overlap_and_repeated_text_isolation():
    corpus = load_verified_vn_corpus()
    dataset = LegalRetrievalDataset.model_validate_json(FIXTURE_PATH.read_bytes())
    q = next(q for q in dataset.queries if q.queryId == "LR-01")
    gold = q.goldSpans[0]
    gold_comp = gold.sourceChunkComponents[0]
    raw_chunk = next(c for c in corpus.documents[gold.documentNumber].chunks if c["locator"] == gold_comp.locator)
    full_text = raw_chunk["content"]
    n = len(full_text)
    assert n >= 100

    # 1. Invalid citation with exact text: raw recall = 1.0, citationValid = 0.0
    invalid_hit = RetrievedLegalSpan(
        documentNumber=gold.documentNumber,
        locator=gold.locator,
        coordinateSpace="RAW_CHUNK",
        chunkIds=(gold_comp.chunkId,),
        componentSpans=(gold_comp,),
        pageStart=gold.pageStart,
        pageEnd=gold.pageEnd,
        sourcePage=gold.sourcePage,
        pdfSha256=gold.pdfSha256,
        manifestSha256="0" * 64,
        text=full_text,
        textSha256=sha256(full_text.encode("utf-8")).hexdigest(),
        score=1.0,
    )
    m_inv, _ = evaluate_retrieval_hits(queries=[q], hits_by_query={q.queryId: [invalid_hit]}, corpus=corpus)
    assert m_inv["rawHitRecallAtK"]["recall@1"] == 1.0
    assert m_inv["citationValidHitRecallAtK"]["recall@1"] == 0.0
    assert m_inv["citationValidFullSpanRecallAtK"]["fullRecall@1"] == 0.0
    assert m_inv["citationValidSpanUnionCoverageAt5"] == 0.0
    assert m_inv["citationValidityRateAtK"]["validity@1"] == 0.0
    assert m_inv["citationValidityRateAtK"]["validity@10"] == 0.0

    # 2. Ancestor ARTICLE hit straddling gold clause intersects via matching chunkId -> full 1.0 coverage
    art_units = _build_corpus_units(corpus, granularity="ARTICLE")
    art2_unit = next(u for u in art_units if u["documentNumber"] == "91-2025-QH15" and u["locator"] == "art-2")
    ancestor_hit = RetrievedLegalSpan(
        documentNumber=art2_unit["documentNumber"],
        locator=art2_unit["locator"],
        coordinateSpace=art2_unit["coordinateSpace"],
        chunkIds=art2_unit["chunkIds"],
        componentSpans=art2_unit["componentSpans"],
        pageStart=art2_unit["pageStart"],
        pageEnd=art2_unit["pageEnd"],
        sourcePage=art2_unit["sourcePage"],
        pdfSha256=art2_unit["pdfSha256"],
        manifestSha256=art2_unit["manifestSha256"],
        text=art2_unit["text"],
        textSha256=art2_unit["textSha256"],
        score=1.0,
    )
    m_anc, _ = evaluate_retrieval_hits(queries=[q], hits_by_query={q.queryId: [ancestor_hit]}, corpus=corpus)
    assert m_anc["citationValidSpanUnionCoverageAt5"] == 1.0
    assert m_anc["citationValidFullSpanRecallAtK"]["fullRecall@1"] == 1.0

    # 3. Repeated/different chunkId gets 0.0 coverage (no string.find() misassignment)
    other_chunk = next(c for c in corpus.documents[gold.documentNumber].chunks if c["locator"] == "art-2::cl-1")
    other_comp = gold_comp.model_copy(update={
        "chunkId": f"{gold.documentNumber}::art-2::cl-1",
        "locator": "art-2::cl-1",
        "pageStart": other_chunk["pageStart"],
        "pageEnd": other_chunk["pageEnd"],
        "rawCharStart": 0,
        "rawCharEnd": len(other_chunk["content"]),
        "rawTextSha256": sha256(other_chunk["content"].encode("utf-8")).hexdigest(),
    })
    wrong_cid_hit = RetrievedLegalSpan(
        documentNumber=gold.documentNumber,
        locator="art-2::cl-1",
        coordinateSpace="RAW_CHUNK",
        chunkIds=(other_comp.chunkId,),
        componentSpans=(other_comp,),
        pageStart=other_comp.pageStart,
        pageEnd=other_comp.pageEnd,
        sourcePage=gold.sourcePage,
        pdfSha256=gold.pdfSha256,
        manifestSha256=corpus.manifest_sha256,
        text=other_chunk["content"],
        textSha256=other_comp.rawTextSha256,
        score=1.0,
    )
    m_other, _ = evaluate_retrieval_hits(queries=[q], hits_by_query={q.queryId: [wrong_cid_hit]}, corpus=corpus)
    assert m_other["citationValidSpanUnionCoverageAt5"] == 0.0

    # 4. 1-char, complementary fragments, and repeated overlapping hits
    mid = n // 2
    def _raw_slice_hit(s: int, e: int) -> RetrievedLegalSpan:
        txt = full_text[s:e]
        txt_sha = sha256(txt.encode("utf-8")).hexdigest()
        comp = gold_comp.model_copy(update={"rawCharStart": s, "rawCharEnd": e, "rawTextSha256": txt_sha})
        return RetrievedLegalSpan(
            documentNumber=gold.documentNumber, locator=gold.locator, coordinateSpace="RAW_CHUNK",
            chunkIds=(comp.chunkId,), componentSpans=(comp,), pageStart=comp.pageStart, pageEnd=comp.pageEnd,
            sourcePage=gold.sourcePage, pdfSha256=gold.pdfSha256, manifestSha256=corpus.manifest_sha256,
            text=txt, textSha256=txt_sha, score=1.0,
        )

    m_1c, _ = evaluate_retrieval_hits(queries=[q], hits_by_query={q.queryId: [_raw_slice_hit(0, 1)]}, corpus=corpus)
    assert m_1c["citationValidSpanUnionCoverageAt5"] == pytest.approx(round(1 / n, 4), abs=1e-4)
    assert m_1c["citationValidFullSpanRecallAtK"]["fullRecall@1"] == 0.0

    m_comp, _ = evaluate_retrieval_hits(queries=[q], hits_by_query={q.queryId: [_raw_slice_hit(0, mid), _raw_slice_hit(mid, n)]}, corpus=corpus)
    assert m_comp["citationValidSpanUnionCoverageAt5"] == 1.0
    assert m_comp["citationValidFullSpanRecallAtK"]["fullRecall@5"] == 1.0

    m_dup, _ = evaluate_retrieval_hits(queries=[q], hits_by_query={q.queryId: [_raw_slice_hit(0, mid), _raw_slice_hit(0, mid)]}, corpus=corpus)
    assert m_dup["citationValidSpanUnionCoverageAt5"] == pytest.approx(round(mid / n, 4), abs=1e-4)


def test_p16_citation_validity_rate_separates_empty_queries_from_invalid_hits():
    corpus = load_verified_vn_corpus()
    dataset = LegalRetrievalDataset.model_validate_json(FIXTURE_PATH.read_bytes())
    q1, q2, q3 = dataset.queries[0], dataset.queries[1], dataset.queries[2]

    def _valid_for(q):
        g = q.goldSpans[0]
        c = g.sourceChunkComponents[0]
        raw = next(ch["content"] for ch in corpus.documents[g.documentNumber].chunks if ch["locator"] == c.locator)
        return RetrievedLegalSpan(
            documentNumber=g.documentNumber, locator=c.locator, coordinateSpace="RAW_CHUNK",
            chunkIds=(c.chunkId,), componentSpans=(c,), pageStart=c.pageStart, pageEnd=c.pageEnd,
            sourcePage=g.sourcePage, pdfSha256=g.pdfSha256, manifestSha256=corpus.manifest_sha256,
            text=raw, textSha256=sha256(raw.encode("utf-8")).hexdigest(), score=1.0,
        )

    valid_hit = _valid_for(q1)
    invalid_hit = valid_hit.model_copy(update={"manifestSha256": "0" * 64})
    # q1: 1 valid, q2: 1 invalid, q3: empty -> 1/2 = 0.5 validity, 1/3 = 0.3333 noResultRate
    m_mix, _ = evaluate_retrieval_hits(
        queries=[q1, q2, q3],
        hits_by_query={q1.queryId: [valid_hit], q2.queryId: [invalid_hit], q3.queryId: []},
        corpus=corpus,
    )
    assert m_mix["citationValidityRateAtK"]["validity@5"] == 0.5
    assert m_mix["returnedCitationsAtK"]["returned@5"] == 2
    assert m_mix["noResultRateAtK"]["noResult@5"] == 0.3333

    # All empty -> validity@5 is None (N/A), noResultRate == 1.0
    m_none, _ = evaluate_retrieval_hits(queries=[q1], hits_by_query={q1.queryId: []}, corpus=corpus)
    assert m_none["citationValidityRateAtK"]["validity@5"] is None
    assert m_none["noResultRateAtK"]["noResult@5"] == 1.0


def test_p16_product_replay_parity_and_positive_exception_leadin_coverage():
    assert search_terms_of("a Dữ  liệu cá nhân nhạy cảm 1 2 3 4") == ["dữ", "liệu", "cá", "nhân", "nhạy", "cảm"]

    corpus = load_verified_vn_corpus()
    raw_units = _build_corpus_units(corpus, granularity="RAW_CHUNK")
    clause_units = _build_corpus_units(corpus, granularity="CLAUSE")

    # Positive product search: ordering by (documentId, locator), ellipsis, fullChunkSha256, and MAX_RESULTS=15 cap
    pos_hits = product_search_pinned_legal_source("dữ liệu cá nhân", raw_units, top_k=15)
    assert len(pos_hits) == 15
    assert pos_hits[0].truncated is True
    assert pos_hits[0].fullChunkSha256 is not None
    assert pos_hits[0].snippetWithEllipsis is not None
    keys = [(h.documentNumber, h.locator) for h in pos_hits]
    assert keys == sorted(keys)

    # Positive exception-preservation regression on LR-10 (clauseLeadIn preserved in CLAUSE_LEADIN_BM25_V2)
    dataset = LegalRetrievalDataset.model_validate_json(FIXTURE_PATH.read_bytes())
    lr10 = next(q for q in dataset.queries if q.queryId == "LR-10")
    prod_lr10 = product_search_pinned_legal_source(lr10.query, raw_units, top_k=5)
    cand_lr10 = _bm25_retrieve(lr10.query, clause_units, top_k=5, boost_structure=True)
    m_prod, _ = evaluate_retrieval_hits(queries=[lr10], hits_by_query={lr10.queryId: prod_lr10}, corpus=corpus)
    m_cand, _ = evaluate_retrieval_hits(queries=[lr10], hits_by_query={lr10.queryId: cand_lr10}, corpus=corpus)
    assert m_prod["citationValidSpanUnionCoverageAt5"] == 0.0
    assert m_cand["citationValidSpanUnionCoverageAt5"] == 1.0


def test_p16_untrusted_review_receipt_stays_blocked_and_manifest_pins_per_query(tmp_path, capsys):
    dataset = LegalRetrievalDataset.model_validate_json(FIXTURE_PATH.read_bytes())
    no_receipt = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
    no_receipt.pop("reviewReceipt", None)
    content_sha = stable_hash(no_receipt)

    # Self-signed receipt with recomputed datasetSha256 WITHOUT out-of-band authority hash stays BLOCKED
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
    fake_path = tmp_path / "self_signed.json"
    fake_path.write_text(self_signed.model_dump_json(indent=2), encoding="utf-8")

    out_dir = tmp_path / "p16-out"
    rc = cli_main(["legal-retrieval", "--dataset", str(fake_path), "--output-dir", str(out_dir)])
    assert rc == 0
    summary = json.loads(capsys.readouterr().out)
    assert summary["acceptanceStatus"] == "BLOCKED_UNTRUSTED_OR_MISSING_REVIEW_RECEIPT"

    manifest = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
    pq_bytes = (out_dir / "per_query_results.jsonl").read_bytes()
    assert manifest["perQueryResultsSha256"] == sha256(pq_bytes).hexdigest()
    assert len(manifest["strategyImplementationSha256"]) == 64

    with pytest.raises(FileExistsError, match="P16_OUTPUT_ALREADY_EXISTS"):
        run_legal_retrieval_benchmark(out_dir, dataset_path=fake_path, overwrite=False)
