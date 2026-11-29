"""P16 LegalBench-RAG evaluation: component-based interval coverage, citation validity, and product proxy replay.

Why:
    Evaluates chunking granularity, citation span accuracy, and retrieval
    ranking on the official Vietnamese Công báo corpus (lcsp-402-vn-cong-bao-v1),
    comparing an offline keyword-search proxy of SearchPinnedLegalSourceHandler
    (PRODUCT_SEARCH_PINNED_LEGAL_SOURCE) against experimental BM25 comparators
    (BASELINE_ARTICLE_BM25 and CLAUSE_LEADIN_BM25_V2).

How:
    Loads and validates legal_retrieval_vn_v1.json against VerifiedOfficialCorpus,
    verifies exact SourceChunkComponent inventories and raw chunk coordinates,
    scores raw vs citation-valid hit recall, full-span recall, precision, and
    component-level interval union coverage without string-find fallbacks,
    reports valid/returned citation rate separately from no-result rate,
    pins strategy implementation digests and per-query JSONL hashes in the
    manifest, and requires out-of-band authority approval for READY status.

Invariants:
    - Never modifies original Vietnamese legal text.
    - Separates raw relevance from citation-verified grounded coverage.
    - Reports DEV and HOLDOUT separately and never marks unreviewed or
      self-signed gold as READY.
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
    "PRODUCT_SEARCH_PINNED_LEGAL_SOURCE": "offline-keyword-proxy:search-pinned-legal-source.handler.ts@L13-L148",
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
    """Retrieved legal chunk/span with explicit coordinate space and component provenance."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    documentNumber: str
    locator: str
    coordinateSpace: Literal["RAW_CHUNK", "ASSEMBLED_LOCATOR"]
    chunkIds: tuple[str, ...] = Field(min_length=1)
    componentSpans: tuple[SourceChunkComponent, ...] = Field(min_length=1)
    pageStart: int
    pageEnd: int
    sourcePage: str
    pdfSha256: str
    manifestSha256: str
    text: str
    textSha256: str
    score: float
    truncated: bool = False
    snippetWithEllipsis: str | None = None
    fullChunkSha256: str | None = None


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


def _expected_chunk_id(doc_number: str, chunk: dict[str, Any]) -> str:
    """Business purpose: Resolve the canonical deterministic chunkId for a verified PDF chunk.

    Business rules:
    - Uses chunk["id"] when present or "{doc_number}::{chunk['locator']}" deterministically.

    Execution flow:
    1. Read chunk["id"] or construct canonical "{doc_number}::{locator}".

    Failure cases:
    - Missing locator raises KeyError.

    Side effects:
    - None: pure identifier helper.
    """
    return str(chunk.get("id") or f"{doc_number}::{chunk['locator']}")


def _canonical_locator_components(
    doc: VerifiedCorpusDocument,
    locator: str,
) -> tuple[SourceChunkComponent, ...]:
    """Business purpose: Resolve the exact ordered SourceChunkComponents assembled for a locator.

    Business rules:
    - Uses the identical clean-chunk filter as _assemble_locator_chunks and fails closed on ::dup- or missing chunks.
    - Every component spans the full raw chunk [0, len(content)) so neither gold spans nor
      ASSEMBLED_LOCATOR hits can narrow ranges or substitute sibling chunks.

    Execution flow:
    1. Filter verified chunks matching locator or its ::part-N / ::cl-N children, rejecting ::dup-.
    2. Build SourceChunkComponent records with full raw offsets and SHA-256 digests.

    Failure cases:
    - Raises ValueError on unverified duplicates or missing locator.

    Side effects:
    - None: pure read-only mapping.
    """
    exact_or_parts = [
        c for c in doc.chunks
        if "::dup-" not in c["locator"]
        and (c["locator"] == locator or c["locator"].startswith(f"{locator}::"))
    ]
    dup_chunks = [
        c for c in doc.chunks
        if "::dup-" in c["locator"] and (c["locator"] == locator or c["locator"].startswith(f"{locator}::"))
    ]
    if dup_chunks:
        raise ValueError(f"SOURCE_ADMISSION_DUPLICATE_LOCATOR_UNVERIFIED:{doc.number}:{locator}")
    if not exact_or_parts:
        raise ValueError(f"SOURCE_ADMISSION_LOCATOR_NOT_FOUND:{doc.number}:{locator}")
    return tuple(
        SourceChunkComponent(
            chunkId=_expected_chunk_id(doc.number, c),
            locator=c["locator"],
            pageStart=c["pageStart"],
            pageEnd=c["pageEnd"],
            rawCharStart=0,
            rawCharEnd=len(c["content"]),
            rawTextSha256=sha256(c["content"].encode("utf-8")).hexdigest(),
        )
        for c in exact_or_parts
    )


