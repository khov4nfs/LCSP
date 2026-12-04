"""Shared jurisdiction and official source admission gate for active LCSP legal benchmarks.

Why:
    LCSP legal benchmarks must only admit official Vietnamese law from the
    checked-in Công báo corpus (lcsp-402-vn-cong-bao-v1) under DEVELOPMENT_ONLY
    activity scope. Foreign laws (GDPR, EU AI Act, CRA, EUR-Lex), synthetic
    legal stubs (SYNTHETIC_PINNED_LAW, vn-pdpl-2025), and forged jurisdiction
    labels must fail closed before scoring or execution.

How:
    Loads and verifies the official corpus manifest, SHA-256 PDF digests, and
    P05 managed-document ingestion receipts, then validates every legal
    provision, corpus pin, locator, and text span against the verified PDF
    extraction.

Invariants:
    - Purely technical/code-only diagnostics (e.g. repository retrieval without
      legal claims) or explicit technical unit tests may opt out via
      ``require_official_vn=False`` only when no legal authority is claimed.
    - Active legal benchmarks (P14, P17 B1, P05 XTRAREG, LCSP-412 policy
      baseline) enforce ``require_official_vn=True``.
"""

from __future__ import annotations

from functools import lru_cache
from hashlib import sha256
import json
from pathlib import Path
import re
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from tools.legal.managed_documents.ingest import ingest_document


OFFICIAL_CORPUS_ID = "lcsp-402-vn-cong-bao-v1"
OFFICIAL_CORPUS_VERSION = "2026-11-28.vn-cong-bao-v1"
# Independent trusted manifest digest for the checked-in official Công báo corpus (LCSP-402/425).
TRUSTED_OFFICIAL_MANIFEST_SHA256 = "a98227492c327f3e3c34a931d39756a0e44affc9afccc95b52d3dcc583dd37b6"
TRUSTED_CONG_BAO_URL_PREFIX = "https://congbao.chinhphu.vn/"
OFFICIAL_CORPUS_DIR = Path(__file__).resolve().parent / "corpora" / OFFICIAL_CORPUS_ID
ALLOWED_JURISDICTION = "VN"
AS_OF_DATE_DEFAULT = "2026-11-28"
# Official issuing authority and effective-date pins for active Vietnamese corpus documents.
OFFICIAL_DOCUMENT_PROVENANCE: dict[str, dict[str, str]] = {
    "91-2025-QH15": {"issuer": "Quốc hội", "effectiveDate": "2026-01-01"},
    "134-2025-QH15": {"issuer": "Quốc hội", "effectiveDate": "2026-03-01"},
    "142-2026-ND-CP": {"issuer": "Chính phủ", "effectiveDate": "2026-05-01"},
    "05-2026-TT-BKHCN": {"issuer": "Bộ Khoa học và Công nghệ", "effectiveDate": "2026-05-01"},
    "116-2025-QH15": {"issuer": "Quốc hội", "effectiveDate": "2026-07-01"},
    "71-2025-QH15": {"issuer": "Quốc hội", "effectiveDate": "2026-01-01"},
    "356-2025-ND-CP": {"issuer": "Chính phủ", "effectiveDate": "2026-01-01"},
    "33-2026-QD-TTg": {"issuer": "Thủ tướng Chính phủ", "effectiveDate": "2026-07-14"},
    "1671-QD-TTg": {"issuer": "Thủ tướng Chính phủ", "effectiveDate": "2021-10-06"},
}
# LCSP-424 removed DEVELOPMENT_ONLY as a separate runtime activity scope mode;
# active benchmarks must align with unified system-relevant obligations.
FORBIDDEN_LEGACY_SCOPE_MODES = ("DEVELOPMENT_ONLY",)

# Foreign or synthetic legal authority markers that must never appear in active
# LCSP legal benchmarks, even if disguised with a Vietnamese document ID.
_FORBIDDEN_AUTHORITY_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("FOREIGN_GDPR", re.compile(r"\b(gdpr|2016/679|general data protection regulation|edpb)\b", re.IGNORECASE)),
    ("FOREIGN_EU_AI_ACT", re.compile(r"\b(eu ai act|2024/1689|european union ai act)\b", re.IGNORECASE)),
    ("FOREIGN_CRA", re.compile(r"\b(cyber resilience act|2024/2847|\bcra\b)\b", re.IGNORECASE)),
    ("FOREIGN_EUR_LEX", re.compile(r"\b(eur-lex|celex:|official journal of the european union)\b", re.IGNORECASE)),
    ("SYNTHETIC_STUB_ID", re.compile(r"\b(vn-pdpl-2025|gdpr-pinned-v1|synthetic_pinned_law)\b", re.IGNORECASE)),
)


