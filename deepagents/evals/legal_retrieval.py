"""P16 LegalBench-RAG evaluation: Vietnamese legal retrieval, span overlap, and chunking comparison.

Why:
    Evaluates chunking granularity, citation span accuracy, and retrieval
    ranking on the official Vietnamese Công báo corpus (lcsp-402-vn-cong-bao-v1),
    comparing coarse article-level BM25 against clause/point-level retrieval
    that preserves article/clause lead-ins (conditions and exceptions).

How:
    Loads and validates legal_retrieval_vn_v1.json against VerifiedOfficialCorpus,
    builds both BASELINE_ARTICLE_BM25 and CLAUSE_LEADIN_BM25_V2 indices from the
    exact verified PDF extractions, scores Recall@k, Precision@k, spanOverlap,
    citationValidityRate, and meanContextChars separately on DEV and HOLDOUT.

Invariants:
    - Never modifies original Vietnamese legal text.
    - Separates retrieved citation integrity from semantic relevance.
    - Reports DEV and HOLDOUT separately and never claims reviewed legal
      acceptance while goldApprovalStatus != INDEPENDENTLY_REVIEWED.
"""

from __future__ import annotations

from collections import Counter
from hashlib import sha256
import json
import math
from pathlib import Path
import re
from typing import Any, Literal, Sequence

from pydantic import BaseModel, ConfigDict, Field

from evals.run_manifest import save_runtime_manifest, stable_hash
from evals.source_admission import (
    AS_OF_DATE_DEFAULT,
    OFFICIAL_CORPUS_ID,
    OFFICIAL_CORPUS_VERSION,
    VerifiedOfficialCorpus,
    _assemble_locator_chunks,
    detect_foreign_or_synthetic_markers,
    load_verified_vn_corpus,
)


FIXTURE_PATH = Path(__file__).resolve().parent / "fixtures" / "legal_retrieval_vn_v1.json"
_K_VALUES = (1, 3, 5, 10)
_TOKEN_RE = re.compile(r"[0-9a-zA-ZÀ-ỹ]+")
_DOC_NUM_RE = re.compile(r"\b(91|134|71|116)/2025/QH15\b|\b(142|33)/2026/(?:NĐ-CP|ND-CP|QĐ-TTg|QD-TTg)\b|\b(356)/2025/(?:NĐ-CP|ND-CP)\b|\b(05)/2026/(?:TT-BKHCN)\b", re.IGNORECASE)
_ART_RE = re.compile(r"Điều\s+(\d+)", re.IGNORECASE)
_CLAUSE_RE = re.compile(r"khoản\s+(\d+)", re.IGNORECASE)


class GoldLegalSpan(BaseModel):
    """Exact source-pinned legal span inside the official Vietnamese corpus."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    documentNumber: str = Field(min_length=1)
    locator: str = Field(min_length=1)
    pageStart: int = Field(ge=1)
    pageEnd: int = Field(ge=1)
    sourcePage: str = Field(min_length=1)
    pdfSha256: str = Field(min_length=64, max_length=64)
    spanStart: int = Field(ge=0)
    spanEnd: int = Field(ge=1)
    spanAnchor: str = Field(min_length=1)
    spanSha256: str = Field(min_length=64, max_length=64)


class LegalRetrievalQuery(BaseModel):
    """Single LegalBench-RAG query with split, category, and gold spans."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    queryId: str = Field(min_length=1)
    split: Literal["DEV", "HOLDOUT"]
    category: Literal["DEFINITION", "LONG_CLAUSE", "EXCEPTION_CONDITION", "CROSS_REFERENCE"]
    query: str = Field(min_length=1)
    goldSpans: tuple[GoldLegalSpan, ...] = Field(min_length=1)


class LegalRetrievalDataset(BaseModel):
    """Versioned LegalBench-RAG dataset pinned to lcsp-402-vn-cong-bao-v1."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    schemaVersion: Literal["LCSP_LEGAL_RETRIEVAL_VN_V1"]
    corpusId: str = Field(min_length=1)
    corpusVersion: str = Field(min_length=1)
    manifestSha256: str = Field(min_length=64, max_length=64)
    jurisdiction: str = Field(min_length=1)
    asOfDate: str = Field(min_length=10)
    goldApprovalStatus: Literal["SEEDED_UNREVIEWED", "INDEPENDENTLY_REVIEWED"]
    queries: tuple[LegalRetrievalQuery, ...] = Field(min_length=1)


class RetrievedLegalSpan(BaseModel):
    """Retrieved legal chunk/span with cryptographic provenance."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    documentNumber: str
    locator: str
    pageStart: int
    pageEnd: int
    sourcePage: str
    pdfSha256: str
    manifestSha256: str
    text: str
    textSha256: str
    score: float