def _required_lead_in_texts(
    doc: VerifiedCorpusDocument,
    locator: str,
) -> tuple[str, ...]:
    """Business purpose: Extract material parent lead-ins prepended when assembling a locator.

    Business rules:
    - Point-level exception/condition chunks depend on their parent clauseLeadIn (e.g.
      '6. Cac truong hop khong phai thuc hien...'); sub-article assemblies depend on articleLeadIn.
    - A RAW_CHUNK hit omitting these lead-ins must not receive full-span recall=1.0.

    Execution flow:
    1. Collect clean chunks matching locator.
    2. Mirror _assemble_locator_chunks to extract any prepended articleLeadIn or clauseLeadIn.

    Failure cases:
    - Missing chunks returns an empty tuple.

    Side effects:
    - None: pure read-only inspection.
    """
    exact_or_parts = [
        c for c in doc.chunks
        if "::dup-" not in c["locator"]
        and (c["locator"] == locator or c["locator"].startswith(f"{locator}::"))
    ]
    if not exact_or_parts:
        return ()
    lead_ins: list[str] = []
    hierarchy = exact_or_parts[0]["hierarchy"]
    first_base = exact_or_parts[0]["locator"].partition("::part-")[0]
    if first_base != locator and hierarchy.get("articleHeading") and hierarchy.get("articleLeadIn"):
        lead_ins.append(hierarchy["articleLeadIn"])
    seen_clauses: set[Any] = set()
    for chunk in exact_or_parts:
        h = chunk["hierarchy"]
        clause = h.get("clauseNumber")
        if clause not in seen_clauses and h.get("pointLabel") and h.get("clauseLeadIn"):
            lead_ins.append(f"{h['clauseNumbering']} {h['clauseLeadIn']}")
        seen_clauses.add(clause)
    return tuple(lead_ins)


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
    - Verifies exact SourceChunkComponent inventory, uniqueness, chunkId, membership under
      span.locator, and raw chunk SHA-256 digests.

    Execution flow:
    1. Validate dataset-level corpus pins and minimum query/split counts.
    2. Validate every GoldLegalSpan's assembledContext and complete sourceChunkComponents inventory.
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

            expected_chunks = [
                c for c in doc.chunks
                if "::dup-" not in c["locator"]
                and (c["locator"] == span.locator or c["locator"].startswith(f"{span.locator}::"))
            ]
            expected_by_loc = {c["locator"]: c for c in expected_chunks}
            seen_comp_ids: set[str] = set()
            seen_comp_locs: set[str] = set()
            for comp in span.sourceChunkComponents:
                if comp.chunkId in seen_comp_ids or comp.locator in seen_comp_locs:
                    errors.append(f"P16_DUPLICATE_COMPONENT:{q.queryId}:{comp.chunkId}")
                    continue
                seen_comp_ids.add(comp.chunkId)
                seen_comp_locs.add(comp.locator)

                if not (comp.locator == span.locator or comp.locator.startswith(f"{span.locator}::")):
                    errors.append(f"P16_COMPONENT_OUTSIDE_LOCATOR:{q.queryId}:{comp.locator}:{span.locator}")
                    continue
                raw_chunk = expected_by_loc.get(comp.locator)
                if raw_chunk is None:
                    errors.append(f"P16_CHUNK_LOCATOR_MISSING:{q.queryId}:{comp.locator}")
                    continue
                expected_cid = _expected_chunk_id(span.documentNumber, raw_chunk)
                if comp.chunkId != expected_cid:
                    errors.append(f"P16_FORGED_CHUNK_ID:{q.queryId}:{comp.chunkId}!={expected_cid}")
                if raw_chunk["pageStart"] != comp.pageStart or raw_chunk["pageEnd"] != comp.pageEnd:
                    errors.append(f"P16_CHUNK_PAGE_MISMATCH:{q.queryId}:{comp.locator}")
                if comp.rawCharStart != 0 or comp.rawCharEnd != len(raw_chunk["content"]):
                    # Gold spans represent full assembled locators; narrowed raw ranges would artificially
                    # inflate full-span recall when only a sub-slice is matched.
                    errors.append(f"P16_COMPONENT_RANGE_MISMATCH:{q.queryId}:{comp.locator}")
                if comp.rawCharEnd > len(raw_chunk["content"]):
                    errors.append(f"P16_CHUNK_SPAN_OUT_OF_BOUNDS:{q.queryId}:{comp.locator}")
                else:
                    sub = raw_chunk["content"][comp.rawCharStart : comp.rawCharEnd]
                    if sha256(sub.encode("utf-8")).hexdigest() != comp.rawTextSha256:
                        errors.append(f"P16_CHUNK_SHA256_MISMATCH:{q.queryId}:{comp.locator}")

            if seen_comp_locs != set(expected_by_loc.keys()):
                errors.append(f"P16_COMPONENT_INVENTORY_MISMATCH:{q.queryId}:{span.locator}")
            else:
                try:
                    canonical_comps = _canonical_locator_components(doc, span.locator)
                    if tuple(span.sourceChunkComponents) != canonical_comps:
                        errors.append(f"P16_COMPONENT_BINDING_MISMATCH:{q.queryId}:{span.locator}")
                except ValueError as exc:
                    errors.append(f"{exc}:{q.queryId}")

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
    - Validates manifestSha256, pdfSha256, sourcePage, textSha256, unique chunkIds,
      and every SourceChunkComponent's chunkId, offsets, pages, and rawTextSha256.

    Execution flow:
    1. Check manifestSha256, documentNumber, pdfSha256, sourcePage, and textSha256.
    2. Validate every SourceChunkComponent against the verified document's chunks.
    3. Verify span.text matches the declared coordinateSpace (RAW_CHUNK slice or ASSEMBLED_LOCATOR).

    Failure cases:
    - Any hash, URL, chunkId, offset, page, or text mismatch returns False.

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
    if len(set(span.chunkIds)) != len(span.chunkIds):
        return False
    if tuple(c.chunkId for c in span.componentSpans) != span.chunkIds:
        return False

    chunks_by_loc = {c["locator"]: c for c in doc.chunks if "::dup-" not in c["locator"]}
    for comp in span.componentSpans:
        raw_chunk = chunks_by_loc.get(comp.locator)
        if raw_chunk is None:
            return False
        if comp.chunkId != _expected_chunk_id(span.documentNumber, raw_chunk):
            return False
        if comp.pageStart != raw_chunk["pageStart"] or comp.pageEnd != raw_chunk["pageEnd"]:
            return False
        if comp.rawCharEnd > len(raw_chunk["content"]):
            return False
        sub = raw_chunk["content"][comp.rawCharStart : comp.rawCharEnd]
        if sha256(sub.encode("utf-8")).hexdigest() != comp.rawTextSha256:
            return False

    if span.coordinateSpace == "RAW_CHUNK":
        if len(span.componentSpans) != 1:
            return False
        comp = span.componentSpans[0]
        raw_chunk = chunks_by_loc[comp.locator]
        return (
            span.locator == comp.locator
            and span.pageStart == comp.pageStart
            and span.pageEnd == comp.pageEnd
            and raw_chunk["content"][comp.rawCharStart : comp.rawCharEnd] == span.text
        )

    try:
        verified_text, ps, pe = _assemble_locator_chunks(doc, span.locator)
        # Bind ASSEMBLED_LOCATOR text strictly to the exact ordered full-chunk components
        # produced by _canonical_locator_components(doc, span.locator), preventing sibling
        # component substitution (e.g. pt-b metadata paired with pt-a assembled text).
        canonical_comps = _canonical_locator_components(doc, span.locator)
    except ValueError:
        return False
    return (
        span.pageStart == ps
        and span.pageEnd == pe
        and verified_text == span.text
        and span.componentSpans == canonical_comps
    )