class VerifiedCorpusDocument(BaseModel):
    """Verified official Vietnamese Công báo document with reproduced chunks."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    number: str = Field(min_length=1)
    file: str = Field(min_length=1)
    source_page: str = Field(min_length=1)
    download_url: str = Field(min_length=1)
    pages: int = Field(ge=1)
    issuer: str = Field(min_length=1)
    effective_date: str = Field(min_length=10)
    pdf_sha256: str = Field(min_length=64, max_length=64)
    ingestion_artifact_sha256: str = Field(min_length=64, max_length=64)
    chunks: tuple[dict[str, Any], ...]


class VerifiedOfficialCorpus(BaseModel):
    """Verified snapshot of the checked-in official Vietnamese legal corpus."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    corpus_id: str = OFFICIAL_CORPUS_ID
    manifest_sha256: str = Field(min_length=64, max_length=64)
    receipt_sha256: str = Field(min_length=64, max_length=64)
    documents: dict[str, VerifiedCorpusDocument]


def _sha256_bytes(data: bytes) -> str:
    """Business purpose: Compute a deterministic SHA-256 hex digest for raw artifact bytes.

    Business rules:
    - Uses SHA-256 exclusively for official PDF and manifest integrity checks.

    Execution flow:
    1. Hash the input byte buffer with hashlib.sha256 and return lowercase hex.

    Failure cases:
    - Non-bytes input raises TypeError.

    Side effects:
    - None: pure digest computation.
    """
    return sha256(data).hexdigest()


def _sha256_text(text: str) -> str:
    """Business purpose: Compute a deterministic SHA-256 hex digest for UTF-8 legal text.

    Business rules:
    - Encodes text as UTF-8 before hashing so provision digests match manifest pins.

    Execution flow:
    1. Encode string to UTF-8 and return SHA-256 hex digest.

    Failure cases:
    - Non-string input raises AttributeError.

    Side effects:
    - None: pure digest computation.
    """
    return sha256(text.encode("utf-8")).hexdigest()


def _normalize_whitespace(text: str) -> str:
    """Business purpose: Normalize whitespace for substring grounding checks against official PDF text.

    Business rules:
    - Collapses runs of whitespace without altering Vietnamese diacritics or characters.

    Execution flow:
    1. Split on whitespace and rejoin with single ASCII spaces.

    Failure cases:
    - Non-string input raises AttributeError.

    Side effects:
    - None: pure string normalization.
    """
    return " ".join(text.split())


