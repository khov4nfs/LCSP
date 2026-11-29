"""P16 LegalBench-RAG evaluation: Vietnamese legal retrieval, interval-union span coverage, and product baseline comparison.

Why:
    Evaluates chunking granularity, citation span accuracy, and retrieval
    ranking on the official Vietnamese Công báo corpus (lcsp-402-vn-cong-bao-v1),
    comparing the current product search contract (PRODUCT_SEARCH_PINNED_LEGAL_SOURCE,
    replaying SearchPinnedLegalSourceHandler) against experimental BM25
    comparators (BASELINE_ARTICLE_BM25 and CLAUSE_LEADIN_BM25_V2).

How:
    Loads and validates legal_retrieval_vn_v1.json against VerifiedOfficialCorpus,
    computes both raw retrieval relevance and citation-verified metrics using
    true character-interval union coverage, validates citations across every k,
    persists per-query ranked results for independent rescoring, and enforces
    overwrite protection and review-receipt gating.

Invariants:
    - Never modifies original Vietnamese legal text.
    - Separates raw relevance from citation-verified grounded coverage.
    - Reports DEV and HOLDOUT separately and requires a bound reviewReceipt
      before any READY acceptance status.
"""

from __future__ import annotations

from collections import Counter
from hashlib import sha256
import json
import math
from pathlib import Path
import re
from typing import Any, Literal, Sequence
import unicodedata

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
_DOC_NUM_RE = re.compile(
    r"\b(91|134|71|116)/2025/QH15\b|\b(142|33)/2026/(?:NĐ-CP|ND-CP|QĐ-TTg|QD-TTg)\b|\b(356)/2025/(?:NĐ-CP|ND-CP)\b|\b(05)/2026/(?:TT-BKHCN)\b",
    re.IGNORECASE,
)
_ART_RE = re.compile(r"Điều\s+(\d+)", re.IGNORECASE)
_CLAUSE_RE = re.compile(r"khoản\s+(\d+)", re.IGNORECASE)

# Exact parity with @lcsp/contracts PINNED_LEGAL_SOURCE_SEARCH_LIMITS
PRODUCT_SEARCH_MAX_TERMS = 6
PRODUCT_SEARCH_MAX_RESULTS = 15
PRODUCT_SEARCH_SNIPPET_RADIUS = 160
STRATEGY_VERSIONS = {
    "PRODUCT_SEARCH_PINNED_LEGAL_SOURCE": "search-pinned-legal-source.handler.ts@L13-L148",
    "BASELINE_ARTICLE_BM25": "experimental-article-bm25-v1",
    "CLAUSE_LEADIN_BM25_V2": "experimental-clause-leadin-bm25-v2",
}


class SourceChunkComponent(BaseModel):
    """Exact raw PDF chunk coordinates and digest inside a verified document."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    chunkId: str = Field(min_length=1)
    locator: str = Field(min_length=1)
    pageStart: int = Field(ge=1)
    pageEnd: int = Field(ge=1)
    rawCharStart: int = Field(ge=0)
    rawCharEnd: int = Field(ge=1)
    rawTextSha256: str = Field(min_length=64, max_length=64)


class GoldLegalSpan(BaseModel):
    """Exact source-pinned legal span distinguishing assembled context from raw chunk coordinates."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    documentNumber: str = Field(min_length=1)
    locator: str = Field(min_length=1)
    pageStart: int = Field(ge=1)
    pageEnd: int = Field(ge=1)
    sourcePage: str = Field(min_length=1)
    pdfSha256: str = Field(min_length=64, max_length=64)
    assembledContext: str = Field(min_length=1)
    assembledContextSha256: str = Field(min_length=64, max_length=64)
    sourceChunkComponents: tuple[SourceChunkComponent, ...] = Field(min_length=1)