def _tokenize(text: str) -> list[str]:
    """Business purpose: Tokenize Vietnamese legal text into lowercase alphanumeric/diacritic terms.

    Business rules:
    - Preserves Vietnamese diacritics so legal terms retain exact meaning.

    Execution flow:
    1. Match Unicode Vietnamese word tokens and lowercase them.

    Failure cases:
    - Empty input returns an empty list.

    Side effects:
    - None: pure tokenization.
    """
    return [tok.lower() for tok in _TOKEN_RE.findall(text)]


def validate_legal_retrieval_dataset(
    dataset: LegalRetrievalDataset,
    *,
    corpus: VerifiedOfficialCorpus | None = None,
) -> list[str]:
    """Business purpose: Validate P16 retrieval dataset against official Vietnamese corpus pins.

    Business rules:
    - Enforces VN jurisdiction, official corpusId/version/manifestSha256/asOfDate.
    - Requires >= 30 queries split across DEV and HOLDOUT with zero locator overlap.
    - Rejects foreign/synthetic markers, unverified ::dup-N locators, and span mismatches.

    Execution flow:
    1. Validate dataset-level corpus pins and minimum query/split counts.
    2. Validate every GoldLegalSpan against VerifiedOfficialCorpus text, pages, URL, and hashes.
    3. Verify DEV and HOLDOUT gold locators are strictly disjoint.

    Failure cases:
    - Returns list of descriptive validation errors; empty list means structurally valid.

    Side effects:
    - Read-only corpus verification.
    """
    verified = corpus or load_verified_vn_corpus()
    errors: list[str] = []

    if dataset.jurisdiction != "VN":
        errors.append(f"P16_JURISDICTION_REJECTED:{dataset.jurisdiction}")
    if dataset.corpusId != OFFICIAL_CORPUS_ID:
        errors.append(f"P16_CORPUS_ID_REJECTED:{dataset.corpusId}")
    if dataset.corpusVersion != OFFICIAL_CORPUS_VERSION:
        errors.append(f"P16_CORPUS_VERSION_REJECTED:{dataset.corpusVersion}")
    if dataset.manifestSha256 != verified.manifest_sha256:
        errors.append(f"P16_MANIFEST_SHA256_MISMATCH:{dataset.manifestSha256}")
    if dataset.asOfDate != AS_OF_DATE_DEFAULT:
        errors.append(f"P16_AS_OF_DATE_MISMATCH:{dataset.asOfDate}")
    if len(dataset.queries) < 30:
        errors.append(f"P16_MINIMUM_30_QUERIES_REQUIRED:{len(dataset.queries)}")

    split_locators: dict[str, set[tuple[str, str]]] = {"DEV": set(), "HOLDOUT": set()}
    seen_qids: set[str] = set()
    for q in dataset.queries:
        if q.queryId in seen_qids:
            errors.append(f"P16_DUPLICATE_QUERY_ID:{q.queryId}")
        seen_qids.add(q.queryId)
        errors.extend(detect_foreign_or_synthetic_markers(q.query))

        for span in q.goldSpans:
            errors.extend(detect_foreign_or_synthetic_markers(f"{span.documentNumber}\n{span.spanAnchor}"))
            if span.documentNumber not in verified.documents:
                errors.append(f"P16_UNKNOWN_DOCUMENT:{q.queryId}:{span.documentNumber}")
                continue
            doc = verified.documents[span.documentNumber]
            if span.pdfSha256 != doc.pdf_sha256:
                errors.append(f"P16_PDF_SHA256_MISMATCH:{q.queryId}:{span.documentNumber}")
            if span.sourcePage != doc.source_page:
                errors.append(f"P16_SOURCE_PAGE_MISMATCH:{q.queryId}:{span.sourcePage}")
            try:
                assembled, ps, pe = _assemble_locator_chunks(doc, span.locator)
            except ValueError as exc:
                errors.append(f"{exc}:{q.queryId}")
                continue
            if span.pageStart != ps or span.pageEnd != pe:
                errors.append(f"P16_PAGE_SPAN_MISMATCH:{q.queryId}:{span.locator}")
            if span.spanEnd > len(assembled) or assembled[span.spanStart : span.spanEnd] != span.spanAnchor:
                errors.append(f"P16_SPAN_ANCHOR_MISMATCH:{q.queryId}:{span.locator}")
            if sha256(span.spanAnchor.encode("utf-8")).hexdigest() != span.spanSha256:
                errors.append(f"P16_SPAN_SHA256_MISMATCH:{q.queryId}:{span.locator}")
            split_locators[q.split].add((span.documentNumber, span.locator))

    if not split_locators["DEV"] or not split_locators["HOLDOUT"]:
        errors.append("P16_DEV_AND_HOLDOUT_REQUIRED")
    if split_locators["DEV"] & split_locators["HOLDOUT"]:
        errors.append("P16_DEV_HOLDOUT_LOCATOR_OVERLAP")
    return errors