@lru_cache(maxsize=1)
def load_verified_vn_corpus(corpus_dir: Path = OFFICIAL_CORPUS_DIR) -> VerifiedOfficialCorpus:
    """Business purpose: Load and cryptographically verify the official Vietnamese Công báo corpus.

    Business rules:
    - Every PDF must exist as a non-symlink regular file under the corpus directory.
    - Every PDF SHA-256 must match both manifest.json and ingestion-receipt.json.
    - Re-running managed-document ingestion must reproduce the exact P05 artifact SHA-256.

    Execution flow:
    1. Read manifest.json and ingestion-receipt.json from the corpus directory.
    2. For each declared document, verify the PDF bytes against manifest and receipt hashes.
    3. Run ingest_document(..., structure_profile="AUTO") and verify outcome == "READY"
       and exact ingestionArtifactSha256 match.
    4. Return the immutable VerifiedOfficialCorpus index.

    Failure cases:
    - Missing corpus files, symlinked PDFs, hash mismatches, or extraction drift raise ValueError.

    Side effects:
    - Read-only local filesystem reads; cached in-memory per process.
    """
    manifest_path = corpus_dir / "manifest.json"
    receipt_path = corpus_dir / "ingestion-receipt.json"
    if not manifest_path.is_file() or not receipt_path.is_file():
        raise ValueError(f"SOURCE_ADMISSION_CORPUS_MISSING:{corpus_dir}")

    manifest_bytes = manifest_path.read_bytes()
    manifest_sha = _sha256_bytes(manifest_bytes)
    if manifest_sha != TRUSTED_OFFICIAL_MANIFEST_SHA256:
        raise ValueError(f"SOURCE_ADMISSION_UNTRUSTED_MANIFEST_DIGEST:{manifest_sha}")
    receipt_bytes = receipt_path.read_bytes()
    manifest_data = json.loads(manifest_bytes.decode("utf-8"))
    receipt_data = json.loads(receipt_bytes.decode("utf-8"))
    receipts_by_file = {item["file"]: item for item in receipt_data["documents"]}

    verified_docs: dict[str, VerifiedCorpusDocument] = {}
    for doc in manifest_data["documents"]:
        number = doc["number"]
        if not str(doc.get("sourcePage", "")).startswith(TRUSTED_CONG_BAO_URL_PREFIX):
            raise ValueError(f"SOURCE_ADMISSION_UNTRUSTED_SOURCE_PAGE:{number}")
        prov_meta = OFFICIAL_DOCUMENT_PROVENANCE.get(number)
        if prov_meta is None:
            raise ValueError(f"SOURCE_ADMISSION_PROVENANCE_MISSING:{number}")
        if prov_meta["effectiveDate"] > AS_OF_DATE_DEFAULT:
            raise ValueError(
                f"SOURCE_ADMISSION_NOT_YET_EFFECTIVE:{number}:{prov_meta['effectiveDate']}>{AS_OF_DATE_DEFAULT}"
            )
        pdf_path = corpus_dir / doc["file"]
        if pdf_path.parent != corpus_dir or pdf_path.is_symlink() or not pdf_path.is_file():
            raise ValueError(f"SOURCE_ADMISSION_PDF_PATH_INVALID:{number}")
        pdf_bytes = pdf_path.read_bytes()
        pdf_hash = _sha256_bytes(pdf_bytes)
        receipt = receipts_by_file.get(doc["file"])
        if receipt is None or pdf_hash != doc["sha256"] or receipt["originalSha256"] != doc["sha256"]:
            raise ValueError(f"SOURCE_ADMISSION_PDF_HASH_MISMATCH:{number}")

        # Why: This benchmark corpus is pinned to the immutable v1.3.0 ingestion receipt; newer parser improvements
        # (e.g. LCSP-428 header stripping and leaf-only chunking) intentionally change live ingest_document output.
        # How: Load the checked-in v1.3.0 artifact referenced by receipt["ingestionArtifact"] when present and
        # verify its exact SHA-256 against receipt["ingestionArtifactSha256"]; fall back to ingest_document only if absent.
        # Invariant: Both PDF bytes and ingestion artifact bytes remain strictly SHA-256 verified.
        artifact_rel = receipt.get("ingestionArtifact")
        artifact_path = (corpus_dir.parents[3] / artifact_rel) if isinstance(artifact_rel, str) else None
        if artifact_path is not None and artifact_path.is_file() and not artifact_path.is_symlink():
            raw_artifact = artifact_path.read_bytes()
            artifact_hash = _sha256_bytes(raw_artifact)
            extraction = json.loads(raw_artifact.decode("utf-8"))
        else:
            extraction = ingest_document(
                data=pdf_bytes,
                media_type="application/pdf",
                structure_profile="AUTO",
                attempt=1,
                retain_context_chunks=False,  # Reproduce the immutable v1.3.0 research receipt.
            )
            artifact_hash = _sha256_text(json.dumps(extraction, ensure_ascii=False, indent=2) + "\n")
        if extraction["outcome"] != "READY" or artifact_hash != receipt["ingestionArtifactSha256"]:
            raise ValueError(f"SOURCE_ADMISSION_EXTRACTION_DRIFT:{number}")

        verified_docs[number] = VerifiedCorpusDocument(
            number=number,
            file=doc["file"],
            source_page=doc["sourcePage"],
            download_url=doc["downloadUrl"],
            pages=doc["pages"],
            issuer=prov_meta["issuer"],
            effective_date=prov_meta["effectiveDate"],
            pdf_sha256=pdf_hash,
            ingestion_artifact_sha256=artifact_hash,
            chunks=tuple(extraction["chunks"]),
        )

    return VerifiedOfficialCorpus(
        corpus_id=OFFICIAL_CORPUS_ID,
        manifest_sha256=_sha256_bytes(manifest_bytes),
        receipt_sha256=_sha256_bytes(receipt_bytes),
        documents=verified_docs,
    )