def _build_corpus_units(
    corpus: VerifiedOfficialCorpus,
    *,
    granularity: Literal["RAW_CHUNK", "ARTICLE", "CLAUSE"],
) -> list[dict[str, Any]]:
    """Business purpose: Build deterministic retrieval units with exact SourceChunkComponents.

    Business rules:
    - RAW_CHUNK mirrors LegalDocumentChunk rows searched by SearchPinnedLegalSourceHandler.
    - ARTICLE groups all chunks of an article together (experimental baseline).
    - CLAUSE preserves atomic clause/point units with article/clause lead-ins (experimental focused).

    Execution flow:
    1. Collect clean locators/chunks per document at the requested granularity.
    2. Attach exact SourceChunkComponent records, digests, and token frequencies.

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
                cid = _expected_chunk_id(doc_num, chunk)
                comp = SourceChunkComponent(
                    chunkId=cid,
                    locator=loc,
                    pageStart=chunk["pageStart"],
                    pageEnd=chunk["pageEnd"],
                    rawCharStart=0,
                    rawCharEnd=len(text),
                    rawTextSha256=sha256(text.encode("utf-8")).hexdigest(),
                )
                tokens = _tokenize(text)
                units.append({
                    "documentId": doc_num,
                    "documentNumber": doc_num,
                    "locator": loc,
                    "coordinateSpace": "RAW_CHUNK",
                    "chunkIds": (cid,),
                    "componentSpans": (comp,),
                    "pageStart": chunk["pageStart"],
                    "pageEnd": chunk["pageEnd"],
                    "sourcePage": doc.source_page,
                    "pdfSha256": doc.pdf_sha256,
                    "manifestSha256": corpus.manifest_sha256,
                    "text": text,
                    "textSha256": comp.rawTextSha256,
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
                comps = _canonical_locator_components(doc, loc)
            except ValueError:
                continue
            tokens = _tokenize(text)
            units.append({
                "documentId": doc_num,
                "documentNumber": doc_num,
                "locator": loc,
                "coordinateSpace": "ASSEMBLED_LOCATOR",
                "chunkIds": tuple(c.chunkId for c in comps),
                "componentSpans": comps,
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
    """Business purpose: Offline keyword-search proxy replaying SearchPinnedLegalSourceHandler contract.

    Business rules:
    - Normalizes query with search_terms_of (NFKC, len >= 2, max 6 terms).
    - Requires case-insensitive AND containment of every term in raw chunk content.
    - Orders matches by (documentId ASC, locator ASC), bounded by min(top_k, MAX_RESULTS=15).
    - Slices [max(0, at - 160) : min(len, at + 160)], preserves ellipsis display and fullChunkSha256,
      and records truncated=True when matches exceed limit.

    Execution flow:
    1. Extract canonical search terms.
    2. Filter matching raw chunks and sort by (documentId, locator).
    3. Slice bounded snippet and emit RetrievedLegalSpan with RAW_CHUNK component coordinates.

    Failure cases:
    - Empty query terms or no AND match returns an empty list.

    Side effects:
    - None: pure in-memory offline proxy.
    """
    terms = search_terms_of(query)
    if not terms:
        return []
    matches = []
    for u in raw_units:
        lowered = u["text"].lower()
        if all(t in lowered for t in terms):
            matches.append(u)
    matches.sort(key=lambda u: (u.get("documentId", u["documentNumber"]), u["locator"]))

    limit = min(top_k, PRODUCT_SEARCH_MAX_RESULTS)
    is_truncated = len(matches) > limit
    results: list[RetrievedLegalSpan] = []
    for u in matches[:limit]:
        content = u["text"]
        lowered = content.lower()
        positions = [lowered.index(t) for t in terms if t in lowered]
        at = min(positions) if positions else 0
        start = max(0, at - PRODUCT_SEARCH_SNIPPET_RADIUS)
        end = min(len(content), at + PRODUCT_SEARCH_SNIPPET_RADIUS)
        snippet = content[start:end]
        snippet_sha = sha256(snippet.encode("utf-8")).hexdigest()
        ellipsis = f"{'…' if start > 0 else ''}{snippet}{'…' if end < len(content) else ''}"
        comp = SourceChunkComponent(
            chunkId=u["chunkIds"][0],
            locator=u["locator"],
            pageStart=u["pageStart"],
            pageEnd=u["pageEnd"],
            rawCharStart=start,
            rawCharEnd=end,
            rawTextSha256=snippet_sha,
        )
        results.append(
            RetrievedLegalSpan(
                documentNumber=u["documentNumber"],
                locator=u["locator"],
                coordinateSpace="RAW_CHUNK",
                chunkIds=u["chunkIds"],
                componentSpans=(comp,),
                pageStart=u["pageStart"],
                pageEnd=u["pageEnd"],
                sourcePage=u["sourcePage"],
                pdfSha256=u["pdfSha256"],
                manifestSha256=u["manifestSha256"],
                text=snippet,
                textSha256=snippet_sha,
                score=1.0,
                truncated=is_truncated,
                snippetWithEllipsis=ellipsis,
                fullChunkSha256=u["textSha256"],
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
    3. Return top_k RetrievedLegalSpan objects with full componentSpans provenance.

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
            coordinateSpace=u["coordinateSpace"],
            chunkIds=u["chunkIds"],
            componentSpans=u["componentSpans"],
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


def _gold_component_coverage(
    hits: Sequence[RetrievedLegalSpan],
    gold: GoldLegalSpan,
) -> float:
    """Business purpose: Compute deduplicated component-level interval union coverage for one gold span.

    Business rules:
    - Intersects hit.componentSpans with gold.sourceChunkComponents strictly by matching chunkId.
    - Never falls back to string.find() or text containment, preventing repeated-text misassignment.
    - Merges overlapping intervals per chunkId so repeated hits cannot exceed 1.0 while
      complementary fragments and ancestor-straddling hits accumulate accurately.

    Execution flow:
    1. Index gold.sourceChunkComponents by chunkId and sum total gold raw characters.
    2. For each hit on the same document, intersect matching chunkId intervals.
    3. Merge intervals per chunkId and return covered_chars / total_gold_chars.

    Failure cases:
    - Unmatched document or chunkIds return 0.0.

    Side effects:
    - None: pure interval computation.
    """
    gold_by_cid = {c.chunkId: c for c in gold.sourceChunkComponents}
    total_chars = sum(max(0, c.rawCharEnd - c.rawCharStart) for c in gold.sourceChunkComponents)
    if total_chars <= 0:
        return 0.0

    intervals_by_cid: dict[str, list[tuple[int, int]]] = {}
    for h in hits:
        if h.documentNumber != gold.documentNumber:
            continue
        for h_comp in h.componentSpans:
            g_comp = gold_by_cid.get(h_comp.chunkId)
            if g_comp is None:
                continue
            s = max(g_comp.rawCharStart, h_comp.rawCharStart)
            e = min(g_comp.rawCharEnd, h_comp.rawCharEnd)
            if e > s:
                intervals_by_cid.setdefault(h_comp.chunkId, []).append((s, e))

    covered = sum(
        e - s
        for intervals in intervals_by_cid.values()
        for s, e in _merge_intervals(intervals)
    )
    return round(min(1.0, covered / total_chars), 6)


def _hit_matches_gold(hit: RetrievedLegalSpan, gold: GoldLegalSpan) -> bool:
    """Business purpose: Determine whether a single retrieved hit intersects a gold span by component ID.

    Business rules:
    - Requires positive component-level interval coverage.

    Execution flow:
    1. Evaluate _gold_component_coverage([hit], gold) > 0.0.

    Failure cases:
    - Non-intersecting hits return False.

    Side effects:
    - None: pure predicate.
    """
    return _gold_component_coverage([hit], gold) > 0.0


def _hits_preserve_material_lead_in(
    hits: Sequence[RetrievedLegalSpan],
    gold: GoldLegalSpan,
    corpus: VerifiedOfficialCorpus,
) -> bool:
    """Business purpose: Verify that retrieved hits include any material parent lead-ins required by a gold span.

    Business rules:
    - Point-level exception/condition gold spans (e.g. art-20::cl-6::pt-a) depend on their parent
      clauseLeadIn/articleLeadIn; a RAW_CHUNK hit omitting that lead-in must not achieve full-span recall.
    - Requires at least one intersecting ASSEMBLED_LOCATOR hit on the gold document containing every
      required lead-in string.

    Execution flow:
    1. Resolve required lead-ins via _required_lead_in_texts(doc, gold.locator).
    2. If none are required, return True.
    3. Otherwise require an intersecting ASSEMBLED_LOCATOR hit containing every required lead-in.

    Failure cases:
    - Missing document or omitted lead-in returns False.

    Side effects:
    - None: pure predicate.
    """
    doc = corpus.documents.get(gold.documentNumber)
    if doc is None:
        return False
    required = _required_lead_in_texts(doc, gold.locator)
    if not required:
        return True
    return any(
        h.documentNumber == gold.documentNumber
        and h.coordinateSpace == "ASSEMBLED_LOCATOR"
        and _gold_component_coverage([h], gold) > 0.0
        and all(lead_in in h.text for lead_in in required)
        for h in hits
    )


def evaluate_retrieval_hits(
    *,
    queries: Sequence[LegalRetrievalQuery],
    hits_by_query: dict[str, Sequence[RetrievedLegalSpan]],
    corpus: VerifiedOfficialCorpus,
    k_values: Sequence[int] = _K_VALUES,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Business purpose: Score raw vs citation-valid hit/full-span recall, precision, and validity rates.

    Business rules:
    - Separates raw relevance from citation-valid grounded metrics.
    - citationValidityRateAtK divides valid returned citations by total returned citations
      (returns None if zero citations were returned), never penalizing empty queries as invalid.
    - Separately reports noResultRateAtK and nonEmptyQueryRateAtK.

    Execution flow:
    1. Validate every retrieved hit once via validate_retrieved_citation.
    2. Compute hit recall, full-span (100% component coverage) recall, precision, union coverage,
       valid/total citation rate, and no-result rate across every k.
    3. Emit aggregate metrics and full per-query records for independent rescoring.

    Failure cases:
    - Empty query list raises ValueError.

    Side effects:
    - None: pure in-memory scoring.
    """
    if not queries:
        raise ValueError("P16_QUERIES_EMPTY")
    raw_hit_recall = {k: 0.0 for k in k_values}
    raw_prec = {k: 0.0 for k in k_values}
    valid_hit_recall = {k: 0.0 for k in k_values}
    valid_full_recall = {k: 0.0 for k in k_values}
    valid_prec = {k: 0.0 for k in k_values}
    valid_cite_counts = {k: 0 for k in k_values}
    total_cite_counts = {k: 0 for k in k_values}
    empty_query_counts = {k: 0 for k in k_values}
    raw_union_sum = 0.0
    valid_union_sum = 0.0
    eligible_lead_in_spans = 0
    preserved_lead_in_spans = 0
    context_chars_sum = 0
    per_query: list[dict[str, Any]] = []

    for q in queries:
        hits = list(hits_by_query.get(q.queryId, ()))
        validity = [validate_retrieved_citation(h, corpus=corpus) for h in hits]
        for k in k_values:
            top_k_hits = hits[:k]
            top_k_valid = [h for h, ok in zip(top_k_hits, validity[:k]) if ok]
            if not top_k_hits:
                empty_query_counts[k] += 1
            total_cite_counts[k] += len(top_k_hits)
            valid_cite_counts[k] += len(top_k_valid)

            raw_matched_g = sum(1 for g in q.goldSpans if any(_hit_matches_gold(h, g) for h in top_k_hits))
            raw_matched_h = sum(1 for h in top_k_hits if any(_hit_matches_gold(h, g) for g in q.goldSpans))
            raw_hit_recall[k] += raw_matched_g / len(q.goldSpans)
            raw_prec[k] += raw_matched_h / max(1, len(top_k_hits)) if top_k_hits else 0.0

            val_matched_g = sum(1 for g in q.goldSpans if any(_hit_matches_gold(h, g) for h in top_k_valid))
            # Full-span recall requires BOTH 100% body component coverage AND preservation of any
            # required parent lead-ins (so a RAW_CHUNK point-only hit cannot score full recall=1.0).
            val_full_g = sum(
                1
                for g in q.goldSpans
                if _gold_component_coverage(top_k_valid, g) == 1.0
                and _hits_preserve_material_lead_in(top_k_valid, g, corpus)
            )
            val_matched_h = sum(1 for h in top_k_valid if any(_hit_matches_gold(h, g) for g in q.goldSpans))
            valid_hit_recall[k] += val_matched_g / len(q.goldSpans)
            valid_full_recall[k] += val_full_g / len(q.goldSpans)
            valid_prec[k] += val_matched_h / max(1, len(top_k_hits)) if top_k_hits else 0.0

        top5_hits = hits[:5]
        top5_valid = [h for h, ok in zip(top5_hits, validity[:5]) if ok]
        context_chars_sum += sum(len(h.text) for h in top5_hits)
        q_raw_union = sum(_gold_component_coverage(top5_hits, g) for g in q.goldSpans) / len(q.goldSpans)
        q_val_union = sum(_gold_component_coverage(top5_valid, g) for g in q.goldSpans) / len(q.goldSpans)

        # Measure required-lead-in preservation strictly over eligible gold spans (spans whose
        # canonical assembly prepends a parent clauseLeadIn/articleLeadIn). Spans without required
        # lead-ins are excluded from this denominator so absent retrieval never scores as preserved.
        q_eligible = 0
        q_preserved = 0
        for g in q.goldSpans:
            g_doc = corpus.documents.get(g.documentNumber)
            if g_doc is not None and _required_lead_in_texts(g_doc, g.locator):
                q_eligible += 1
                if _hits_preserve_material_lead_in(top5_valid, g, corpus):
                    q_preserved += 1
        eligible_lead_in_spans += q_eligible
        preserved_lead_in_spans += q_preserved
        q_mat_ctx = round(q_preserved / q_eligible, 6) if q_eligible > 0 else None

        raw_union_sum += q_raw_union
        valid_union_sum += q_val_union

        per_query.append({
            "queryId": q.queryId,
            "split": q.split,
            "category": q.category,
            "rawSpanUnionCoverageAt5": round(q_raw_union, 6),
            "citationValidSpanUnionCoverageAt5": round(q_val_union, 6),
            "materialContextEligibleSpanCount": q_eligible,
            "materialContextPreservedAt5": q_mat_ctx,
            "hits": [
                {
                    "documentNumber": h.documentNumber,
                    "locator": h.locator,
                    "coordinateSpace": h.coordinateSpace,
                    "chunkIds": list(h.chunkIds),
                    "componentSpans": [c.model_dump() for c in h.componentSpans],
                    "textSha256": h.textSha256,
                    "score": h.score,
                    "citationValid": ok,
                }
                for h, ok in zip(hits[: max(k_values)], validity[: max(k_values)])
            ],
        })

    n = len(queries)
    metrics = {
        "queryCount": n,
        "rawHitRecallAtK": {f"recall@{k}": round(raw_hit_recall[k] / n, 4) for k in k_values},
        "rawPrecisionAtK": {f"precision@{k}": round(raw_prec[k] / n, 4) for k in k_values},
        "citationValidHitRecallAtK": {f"recall@{k}": round(valid_hit_recall[k] / n, 4) for k in k_values},
        "citationValidFullSpanRecallAtK": {f"fullRecall@{k}": round(valid_full_recall[k] / n, 4) for k in k_values},
        "citationValidPrecisionAtK": {f"precision@{k}": round(valid_prec[k] / n, 4) for k in k_values},
        "citationValidityRateAtK": {
            f"validity@{k}": (round(valid_cite_counts[k] / total_cite_counts[k], 4) if total_cite_counts[k] > 0 else None)
            for k in k_values
        },
        "returnedCitationsAtK": {f"returned@{k}": total_cite_counts[k] for k in k_values},
        "noResultRateAtK": {f"noResult@{k}": round(empty_query_counts[k] / n, 4) for k in k_values},
        "nonEmptyQueryRateAtK": {f"nonEmpty@{k}": round((n - empty_query_counts[k]) / n, 4) for k in k_values},
        "rawSpanUnionCoverageAt5": round(raw_union_sum / n, 4),
        "citationValidSpanUnionCoverageAt5": round(valid_union_sum / n, 4),
        "citationValidBodySpanUnionCoverageAt5": round(valid_union_sum / n, 4),
        "materialContextEligibleSpanCount": eligible_lead_in_spans,
        "materialContextPreservedSpanCount": preserved_lead_in_spans,
        "materialContextPreservedRateAt5": (
            round(preserved_lead_in_spans / eligible_lead_in_spans, 4)
            if eligible_lead_in_spans > 0
            else None
        ),
        "meanContextCharsAt5": round(context_chars_sum / n, 1),
    }
    return metrics, per_query


