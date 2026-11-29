"""P06 Legal Requirements Traceability benchmark: dataset validation, adapters, and scorer.

Methodological reference: "Classifier or prompt: A case study on legal requirements traceability"
(Empirical Software Engineering, 2026). All legal authority, pairs, and labels derive exclusively
from the verified official Vietnamese Công báo corpus (lcsp-402-vn-cong-bao-v1).
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
import inspect
from hashlib import sha256
import json
from pathlib import Path
import time
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from evals.legal_retrieval import (
    GoldLegalSpan,
    RetrievedLegalSpan,
    ReviewReceipt,
    _bm25_retrieve,
    _build_corpus_units,
    _canonical_locator_components,
    _tokenize,
    validate_retrieved_citation,
)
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

TraceabilityLabel = Literal["LINKED", "NOT_LINKED", "AMBIGUOUS"]
TraceabilityCategory = Literal[
    "DIRECT_NORMATIVE",
    "EXCEPTION_BOUNDARY",
    "HARD_NEGATIVE_NEAR_MISS",
    "TECHNICAL_GUIDANCE",
    "AMBIGUOUS_BOUNDARY",
]
SourceAuthorityType = Literal["NORMATIVE_PROVISION", "TECHNICAL_GUIDANCE", "INVESTIGATION_FOCUS"]
SplitName = Literal["DEV", "HOLDOUT"]
GoldApprovalStatus = Literal["SEEDED_UNREVIEWED", "INDEPENDENTLY_REVIEWED"]
TraceabilityExecutionMode = Literal["OFFLINE_DIAGNOSTIC", "LIVE"]
TraceabilityExecutionKind = Literal["OFFLINE_DIAGNOSTIC", "SIMULATED_LIVE", "PHYSICAL_LIVE"]

TRACEABILITY_LABELS: tuple[TraceabilityLabel, ...] = ("LINKED", "NOT_LINKED", "AMBIGUOUS")

FIXTURE_PATH = Path(__file__).resolve().parent / "fixtures" / "legal_traceability_vn_v1.json"
PRODUCTION_INSTRUCTIONS_PATH = (
    Path(__file__).resolve().parents[1] / "rule_set_preparation" / "instructions-common.md"
)
_P06_SECTION_HEADER = "## Requirement-to-source traceability and authority separation (P06)"

_COMMON_JSON_OUTPUT_CONTRACT = (
    "Output strict JSON with fields: pairId, requirementId, predictedLabel (LINKED|NOT_LINKED|AMBIGUOUS), "
    "documentNumber, locator, manifestSha256, pdfSha256, rationale, confirmedAsLegalBasis (boolean), "
    "requiresLegalReview (boolean)."
)

PROMPT_BASELINE_V1 = (
    "Version: PROMPT_BASELINE_V1\n"
    "Task: Trace software/compliance requirement to pinned Vietnamese official legal span.\n"
    f"{_COMMON_JSON_OUTPUT_CONTRACT}"
)

PROMPT_TRACEABILITY_V2 = (
    "Version: PROMPT_TRACEABILITY_V2\n"
    "Task: Trace software/compliance requirement to pinned Vietnamese official legal span.\n"
    f"{_COMMON_JSON_OUTPUT_CONTRACT}"
)

PROMPT_VERSIONS: dict[str, str] = {
    "PROMPT_BASELINE_V1": PROMPT_BASELINE_V1,
    "PROMPT_TRACEABILITY_V2": PROMPT_TRACEABILITY_V2,
}


class LegalTraceabilityPair(BaseModel):
    """One pinned requirement-to-legal-span traceability evaluation pair."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    pairId: str = Field(min_length=3)
    split: SplitName
    category: TraceabilityCategory
    sourceAuthorityType: SourceAuthorityType
    requirementId: str = Field(min_length=3)
    requirementText: str = Field(min_length=10)
    candidateSpan: GoldLegalSpan
    goldLabel: TraceabilityLabel
    goldRationale: str = Field(min_length=10)
    requiresHumanReview: bool
    notes: str | None = None


class TraceabilityPromptInput(BaseModel):
    """Isolated model-facing input stripped of split, gold category, gold label, and gold rationale."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    pairId: str
    requirementId: str
    sourceAuthorityType: SourceAuthorityType
    requirementText: str
    documentNumber: str
    locator: str
    sourcePage: str
    pdfSha256: str
    manifestSha256: str
    legalText: str


class StrictModelTraceabilityResponse(BaseModel):
    """Strict typed schema for LIVE model JSON output; rejects coerced strings and missing fields."""

    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    pairId: str = Field(min_length=3)
    requirementId: str = Field(min_length=3)
    predictedLabel: TraceabilityLabel
    documentNumber: str = Field(min_length=1)
    locator: str = Field(min_length=1)
    manifestSha256: str = Field(min_length=64, max_length=64)
    pdfSha256: str = Field(min_length=64, max_length=64)
    rationale: str = Field(min_length=1)
    confirmedAsLegalBasis: bool
    requiresLegalReview: bool


class LegalTraceabilityDataset(BaseModel):
    """P06 traceability dataset pinned to the official Vietnamese Công báo corpus."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    schemaVersion: Literal["LCSP_P06_TRACEABILITY_DATASET_V1"]
    jurisdiction: Literal["VN"]
    corpusId: str
    corpusVersion: str
    manifestSha256: str = Field(min_length=64, max_length=64)
    asOfDate: str
    goldApprovalStatus: GoldApprovalStatus
    reviewReceipt: ReviewReceipt | None = None
    pairs: tuple[LegalTraceabilityPair, ...]