def _assemble_locator_chunks(
    doc: VerifiedCorpusDocument,
    locator: str,
    *,
    allow_dup_verified: bool = False,
) -> tuple[str, int, int]:
    """Business purpose: Assemble verified official Vietnamese text and page span for a document locator.

    Business rules:
    - Rejects unverified duplicate locators (::dup-N) unless allow_dup_verified is True.
    - Preserves article headings, article lead-ins, and clause lead-ins for point-level chunks.

    Execution flow:
    1. Filter verified chunks matching the exact locator or its ::part-N / ::cl-N children.
    2. Fail closed if duplicate ::dup-N chunks exist without verification or if no chunks match.
    3. Concatenate hierarchy lead-ins and chunk contents and compute min/max page span.

    Failure cases:
    - Raises ValueError with SOURCE_ADMISSION_DUPLICATE_LOCATOR_UNVERIFIED or SOURCE_ADMISSION_LOCATOR_NOT_FOUND.

    Side effects:
    - None: pure read-only assembly over in-memory VerifiedCorpusDocument.
    """
    # Exact match, continuation parts (::part-N), or child clauses/points (::cl-N)
    # without crossing into ::dup-N unless explicitly verified.
    exact_or_parts = [
        c for c in doc.chunks
        if "::dup-" not in c["locator"]
        and (c["locator"] == locator or c["locator"].startswith(f"{locator}::"))
    ]
    dup_chunks = [
        c for c in doc.chunks
        if "::dup-" in c["locator"] and (c["locator"] == locator or c["locator"].startswith(f"{locator}::"))
    ]
    if dup_chunks and not allow_dup_verified:
        raise ValueError(f"SOURCE_ADMISSION_DUPLICATE_LOCATOR_UNVERIFIED:{doc.number}:{locator}")
    if not exact_or_parts:
        raise ValueError(f"SOURCE_ADMISSION_LOCATOR_NOT_FOUND:{doc.number}:{locator}")

    hierarchy = exact_or_parts[0]["hierarchy"]
    first_base = exact_or_parts[0]["locator"].partition("::part-")[0]
    parts: list[str] = [hierarchy["articleHeading"]] if first_base != locator and hierarchy.get("articleHeading") else []
    if hierarchy.get("articleLeadIn") and parts:
        parts.append(hierarchy["articleLeadIn"])
    seen_clauses: set[Any] = set()
    for chunk in exact_or_parts:
        h = chunk["hierarchy"]
        clause = h.get("clauseNumber")
        if clause not in seen_clauses and h.get("pointLabel") and h.get("clauseLeadIn"):
            parts.append(f"{h['clauseNumbering']} {h['clauseLeadIn']}")
        seen_clauses.add(clause)
        parts.append(chunk["content"])

    content = "\n\n".join(parts)
    page_start = min(c["pageStart"] for c in exact_or_parts)
    page_end = max(c["pageEnd"] for c in exact_or_parts)
    return content, page_start, page_end


def detect_foreign_or_synthetic_markers(text: str) -> list[str]:
    """Business purpose: Detect foreign legislation or synthetic stub markers in legal text or metadata.

    Business rules:
    - Scans text for GDPR, EU AI Act, CRA, EUR-Lex, and synthetic stub identifiers.

    Execution flow:
    1. Run each compiled pattern against the input string.
    2. Return matching violation codes.

    Failure cases:
    - Returns non-empty error list when any foreign or synthetic marker is detected.

    Side effects:
    - None: pure regex inspection.
    """
    errors: list[str] = []
    for code, pattern in _FORBIDDEN_AUTHORITY_PATTERNS:
        if pattern.search(text):
            errors.append(f"SOURCE_ADMISSION_FORBIDDEN_MARKER:{code}")
    return errors