def run_legal_retrieval_benchmark(
    output_dir: Path,
    *,
    dataset_path: Path = FIXTURE_PATH,
    overwrite: bool = False,
    trusted_approved_dataset_sha256: str | None = None,
) -> dict[str, Any]:
    """Business purpose: Execute P16 LegalBench-RAG comparing product keyword proxy vs experimental BM25 arms.

    Business rules:
    - Enforces official Vietnamese corpus admission before scoring.
    - Measures PRODUCT_SEARCH_PINNED_LEGAL_SOURCE (offline keyword-search proxy) alongside
      experimental comparators BASELINE_ARTICLE_BM25 and CLAUSE_LEADIN_BM25_V2.
    - Requires BOTH INDEPENDENTLY_REVIEWED status, a bound reviewReceipt, AND an out-of-band
      trusted_approved_dataset_sha256 for READY acceptance (never self-signed JSON).
    - Pins strategyImplementationSha256 and perQueryResultsSha256 in manifest.json.

    Execution flow:
    1. Check overwrite guard, verify corpus and dataset, and compute out-of-band approval gate.
    2. Build RAW_CHUNK, ARTICLE, and CLAUSE indices and run all three strategies on DEV and HOLDOUT.
    3. Persist per_query_results.jsonl, report.json, report.md, and manifest.json.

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

    dataset_no_receipt = {k: v for k, v in json.loads(raw_bytes).items() if k != "reviewReceipt"}
    dataset_content_sha = stable_hash(dataset_no_receipt)
    receipt_valid = (
        dataset.goldApprovalStatus == "INDEPENDENTLY_REVIEWED"
        and dataset.reviewReceipt is not None
        and dataset.reviewReceipt.datasetSha256 == dataset_content_sha
        and trusted_approved_dataset_sha256 is not None
        and trusted_approved_dataset_sha256 == dataset_content_sha
    )
    acceptance_status = "READY" if receipt_valid else (
        "BLOCKED_UNTRUSTED_OR_MISSING_REVIEW_RECEIPT"
        if dataset.goldApprovalStatus == "INDEPENDENTLY_REVIEWED"
        else "BLOCKED_UNREVIEWED_GOLD"
    )

    raw_units = _build_corpus_units(corpus, granularity="RAW_CHUNK")
    article_units = _build_corpus_units(corpus, granularity="ARTICLE")
    clause_units = _build_corpus_units(corpus, granularity="CLAUSE")

    dev_q = [q for q in dataset.queries if q.split == "DEV"]
    holdout_q = [q for q in dataset.queries if q.split == "HOLDOUT"]
    max_k = max(_K_VALUES)

    strategies = {
        "PRODUCT_SEARCH_PINNED_LEGAL_SOURCE": {
            "role": "OFFLINE_KEYWORD_SEARCH_PROXY",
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
        "productBaselineProxyPath": "apps/api/src/modules/assessment/application/queries/search-pinned-legal-source/search-pinned-legal-source.handler.ts",
        "unitCounts": {
            "rawChunkUnits": len(raw_units),
            "articleUnits": len(article_units),
            "clauseUnits": len(clause_units),
        },
        "results": results,
    }

    output_dir.mkdir(parents=True, exist_ok=True)
    per_query_bytes = (
        "\n".join(json.dumps(row, sort_keys=True, ensure_ascii=False) for row in all_per_query) + "\n"
    ).encode("utf-8")
    (output_dir / "per_query_results.jsonl").write_bytes(per_query_bytes)
    (output_dir / "report.json").write_text(
        json.dumps(report, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    index_inventory_sha = stable_hash({
        "raw": [(u["documentNumber"], u["locator"], u["textSha256"]) for u in raw_units],
        "article": [(u["documentNumber"], u["locator"], u["textSha256"]) for u in article_units],
        "clause": [(u["documentNumber"], u["locator"], u["textSha256"]) for u in clause_units],
    })
    impl_sha = sha256(Path(__file__).read_bytes()).hexdigest()
    manifest_payload = {
        "schemaVersion": "LCSP_P16_MANIFEST_V1",
        "corpusId": OFFICIAL_CORPUS_ID,
        "corpusManifestSha256": corpus.manifest_sha256,
        "datasetSha256": report["datasetSha256"],
        "indexInventorySha256": index_inventory_sha,
        "perQueryResultsSha256": sha256(per_query_bytes).hexdigest(),
        "strategyImplementationSha256": impl_sha,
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
    if overwrite and (output_dir / "manifest.json").exists():
        (output_dir / "manifest.json").unlink()
    save_runtime_manifest(output_dir / "manifest.json", manifest)

    lines = [
        "# LCSP P16 · LegalBench-RAG Vietnamese Legal Retrieval Report",
        "",
        f"- **Corpus:** `{OFFICIAL_CORPUS_ID}` (`{OFFICIAL_CORPUS_VERSION}`, manifest `{corpus.manifest_sha256}`)",
        f"- **Gold Status:** `{dataset.goldApprovalStatus}` (`{acceptance_status}`)",
        f"- **Queries:** {len(dataset.queries)} (`DEV={len(dev_q)}`, `HOLDOUT={len(holdout_q)}`)",
        f"- **Product Proxy Measured:** `PRODUCT_SEARCH_PINNED_LEGAL_SOURCE` (offline keyword proxy of `{report['productBaselineProxyPath']}`, not full Preparation/Audit retrieval)",
        "",
        "## HOLDOUT Comparison (@5, Citation-Valid Grounded Metrics)",
        "",
        "| Strategy | Role | Hit Recall@5 | Full-Span Recall@5 | Precision@5 | Span Union@5 | Valid/Returned@5 | No-Result@5 | Mean Chars@5 |",
        "|---|---|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for s_name in ("PRODUCT_SEARCH_PINNED_LEGAL_SOURCE", "BASELINE_ARTICLE_BM25", "CLAUSE_LEADIN_BM25_V2"):
        h = results[s_name]["HOLDOUT"]
        lines.append(
            f"| `{s_name}` | {results[s_name]['role']} | {h['citationValidHitRecallAtK']['recall@5']} | "
            f"{h['citationValidFullSpanRecallAtK']['fullRecall@5']} | {h['citationValidPrecisionAtK']['precision@5']} | "
            f"{h['citationValidSpanUnionCoverageAt5']} | {h['citationValidityRateAtK']['validity@5']} | "
            f"{h['noResultRateAtK']['noResult@5']} | {h['meanContextCharsAt5']} |"
        )
    (output_dir / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return report