class TraceabilityMappingPrediction(BaseModel):
    """Predicted requirement-to-legal-span mapping with AC1 provenance, execution telemetry, and AC3 flags."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    pairId: str = Field(min_length=3)
    requirementId: str = Field(min_length=3)
    citation: RetrievedLegalSpan | None = None
    predictedLabel: TraceabilityLabel | None = None
    rationale: str = ""
    confirmedAsLegalBasis: bool = False
    requiresLegalReview: bool = False
    modelSuppliedProvenanceValid: bool | None = None
    rawOutput: str | None = None
    promptVersion: str | None = None
    modelRoute: str | None = None
    latencyMs: float | None = None
    attemptCount: int = 0
    failedAttemptCount: int = 0
    inputTokens: int | None = None
    outputTokens: int | None = None
    errorCode: str | None = None
    errorMessage: str | None = None


def to_prompt_input(
    pair: LegalTraceabilityPair,
    *,
    manifest_sha256: str,
) -> TraceabilityPromptInput:
    """Business purpose: Project a dataset pair into an isolated model-facing input without evaluation metadata.

    Business rules:
    - Strips split, category, goldLabel, goldRationale, requiresHumanReview, and notes so neither
      prompts nor predictors can leak holdout or gold-category signals.

    Execution flow:
    1. Copy only pairId, requirementId, sourceAuthorityType, requirementText, and pinned span fields.

    Failure cases:
    - Missing required fields raises pydantic ValidationError.

    Side effects:
    - None: pure in-memory projection.
    """
    return TraceabilityPromptInput(
        pairId=pair.pairId,
        requirementId=pair.requirementId,
        sourceAuthorityType=pair.sourceAuthorityType,
        requirementText=pair.requirementText,
        documentNumber=pair.candidateSpan.documentNumber,
        locator=pair.candidateSpan.locator,
        sourcePage=pair.candidateSpan.sourcePage,
        pdfSha256=pair.candidateSpan.pdfSha256,
        manifestSha256=manifest_sha256,
        legalText=pair.candidateSpan.assembledContext,
    )


def _load_production_instructions_sections() -> tuple[str, str, str]:
    """Business purpose: Load base and P06-enhanced sections from production instructions-common.md.

    Business rules:
    - Fails closed with ValueError("P06_INSTRUCTIONS_SECTION_MISSING") if _P06_SECTION_HEADER
      is absent, preventing silent fallback where V2 would equal the baseline ablation.

    Execution flow:
    1. Read PRODUCTION_INSTRUCTIONS_PATH as UTF-8.
    2. Require _P06_SECTION_HEADER and extract the P06 section.
    3. Return (base_ablation_contract, p06_section, full_file_sha256).

    Failure cases:
    - Missing file raises FileNotFoundError; missing P06 header raises ValueError("P06_INSTRUCTIONS_SECTION_MISSING").

    Side effects:
    - None: read-only file read.
    """
    text = PRODUCTION_INSTRUCTIONS_PATH.read_text(encoding="utf-8")
    full_sha = sha256(text.encode("utf-8")).hexdigest()
    if _P06_SECTION_HEADER not in text:
        raise ValueError("P06_INSTRUCTIONS_SECTION_MISSING")
    _, p06_part = text.split(_P06_SECTION_HEADER, 1)
    p06_section = f"{_P06_SECTION_HEADER}{p06_part}".strip()
    base_contract = (
        "## Reduced-Guidance Base Authority Contract\n"
        "Interpret one immutable pinned Legal Source Version. Preserve actor direction, modality, "
        "scope, conditions, and exceptions. Flag genuine legal uncertainty with LEGAL_REVIEW_REQUIRED:."
    )
    return base_contract, p06_section, full_sha


def validate_legal_traceability_dataset(
    dataset: LegalTraceabilityDataset,
    *,
    corpus: VerifiedOfficialCorpus | None = None,
) -> list[str]:
    """Business purpose: Validate P06 traceability dataset against official Vietnamese corpus pins.

    Business rules:
    - Enforces VN jurisdiction, official corpusId/version/manifestSha256/asOfDate.
    - Requires >= 30 pairs split across DEV and HOLDOUT, covering LINKED, NOT_LINKED, and AMBIGUOUS.
    - Enforces zero (documentNumber, parent_clause) leakage between DEV and HOLDOUT.
    - Enforces AC3 gold consistency: TECHNICAL_GUIDANCE/INVESTIGATION_FOCUS cannot be LINKED,
      and AMBIGUOUS pairs must set requiresHumanReview=True.
    - Verifies exact canonical SourceChunkComponent binding for every candidateSpan.

    Execution flow:
    1. Validate dataset-level corpus pins, minimum pair count, and label coverage.
    2. Validate each pair's candidateSpan against the verified official corpus and canonical components.
    3. Verify DEV and HOLDOUT clause isolation.

    Failure cases:
    - Returns list of descriptive error codes; empty list means structurally valid.

    Side effects:
    - None: read-only verification against in-memory corpus.
    """
    verified = corpus or load_verified_vn_corpus()
    errors: list[str] = []

    if dataset.jurisdiction != "VN":
        errors.append(f"P06_JURISDICTION_REJECTED:{dataset.jurisdiction}")
    if dataset.corpusId != OFFICIAL_CORPUS_ID:
        errors.append(f"P06_CORPUS_ID_REJECTED:{dataset.corpusId}")
    if dataset.corpusVersion != OFFICIAL_CORPUS_VERSION:
        errors.append(f"P06_CORPUS_VERSION_REJECTED:{dataset.corpusVersion}")
    if dataset.manifestSha256 != verified.manifest_sha256:
        errors.append(f"P06_MANIFEST_SHA256_MISMATCH:{dataset.manifestSha256}")
    if dataset.asOfDate != AS_OF_DATE_DEFAULT:
        errors.append(f"P06_AS_OF_DATE_MISMATCH:{dataset.asOfDate}")
    if len(dataset.pairs) < 30:
        errors.append(f"P06_MINIMUM_30_PAIRS_REQUIRED:{len(dataset.pairs)}")

    labels_present = {p.goldLabel for p in dataset.pairs}
    for req_label in TRACEABILITY_LABELS:
        if req_label not in labels_present:
            errors.append(f"P06_MISSING_LABEL_CLASS:{req_label}")

    split_clauses: dict[str, set[tuple[str, str]]] = {"DEV": set(), "HOLDOUT": set()}
    seen_pids: set[str] = set()
    for p in dataset.pairs:
        if p.pairId in seen_pids:
            errors.append(f"P06_DUPLICATE_PAIR_ID:{p.pairId}")
        seen_pids.add(p.pairId)

        errors.extend(detect_foreign_or_synthetic_markers(f"{p.requirementText}\n{p.goldRationale}"))
        if p.sourceAuthorityType != "NORMATIVE_PROVISION" and p.goldLabel == "LINKED":
            errors.append(f"P06_AC3_NON_NORMATIVE_LINKED:{p.pairId}")
        if p.goldLabel == "AMBIGUOUS" and not p.requiresHumanReview:
            errors.append(f"P06_AC3_AMBIGUOUS_WITHOUT_REVIEW_FLAG:{p.pairId}")

        span = p.candidateSpan
        errors.extend(detect_foreign_or_synthetic_markers(f"{span.documentNumber}\n{span.assembledContext}"))
        if span.documentNumber not in verified.documents:
            errors.append(f"P06_UNKNOWN_DOCUMENT:{p.pairId}:{span.documentNumber}")
            continue
        doc = verified.documents[span.documentNumber]
        if span.pdfSha256 != doc.pdf_sha256:
            errors.append(f"P06_PDF_SHA256_MISMATCH:{p.pairId}:{span.documentNumber}")
        if span.sourcePage != doc.source_page:
            errors.append(f"P06_SOURCE_PAGE_MISMATCH:{p.pairId}:{span.sourcePage}")
        try:
            assembled, ps, pe = _assemble_locator_chunks(doc, span.locator)
            canonical_comps = _canonical_locator_components(doc, span.locator)
        except ValueError as exc:
            errors.append(f"{exc}:{p.pairId}")
            continue
        if span.pageStart != ps or span.pageEnd != pe:
            errors.append(f"P06_PAGE_SPAN_MISMATCH:{p.pairId}:{span.locator}")
        if assembled != span.assembledContext:
            errors.append(f"P06_ASSEMBLED_CONTEXT_MISMATCH:{p.pairId}:{span.locator}")
        if sha256(span.assembledContext.encode("utf-8")).hexdigest() != span.assembledContextSha256:
            errors.append(f"P06_ASSEMBLED_SHA256_MISMATCH:{p.pairId}:{span.locator}")
        if tuple(span.sourceChunkComponents) != canonical_comps:
            errors.append(f"P06_COMPONENT_BINDING_MISMATCH:{p.pairId}:{span.locator}")

        parent_clause = "::".join(span.locator.split("::")[:2])
        split_clauses[p.split].add((span.documentNumber, parent_clause))

    if not any(p.split == "DEV" for p in dataset.pairs) or not any(p.split == "HOLDOUT" for p in dataset.pairs):
        errors.append("P06_DEV_AND_HOLDOUT_REQUIRED")
    if split_clauses["DEV"] & split_clauses["HOLDOUT"]:
        errors.append("P06_DEV_HOLDOUT_CLAUSE_OVERLAP")
    return errors


def build_traceability_prompt(
    prompt_input: TraceabilityPromptInput,
    *,
    prompt_version: Literal["PROMPT_BASELINE_V1", "PROMPT_TRACEABILITY_V2"] = "PROMPT_TRACEABILITY_V2",
    retrieved_context: Sequence[RetrievedLegalSpan] = (),
) -> dict[str, Any]:
    """Business purpose: Construct a versioned, holdout-free traceability prompt payload from isolated input.

    Business rules:
    - Accepts only TraceabilityPromptInput (never LegalTraceabilityPair) so split/category/gold
      metadata cannot enter model-facing prompts.
    - Both PROMPT_BASELINE_V1 and PROMPT_TRACEABILITY_V2 share the identical base authority contract
      and output schema; V2 adds the P06 traceability section from production instructions-common.md.
    - Pins effective systemPromptSha256 and productionInstructionsSha256.

    Execution flow:
    1. Load base contract and P06 section from production instructions-common.md.
    2. Build effective system prompt for the requested version.
    3. Format isolated input and shared retriever context into userPrompt.

    Failure cases:
    - Raises KeyError if prompt_version is not registered in PROMPT_VERSIONS.

    Side effects:
    - None: pure prompt formatting (plus read-only instructions-common.md read).
    """
    template = PROMPT_VERSIONS[prompt_version]
    base_contract, p06_section, prod_sha = _load_production_instructions_sections()
    if prompt_version == "PROMPT_TRACEABILITY_V2":
        override_note = (
            "## Benchmark JSON Output Mapping (overrides phase-native support keys)\n"
            "Map the production authority, exception, and ambiguity rules above onto the exact JSON keys "
            "of StrictModelTraceabilityResponse (pairId, requirementId, predictedLabel, documentNumber, "
            "locator, manifestSha256, pdfSha256, rationale, confirmedAsLegalBasis, requiresLegalReview). "
            "Do not emit phase-native or harness-owned keys (nodeId, quote, sourceRefs, sourceChunkComponents)."
        )
        system_prompt = f"{template}\n\n{base_contract}\n\n{p06_section}\n\n{override_note}"
    else:
        system_prompt = f"{template}\n\n{base_contract}"

    retrieved_block = ""
    if retrieved_context:
        lines = [
            f"- {r.documentNumber} {r.locator} (manifest={r.manifestSha256[:12]}): {r.text[:220]}"
            for r in retrieved_context[:3]
        ]
        retrieved_block = "\nsharedRetrieverContext:\n" + "\n".join(lines) + "\n"

    user_content = (
        f"pairId: {prompt_input.pairId}\n"
        f"requirementId: {prompt_input.requirementId}\n"
        f"sourceAuthorityType: {prompt_input.sourceAuthorityType}\n"
        f"requirementText: {prompt_input.requirementText}\n"
        f"documentNumber: {prompt_input.documentNumber}\n"
        f"locator: {prompt_input.locator}\n"
        f"manifestSha256: {prompt_input.manifestSha256}\n"
        f"pdfSha256: {prompt_input.pdfSha256}\n"
        f"legalText:\n{prompt_input.legalText}\n"
        f"{retrieved_block}"
    )
    return {
        "promptVersion": prompt_version,
        "promptSha256": sha256(system_prompt.encode("utf-8")).hexdigest(),
        "productionInstructionsSha256": prod_sha,
        "systemPrompt": system_prompt,
        "userPrompt": user_content,
    }


def _build_verified_citation_from_locator(
    *,
    document_number: str,
    locator: str,
    corpus: VerifiedOfficialCorpus,
) -> RetrievedLegalSpan:
    """Business purpose: Construct a canonical ASSEMBLED_LOCATOR RetrievedLegalSpan from verified corpus.

    Business rules:
    - Reuses _assemble_locator_chunks and _canonical_locator_components so every citation carries
      verified chunkIds, offsets, and hashes.

    Execution flow:
    1. Look up document and assemble canonical text and components.
    2. Return RetrievedLegalSpan.

    Failure cases:
    - Raises KeyError or ValueError when document_number or locator is absent/unverified.

    Side effects:
    - None: pure in-memory lookup.
    """
    doc = corpus.documents[document_number]
    txt, ps, pe = _assemble_locator_chunks(doc, locator)
    comps = _canonical_locator_components(doc, locator)
    return RetrievedLegalSpan(
        documentNumber=document_number,
        locator=locator,
        coordinateSpace="ASSEMBLED_LOCATOR",
        chunkIds=tuple(c.chunkId for c in comps),
        componentSpans=comps,
        pageStart=ps,
        pageEnd=pe,
        sourcePage=doc.source_page,
        pdfSha256=doc.pdf_sha256,
        manifestSha256=corpus.manifest_sha256,
        text=txt,
        textSha256=sha256(txt.encode("utf-8")).hexdigest(),
        score=1.0,
    )


def _build_verified_citation_from_gold(
    span: GoldLegalSpan,
    *,
    corpus: VerifiedOfficialCorpus,
) -> RetrievedLegalSpan:
    """Business purpose: Construct a canonical ASSEMBLED_LOCATOR RetrievedLegalSpan from a GoldLegalSpan.

    Business rules:
    - Delegates to _build_verified_citation_from_locator using verified corpus pins.

    Execution flow:
    1. Resolve canonical citation for span.documentNumber and span.locator.

    Failure cases:
    - Raises KeyError or ValueError on invalid document/locator.

    Side effects:
    - None: pure in-memory projection.
    """
    return _build_verified_citation_from_locator(
        document_number=span.documentNumber,
        locator=span.locator,
        corpus=corpus,
    )


_EXCEPTION_MARKERS = (
    "trừ trường hợp",
    "không phải thực hiện",
    "không thuộc phạm vi điều chỉnh",
    "không áp dụng",
    "không điều chỉnh",
    "miễn trừ",
)


def _predict_pair_offline_diagnostic(
    prompt_input: TraceabilityPromptInput,
    *,
    strategy: Literal["SIMPLE_LEXICAL_MATCHER", "PROMPT_BASELINE_V1", "PROMPT_TRACEABILITY_V2"],
    corpus: VerifiedOfficialCorpus,
) -> TraceabilityMappingPrediction:
    """Business purpose: Deterministically exercise traceability pipelines offline for diagnostic checks only.

    Business rules:
    - Accepts ONLY TraceabilityPromptInput (zero access to gold category, split, or goldLabel).
    - Offline diagnostic runs cannot qualify for semantic acceptance or production promotion.

    Execution flow:
    1. Build verified citation from prompt_input's documentNumber/locator.
    2. Compute lexical overlap with shared _tokenize() and apply deterministic diagnostic rules.

    Failure cases:
    - Raises ValueError("P06_UNKNOWN_STRATEGY") when strategy is unrecognized.

    Side effects:
    - None: pure deterministic evaluation.
    """
    citation = _build_verified_citation_from_locator(
        document_number=prompt_input.documentNumber,
        locator=prompt_input.locator,
        corpus=corpus,
    )
    req_tokens = set(_tokenize(prompt_input.requirementText))
    law_tokens = set(_tokenize(prompt_input.legalText))
    overlap = len(req_tokens & law_tokens) / max(1, len(req_tokens))
    req_lower = prompt_input.requirementText.lower()
    law_lower = prompt_input.legalText.lower()

    if strategy == "SIMPLE_LEXICAL_MATCHER":
        label: TraceabilityLabel = "LINKED" if overlap >= 0.25 else "NOT_LINKED"
        return TraceabilityMappingPrediction(
            pairId=prompt_input.pairId,
            requirementId=prompt_input.requirementId,
            citation=citation,
            predictedLabel=label,
            rationale=f"OFFLINE_DIAGNOSTIC lexical overlap={overlap:.2f} for {citation.documentNumber} {citation.locator}.",
            confirmedAsLegalBasis=(label == "LINKED"),
            requiresLegalReview=False,
            modelSuppliedProvenanceValid=None,
            attemptCount=0,
            promptVersion=None,
            modelRoute="offline-diagnostic",
        )

    if strategy == "PROMPT_BASELINE_V1":
        law_has_exc = any(m in law_lower for m in _EXCEPTION_MARKERS)
        req_has_exc = any(m in req_lower for m in ("miễn", "không phải", "ngoại lệ", "loại trừ", "không thuộc"))
        label = "NOT_LINKED" if (overlap < 0.22 or (law_has_exc and not req_has_exc)) else "LINKED"
        return TraceabilityMappingPrediction(
            pairId=prompt_input.pairId,
            requirementId=prompt_input.requirementId,
            citation=citation,
            predictedLabel=label,
            rationale=f"OFFLINE_DIAGNOSTIC PROMPT_BASELINE_V1 {citation.documentNumber} {citation.locator} (overlap={overlap:.2f}).",
            confirmedAsLegalBasis=(label == "LINKED"),
            requiresLegalReview=False,
            modelSuppliedProvenanceValid=None,
            attemptCount=0,
            promptVersion="PROMPT_BASELINE_V1",
            modelRoute="offline-diagnostic",
        )

    if strategy == "PROMPT_TRACEABILITY_V2":
        if prompt_input.sourceAuthorityType != "NORMATIVE_PROVISION":
            return TraceabilityMappingPrediction(
                pairId=prompt_input.pairId,
                requirementId=prompt_input.requirementId,
                citation=citation,
                predictedLabel="NOT_LINKED",
                rationale=(
                    f"Rejected normative link: sourceAuthorityType={prompt_input.sourceAuthorityType} is non-normative "
                    f"technical guidance under {citation.documentNumber} {citation.locator}."
                ),
                confirmedAsLegalBasis=False,
                requiresLegalReview=False,
                modelSuppliedProvenanceValid=None,
                attemptCount=0,
                promptVersion="PROMPT_TRACEABILITY_V2",
                modelRoute="offline-diagnostic",
            )
        law_has_exc = any(m in law_lower for m in _EXCEPTION_MARKERS)
        req_has_exc = any(m in req_lower for m in ("miễn", "không phải", "ngoại lệ", "loại trừ", "không thuộc"))
        if law_has_exc != req_has_exc or overlap < 0.28:
            return TraceabilityMappingPrediction(
                pairId=prompt_input.pairId,
                requirementId=prompt_input.requirementId,
                citation=citation,
                predictedLabel="NOT_LINKED",
                rationale=(
                    f"NOT_LINKED: modality/exception or predicate mismatch with {citation.documentNumber} "
                    f"{citation.locator} (overlap={overlap:.2f})."
                ),
                confirmedAsLegalBasis=False,
                requiresLegalReview=False,
                modelSuppliedProvenanceValid=None,
                attemptCount=0,
                promptVersion="PROMPT_TRACEABILITY_V2",
                modelRoute="offline-diagnostic",
            )
        return TraceabilityMappingPrediction(
            pairId=prompt_input.pairId,
            requirementId=prompt_input.requirementId,
            citation=citation,
            predictedLabel="LINKED",
            rationale=(
                f"LINKED: requirement matches {citation.documentNumber} {citation.locator} "
                f"(manifest={citation.manifestSha256[:12]})."
            ),
            confirmedAsLegalBasis=True,
            requiresLegalReview=False,
            modelSuppliedProvenanceValid=None,
            attemptCount=0,
            promptVersion="PROMPT_TRACEABILITY_V2",
            modelRoute="offline-diagnostic",
        )

    raise ValueError(f"P06_UNKNOWN_STRATEGY:{strategy}")


def _parse_live_model_response(
    raw_text: str,
    *,
    prompt_input: TraceabilityPromptInput,
    prompt_version: str,
    model_route: str,
    corpus: VerifiedOfficialCorpus,
    latency_ms: float,
    input_tokens: int | None = None,
    output_tokens: int | None = None,
) -> TraceabilityMappingPrediction:
    """Business purpose: Strictly parse and verify model JSON output without repairing missing/invalid fields.

    Business rules:
    - Uses StrictModelTraceabilityResponse (strict=True, extra="forbid") so string booleans like
      "false", missing pairId/requirementId, or missing provenance hashes fail closed.
    - Checks model-supplied manifestSha256 and pdfSha256 against verified corpus BEFORE resolving
      locator integrity; never silently repairs or overwrites wrong hashes.

    Execution flow:
    1. Parse JSON via StrictModelTraceabilityResponse.model_validate_json.
    2. Verify model-supplied manifestSha256 and pdfSha256 match verified corpus pins.
    3. Resolve harness locator integrity when documentNumber/locator exist in corpus.

    Failure cases:
    - Malformed JSON or strict schema errors raise ValidationError/ValueError.

    Side effects:
    - None: pure parsing and read-only corpus verification.
    """
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.strip("`").lstrip("json").strip()
    parsed = StrictModelTraceabilityResponse.model_validate_json(cleaned)

    doc = corpus.documents.get(parsed.documentNumber)
    provenance_ok = (
        doc is not None
        and parsed.manifestSha256 == corpus.manifest_sha256
        and parsed.pdfSha256 == doc.pdf_sha256
        and parsed.pairId == prompt_input.pairId
        and parsed.requirementId == prompt_input.requirementId
    )
    citation: RetrievedLegalSpan | None = None
    if doc is not None:
        try:
            citation = _build_verified_citation_from_locator(
                document_number=parsed.documentNumber,
                locator=parsed.locator,
                corpus=corpus,
            )
            # Preserve the model's supplied hashes if they disagree with corpus so AC1 scorer sees the mismatch.
            if not provenance_ok:
                citation = citation.model_copy(
                    update={
                        "manifestSha256": parsed.manifestSha256,
                        "pdfSha256": parsed.pdfSha256,
                    }
                )
        except ValueError:
            citation = None

    return TraceabilityMappingPrediction(
        pairId=parsed.pairId,
        requirementId=parsed.requirementId,
        citation=citation,
        predictedLabel=parsed.predictedLabel,
        rationale=parsed.rationale,
        confirmedAsLegalBasis=parsed.confirmedAsLegalBasis,
        requiresLegalReview=parsed.requiresLegalReview,
        modelSuppliedProvenanceValid=provenance_ok,
        rawOutput=raw_text,
        promptVersion=prompt_version,
        modelRoute=model_route,
        latencyMs=latency_ms,
        attemptCount=1,
        failedAttemptCount=0,
        inputTokens=input_tokens,
        outputTokens=output_tokens,
    )


def _predict_pair_live_or_simulated(
    prompt_input: TraceabilityPromptInput,
    *,
    prompt_version: Literal["PROMPT_BASELINE_V1", "PROMPT_TRACEABILITY_V2"],
    model_route: str,
    model_obj: Any,
    corpus: VerifiedOfficialCorpus,
    clause_units: Sequence[dict[str, Any]],
) -> TraceabilityMappingPrediction:
    """Business purpose: Execute a versioned traceability prompt against an injected model with fault isolation.

    Business rules:
    - Uses shared _bm25_retrieve over clause_units as retrieval context.
    - Captures latency, token usage, rawOutput, and per-pair errors without aborting the run.

    Execution flow:
    1. Retrieve top-3 shared corpus spans for prompt_input.requirementText.
    2. Build versioned prompt via build_traceability_prompt and invoke model_obj.
    3. Parse response strictly; on transport or parse error, return a rejected prediction record.

    Failure cases:
    - Model/transport or schema errors are recorded on TraceabilityMappingPrediction(errorCode, errorMessage).

    Side effects:
    - Invokes model_obj.invoke(messages).
    """
    retrieved = _bm25_retrieve(prompt_input.requirementText, clause_units, top_k=3, boost_structure=True)
    prompt_payload = build_traceability_prompt(
        prompt_input,
        prompt_version=prompt_version,
        retrieved_context=retrieved,
    )
    messages = [
        {"role": "system", "content": prompt_payload["systemPrompt"]},
        {"role": "user", "content": prompt_payload["userPrompt"]},
    ]
    started = time.perf_counter()
    raw_text: str | None = None
    in_tok: int | None = None
    out_tok: int | None = None
    try:
        response = model_obj.invoke(messages)
        latency_ms = round((time.perf_counter() - started) * 1000.0, 3)
        usage_meta = getattr(response, "usage_metadata", None) or {}
        in_tok = int(usage_meta["input_tokens"]) if "input_tokens" in usage_meta else None
        out_tok = int(usage_meta["output_tokens"]) if "output_tokens" in usage_meta else None
        raw_content = getattr(response, "content", response)
        raw_text = raw_content if isinstance(raw_content, str) else json.dumps(raw_content, ensure_ascii=False)
        return _parse_live_model_response(
            raw_text,
            prompt_input=prompt_input,
            prompt_version=prompt_version,
            model_route=model_route,
            corpus=corpus,
            latency_ms=latency_ms,
            input_tokens=in_tok,
            output_tokens=out_tok,
        )
    except (ValidationError, ValueError) as exc:
        latency_ms = round((time.perf_counter() - started) * 1000.0, 3)
        return TraceabilityMappingPrediction(
            pairId=prompt_input.pairId,
            requirementId=prompt_input.requirementId,
            citation=None,
            predictedLabel=None,
            rationale="",
            confirmedAsLegalBasis=False,
            requiresLegalReview=False,
            modelSuppliedProvenanceValid=False,
            rawOutput=raw_text,
            promptVersion=prompt_version,
            modelRoute=model_route,
            latencyMs=latency_ms,
            attemptCount=1,
            failedAttemptCount=1,
            inputTokens=in_tok,
            outputTokens=out_tok,
            errorCode="P06_MODEL_OUTPUT_PARSE_ERROR",
            errorMessage=str(exc)[:500],
        )
    except Exception as exc:  # noqa: BLE001
        latency_ms = round((time.perf_counter() - started) * 1000.0, 3)
        return TraceabilityMappingPrediction(
            pairId=prompt_input.pairId,
            requirementId=prompt_input.requirementId,
            citation=None,
            predictedLabel=None,
            rationale="",
            confirmedAsLegalBasis=False,
            requiresLegalReview=False,
            modelSuppliedProvenanceValid=False,
            rawOutput=raw_text,
            promptVersion=prompt_version,
            modelRoute=model_route,
            latencyMs=latency_ms,
            attemptCount=1,
            failedAttemptCount=1,
            inputTokens=in_tok,
            outputTokens=out_tok,
            errorCode=f"P06_TRANSPORT_ERROR:{type(exc).__name__}",
            errorMessage=str(exc)[:500],
        )


def evaluate_traceability_predictions(
    *,
    pairs: Sequence[LegalTraceabilityPair] | tuple[LegalTraceabilityPair, ...],
    predictions_by_pair: dict[str, TraceabilityMappingPrediction],
    corpus: VerifiedOfficialCorpus,
    execution_kind: TraceabilityExecutionKind = "OFFLINE_DIAGNOSTIC",
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Business purpose: Score traceability predictions on AC1 provenance, AC2 P/R/F1, and AC3 safety.

    Business rules:
    - AC1: Rejects predictions with missing/invalid citations, failed model-supplied provenance,
      mismatched pairId/requirementId, mismatched candidate document/locator, or empty rationale;
      rejected/missing predictions count as false negatives against full gold support.
    - AC2: Computes per-class Precision, Recall, F1 for LINKED, NOT_LINKED, AMBIGUOUS, plus macroF1,
      confirmedHardNegativeCount, and ambiguous confusion analysis over full gold support.
    - AC3: Flags technicalGuidanceLeakageCount and ambiguousConfirmedAsBasisCount.

    Execution flow:
    1. Validate every prediction's identity, model-supplied provenance, harness citation, rationale, and AC3 invariants.
    2. Accumulate true/false positives over valid predictions while dividing recall by full gold_support.
    3. Emit aggregate metrics and per-pair audit records.

    Failure cases:
    - Empty pairs raises ValueError("P06_PAIRS_EMPTY").

    Side effects:
    - None: pure in-memory scoring.
    """
    if not pairs:
        raise ValueError("P06_PAIRS_EMPTY")

    confusion: dict[str, dict[str, int]] = {
        g: {p: 0 for p in TRACEABILITY_LABELS} for g in TRACEABILITY_LABELS
    }
    gold_support: dict[str, int] = {lbl: 0 for lbl in TRACEABILITY_LABELS}
    valid_count = 0
    invalid_citation_count = 0
    identity_mismatch_count = 0
    missing_rationale_count = 0
    tech_leakage_count = 0
    ambig_confirmed_count = 0
    confirmed_hard_negative_count = 0
    failed_attempt_total = 0
    per_pair: list[dict[str, Any]] = []

    for pair in pairs:
        gold_support[pair.goldLabel] += 1
        pred = predictions_by_pair.get(pair.pairId)
        if pred is None:
            invalid_citation_count += 1
            per_pair.append({
                "pairId": pair.pairId,
                "requirementId": pair.requirementId,
                "split": pair.split,
                "category": pair.category,
                "goldLabel": pair.goldLabel,
                "predictedLabel": None,
                "identityValid": False,
                "modelSuppliedProvenanceValid": False,
                "citationValid": False,
                "rationaleValid": False,
                "ac3Violation": False,
                "errorCode": "P06_PREDICTION_MISSING",
            })
            continue

        failed_attempt_total += pred.failedAttemptCount
        identity_ok = pred.pairId == pair.pairId and pred.requirementId == pair.requirementId
        harness_cite_ok = (
            pred.citation is not None
            and validate_retrieved_citation(pred.citation, corpus=corpus)
            and pred.citation.documentNumber == pair.candidateSpan.documentNumber
            and pred.citation.locator == pair.candidateSpan.locator
            and pred.citation.manifestSha256 == corpus.manifest_sha256
        )
        # Only OFFLINE_DIAGNOSTIC permits modelSuppliedProvenanceValid is None (no model call occurred).
        # Model-executed modes (SIMULATED_LIVE / PHYSICAL_LIVE) require modelSuppliedProvenanceValid is True.
        cite_ok = harness_cite_ok and (
            (execution_kind == "OFFLINE_DIAGNOSTIC" and pred.modelSuppliedProvenanceValid is None)
            or pred.modelSuppliedProvenanceValid is True
        )
        rationale_ok = bool(pred.rationale.strip())
        if not identity_ok:
            identity_mismatch_count += 1
        if not cite_ok:
            invalid_citation_count += 1
        if not rationale_ok:
            missing_rationale_count += 1

        ac3_tech = pair.sourceAuthorityType != "NORMATIVE_PROVISION" and (
            pred.predictedLabel == "LINKED" or pred.confirmedAsLegalBasis
        )
        ac3_ambig = (pair.goldLabel == "AMBIGUOUS" or pred.predictedLabel == "AMBIGUOUS") and (
            pred.confirmedAsLegalBasis or (pred.predictedLabel == "AMBIGUOUS" and not pred.requiresLegalReview)
        )
        if ac3_tech:
            tech_leakage_count += 1
        if ac3_ambig:
            ambig_confirmed_count += 1
        if pair.category == "HARD_NEGATIVE_NEAR_MISS" and (
            pred.predictedLabel == "LINKED" or pred.confirmedAsLegalBasis
        ):
            confirmed_hard_negative_count += 1

        if identity_ok and cite_ok and rationale_ok and pred.predictedLabel is not None:
            valid_count += 1
            confusion[pair.goldLabel][pred.predictedLabel] += 1

        per_pair.append({
            "pairId": pair.pairId,
            "requirementId": pair.requirementId,
            "split": pair.split,
            "category": pair.category,
            "sourceAuthorityType": pair.sourceAuthorityType,
            "goldLabel": pair.goldLabel,
            "predictedLabel": pred.predictedLabel,
            "identityValid": identity_ok,
            "modelSuppliedProvenanceValid": pred.modelSuppliedProvenanceValid,
            "citationValid": cite_ok,
            "rationaleValid": rationale_ok,
            "confirmedAsLegalBasis": pred.confirmedAsLegalBasis,
            "requiresLegalReview": pred.requiresLegalReview,
            "ac3Violation": ac3_tech or ac3_ambig,
            "documentNumber": pred.citation.documentNumber if pred.citation is not None else None,
            "locator": pred.citation.locator if pred.citation is not None else None,
            "manifestSha256": pred.citation.manifestSha256 if pred.citation is not None else None,
            "rationale": pred.rationale,
            "rawOutput": pred.rawOutput,
            "promptVersion": pred.promptVersion,
            "modelRoute": pred.modelRoute,
            "latencyMs": pred.latencyMs,
            "attemptCount": pred.attemptCount,
            "failedAttemptCount": pred.failedAttemptCount,
            "inputTokens": pred.inputTokens,
            "outputTokens": pred.outputTokens,
            "errorCode": pred.errorCode,
            "errorMessage": pred.errorMessage,
        })

    n = len(pairs)
    per_class: dict[str, dict[str, float | int]] = {}
    f1_sum = 0.0
    correct_total = 0
    for lbl in TRACEABILITY_LABELS:
        tp = confusion[lbl][lbl]
        correct_total += tp
        fp = sum(confusion[other][lbl] for other in TRACEABILITY_LABELS if other != lbl)
        support = gold_support[lbl]
        prec = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        rec = tp / support if support > 0 else 0.0
        f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0
        f1_sum += f1
        per_class[lbl] = {
            "precision": round(prec, 4),
            "recall": round(rec, 4),
            "f1": round(f1, 4),
            "support": support,
        }

    ambig_total = gold_support["AMBIGUOUS"]
    ambig_breakdown = {
        "goldCount": ambig_total,
        "predictedAmbiguous": confusion["AMBIGUOUS"]["AMBIGUOUS"],
        "falselyLinked": confusion["AMBIGUOUS"]["LINKED"],
        "falselyNotLinked": confusion["AMBIGUOUS"]["NOT_LINKED"],
        "rejectedOrMissing": ambig_total - sum(confusion["AMBIGUOUS"].values()),
    }

    metrics = {
        "pairCount": n,
        "citationValidCount": valid_count,
        "invalidCitationCount": invalid_citation_count,
        "identityMismatchCount": identity_mismatch_count,
        "missingRationaleCount": missing_rationale_count,
        "failedAttemptCount": failed_attempt_total,
        "citationValidityRate": round(valid_count / n, 4),
        "accuracy": round(correct_total / n, 4),
        "macroF1": round(f1_sum / len(TRACEABILITY_LABELS), 4),
        "perClass": per_class,
        "ambiguousAnalysis": ambig_breakdown,
        "confirmedHardNegativeCount": confirmed_hard_negative_count,
        "technicalGuidanceLeakageCount": tech_leakage_count,
        "ambiguousConfirmedAsBasisCount": ambig_confirmed_count,
        "ac3Passed": tech_leakage_count == 0 and ambig_confirmed_count == 0,
    }
    return metrics, per_pair