def validate_retrieved_citation(
    span: RetrievedLegalSpan,
    *,
    corpus: VerifiedOfficialCorpus,
) -> bool:
    """Business purpose: Verify that a retrieved legal citation traces back to exact verified official PDF bytes.

    Business rules:
    - Separates citation integrity from semantic relevance.
    - Rejects wrong manifest/PDF hashes, tampered text, or ungrounded locators.

    Execution flow:
    1. Check manifestSha256, documentNumber, pdfSha256, sourcePage, and textSha256.
    2. Re-assemble verified locator text and confirm exact normalized text grounding.

    Failure cases:
    - Any hash, URL, locator, or text mismatch returns False.

    Side effects:
    - None: pure verification against in-memory corpus.
    """
    if span.manifestSha256 != corpus.manifest_sha256:
        return False
    doc = corpus.documents.get(span.documentNumber)
    if doc is None:
        return False
    if span.pdfSha256 != doc.pdf_sha256 or span.sourcePage != doc.source_page:
        return False
    if sha256(span.text.encode("utf-8")).hexdigest() != span.textSha256:
        return False
    try:
        verified_text, ps, pe = _assemble_locator_chunks(doc, span.locator)
    except ValueError:
        return False
    if span.pageStart != ps or span.pageEnd != pe:
        return False
    return " ".join(span.text.split()) == " ".join(verified_text.split())


def _build_corpus_units(
    corpus: VerifiedOfficialCorpus,
    *,
    granularity: Literal["ARTICLE", "CLAUSE"],
) -> list[dict[str, Any]]:
    """Business purpose: Build deterministic retrieval units from verified official Vietnamese chunks.

    Business rules:
    - ARTICLE granularity groups all chunks of an article together (baseline).
    - CLAUSE granularity preserves atomic clause/point units with article/clause lead-ins (focused).
    - Never modifies original Vietnamese legal text; skips unverified ::dup-N chunks.

    Execution flow:
    1. Collect clean locators per document at the requested granularity.
    2. Assemble each locator via _assemble_locator_chunks and compute token frequencies.

    Failure cases:
    - Skips locators that fail _assemble_locator_chunks (e.g. unverified duplicates).

    Side effects:
    - None: pure in-memory index construction.
    """
    units: list[dict[str, Any]] = []
    for doc_num, doc in corpus.documents.items():
        seen_locs: set[str] = set()
        for chunk in doc.chunks:
            raw_loc = chunk["locator"].partition("::part-")[0]
            if "::dup-" in raw_loc or not raw_loc.startswith("art-"):
                continue
            loc = raw_loc.split("::")[0] if granularity == "ARTICLE" else raw_loc
            if loc in seen_locs:
                continue
            seen_locs.add(loc)
            try:
                text, ps, pe = _assemble_locator_chunks(doc, loc)
            except ValueError:
                continue
            tokens = _tokenize(text)
            units.append({
                "documentNumber": doc_num,
                "locator": loc,
                "pageStart": ps,
                "pageEnd": pe,
                "sourcePage": doc.source_page,
                "pdfSha256": doc.pdf_sha256,
                "manifestSha256": corpus.manifest_sha256,
                "text": text,
                "textSha256": sha256(text.encode("utf-8")).hexdigest(),
                "tokens": tokens,
                "tf": Counter(tokens),
                "len": len(tokens),
            })
    return units