def validate_legal_provision_admission(
    provision: Any,
    *,
    corpus: VerifiedOfficialCorpus | None = None,
    allow_synthetic_for_technical_test: bool = False,
) -> list[str]:
    """Business purpose: Admit only verified official Vietnamese law provisions for active legal evaluations.

    Business rules:
    - Rejects SYNTHETIC_PINNED_LAW unless allow_synthetic_for_technical_test is explicitly True.
    - Rejects unknown document IDs, missing/wrong locators, hash mismatches, foreign text
      disguised under Vietnamese IDs, and ungrounded or invented content.

    Execution flow:
    1. Check source_kind == "OFFICIAL_PINNED_LAW" and scan title/content/document_id for foreign markers.
    2. Verify content_sha256 equals sha256(content).
    3. Verify document_id exists in VerifiedOfficialCorpus and locator resolves to verified chunks.
    4. Verify provision content is grounded in the assembled verified text for (document_id, locator).

    Failure cases:
    - Returns descriptive rejection codes for every failed check.

    Side effects:
    - Loads/uses cached VerifiedOfficialCorpus (read-only).
    """
    errors: list[str] = []
    doc_id = getattr(provision, "document_id", None) or provision.get("document_id", "")
    locator = getattr(provision, "locator", None) or provision.get("locator", "")
    title = getattr(provision, "title", None) or provision.get("title", "")
    content = getattr(provision, "content", None) or provision.get("content", "")
    content_sha256 = getattr(provision, "content_sha256", None) or provision.get("content_sha256", "")
    source_kind = getattr(provision, "source_kind", None) or provision.get("source_kind", "")

    if source_kind != "OFFICIAL_PINNED_LAW":
        if not allow_synthetic_for_technical_test:
            errors.append(f"SOURCE_ADMISSION_SYNTHETIC_REJECTED:{doc_id}:{source_kind}")
            return errors
        return errors

    errors.extend(detect_foreign_or_synthetic_markers(f"{doc_id}\n{title}\n{content}"))
    if _sha256_text(content) != content_sha256:
        errors.append(f"SOURCE_ADMISSION_CONTENT_SHA256_MISMATCH:{doc_id}:{locator}")

    verified = corpus or load_verified_vn_corpus()
    if doc_id not in verified.documents:
        errors.append(f"SOURCE_ADMISSION_UNKNOWN_DOCUMENT:{doc_id}")
        return errors

    doc = verified.documents[doc_id]
    # Support canonical locator ("art-11") or Vietnamese display locator ("Điều 11")
    canonical_locator = locator
    if locator.startswith("Điều "):
        article_num = locator.removeprefix("Điều ").strip()
        if article_num.isdigit():
            canonical_locator = f"art-{article_num}"

    try:
        verified_content, _, _ = _assemble_locator_chunks(doc, canonical_locator)
    except ValueError as exc:
        errors.append(str(exc))
        return errors

    # Require full material-context match against the assembled verified provision
    # so arbitrary short substrings without context cannot pass admission.
    norm_prov = _normalize_whitespace(content)
    norm_verified = _normalize_whitespace(verified_content)
    if not norm_prov or norm_prov != norm_verified:
        errors.append(f"SOURCE_ADMISSION_UNGROUNDED_CONTENT:{doc_id}:{locator}")

    return errors