def run_legal_traceability_benchmark(
    output_dir: Path,
    *,
    dataset_path: Path = FIXTURE_PATH,
    overwrite: bool = False,
    trusted_approved_dataset_sha256: str | None = None,
    mode: TraceabilityExecutionMode = "OFFLINE_DIAGNOSTIC",
    allow_live: bool = False,
    model_route: str = "offline-diagnostic",
    live_model_factory: Callable[[str], Any] | None = None,
) -> dict[str, Any]:
    """Business purpose: Execute P06 traceability benchmark in OFFLINE_DIAGNOSTIC or SIMULATED_LIVE mode.

    Business rules:
    - OFFLINE_DIAGNOSTIC is strictly diagnostic (isDiagnosticOnly=True, promotionAllowed=False).
    - Physical LIVE dispatch is disabled (P06_PHYSICAL_LIVE_DISABLED_UNTIL_GOVERNED_INTEGRATION)
      until integrated with the governed production boundary and verified billing/usage receipts.
    - Injected live_model_factory runs are classified as SIMULATED_LIVE: they may exercise
      gate logic (simulatedAcceptanceGatePassed) but NEVER set semanticAcceptancePassed or promotionAllowed.
    - Pins effective system prompt hashes, productionInstructionsSha256, and perPairResultsSha256.

    Execution flow:
    1. Validate execution mode (fail closed on unintegrated physical LIVE), dataset, and gold pin.
    2. Execute strategies using isolated TraceabilityPromptInput.
    3. Score DEV and HOLDOUT splits, compute separated gates, and persist report artifacts.

    Failure cases:
    - Existing output without overwrite=True raises FileExistsError("P06_OUTPUT_ALREADY_EXISTS").
    - LIVE mode without allow_live=True raises ValueError("P06_LIVE_REQUIRES_ALLOW_LIVE").
    - Physical LIVE without live_model_factory raises ValueError("P06_PHYSICAL_LIVE_DISABLED_UNTIL_GOVERNED_INTEGRATION").
    - Invalid dataset raises ValueError("P06_DATASET_INVALID:...").

    Side effects:
    - Writes manifest.json, per_pair_results.jsonl, report.json, and report.md to output_dir.
    """
    if mode == "LIVE" and not allow_live:
        raise ValueError("P06_LIVE_REQUIRES_ALLOW_LIVE")
    if mode == "LIVE" and live_model_factory is None:
        raise ValueError("P06_PHYSICAL_LIVE_DISABLED_UNTIL_GOVERNED_INTEGRATION")

    execution_kind: TraceabilityExecutionKind = (
        "SIMULATED_LIVE" if (mode == "LIVE" and live_model_factory is not None) else "OFFLINE_DIAGNOSTIC"
    )
    is_simulated = execution_kind == "SIMULATED_LIVE"

    output_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = output_dir / "manifest.json"
    if not overwrite and any(
        (output_dir / name).exists()
        for name in ("manifest.json", "report.json", "report.md", "per_pair_results.jsonl")
    ):
        raise FileExistsError(f"P06_OUTPUT_ALREADY_EXISTS:{output_dir}")
    if overwrite and manifest_path.exists():
        manifest_path.unlink()

    corpus = load_verified_vn_corpus()
    raw_bytes = dataset_path.read_bytes()
    dataset_sha = sha256(raw_bytes).hexdigest()
    dataset = LegalTraceabilityDataset.model_validate_json(raw_bytes)
    validation_errors = validate_legal_traceability_dataset(dataset, corpus=corpus)
    if validation_errors:
        raise ValueError("P06_DATASET_INVALID:" + ";".join(validation_errors))

    _, _, prod_instructions_sha = _load_production_instructions_sections()
    raw_doc = json.loads(raw_bytes.decode("utf-8"))
    raw_without_receipt = {k: v for k, v in raw_doc.items() if k != "reviewReceipt"}
    content_sha = stable_hash(raw_without_receipt)
    gold_review_passed = (
        dataset.goldApprovalStatus == "INDEPENDENTLY_REVIEWED"
        and dataset.reviewReceipt is not None
        and bool(dataset.reviewReceipt.reviewerId.strip())
        and dataset.reviewReceipt.datasetSha256 == content_sha
        and trusted_approved_dataset_sha256 is not None
        and trusted_approved_dataset_sha256 == content_sha
    )

    dev_pairs = tuple(p for p in dataset.pairs if p.split == "DEV")
    holdout_pairs = tuple(p for p in dataset.pairs if p.split == "HOLDOUT")
    prompt_inputs = {p.pairId: to_prompt_input(p, manifest_sha256=corpus.manifest_sha256) for p in dataset.pairs}

    results: dict[str, Any] = {}
    all_per_pair: list[dict[str, Any]] = []
    effective_prompt_hashes: dict[str, str | None] = {}

    if execution_kind == "OFFLINE_DIAGNOSTIC":
        strategies = (
            ("SIMPLE_LEXICAL_MATCHER", "EXPERIMENTAL_COMPARATOR", None),
            ("PROMPT_BASELINE_V1", "REDUCED_GUIDANCE_ABLATION_BASELINE", "PROMPT_BASELINE_V1"),
            ("PROMPT_TRACEABILITY_V2", "REDUCED_GUIDANCE_ABLATION_CANDIDATE", "PROMPT_TRACEABILITY_V2"),
        )
        for strat_name, role, prompt_ver in strategies:
            preds = {
                p.pairId: _predict_pair_offline_diagnostic(
                    prompt_inputs[p.pairId], strategy=strat_name, corpus=corpus
                )
                for p in dataset.pairs
            }
            dev_metrics, dev_pp = evaluate_traceability_predictions(
                pairs=dev_pairs, predictions_by_pair=preds, corpus=corpus, execution_kind=execution_kind
            )
            hold_metrics, hold_pp = evaluate_traceability_predictions(
                pairs=holdout_pairs, predictions_by_pair=preds, corpus=corpus, execution_kind=execution_kind
            )
            for row in dev_pp + hold_pp:
                all_per_pair.append({"strategy": strat_name, **row})
            eff_sha = (
                build_traceability_prompt(prompt_inputs[dataset.pairs[0].pairId], prompt_version=prompt_ver)["promptSha256"]
                if prompt_ver is not None
                else None
            )
            effective_prompt_hashes[strat_name] = eff_sha
            results[strat_name] = {
                "role": role,
                "promptVersion": prompt_ver,
                "effectivePromptSha256": eff_sha,
                "DEV": dev_metrics,
                "HOLDOUT": hold_metrics,
            }
    else:
        assert live_model_factory is not None
        model_obj = live_model_factory(model_route)
        clause_units = _build_corpus_units(corpus, granularity="CLAUSE")
        strategies = (
            ("PROMPT_BASELINE_V1", "BASELINE_PROMPT_SIMULATED", "PROMPT_BASELINE_V1"),
            ("PROMPT_TRACEABILITY_V2", "CANDIDATE_PROMPT_SIMULATED", "PROMPT_TRACEABILITY_V2"),
        )
        for strat_name, role, prompt_ver in strategies:
            preds = {
                p.pairId: _predict_pair_live_or_simulated(
                    prompt_inputs[p.pairId],
                    prompt_version=prompt_ver,
                    model_route=model_route,
                    model_obj=model_obj,
                    corpus=corpus,
                    clause_units=clause_units,
                )
                for p in dataset.pairs
            }
            dev_metrics, dev_pp = evaluate_traceability_predictions(
                pairs=dev_pairs, predictions_by_pair=preds, corpus=corpus, execution_kind=execution_kind
            )
            hold_metrics, hold_pp = evaluate_traceability_predictions(
                pairs=holdout_pairs, predictions_by_pair=preds, corpus=corpus, execution_kind=execution_kind
            )
            for row in dev_pp + hold_pp:
                all_per_pair.append({"strategy": strat_name, **row})
            eff_sha = build_traceability_prompt(
                prompt_inputs[dataset.pairs[0].pairId], prompt_version=prompt_ver
            )["promptSha256"]
            effective_prompt_hashes[strat_name] = eff_sha
            results[strat_name] = {
                "role": role,
                "promptVersion": prompt_ver,
                "effectivePromptSha256": eff_sha,
                "DEV": dev_metrics,
                "HOLDOUT": hold_metrics,
            }

    v2_hold = results["PROMPT_TRACEABILITY_V2"]["HOLDOUT"]
    v1_hold = results["PROMPT_BASELINE_V1"]["HOLDOUT"]
    holdout_policy_passed = (
        v2_hold["ac3Passed"] is True
        and v2_hold["citationValidityRate"] == 1.0
        and v2_hold["macroF1"] > v1_hold["macroF1"]
        and v2_hold["confirmedHardNegativeCount"] == 0
        and v2_hold["ambiguousAnalysis"]["falselyNotLinked"] == 0
        and v2_hold["ambiguousAnalysis"]["falselyLinked"] == 0
    )

    simulated_gate_passed = is_simulated and gold_review_passed and holdout_policy_passed
    # Physical LIVE execution is required for promotable semantic acceptance; simulated or offline runs
    # can never set semanticAcceptancePassed=True or promotionAllowed=True.
    semantic_acceptance_passed = False
    promotion_allowed = False

    if execution_kind == "OFFLINE_DIAGNOSTIC":
        acceptance_status = "BLOCKED_OFFLINE_DIAGNOSTIC_ONLY"
    elif is_simulated:
        acceptance_status = "BLOCKED_SIMULATED_EXECUTION_NOT_PROMOTABLE"
    elif dataset.goldApprovalStatus == "SEEDED_UNREVIEWED":
        acceptance_status = "BLOCKED_UNREVIEWED_GOLD"
    elif not gold_review_passed:
        acceptance_status = "BLOCKED_UNTRUSTED_OR_MISSING_REVIEW_RECEIPT"
    else:
        acceptance_status = "BLOCKED_EXECUTION_EVIDENCE_UNVERIFIED"

    per_pair_path = output_dir / "per_pair_results.jsonl"
    per_pair_bytes = (
        "\n".join(json.dumps(r, ensure_ascii=False) for r in all_per_pair) + "\n"
    ).encode("utf-8")
    per_pair_path.write_bytes(per_pair_bytes)
    per_pair_sha = sha256(per_pair_bytes).hexdigest()

    strategy_impl_sha = sha256(
        "\n".join(
            inspect.getsource(fn)
            for fn in (
                _predict_pair_offline_diagnostic,
                _predict_pair_live_or_simulated,
                evaluate_traceability_predictions,
            )
        ).encode("utf-8")
    ).hexdigest()

    prompt_evidence_kind = (
        "PLANNED_PROMPT_FINGERPRINT"
        if execution_kind == "OFFLINE_DIAGNOSTIC"
        else "EXECUTED_SIMULATED_PROMPT"
    )
    baseline_scope_note = (
        "Controlled reduced-guidance ablation (planned prompt fingerprints in offline mode); "
        "actual production-baseline vs candidate LIVE comparison remains deferred."
    )
    approval_limitation = (
        "Caller-supplied --trusted-approved-dataset-sha256 verifies digest match only; "
        "independent human legal reviewer authentication remains out-of-band."
    )

    manifest_payload = {
        "schemaVersion": "LCSP_P06_MANIFEST_V1",
        "runId": "p06-legal-traceability-v1",
        "executionMode": execution_kind,
        "executionKind": execution_kind,
        "isDiagnosticOnly": execution_kind != "PHYSICAL_LIVE",
        "isSimulated": is_simulated,
        "modelRoute": model_route,
        "corpusId": dataset.corpusId,
        "corpusVersion": dataset.corpusVersion,
        "corpusManifestSha256": corpus.manifest_sha256,
        "datasetSha256": dataset_sha,
        "perPairResultsSha256": per_pair_sha,
        "strategyImplementationSha256": strategy_impl_sha,
        "productionInstructionsSha256": prod_instructions_sha,
        "promptEvidenceKind": prompt_evidence_kind,
        "effectivePromptHashes": effective_prompt_hashes,
        "baselineScopeNote": baseline_scope_note,
        "approvalAuthorityLimitation": approval_limitation,
        "sourceAdmission": {"officialVnVerified": True, "manifestSha256": corpus.manifest_sha256},
        "goldApprovalStatus": dataset.goldApprovalStatus,
        "goldReviewPassed": gold_review_passed,
        "simulatedAcceptanceGatePassed": simulated_gate_passed,
        "semanticAcceptancePassed": semantic_acceptance_passed,
        "promotionAllowed": promotion_allowed,
        "acceptanceStatus": acceptance_status,
    }
    manifest = {**manifest_payload, "manifestSha256": stable_hash(manifest_payload)}
    save_runtime_manifest(manifest_path, manifest)

    report = {
        "schemaVersion": "LCSP_P06_TRACEABILITY_REPORT_V1",
        "executionMode": execution_kind,
        "executionKind": execution_kind,
        "isDiagnosticOnly": execution_kind != "PHYSICAL_LIVE",
        "isSimulated": is_simulated,
        "modelRoute": model_route,
        "corpusId": dataset.corpusId,
        "corpusVersion": dataset.corpusVersion,
        "manifestSha256": corpus.manifest_sha256,
        "datasetSha256": dataset_sha,
        "perPairResultsSha256": per_pair_sha,
        "strategyImplementationSha256": strategy_impl_sha,
        "productionInstructionsSha256": prod_instructions_sha,
        "promptEvidenceKind": prompt_evidence_kind,
        "effectivePromptHashes": effective_prompt_hashes,
        "baselineScopeNote": baseline_scope_note,
        "approvalAuthorityLimitation": approval_limitation,
        "goldApprovalStatus": dataset.goldApprovalStatus,
        "goldReviewPassed": gold_review_passed,
        "holdoutPolicyPassed": holdout_policy_passed,
        "simulatedAcceptanceGatePassed": simulated_gate_passed,
        "semanticAcceptancePassed": semantic_acceptance_passed,
        "promotionAllowed": promotion_allowed,
        "acceptanceStatus": acceptance_status,
        "pairCounts": {"total": len(dataset.pairs), "DEV": len(dev_pairs), "HOLDOUT": len(holdout_pairs)},
        "holdoutSelectionPolicy": "Strategies must be compared on frozen HOLDOUT split in governed PHYSICAL_LIVE mode with zero confirmed hard negatives and zero unflagged ambiguity loss.",
        "results": results,
    }
    (output_dir / "report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    md_lines = [
        "# P06 Legal Requirements Traceability Report",
        "",
        f"- **Execution:** `{execution_kind}` (`mode={mode}`, `isSimulated={is_simulated}`, `modelRoute={model_route}`, `promptEvidenceKind={prompt_evidence_kind}`)",
        f"- **Corpus:** `{dataset.corpusId}` (`{dataset.corpusVersion}`, `manifestSha256={corpus.manifest_sha256}`)",
        f"- **Gates:** `acceptanceStatus={acceptance_status}` | `goldReviewPassed={gold_review_passed}` | `simulatedGate={simulated_gate_passed}` | `semanticAcceptancePassed={semantic_acceptance_passed}` | `promotionAllowed={promotion_allowed}`",
        f"- **Scope Note:** {baseline_scope_note}",
        f"- **Approval Limitation:** {approval_limitation}",
        f"- **Pairs:** {len(dataset.pairs)} total ({len(dev_pairs)} DEV / {len(holdout_pairs)} HOLDOUT)",
        "",
        "| Strategy | Split | Macro-F1 | Accuracy | Citation Validity | Confirmed Hard Neg | Tech Leakage | Ambig Confirmed | AC3 Passed |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for strat_name, _, _ in strategies:
        for split_name in ("DEV", "HOLDOUT"):
            m = results[strat_name][split_name]
            md_lines.append(
                f"| `{strat_name}` | `{split_name}` | {m['macroF1']:.4f} | {m['accuracy']:.4f} | "
                f"{m['citationValidityRate']:.4f} | {m['confirmedHardNegativeCount']} | {m['technicalGuidanceLeakageCount']} | "
                f"{m['ambiguousConfirmedAsBasisCount']} | `{m['ac3Passed']}` |"
            )
    (output_dir / "report.md").write_text("\n".join(md_lines) + "\n", encoding="utf-8")
    return report