def _bm25_retrieve(
    query: str,
    units: Sequence[dict[str, Any]],
    *,
    top_k: int = 10,
    boost_structure: bool = False,
) -> list[RetrievedLegalSpan]:
    """Business purpose: Rank verified Vietnamese legal units with deterministic BM25.

    Business rules:
    - Uses standard BM25 (k1=1.5, b=0.75) over tokenized Vietnamese legal text.
    - When boost_structure is True, adds deterministic structural score bonuses for
      explicit document number, Điều, and khoản references in the query.

    Execution flow:
    1. Compute corpus document frequencies and average unit length.
    2. Score each unit and sort deterministically by (-score, documentNumber, locator).
    3. Return top_k RetrievedLegalSpan objects.

    Failure cases:
    - Empty unit list returns empty results.

    Side effects:
    - None: pure in-memory ranking.
    """
    if not units:
        return []
    q_tokens = _tokenize(query)
    n_docs = len(units)
    avg_dl = sum(u["len"] for u in units) / max(1, n_docs)
    df: Counter[str] = Counter()
    for u in units:
        df.update(u["tf"].keys())

    # Extract explicit Vietnamese legal references when boost_structure is enabled.
    doc_hints: set[str] = set()
    art_hints: set[str] = set()
    clause_hints: set[str] = set()
    if boost_structure:
        for m in _DOC_NUM_RE.finditer(query):
            raw = m.group(0).upper().replace("Đ", "D")
            doc_hints.add(raw.replace("/", "-"))
        for m in _ART_RE.finditer(query):
            art_hints.add(f"art-{m.group(1)}")
        for m in _CLAUSE_RE.finditer(query):
            clause_hints.add(f"cl-{m.group(1)}")

    k1, b = 1.5, 0.75
    scored: list[tuple[float, dict[str, Any]]] = []
    for u in units:
        score = 0.0
        dl = u["len"]
        tf = u["tf"]
        for tok in q_tokens:
            freq = tf.get(tok, 0)
            if freq == 0:
                continue
            idf = math.log(1.0 + (n_docs - df[tok] + 0.5) / (df[tok] + 0.5))
            denom = freq + k1 * (1.0 - b + b * dl / max(1.0, avg_dl))
            score += idf * (freq * (k1 + 1.0)) / denom
        if boost_structure:
            if u["documentNumber"] in doc_hints:
                score += 2.5
            if any(u["locator"] == a or u["locator"].startswith(f"{a}::") for a in art_hints):
                score += 2.0
            if any(f"::{c}" in u["locator"] for c in clause_hints):
                score += 1.5
        scored.append((score, u))

    scored.sort(key=lambda pair: (-pair[0], pair[1]["documentNumber"], pair[1]["locator"]))
    return [
        RetrievedLegalSpan(
            documentNumber=u["documentNumber"],
            locator=u["locator"],
            pageStart=u["pageStart"],
            pageEnd=u["pageEnd"],
            sourcePage=u["sourcePage"],
            pdfSha256=u["pdfSha256"],
            manifestSha256=u["manifestSha256"],
            text=u["text"],
            textSha256=u["textSha256"],
            score=round(s, 6),
        )
        for s, u in scored[:top_k]
    ]


def _span_overlap(retrieved: RetrievedLegalSpan, gold: GoldLegalSpan) -> float:
    """Business purpose: Compute character-level overlap ratio between a retrieved span and a gold span.

    Business rules:
    - Requires matching documentNumber and compatible article/clause locator.
    - Computes exact normalized containment/overlap ratio in [0.0, 1.0].

    Execution flow:
    1. Return 0.0 if documentNumbers differ or locators are unrelated.
    2. Compute character-level overlap against gold.spanAnchor.

    Failure cases:
    - Unmatched spans return 0.0.

    Side effects:
    - None: pure calculation.
    """
    if retrieved.documentNumber != gold.documentNumber:
        return 0.0
    if not (
        retrieved.locator == gold.locator
        or retrieved.locator.startswith(f"{gold.locator}::")
        or gold.locator.startswith(f"{retrieved.locator}::")
    ):
        return 0.0
    r_norm = " ".join(retrieved.text.split())
    g_norm = " ".join(gold.spanAnchor.split())
    if not r_norm or not g_norm:
        return 0.0
    if g_norm in r_norm:
        # Exact containment: penalize oversized context via precision-like IoU ratio
        return round(len(g_norm) / len(r_norm), 6)
    if r_norm in g_norm:
        return round(len(r_norm) / len(g_norm), 6)
    return 0.0