class LegalRetrievalQuery(BaseModel):
    """Single LegalBench-RAG query with split, category, and gold spans."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    queryId: str = Field(min_length=1)
    split: Literal["DEV", "HOLDOUT"]
    category: Literal["DEFINITION", "LONG_CLAUSE", "EXCEPTION_CONDITION", "CROSS_REFERENCE"]
    query: str = Field(min_length=1)
    goldSpans: tuple[GoldLegalSpan, ...] = Field(min_length=1)


class ReviewReceipt(BaseModel):
    """Independent human review receipt bound to the dataset digest."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    reviewerId: str = Field(min_length=1)
    reviewedAt: str = Field(min_length=1)
    datasetSha256: str = Field(min_length=64, max_length=64)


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
    reviewReceipt: ReviewReceipt | None = None
    queries: tuple[LegalRetrievalQuery, ...] = Field(min_length=1)


class RetrievedLegalSpan(BaseModel):
    """Retrieved legal chunk/span with exact source coordinates and cryptographic provenance."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    documentNumber: str
    locator: str
    chunkIds: tuple[str, ...] = ()
    sourceStart: int = Field(ge=0)
    sourceEnd: int = Field(ge=1)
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


def search_terms_of(text: str) -> list[str]:
    """Business purpose: Normalize a query identically to SearchPinnedLegalSourceHandler.searchTermsOf.

    Business rules:
    - Applies NFKC normalization, whitespace splitting, lowercasing, minimum length 2,
      order-preserving deduplication, and MAX_TERMS (6) truncation.

    Execution flow:
    1. Normalize with NFKC and split on whitespace.
    2. Lowercase, filter len >= 2, deduplicate, and bound to PRODUCT_SEARCH_MAX_TERMS.

    Failure cases:
    - Empty or <2-char input returns an empty list.

    Side effects:
    - None: pure normalization.
    """
    seen: set[str] = set()
    terms: list[str] = []
    for raw in unicodedata.normalize("NFKC", text).split():
        t = raw.strip().lower()
        if len(t) >= 2 and t not in seen:
            seen.add(t)
            terms.append(t)
            if len(terms) >= PRODUCT_SEARCH_MAX_TERMS:
                break
    return terms


def validate_legal_retrieval_dataset(
    dataset: LegalRetrievalDataset,
    *,
    corpus: VerifiedOfficialCorpus | None = None,
) -> list[str]:
    """Business purpose: Validate P16 retrieval dataset against official Vietnamese corpus pins.

    Business rules:
    - Enforces VN jurisdiction, official corpusId/version/manifestSha256/asOfDate.
    - Requires >= 30 queries split across DEV and HOLDOUT with zero clause-level leakage
      on isolated definition/exception/long-clause cohorts.
    - Rejects foreign/synthetic markers, unverified ::dup-N locators, and raw chunk mismatches.

    Execution flow:
    1. Validate dataset-level corpus pins and minimum query/split counts.
    2. Validate every GoldLegalSpan's assembledContext and sourceChunkComponents against
       VerifiedOfficialCorpus.
    3. Verify DEV and HOLDOUT clause isolation.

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

    split_clauses: dict[str, set[tuple[str, str]]] = {"DEV": set(), "HOLDOUT": set()}
    seen_qids: set[str] = set()
    for q in dataset.queries:
        if q.queryId in seen_qids:
            errors.append(f"P16_DUPLICATE_QUERY_ID:{q.queryId}")
        seen_qids.add(q.queryId)
        errors.extend(detect_foreign_or_synthetic_markers(q.query))

        for span in q.goldSpans:
            errors.extend(detect_foreign_or_synthetic_markers(f"{span.documentNumber}\n{span.assembledContext}"))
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
            if assembled != span.assembledContext:
                errors.append(f"P16_ASSEMBLED_CONTEXT_MISMATCH:{q.queryId}:{span.locator}")
            if sha256(span.assembledContext.encode("utf-8")).hexdigest() != span.assembledContextSha256:
                errors.append(f"P16_ASSEMBLED_SHA256_MISMATCH:{q.queryId}:{span.locator}")

            chunks_by_loc = {c["locator"]: c for c in doc.chunks}
            for comp in span.sourceChunkComponents:
                raw_chunk = chunks_by_loc.get(comp.locator)
                if raw_chunk is None:
                    errors.append(f"P16_CHUNK_LOCATOR_MISSING:{q.queryId}:{comp.locator}")
                    continue
                if raw_chunk["pageStart"] != comp.pageStart or raw_chunk["pageEnd"] != comp.pageEnd:
                    errors.append(f"P16_CHUNK_PAGE_MISMATCH:{q.queryId}:{comp.locator}")
                if comp.rawCharEnd > len(raw_chunk["content"]):
                    errors.append(f"P16_CHUNK_SPAN_OUT_OF_BOUNDS:{q.queryId}:{comp.locator}")
                else:
                    sub = raw_chunk["content"][comp.rawCharStart : comp.rawCharEnd]
                    if sha256(sub.encode("utf-8")).hexdigest() != comp.rawTextSha256:
                        errors.append(f"P16_CHUNK_SHA256_MISMATCH:{q.queryId}:{comp.locator}")

            if q.category in {"DEFINITION", "EXCEPTION_CONDITION", "LONG_CLAUSE"}:
                parent_clause = "::".join(span.locator.split("::")[:2])
                split_clauses[q.split].add((span.documentNumber, parent_clause))

    if not any(q.split == "DEV" for q in dataset.queries) or not any(q.split == "HOLDOUT" for q in dataset.queries):
        errors.append("P16_DEV_AND_HOLDOUT_REQUIRED")
    if split_clauses["DEV"] & split_clauses["HOLDOUT"]:
        errors.append("P16_DEV_HOLDOUT_CLAUSE_OVERLAP")
    return errors