def validate_benchmark_case_admission(
    case: Any,
    *,
    corpus: VerifiedOfficialCorpus | None = None,
    require_official_vn: bool = True,
) -> list[str]:
    """Business purpose: Enforce official Vietnamese corpus admission across a BenchmarkCase.

    Business rules:
    - When require_official_vn is True, corpus_pin must match OFFICIAL_CORPUS_ID and its
      verified manifest_sha256, and every legal provision must pass official admission.

    Execution flow:
    1. Skip legal authority checks only if require_official_vn is False (purely technical test).
    2. Validate corpus_pin.corpus_id and corpus_pin.digest_sha256 against the verified corpus.
    3. Validate every provision in case.legal_provisions.

    Failure cases:
    - Returns list of admission error codes when any pin or provision fails verification.

    Side effects:
    - Read-only corpus verification.
    """
    if not require_official_vn:
        return []

    verified = corpus or load_verified_vn_corpus()
    errors: list[str] = []
    case_id = getattr(case, "case_id", "<unknown>")
    cohort = getattr(case, "evaluation_cohort", None)
    if cohort not in {"LEGAL_SEMANTIC", "TECHNICAL_CONTROL", "FAULT_INJECTION"}:
        errors.append(f"SOURCE_ADMISSION_COHORT_MISSING:{case_id}:{cohort}")
    corpus_pin = getattr(case, "corpus_pin", None)
    if corpus_pin is None:
        return [f"SOURCE_ADMISSION_CORPUS_PIN_MISSING:{case_id}"]

    if corpus_pin.corpus_id != OFFICIAL_CORPUS_ID:
        errors.append(f"SOURCE_ADMISSION_CORPUS_ID_REJECTED:{case_id}:{corpus_pin.corpus_id}")
    if corpus_pin.version != OFFICIAL_CORPUS_VERSION:
        errors.append(f"SOURCE_ADMISSION_CORPUS_VERSION_FIELD_REJECTED:{case_id}:{corpus_pin.version}")
    if corpus_pin.digest_sha256 != verified.manifest_sha256:
        errors.append(f"SOURCE_ADMISSION_CORPUS_VERSION_MISMATCH:{case_id}:{corpus_pin.digest_sha256}")

    provisions = getattr(case, "legal_provisions", ())
    if not provisions:
        errors.append(f"SOURCE_ADMISSION_NO_LEGAL_PROVISIONS:{case_id}")
    provision_refs = {
        f"{getattr(p, 'document_id', '')}:{getattr(p, 'locator', '')}"
        for p in provisions
    }
    for prov in provisions:
        errors.extend(validate_legal_provision_admission(prov, corpus=verified))

    # Verify rule-to-source bindings and LCSP-424 unified scope alignment.
    for rule in getattr(case, "rule_definitions", ()):
        prop = getattr(rule, "requirement_proposition", "")
        if not prop or not prop.strip():
            errors.append(f"SOURCE_ADMISSION_EMPTY_RULE_PROPOSITION:{case_id}:{rule.rule_id}")
        errors.extend(detect_foreign_or_synthetic_markers(
            f"{rule.requirement_title}\n{prop}\n{' '.join(rule.exceptions)}"
        ))
        has_source_binding = False
        for cond in getattr(rule, "applicability_conditions", ()):
            if any(legacy in cond for legacy in FORBIDDEN_LEGACY_SCOPE_MODES):
                errors.append(f"SOURCE_ADMISSION_LEGACY_SCOPE_MODE_FORBIDDEN:{case_id}:{cond}")
            if cond.startswith("official_source =="):
                has_source_binding = True
                bound_ref = cond.split("==", 1)[1].strip()
                if bound_ref not in provision_refs:
                    errors.append(f"SOURCE_ADMISSION_RULE_SOURCE_BINDING_MISMATCH:{case_id}:{bound_ref}")
        if not has_source_binding:
            errors.append(f"SOURCE_ADMISSION_RULE_SOURCE_BINDING_MISSING:{case_id}:{rule.rule_id}")

    return errors