def evaluate_retrieval_strategy(
    *,
    queries: Sequence[LegalRetrievalQuery],
    units: Sequence[dict[str, Any]],
    corpus: VerifiedOfficialCorpus,
    boost_structure: bool,
    k_values: Sequence[int] = _K_VALUES,
) -> dict[str, Any]:
    """Business purpose: Score Recall@k, Precision@k, spanOverlap, citationValidityRate, and context size.

    Business rules:
    - Separates citation integrity (validate_retrieved_citation) from semantic relevance.
    - Computes metrics over the exact supplied query cohort (DEV or HOLDOUT).

    Execution flow:
    1. Retrieve top-max(k) spans for each query.
    2. Compute Recall@k, Precision@k, spanOverlap@5, citationValidityRate@5, and meanContextChars@5.

    Failure cases:
    - Empty query list raises ValueError.

    Side effects:
    - None: pure in-memory evaluation.
    """
    if not queries:
        raise ValueError("P16_QUERIES_EMPTY")
    max_k = max(k_values)
    recall_sums = {k: 0.0 for k in k_values}
    precision_sums = {k: 0.0 for k in k_values}
    overlap_sum = 0.0
    valid_cites = 0
    total_cites = 0
    context_chars_sum = 0

    for q in queries:
        hits = _bm25_retrieve(q.query, units, top_k=max_k, boost_structure=boost_structure)
        for k in k_values:
            top_hits = hits[:k]
            matched_gold = sum(
                1 for g in q.goldSpans if any(_span_overlap(h, g) > 0.0 for h in top_hits)
            )
            matched_hits = sum(
                1 for h in top_hits if any(_span_overlap(h, g) > 0.0 for g in q.goldSpans)
            )
            recall_sums[k] += matched_gold / len(q.goldSpans)
            precision_sums[k] += matched_hits / max(1, len(top_hits))

        top5 = hits[:5]
        context_chars_sum += sum(len(h.text) for h in top5)
        for h in top5:
            total_cites += 1
            if validate_retrieved_citation(h, corpus=corpus):
                valid_cites += 1
        best_overlaps = [
            max((_span_overlap(h, g) for h in top5), default=0.0)
            for g in q.goldSpans
        ]
        overlap_sum += sum(best_overlaps) / len(q.goldSpans)

    n = len(queries)
    return {
        "queryCount": n,
        "recallAtK": {f"recall@{k}": round(recall_sums[k] / n, 4) for k in k_values},
        "precisionAtK": {f"precision@{k}": round(precision_sums[k] / n, 4) for k in k_values},
        "meanSpanOverlapAt5": round(overlap_sum / n, 4),
        "citationValidityRateAt5": round(valid_cites / max(1, total_cites), 4),
        "meanContextCharsAt5": round(context_chars_sum / n, 1),
    }