def validate_retrieved_citation(
    span: RetrievedLegalSpan,
    *,
    corpus: VerifiedOfficialCorpus,
) -> bool:
    """Business purpose: Verify that a retrieved legal citation traces back to exact verified official PDF bytes.

    Business rules:
    - Separates citation integrity from semantic relevance.
    - Rejects wrong manifest/PDF hashes, tampered text, out-of-bounds offsets, or ungrounded locators.

    Execution flow:
    1. Check manifestSha256, documentNumber, pdfSha256, sourcePage, and textSha256.
    2. Re-assemble verified locator text (or raw chunk for snippet hits) and verify exact grounding.

    Failure cases:
    - Any hash, URL, locator, offset, or text mismatch returns False.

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

    # Check if this span is a raw chunk snippet (e.g. from PRODUCT_SEARCH_PINNED_LEGAL_SOURCE)
    chunks_by_loc = {c["locator"]: c for c in doc.chunks}
    raw_chunk = chunks_by_loc.get(span.locator)
    if raw_chunk is not None and span.sourceEnd <= len(raw_chunk["content"]):
        if raw_chunk["content"][span.sourceStart : span.sourceEnd] == span.text:
            return span.pageStart == raw_chunk["pageStart"] and span.pageEnd == raw_chunk["pageEnd"]

    try:
        verified_text, ps, pe = _assemble_locator_chunks(doc, span.locator)
    except ValueError:
        return False
    if span.pageStart != ps or span.pageEnd != pe:
        return False
    if span.sourceEnd > len(verified_text):
        return False
    return verified_text[span.sourceStart : span.sourceEnd] == span.text


def _build_corpus_units(
    corpus: VerifiedOfficialCorpus,
    *,
    granularity: Literal["RAW_CHUNK", "ARTICLE", "CLAUSE"],
) -> list[dict[str, Any]]:
    """Business purpose: Build deterministic retrieval units from verified official Vietnamese chunks.

    Business rules:
    - RAW_CHUNK mirrors LegalDocumentChunk rows searched by SearchPinnedLegalSourceHandler.
    - ARTICLE groups all chunks of an article together (experimental baseline).
    - CLAUSE preserves atomic clause/point units with article/clause lead-ins (experimental focused).

    Execution flow:
    1. Collect clean locators/chunks per document at the requested granularity.
    2. Compute SHA-256 digests and token frequencies without altering source text.

    Failure cases:
    - Skips locators that fail _assemble_locator_chunks (e.g. unverified duplicates).

    Side effects:
    - None: pure in-memory index construction.
    """
    units: list[dict[str, Any]] = []
    for doc_num, doc in corpus.documents.items():
        if granularity == "RAW_CHUNK":
            for chunk in doc.chunks:
                loc = chunk["locator"]
                if "::dup-" in loc:
                    continue
                text = chunk["content"]
                tokens = _tokenize(text)
                units.append({
                    "documentNumber": doc_num,
                    "locator": loc,
                    "chunkIds": (chunk.get("id") or f"{doc_num}::{loc}",),
                    "pageStart": chunk["pageStart"],
                    "pageEnd": chunk["pageEnd"],
                    "sourcePage": doc.source_page,
                    "pdfSha256": doc.pdf_sha256,
                    "manifestSha256": corpus.manifest_sha256,
                    "text": text,
                    "textSha256": sha256(text.encode("utf-8")).hexdigest(),
                    "tokens": tokens,
                    "tf": Counter(tokens),
                    "len": len(tokens),
                })
            continue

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
            child_ids = tuple(
                c.get("id") or f"{doc_num}::{c['locator']}"
                for c in doc.chunks
                if "::dup-" not in c["locator"]
                and (c["locator"] == loc or c["locator"].startswith(f"{loc}::"))
            )
            tokens = _tokenize(text)
            units.append({
                "documentNumber": doc_num,
                "locator": loc,
                "chunkIds": child_ids,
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


def product_search_pinned_legal_source(
    query: str,
    raw_units: Sequence[dict[str, Any]],
    *,
    top_k: int = PRODUCT_SEARCH_MAX_RESULTS,
) -> list[RetrievedLegalSpan]:
    """Business purpose: Replay SearchPinnedLegalSourceHandler semantics as the true product baseline.

    Business rules:
    - Normalizes query with search_terms_of (NFKC, len >= 2, max 6 terms).
    - Requires case-insensitive AND containment of every term in the raw chunk content.
    - Orders matches by (documentNumber ASC, locator ASC), bounded by min(top_k, MAX_RESULTS).
    - Slices [max(0, at - 160) : min(len, at + 160)] with exact sourceStart/sourceEnd offsets.

    Execution flow:
    1. Extract canonical search terms.
    2. Filter matching raw chunks and sort by (documentNumber, locator).
    3. Slice bounded snippet and record exact source offsets and SHA-256.

    Failure cases:
    - Empty query terms or no AND match returns an empty list.

    Side effects:
    - None: pure in-memory replay.
    """
    terms = search_terms_of(query)
    if not terms:
        return []
    matches = []
    for u in raw_units:
        lowered = u["text"].lower()
        if all(t in lowered for t in terms):
            matches.append(u)
    matches.sort(key=lambda u: (u["documentNumber"], u["locator"]))

    limit = min(top_k, PRODUCT_SEARCH_MAX_RESULTS)
    results: list[RetrievedLegalSpan] = []
    for u in matches[:limit]:
        content = u["text"]
        lowered = content.lower()
        positions = [lowered.index(t) for t in terms if t in lowered]
        at = min(positions) if positions else 0
        start = max(0, at - PRODUCT_SEARCH_SNIPPET_RADIUS)
        end = min(len(content), at + PRODUCT_SEARCH_SNIPPET_RADIUS)
        snippet = content[start:end]
        results.append(
            RetrievedLegalSpan(
                documentNumber=u["documentNumber"],
                locator=u["locator"],
                chunkIds=u["chunkIds"],
                sourceStart=start,
                sourceEnd=end,
                pageStart=u["pageStart"],
                pageEnd=u["pageEnd"],
                sourcePage=u["sourcePage"],
                pdfSha256=u["pdfSha256"],
                manifestSha256=u["manifestSha256"],
                text=snippet,
                textSha256=sha256(snippet.encode("utf-8")).hexdigest(),
                score=1.0,
            )
        )
    return results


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
    3. Return top_k RetrievedLegalSpan objects with exact sourceStart=0, sourceEnd=len(text).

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
            chunkIds=u["chunkIds"],
            sourceStart=0,
            sourceEnd=len(u["text"]),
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


def _merge_intervals(intervals: Sequence[tuple[int, int]]) -> list[tuple[int, int]]:
    """Business purpose: Merge overlapping or adjacent character intervals for deduplicated coverage.

    Business rules:
    - Ignores empty/inverted intervals where end <= start.

    Execution flow:
    1. Sort valid intervals by (start, end).
    2. Merge intervals where next.start <= current.end.

    Failure cases:
    - Empty input returns an empty list.

    Side effects:
    - None: pure interval arithmetic.
    """
    valid = sorted((s, e) for s, e in intervals if e > s)
    if not valid:
        return []
    merged = [valid[0]]
    for s, e in valid[1:]:
        ps, pe = merged[-1]
        if s <= pe:
            merged[-1] = (ps, max(pe, e))
        else:
            merged.append((s, e))
    return merged


def _gold_interval_coverage(
    hits: Sequence[RetrievedLegalSpan],
    gold: GoldLegalSpan,
) -> float:
    """Business purpose: Compute deduplicated character-interval union coverage for one gold span.

    Business rules:
    - Maps each hit matching gold's document and compatible locator onto gold's coordinate space.
    - Merges overlapping intervals so repeated hits cannot inflate coverage above 1.0,
      while complementary fragments sum cleanly.

    Execution flow:
    1. Determine gold coordinate length from assembledContext.
    2. Project each matching hit's [sourceStart, sourceEnd) interval into gold coordinates.
    3. Merge intervals and return covered_chars / len(gold.assembledContext).

    Failure cases:
    - Unmatched document or locator contributes 0 coverage.

    Side effects:
    - None: pure interval computation.
    """
    gold_len = len(gold.assembledContext)
    if gold_len <= 0:
        return 0.0
    intervals: list[tuple[int, int]] = []
    for h in hits:
        if h.documentNumber != gold.documentNumber:
            continue
        if not (
            h.locator == gold.locator
            or h.locator.startswith(f"{gold.locator}::")
            or gold.locator.startswith(f"{h.locator}::")
        ):
            continue
        if h.locator == gold.locator and h.sourceEnd <= gold_len and gold.assembledContext[h.sourceStart : h.sourceEnd] == h.text:
            intervals.append((h.sourceStart, h.sourceEnd))
        else:
            # Map chunk or broader article hit onto gold.assembledContext via exact substring locate
            idx = gold.assembledContext.find(h.text)
            if idx >= 0:
                intervals.append((idx, idx + len(h.text)))
            elif gold.assembledContext in h.text:
                intervals.append((0, gold_len))
    merged = _merge_intervals(intervals)
    covered = sum(e - s for s, e in merged)
    return round(min(1.0, covered / gold_len), 6)


def _hit_matches_gold(hit: RetrievedLegalSpan, gold: GoldLegalSpan) -> bool:
    """Business purpose: Determine whether a single retrieved hit intersects a gold span.

    Business rules:
    - Requires positive interval coverage on the same document and compatible locator.

    Execution flow:
    1. Evaluate _gold_interval_coverage([hit], gold) > 0.0.

    Failure cases:
    - Non-intersecting hits return False.

    Side effects:
    - None: pure predicate.
    """
    return _gold_interval_coverage([hit], gold) > 0.0


def evaluate_retrieval_hits(
    *,
    queries: Sequence[LegalRetrievalQuery],
    hits_by_query: dict[str, Sequence[RetrievedLegalSpan]],
    corpus: VerifiedOfficialCorpus,
    k_values: Sequence[int] = _K_VALUES,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Business purpose: Score raw vs citation-valid retrieval metrics and per-query records.

    Business rules:
    - Separates raw relevance (ignoring citation validity) from citation-valid grounded metrics.
    - Invalid citations (failed validate_retrieved_citation) earn 0.0 in all citationValid* metrics.
    - Computes citationValidityRateAtK across every k in k_values.

    Execution flow:
    1. Validate every retrieved hit once via validate_retrieved_citation.
    2. Compute raw and citation-valid Recall@k, Precision@k, union span coverage, and citationValidityRate@k.
    3. Emit aggregate metrics and per-query records for independent rescoring.

    Failure cases:
    - Empty query list raises ValueError.

    Side effects:
    - None: pure in-memory scoring.
    """
    if not queries:
        raise ValueError("P16_QUERIES_EMPTY")
    raw_recall = {k: 0.0 for k in k_values}
    raw_prec = {k: 0.0 for k in k_values}
    valid_recall = {k: 0.0 for k in k_values}
    valid_prec = {k: 0.0 for k in k_values}
    valid_rate = {k: 0.0 for k in k_values}
    raw_union_sum = 0.0
    valid_union_sum = 0.0
    context_chars_sum = 0
    per_query: list[dict[str, Any]] = []

    for q in queries:
        hits = list(hits_by_query.get(q.queryId, ()))
        validity = [validate_retrieved_citation(h, corpus=corpus) for h in hits]
        for k in k_values:
            top_k_hits = hits[:k]
            top_k_valid = [h for h, ok in zip(top_k_hits, validity[:k]) if ok]
            valid_rate[k] += len(top_k_valid) / max(1, len(top_k_hits)) if top_k_hits else 0.0

            raw_matched_g = sum(1 for g in q.goldSpans if any(_hit_matches_gold(h, g) for h in top_k_hits))
            raw_matched_h = sum(1 for h in top_k_hits if any(_hit_matches_gold(h, g) for g in q.goldSpans))
            raw_recall[k] += raw_matched_g / len(q.goldSpans)
            raw_prec[k] += raw_matched_h / max(1, len(top_k_hits)) if top_k_hits else 0.0

            val_matched_g = sum(1 for g in q.goldSpans if any(_hit_matches_gold(h, g) for h in top_k_valid))
            val_matched_h = sum(1 for h in top_k_valid if any(_hit_matches_gold(h, g) for g in q.goldSpans))
            valid_recall[k] += val_matched_g / len(q.goldSpans)
            valid_prec[k] += val_matched_h / max(1, len(top_k_hits)) if top_k_hits else 0.0

        top5_hits = hits[:5]
        top5_valid = [h for h, ok in zip(top5_hits, validity[:5]) if ok]
        context_chars_sum += sum(len(h.text) for h in top5_hits)
        q_raw_union = sum(_gold_interval_coverage(top5_hits, g) for g in q.goldSpans) / len(q.goldSpans)
        q_val_union = sum(_gold_interval_coverage(top5_valid, g) for g in q.goldSpans) / len(q.goldSpans)
        raw_union_sum += q_raw_union
        valid_union_sum += q_val_union

        per_query.append({
            "queryId": q.queryId,
            "split": q.split,
            "category": q.category,
            "rawSpanUnionCoverageAt5": round(q_raw_union, 6),
            "citationValidSpanUnionCoverageAt5": round(q_val_union, 6),
            "hits": [
                {
                    "documentNumber": h.documentNumber,
                    "locator": h.locator,
                    "chunkIds": list(h.chunkIds),
                    "sourceStart": h.sourceStart,
                    "sourceEnd": h.sourceEnd,
                    "score": h.score,
                    "citationValid": ok,
                }
                for h, ok in zip(hits[: max(k_values)], validity[: max(k_values)])
            ],
        })

    n = len(queries)
    metrics = {
        "queryCount": n,
        "rawRecallAtK": {f"recall@{k}": round(raw_recall[k] / n, 4) for k in k_values},
        "rawPrecisionAtK": {f"precision@{k}": round(raw_prec[k] / n, 4) for k in k_values},
        "citationValidRecallAtK": {f"recall@{k}": round(valid_recall[k] / n, 4) for k in k_values},
        "citationValidPrecisionAtK": {f"precision@{k}": round(valid_prec[k] / n, 4) for k in k_values},
        "citationValidityRateAtK": {f"validity@{k}": round(valid_rate[k] / n, 4) for k in k_values},
        "rawSpanUnionCoverageAt5": round(raw_union_sum / n, 4),
        "citationValidSpanUnionCoverageAt5": round(valid_union_sum / n, 4),
        "meanContextCharsAt5": round(context_chars_sum / n, 1),
    }
    return metrics, per_query