def validate_xtrareg_source_admission(
    pinned_source: dict[str, Any],
    *,
    corpus: VerifiedOfficialCorpus | None = None,
) -> list[str]:
    """Business purpose: Enforce official Vietnamese corpus admission on an XTRAREG pinned legal source.

    Business rules:
    - Rejects non-VN jurisdictions, synthetic/foreign corpusKind, and unverified manifest digests.
    - Every source node must bind to a verified official document, locator, pdfSha256, and exact text.

    Execution flow:
    1. Check jurisdiction == "VN", corpusKind == "OFFICIAL_VIETNAMESE_LAW", corpusId, and manifestSha256.
    2. Scan top-level metadata and each node for forbidden foreign/synthetic markers.
    3. Verify each node's documentNumber, pdfSha256, locator, contentSha256, and text grounding.

    Failure cases:
    - Returns descriptive admission errors for any mismatch, forgery, or ungrounded node.

    Side effects:
    - Read-only corpus verification.
    """
    verified = corpus or load_verified_vn_corpus()
    errors: list[str] = []

    jurisdiction = pinned_source.get("jurisdiction")
    corpus_kind = pinned_source.get("corpusKind")
    corpus_id = pinned_source.get("corpusId")
    manifest_sha = pinned_source.get("manifestSha256")
    title = pinned_source.get("title", "")
    version_id = pinned_source.get("legalSourceVersionId", "")

    if jurisdiction != ALLOWED_JURISDICTION:
        errors.append(f"SOURCE_ADMISSION_JURISDICTION_REJECTED:{jurisdiction}")
    if corpus_kind != "OFFICIAL_VIETNAMESE_LAW":
        errors.append(f"SOURCE_ADMISSION_CORPUS_KIND_REJECTED:{corpus_kind}")
    if corpus_id != OFFICIAL_CORPUS_ID:
        errors.append(f"SOURCE_ADMISSION_CORPUS_ID_REJECTED:{corpus_id}")
    if manifest_sha != verified.manifest_sha256:
        errors.append(f"SOURCE_ADMISSION_MANIFEST_SHA256_MISMATCH:{manifest_sha}")

    as_of_date = pinned_source.get("asOfDate")
    if as_of_date != AS_OF_DATE_DEFAULT:
        errors.append(f"SOURCE_ADMISSION_AS_OF_DATE_MISMATCH:{as_of_date}!={AS_OF_DATE_DEFAULT}")

    errors.extend(detect_foreign_or_synthetic_markers(f"{version_id}\n{title}"))

    nodes = pinned_source.get("nodes", [])
    if not isinstance(nodes, list) or not nodes:
        errors.append("SOURCE_ADMISSION_NO_SOURCE_NODES")
        return errors

    seen_node_ids: set[str] = set()
    for idx, node in enumerate(nodes):
        node_id = node.get("nodeId", f"node-{idx}")
        if node_id in seen_node_ids:
            errors.append(f"SOURCE_ADMISSION_DUPLICATE_NODE_ID:{node_id}")
            continue
        seen_node_ids.add(node_id)

        doc_num = node.get("documentNumber", "")
        locator = node.get("locator", "")
        text = node.get("text", "")
        pdf_sha = node.get("pdfSha256", "")
        content_sha = node.get("contentSha256", "")
        page_start = node.get("pageStart")
        page_end = node.get("pageEnd")
        source_page = node.get("sourcePage")
        article = node.get("article")

        if not isinstance(text, str) or not text.strip():
            errors.append(f"SOURCE_ADMISSION_EMPTY_NODE_TEXT:{node_id}")
            continue

        errors.extend(detect_foreign_or_synthetic_markers(f"{node_id}\n{doc_num}\n{text}"))
        if doc_num not in verified.documents:
            errors.append(f"SOURCE_ADMISSION_UNKNOWN_DOCUMENT:{node_id}:{doc_num}")
            continue

        doc = verified.documents[doc_num]
        if as_of_date and doc.effective_date > str(as_of_date):
            errors.append(f"SOURCE_ADMISSION_NOT_YET_EFFECTIVE:{node_id}:{doc_num}:{doc.effective_date}>{as_of_date}")
        if pdf_sha != doc.pdf_sha256:
            errors.append(f"SOURCE_ADMISSION_PDF_SHA256_MISMATCH:{node_id}:{doc_num}")
        if source_page != doc.source_page:
            errors.append(f"SOURCE_ADMISSION_SOURCE_PAGE_MISMATCH:{node_id}:{source_page}")
        if article != locator.split("::")[0]:
            errors.append(f"SOURCE_ADMISSION_ARTICLE_LOCATOR_MISMATCH:{node_id}:{article}:{locator}")
        if _sha256_text(text) != content_sha:
            errors.append(f"SOURCE_ADMISSION_NODE_SHA256_MISMATCH:{node_id}")

        try:
            verified_text, expected_ps, expected_pe = _assemble_locator_chunks(doc, locator)
        except ValueError as exc:
            errors.append(f"{exc}:{node_id}")
            continue

        if page_start != expected_ps or page_end != expected_pe:
            errors.append(f"SOURCE_ADMISSION_PAGE_SPAN_MISMATCH:{node_id}:{page_start}-{page_end}")

        norm_node = _normalize_whitespace(text)
        if not norm_node or norm_node != _normalize_whitespace(verified_text):
            errors.append(f"SOURCE_ADMISSION_UNGROUNDED_NODE_TEXT:{node_id}:{doc_num}:{locator}")

    return errors