def run_legal_retrieval_benchmark(
    output_dir: Path,
    *,
    dataset_path: Path = FIXTURE_PATH,
) -> dict[str, Any]:
    """Business purpose: Execute the P16 LegalBench-RAG comparison on official Vietnamese law.

    Business rules:
    - Enforces official Vietnamese corpus admission before scoring.
    - Compares BASELINE_ARTICLE_BM25 vs CLAUSE_LEADIN_BM25_V2 on identical DEV and HOLDOUT splits.
    - Persists immutable manifest.json, report.json, and report.md.

    Execution flow:
    1. Load and verify VerifiedOfficialCorpus and LegalRetrievalDataset.
    2. Build ARTICLE and CLAUSE indices from verified PDF chunks.
    3. Score both strategies on DEV and HOLDOUT and write outputs.

    Failure cases:
    - Dataset admission or corpus verification errors raise ValueError.

    Side effects:
    - Writes manifest.json, report.json, and report.md under output_dir.
    """
    corpus = load_verified_vn_corpus()
    raw_bytes = dataset_path.read_bytes()
    dataset = LegalRetrievalDataset.model_validate_json(raw_bytes)
    errors = validate_legal_retrieval_dataset(dataset, corpus=corpus)
    if errors:
        raise ValueError(f"P16_DATASET_ADMISSION_FAILED:{';'.join(errors)}")

    article_units = _build_corpus_units(corpus, granularity="ARTICLE")
    clause_units = _build_corpus_units(corpus, granularity="CLAUSE")

    dev_q = [q for q in dataset.queries if q.split == "DEV"]
    holdout_q = [q for q in dataset.queries if q.split == "HOLDOUT"]

    results = {
        "BASELINE_ARTICLE_BM25": {
            "DEV": evaluate_retrieval_strategy(queries=dev_q, units=article_units, corpus=corpus, boost_structure=False),
            "HOLDOUT": evaluate_retrieval_strategy(queries=holdout_q, units=article_units, corpus=corpus, boost_structure=False),
        },
        "CLAUSE_LEADIN_BM25_V2": {
            "DEV": evaluate_retrieval_strategy(queries=dev_q, units=clause_units, corpus=corpus, boost_structure=True),
            "HOLDOUT": evaluate_retrieval_strategy(queries=holdout_q, units=clause_units, corpus=corpus, boost_structure=True),
        },
    }

    report = {
        "schemaVersion": "LCSP_P16_LEGAL_RETRIEVAL_REPORT_V1",
        "corpusId": OFFICIAL_CORPUS_ID,
        "corpusVersion": OFFICIAL_CORPUS_VERSION,
        "manifestSha256": corpus.manifest_sha256,
        "datasetSha256": sha256(raw_bytes).hexdigest(),
        "goldApprovalStatus": dataset.goldApprovalStatus,
        "acceptanceStatus": "BLOCKED_UNREVIEWED_GOLD" if dataset.goldApprovalStatus != "INDEPENDENTLY_REVIEWED" else "READY",
        "unitCounts": {
            "articleUnits": len(article_units),
            "clauseUnits": len(clause_units),
        },
        "results": results,
    }

    output_dir.mkdir(parents=True, exist_ok=True)
    manifest_payload = {
        "schemaVersion": "LCSP_P16_MANIFEST_V1",
        "corpusId": OFFICIAL_CORPUS_ID,
        "corpusManifestSha256": corpus.manifest_sha256,
        "datasetSha256": report["datasetSha256"],
        "reportSha256": stable_hash(report),
    }
    manifest = {**manifest_payload, "manifestSha256": stable_hash(manifest_payload)}
    save_runtime_manifest(output_dir / "manifest.json", manifest)
    (output_dir / "report.json").write_text(
        json.dumps(report, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    b_hold = results["BASELINE_ARTICLE_BM25"]["HOLDOUT"]
    f_hold = results["CLAUSE_LEADIN_BM25_V2"]["HOLDOUT"]
    md = "\n".join([
        "# LCSP P16 · LegalBench-RAG Vietnamese Legal Retrieval Report",
        "",
        f"- **Corpus:** `{OFFICIAL_CORPUS_ID}` (`{OFFICIAL_CORPUS_VERSION}`, manifest `{corpus.manifest_sha256}`)",
        f"- **Gold Status:** `{dataset.goldApprovalStatus}` (`{report['acceptanceStatus']}`)",
        f"- **Queries:** {len(dataset.queries)} (`DEV={len(dev_q)}`, `HOLDOUT={len(holdout_q)}`)",
        "",
        "## HOLDOUT Comparison (Baseline Article vs Focused Clause+Lead-In)",
        "",
        "| Strategy | Recall@5 | Precision@5 | Span Overlap@5 | Citation Validity@5 | Mean Context Chars@5 |",
        "|---|---:|---:|---:|---:|---:|",
        f"| `BASELINE_ARTICLE_BM25` | {b_hold['recallAtK']['recall@5']} | {b_hold['precisionAtK']['precision@5']} | {b_hold['meanSpanOverlapAt5']} | {b_hold['citationValidityRateAt5']} | {b_hold['meanContextCharsAt5']} |",
        f"| `CLAUSE_LEADIN_BM25_V2` | {f_hold['recallAtK']['recall@5']} | {f_hold['precisionAtK']['precision@5']} | {f_hold['meanSpanOverlapAt5']} | {f_hold['citationValidityRateAt5']} | {f_hold['meanContextCharsAt5']} |",
        "",
    ])
    (output_dir / "report.md").write_text(md, encoding="utf-8")
    return report