def run_legal_retrieval_benchmark(
    output_dir: Path,
    *,
    dataset_path: Path = FIXTURE_PATH,
    overwrite: bool = False,
) -> dict[str, Any]:
    """Business purpose: Execute P16 LegalBench-RAG comparing product baseline vs experimental BM25 arms.

    Business rules:
    - Enforces official Vietnamese corpus admission before scoring.
    - Measures PRODUCT_SEARCH_PINNED_LEGAL_SOURCE (actual product baseline) alongside
      experimental comparators BASELINE_ARTICLE_BM25 and CLAUSE_LEADIN_BM25_V2.
    - Requires both INDEPENDENTLY_REVIEWED status and a valid bound reviewReceipt for READY.
    - Refuses silent overwrite of output_dir unless overwrite=True.

    Execution flow:
    1. Check overwrite guard, verify corpus and dataset, and compute reviewReceipt acceptance gate.
    2. Build RAW_CHUNK, ARTICLE, and CLAUSE indices and run all three strategies on DEV and HOLDOUT.
    3. Persist manifest.json, per_query_results.jsonl, report.json, and report.md.

    Failure cases:
    - Existing output_dir without overwrite=True raises FileExistsError.
    - Dataset admission errors raise ValueError.

    Side effects:
    - Writes manifest.json, per_query_results.jsonl, report.json, and report.md under output_dir.
    """
    if not overwrite and ((output_dir / "manifest.json").exists() or (output_dir / "report.json").exists()):
        raise FileExistsError(f"P16_OUTPUT_ALREADY_EXISTS:{output_dir}")

    corpus = load_verified_vn_corpus()
    raw_bytes = dataset_path.read_bytes()
    dataset = LegalRetrievalDataset.model_validate_json(raw_bytes)
    errors = validate_legal_retrieval_dataset(dataset, corpus=corpus)
    if errors:
        raise ValueError(f"P16_DATASET_ADMISSION_FAILED:{';'.join(errors)}")

    # Independent review requires explicit receipt bound to the dataset content without receipt.
    dataset_no_receipt = {k: v for k, v in json.loads(raw_bytes).items() if k != "reviewReceipt"}
    dataset_content_sha = stable_hash(dataset_no_receipt)
    receipt_valid = (
        dataset.goldApprovalStatus == "INDEPENDENTLY_REVIEWED"
        and dataset.reviewReceipt is not None
        and dataset.reviewReceipt.datasetSha256 == dataset_content_sha
    )
    acceptance_status = "READY" if receipt_valid else (
        "BLOCKED_REVIEW_RECEIPT_INVALID" if dataset.goldApprovalStatus == "INDEPENDENTLY_REVIEWED" else "BLOCKED_UNREVIEWED_GOLD"
    )

    raw_units = _build_corpus_units(corpus, granularity="RAW_CHUNK")
    article_units = _build_corpus_units(corpus, granularity="ARTICLE")
    clause_units = _build_corpus_units(corpus, granularity="CLAUSE")

    dev_q = [q for q in dataset.queries if q.split == "DEV"]
    holdout_q = [q for q in dataset.queries if q.split == "HOLDOUT"]
    max_k = max(_K_VALUES)

    strategies = {
        "PRODUCT_SEARCH_PINNED_LEGAL_SOURCE": {
            "role": "PRODUCT_BASELINE",
            "fn": lambda q: product_search_pinned_legal_source(q.query, raw_units, top_k=max_k),
        },
        "BASELINE_ARTICLE_BM25": {
            "role": "EXPERIMENTAL_COMPARATOR",
            "fn": lambda q: _bm25_retrieve(q.query, article_units, top_k=max_k, boost_structure=False),
        },
        "CLAUSE_LEADIN_BM25_V2": {
            "role": "EXPERIMENTAL_CANDIDATE",
            "fn": lambda q: _bm25_retrieve(q.query, clause_units, top_k=max_k, boost_structure=True),
        },
    }

    results: dict[str, Any] = {}
    all_per_query: list[dict[str, Any]] = []
    for name, spec in strategies.items():
        dev_hits = {q.queryId: spec["fn"](q) for q in dev_q}
        hold_hits = {q.queryId: spec["fn"](q) for q in holdout_q}
        dev_metrics, dev_pq = evaluate_retrieval_hits(queries=dev_q, hits_by_query=dev_hits, corpus=corpus)
        hold_metrics, hold_pq = evaluate_retrieval_hits(queries=holdout_q, hits_by_query=hold_hits, corpus=corpus)
        results[name] = {
            "role": spec["role"],
            "strategyVersion": STRATEGY_VERSIONS[name],
            "DEV": dev_metrics,
            "HOLDOUT": hold_metrics,
        }
        for row in dev_pq + hold_pq:
            all_per_query.append({"strategy": name, **row})

    report = {
        "schemaVersion": "LCSP_P16_LEGAL_RETRIEVAL_REPORT_V1",
        "corpusId": OFFICIAL_CORPUS_ID,
        "corpusVersion": OFFICIAL_CORPUS_VERSION,
        "manifestSha256": corpus.manifest_sha256,
        "datasetSha256": sha256(raw_bytes).hexdigest(),
        "datasetContentSha256": dataset_content_sha,
        "goldApprovalStatus": dataset.goldApprovalStatus,
        "acceptanceStatus": acceptance_status,
        "productBaselinePath": "apps/api/src/modules/assessment/application/queries/search-pinned-legal-source/search-pinned-legal-source.handler.ts",
        "unitCounts": {
            "rawChunkUnits": len(raw_units),
            "articleUnits": len(article_units),
            "clauseUnits": len(clause_units),
        },
        "results": results,
    }

    output_dir.mkdir(parents=True, exist_ok=True)
    index_inventory_sha = stable_hash({
        "raw": [(u["documentNumber"], u["locator"], u["textSha256"]) for u in raw_units],
        "article": [(u["documentNumber"], u["locator"], u["textSha256"]) for u in article_units],
        "clause": [(u["documentNumber"], u["locator"], u["textSha256"]) for u in clause_units],
    })
    manifest_payload = {
        "schemaVersion": "LCSP_P16_MANIFEST_V1",
        "corpusId": OFFICIAL_CORPUS_ID,
        "corpusManifestSha256": corpus.manifest_sha256,
        "datasetSha256": report["datasetSha256"],
        "indexInventorySha256": index_inventory_sha,
        "strategyVersions": STRATEGY_VERSIONS,
        "rankingConfig": {
            "kValues": list(_K_VALUES),
            "bm25": {"k1": 1.5, "b": 0.75},
            "productSearchLimits": {
                "maxTerms": PRODUCT_SEARCH_MAX_TERMS,
                "maxResults": PRODUCT_SEARCH_MAX_RESULTS,
                "snippetRadius": PRODUCT_SEARCH_SNIPPET_RADIUS,
            },
        },
        "reportSha256": stable_hash(report),
    }
    manifest = {**manifest_payload, "manifestSha256": stable_hash(manifest_payload)}
    save_runtime_manifest(output_dir / "manifest.json", manifest)
    (output_dir / "per_query_results.jsonl").write_text(
        "\n".join(json.dumps(row, sort_keys=True, ensure_ascii=False) for row in all_per_query) + "\n",
        encoding="utf-8",
    )
    (output_dir / "report.json").write_text(
        json.dumps(report, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    lines = [
        "# LCSP P16 · LegalBench-RAG Vietnamese Legal Retrieval Report",
        "",
        f"- **Corpus:** `{OFFICIAL_CORPUS_ID}` (`{OFFICIAL_CORPUS_VERSION}`, manifest `{corpus.manifest_sha256}`)",
        f"- **Gold Status:** `{dataset.goldApprovalStatus}` (`{acceptance_status}`)",
        f"- **Queries:** {len(dataset.queries)} (`DEV={len(dev_q)}`, `HOLDOUT={len(holdout_q)}`)",
        f"- **Product Baseline Measured:** `PRODUCT_SEARCH_PINNED_LEGAL_SOURCE` (replaying `{report['productBaselinePath']}`)",
        "",
        "## HOLDOUT Comparison (@5, Citation-Valid Grounded Metrics)",
        "",
        "| Strategy | Role | Recall@5 | Precision@5 | Span Union@5 | Validity@5 | Mean Context Chars@5 |",
        "|---|---|---:|---:|---:|---:|---:|",
    ]
    for s_name in ("PRODUCT_SEARCH_PINNED_LEGAL_SOURCE", "BASELINE_ARTICLE_BM25", "CLAUSE_LEADIN_BM25_V2"):
        h = results[s_name]["HOLDOUT"]
        lines.append(
            f"| `{s_name}` | {results[s_name]['role']} | {h['citationValidRecallAtK']['recall@5']} | "
            f"{h['citationValidPrecisionAtK']['precision@5']} | {h['citationValidSpanUnionCoverageAt5']} | "
            f"{h['citationValidityRateAtK']['validity@5']} | {h['meanContextCharsAt5']} |"
        )
    (output_dir / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return report
