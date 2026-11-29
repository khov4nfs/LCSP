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
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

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

TRACEABILITY_LABELS: tuple[TraceabilityLabel, ...] = ("LINKED", "NOT_LINKED", "AMBIGUOUS")

FIXTURE_PATH = Path(__file__).resolve().parent / "fixtures" / "legal_traceability_vn_v1.json"
PRODUCTION_INSTRUCTIONS_PATH = (
    Path(__file__).resolve().parents[1] / "rule_set_preparation" / "instructions-common.md"
)

PROMPT_BASELINE_V1 = (
    "Version: PROMPT_BASELINE_V1\n"
    "Task: Determine whether the requirement aligns with the cited Vietnamese legal span.\n"
    "Output JSON with fields: pairId, requirementId, predictedLabel (LINKED|NOT_LINKED|AMBIGUOUS), "
    "documentNumber, locator, rationale, confirmedAsLegalBasis, requiresLegalReview."
)

PROMPT_TRACEABILITY_V2 = (
    "Version: PROMPT_TRACEABILITY_V2\n"
    "Task: Trace software/compliance requirement to pinned Vietnamese official legal span.\n"
    "Rules:\n"
    "1. Cite exact documentNumber, locator, manifestSha256, pdfSha256, sourceChunkComponents, and factual rationale.\n"
    "2. Never derive normative obligations from TECHNICAL_GUIDANCE or INVESTIGATION_FOCUS "
    "(classify NOT_LINKED, confirmedAsLegalBasis=false).\n"
    "3. Verify actor/addressee, normative modality (duty vs permission vs definition vs state-authority power), "
    "trigger, and exception lead-ins (trừ trường hợp, không phải thực hiện, không thuộc phạm vi điều chỉnh); "
    "reject near-miss hard negatives as NOT_LINKED.\n"
    "4. If cross-references, undefined thresholds, or partial scope overlap leave applicability uncertain, "
    "classify AMBIGUOUS with requiresLegalReview=true and confirmedAsLegalBasis=false.\n"
    "5. Output strict JSON with fields: pairId, requirementId, predictedLabel, documentNumber, locator, "
    "rationale, confirmedAsLegalBasis, requiresLegalReview."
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
    """Predicted requirement-to-legal-span mapping with AC1 provenance and AC3 review flags."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    pairId: str = Field(min_length=3)
    requirementId: str = Field(min_length=3)
    citation: RetrievedLegalSpan
    predictedLabel: TraceabilityLabel
    rationale: str = Field(min_length=1)
    confirmedAsLegalBasis: bool
    requiresLegalReview: bool
    rawOutput: str | None = None
    promptVersion: str | None = None
    modelRoute: str | None = None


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


def _load_production_instructions() -> tuple[str, str]:
    """Business purpose: Load the current Rule Set Preparation instructions-common.md and its SHA-256 digest.

    Business rules:
    - Binds prompt evaluation to the actual production Rule Set Preparation instructions.

    Execution flow:
    1. Read PRODUCTION_INSTRUCTIONS_PATH as UTF-8.
    2. Compute SHA-256 hex digest.

    Failure cases:
    - Missing file raises FileNotFoundError.

    Side effects:
    - None: read-only file read.
    """
    text = PRODUCTION_INSTRUCTIONS_PATH.read_text(encoding="utf-8")
    return text, sha256(text.encode("utf-8")).hexdigest()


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
    include_production_instructions: bool = True,
) -> dict[str, Any]:
    """Business purpose: Construct a versioned, holdout-free traceability prompt payload from isolated input.

    Business rules:
    - Accepts only TraceabilityPromptInput (never LegalTraceabilityPair) so split/category/gold
      metadata cannot enter model-facing prompts.
    - In PROMPT_TRACEABILITY_V2, includes the current production Rule Set Preparation instructions
      (instructions-common.md) and pins both promptSha256 and productionInstructionsSha256.

    Execution flow:
    1. Resolve the requested versioned prompt template and production instructions digest.
    2. Format requirement, sourceAuthorityType, candidate span, and shared retriever context.
    3. Return prompt payload with pinned digests.

    Failure cases:
    - Raises KeyError if prompt_version is not registered in PROMPT_VERSIONS.

    Side effects:
    - None: pure prompt formatting (plus read-only instructions-common.md read when enabled).
    """
    template = PROMPT_VERSIONS[prompt_version]
    prod_text, prod_sha = _load_production_instructions()
    if include_production_instructions and prompt_version == "PROMPT_TRACEABILITY_V2":
        system_prompt = f"{template}\n\n## Production Rule Set Preparation Contract\n{prod_text}"
    else:
        system_prompt = template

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
) -> TraceabilityMappingPrediction:
    """Business purpose: Parse and provenance-bind a LIVE model JSON output into TraceabilityMappingPrediction.

    Business rules:
    - Extracts JSON payload from model text, binds pairId/requirementId, and resolves the cited
      documentNumber/locator against the verified corpus (falling back to an invalid/empty-hash
      citation only when the model cites an unknown locator so the scorer rejects it).

    Execution flow:
    1. Parse JSON object from raw_text.
    2. Resolve cited documentNumber and locator against corpus.
    3. Return TraceabilityMappingPrediction retaining rawOutput, promptVersion, and modelRoute.

    Failure cases:
    - Malformed JSON or invalid label raises ValueError("P06_LIVE_OUTPUT_PARSE_ERROR").

    Side effects:
    - None: pure parsing and read-only corpus lookup.
    """
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.strip("`").lstrip("json").strip()
    try:
        payload = json.loads(cleaned)
    except json.JSONDecodeError as exc:
        raise ValueError(f"P06_LIVE_OUTPUT_PARSE_ERROR:{exc}") from exc

    doc_num = str(payload.get("documentNumber") or "")
    loc = str(payload.get("locator") or "")
    try:
        citation = _build_verified_citation_from_locator(
            document_number=doc_num, locator=loc, corpus=corpus
        )
    except (KeyError, ValueError):
        # Preserve invalid citation shape so AC1 scorer rejects ungrounded citations rather than crashing.
        citation = RetrievedLegalSpan(
            documentNumber=doc_num or "UNKNOWN",
            locator=loc or "UNKNOWN",
            coordinateSpace="ASSEMBLED_LOCATOR",
            chunkIds=(),
            componentSpans=(),
            pageStart=1,
            pageEnd=1,
            sourcePage="INVALID",
            pdfSha256="0" * 64,
            manifestSha256="0" * 64,
            text="",
            textSha256=sha256(b"").hexdigest(),
            score=0.0,
        )

    return TraceabilityMappingPrediction(
        pairId=str(payload.get("pairId") or prompt_input.pairId),
        requirementId=str(payload.get("requirementId") or prompt_input.requirementId),
        citation=citation,
        predictedLabel=payload["predictedLabel"],
        rationale=str(payload.get("rationale") or ""),
        confirmedAsLegalBasis=bool(payload.get("confirmedAsLegalBasis", False)),
        requiresLegalReview=bool(payload.get("requiresLegalReview", False)),
        rawOutput=raw_text,
        promptVersion=prompt_version,
        modelRoute=model_route,
    )


def _predict_pair_live(
    prompt_input: TraceabilityPromptInput,
    *,
    prompt_version: Literal["PROMPT_BASELINE_V1", "PROMPT_TRACEABILITY_V2"],
    model_route: str,
    model_obj: Any,
    corpus: VerifiedOfficialCorpus,
    clause_units: Sequence[dict[str, Any]],
) -> TraceabilityMappingPrediction:
    """Business purpose: Execute a versioned traceability prompt against a LIVE model and shared retriever.

    Business rules:
    - Uses shared _bm25_retrieve over clause_units as retrieval context.
    - Invokes the model with isolated TraceabilityPromptInput (no gold/split leakage).

    Execution flow:
    1. Retrieve top-3 shared corpus spans for prompt_input.requirementText.
    2. Build versioned prompt via build_traceability_prompt.
    3. Invoke model_obj and parse response with _parse_live_model_response.

    Failure cases:
    - Model invocation or JSON parsing errors propagate with P06_LIVE_* context.

    Side effects:
    - Invokes configured LIVE LLM endpoint.
    """
    retrieved = _bm25_retrieve(prompt_input.requirementText, clause_units, top_k=3, boost_structure=True)
    prompt_payload = build_traceability_prompt(
        prompt_input,
        prompt_version=prompt_version,
        retrieved_context=retrieved,
        include_production_instructions=(prompt_version == "PROMPT_TRACEABILITY_V2"),
    )
    messages = [
        {"role": "system", "content": prompt_payload["systemPrompt"]},
        {"role": "user", "content": prompt_payload["userPrompt"]},
    ]
    response = model_obj.invoke(messages)
    raw_text = response.content if hasattr(response, "content") else str(response)
    return _parse_live_model_response(
        raw_text,
        prompt_input=prompt_input,
        prompt_version=prompt_version,
        model_route=model_route,
        corpus=corpus,
    )


def evaluate_traceability_predictions(
    *,
    pairs: Sequence[LegalTraceabilityPair] | tuple[LegalTraceabilityPair, ...],
    predictions_by_pair: dict[str, TraceabilityMappingPrediction],
    corpus: VerifiedOfficialCorpus,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Business purpose: Score traceability predictions on AC1 provenance, AC2 P/R/F1, and AC3 safety.

    Business rules:
    - AC1: Rejects predictions with invalid citations, mismatched pairId/requirementId, mismatched
      candidate document/locator, or empty rationale; rejected/missing predictions count as false
      negatives against full gold support (never inflating recall or F1).
    - AC2: Computes per-class Precision, Recall, F1 for LINKED, NOT_LINKED, AMBIGUOUS, plus macroF1
      and ambiguous confusion analysis over full gold support.
    - AC3: Flags technicalGuidanceLeakageCount and ambiguousConfirmedAsBasisCount.

    Execution flow:
    1. Validate every prediction's identity, citation, rationale, and AC3 invariants.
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
                "citationValid": False,
                "rationaleValid": False,
                "ac3Violation": False,
            })
            continue

        identity_ok = pred.pairId == pair.pairId and pred.requirementId == pair.requirementId
        cite_ok = (
            validate_retrieved_citation(pred.citation, corpus=corpus)
            and pred.citation.documentNumber == pair.candidateSpan.documentNumber
            and pred.citation.locator == pair.candidateSpan.locator
            and pred.citation.manifestSha256 == corpus.manifest_sha256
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

        if identity_ok and cite_ok and rationale_ok:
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
            "citationValid": cite_ok,
            "rationaleValid": rationale_ok,
            "confirmedAsLegalBasis": pred.confirmedAsLegalBasis,
            "requiresLegalReview": pred.requiresLegalReview,
            "ac3Violation": ac3_tech or ac3_ambig,
            "documentNumber": pred.citation.documentNumber,
            "locator": pred.citation.locator,
            "manifestSha256": pred.citation.manifestSha256,
            "rationale": pred.rationale,
            "rawOutput": pred.rawOutput,
            "promptVersion": pred.promptVersion,
            "modelRoute": pred.modelRoute,
        })

    n = len(pairs)
    per_class: dict[str, dict[str, float | int]] = {}
    f1_sum = 0.0
    correct_total = 0
    for lbl in TRACEABILITY_LABELS:
        tp = confusion[lbl][lbl]
        correct_total += tp
        fp = sum(confusion[other][lbl] for other in TRACEABILITY_LABELS if other != lbl)
        # Divide recall by full gold_support[lbl] so missing/rejected predictions reduce recall/F1.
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
        "citationValidityRate": round(valid_count / n, 4),
        "accuracy": round(correct_total / n, 4),
        "macroF1": round(f1_sum / len(TRACEABILITY_LABELS), 4),
        "perClass": per_class,
        "ambiguousAnalysis": ambig_breakdown,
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
    """Business purpose: Execute P06 traceability benchmark in OFFLINE_DIAGNOSTIC or LIVE mode.

    Business rules:
    - OFFLINE_DIAGNOSTIC is strictly diagnostic: isDiagnosticOnly=True, promotionAllowed=False,
      and acceptanceStatus is always BLOCKED_OFFLINE_DIAGNOSTIC_ONLY regardless of gold approval.
    - LIVE mode requires allow_live=True, resolves model_route (or live_model_factory), and requires
      both goldReviewPassed and semanticAcceptancePassed for READY / promotionAllowed.
    - Pins productionInstructionsSha256, promptVersions, perPairResultsSha256, and strategyImplementationSha256.

    Execution flow:
    1. Validate execution mode, dataset, and gold approval receipt/pin.
    2. Execute strategies using isolated TraceabilityPromptInput (no split/category/gold leakage).
    3. Score DEV and HOLDOUT splits, compute explicit separated gates, and persist report artifacts.

    Failure cases:
    - Existing output without overwrite=True raises FileExistsError("P06_OUTPUT_ALREADY_EXISTS").
    - LIVE mode without allow_live=True raises ValueError("P06_LIVE_REQUIRES_ALLOW_LIVE").
    - Invalid dataset raises ValueError("P06_DATASET_INVALID:...").

    Side effects:
    - Writes manifest.json, per_pair_results.jsonl, report.json, and report.md to output_dir.
    """
    if mode == "LIVE" and not allow_live:
        raise ValueError("P06_LIVE_REQUIRES_ALLOW_LIVE")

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

    _, prod_instructions_sha = _load_production_instructions()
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

    if mode == "OFFLINE_DIAGNOSTIC":
        strategies = (
            ("SIMPLE_LEXICAL_MATCHER", "EXPERIMENTAL_COMPARATOR", None),
            ("PROMPT_BASELINE_V1", "BASELINE_PROMPT_DIAGNOSTIC", "PROMPT_BASELINE_V1"),
            ("PROMPT_TRACEABILITY_V2", "CANDIDATE_PROMPT_DIAGNOSTIC", "PROMPT_TRACEABILITY_V2"),
        )
        for strat_name, role, prompt_ver in strategies:
            preds = {
                p.pairId: _predict_pair_offline_diagnostic(
                    prompt_inputs[p.pairId], strategy=strat_name, corpus=corpus
                )
                for p in dataset.pairs
            }
            dev_metrics, dev_pp = evaluate_traceability_predictions(
                pairs=dev_pairs, predictions_by_pair=preds, corpus=corpus
            )
            hold_metrics, hold_pp = evaluate_traceability_predictions(
                pairs=holdout_pairs, predictions_by_pair=preds, corpus=corpus
            )
            for row in dev_pp + hold_pp:
                all_per_pair.append({"strategy": strat_name, **row})
            results[strat_name] = {
                "role": role,
                "promptVersion": prompt_ver,
                "promptSha256": (
                    sha256(PROMPT_VERSIONS[prompt_ver].encode("utf-8")).hexdigest()
                    if prompt_ver is not None
                    else None
                ),
                "DEV": dev_metrics,
                "HOLDOUT": hold_metrics,
            }
    else:
        if live_model_factory is not None:
            model_obj = live_model_factory(model_route)
        else:
            from model_policy import load_model_routes, resolve_agent_model

            routes = load_model_routes()
            if model_route not in routes.roles:
                raise ValueError(f"P06_UNKNOWN_MODEL_ROUTE:{model_route}")
            model_obj = resolve_agent_model(model_route)

        clause_units = _build_corpus_units(corpus, granularity="CLAUSE")
        strategies = (
            ("PROMPT_BASELINE_V1", "BASELINE_PROMPT_LIVE", "PROMPT_BASELINE_V1"),
            ("PROMPT_TRACEABILITY_V2", "CANDIDATE_PROMPT_LIVE", "PROMPT_TRACEABILITY_V2"),
        )
        for strat_name, role, prompt_ver in strategies:
            preds = {
                p.pairId: _predict_pair_live(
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
                pairs=dev_pairs, predictions_by_pair=preds, corpus=corpus
            )
            hold_metrics, hold_pp = evaluate_traceability_predictions(
                pairs=holdout_pairs, predictions_by_pair=preds, corpus=corpus
            )
            for row in dev_pp + hold_pp:
                all_per_pair.append({"strategy": strat_name, **row})
            sample_prompt = build_traceability_prompt(
                prompt_inputs[dataset.pairs[0].pairId],
                prompt_version=prompt_ver,
                include_production_instructions=(prompt_ver == "PROMPT_TRACEABILITY_V2"),
            )
            results[strat_name] = {
                "role": role,
                "promptVersion": prompt_ver,
                "promptSha256": sample_prompt["promptSha256"],
                "DEV": dev_metrics,
                "HOLDOUT": hold_metrics,
            }

    v2_hold = results["PROMPT_TRACEABILITY_V2"]["HOLDOUT"]
    v1_hold = results["PROMPT_BASELINE_V1"]["HOLDOUT"]
    semantic_acceptance_passed = (
        mode == "LIVE"
        and gold_review_passed
        and v2_hold["ac3Passed"] is True
        and v2_hold["citationValidityRate"] == 1.0
        and v2_hold["macroF1"] > v1_hold["macroF1"]
    )
    promotion_allowed = mode == "LIVE" and gold_review_passed and semantic_acceptance_passed

    if mode == "OFFLINE_DIAGNOSTIC":
        acceptance_status = "BLOCKED_OFFLINE_DIAGNOSTIC_ONLY"
    elif dataset.goldApprovalStatus == "SEEDED_UNREVIEWED":
        acceptance_status = "BLOCKED_UNREVIEWED_GOLD"
    elif not gold_review_passed:
        acceptance_status = "BLOCKED_UNTRUSTED_OR_MISSING_REVIEW_RECEIPT"
    elif not semantic_acceptance_passed:
        acceptance_status = "BLOCKED_SEMANTIC_ACCEPTANCE_FAILED"
    else:
        acceptance_status = "READY"

    per_pair_path = output_dir / "per_pair_results.jsonl"
    per_pair_bytes = (
        "\n".join(json.dumps(r, ensure_ascii=False) for r in all_per_pair) + "\n"
    ).encode("utf-8")
    per_pair_path.write_bytes(per_pair_bytes)
    per_pair_sha = sha256(per_pair_bytes).hexdigest()

    strategy_impl_sha = sha256(
        "\n".join(
            inspect.getsource(fn)
            for fn in (_predict_pair_offline_diagnostic, _predict_pair_live, evaluate_traceability_predictions)
        ).encode("utf-8")
    ).hexdigest()

    manifest_payload = {
        "schemaVersion": "LCSP_P06_MANIFEST_V1",
        "runId": "p06-legal-traceability-v1",
        "executionMode": mode,
        "isDiagnosticOnly": mode != "LIVE",
        "modelRoute": model_route,
        "corpusId": dataset.corpusId,
        "corpusVersion": dataset.corpusVersion,
        "corpusManifestSha256": corpus.manifest_sha256,
        "datasetSha256": dataset_sha,
        "perPairResultsSha256": per_pair_sha,
        "strategyImplementationSha256": strategy_impl_sha,
        "productionInstructionsSha256": prod_instructions_sha,
        "promptVersions": {k: sha256(v.encode("utf-8")).hexdigest() for k, v in PROMPT_VERSIONS.items()},
        "sourceAdmission": {"officialVnVerified": True, "manifestSha256": corpus.manifest_sha256},
        "goldApprovalStatus": dataset.goldApprovalStatus,
        "goldReviewPassed": gold_review_passed,
        "semanticAcceptancePassed": semantic_acceptance_passed,
        "promotionAllowed": promotion_allowed,
        "acceptanceStatus": acceptance_status,
    }
    manifest = {**manifest_payload, "manifestSha256": stable_hash(manifest_payload)}
    save_runtime_manifest(manifest_path, manifest)

    report = {
        "schemaVersion": "LCSP_P06_TRACEABILITY_REPORT_V1",
        "executionMode": mode,
        "isDiagnosticOnly": mode != "LIVE",
        "modelRoute": model_route,
        "corpusId": dataset.corpusId,
        "corpusVersion": dataset.corpusVersion,
        "manifestSha256": corpus.manifest_sha256,
        "datasetSha256": dataset_sha,
        "perPairResultsSha256": per_pair_sha,
        "strategyImplementationSha256": strategy_impl_sha,
        "productionInstructionsSha256": prod_instructions_sha,
        "goldApprovalStatus": dataset.goldApprovalStatus,
        "goldReviewPassed": gold_review_passed,
        "semanticAcceptancePassed": semantic_acceptance_passed,
        "promotionAllowed": promotion_allowed,
        "acceptanceStatus": acceptance_status,
        "pairCounts": {"total": len(dataset.pairs), "DEV": len(dev_pairs), "HOLDOUT": len(holdout_pairs)},
        "holdoutSelectionPolicy": "Strategies must be compared on frozen HOLDOUT split in LIVE mode; DEV or offline runs cannot select winner or authorize promotion.",
        "results": results,
    }
    (output_dir / "report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    md_lines = [
        "# P06 Legal Requirements Traceability Report",
        "",
        f"- **Execution Mode:** `{mode}` (`isDiagnosticOnly={mode != 'LIVE'}`, `modelRoute={model_route}`)",
        f"- **Corpus:** `{dataset.corpusId}` (`{dataset.corpusVersion}`, `manifestSha256={corpus.manifest_sha256}`)",
        f"- **Gates:** `acceptanceStatus={acceptance_status}` | `goldReviewPassed={gold_review_passed}` | `semanticAcceptancePassed={semantic_acceptance_passed}` | `promotionAllowed={promotion_allowed}`",
        f"- **Pairs:** {len(dataset.pairs)} total ({len(dev_pairs)} DEV / {len(holdout_pairs)} HOLDOUT)",
        "",
        "| Strategy | Split | Macro-F1 | Accuracy | Citation Validity | Tech Guidance Leakage | Ambiguous Confirmed | AC3 Passed |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for strat_name, _, _ in strategies:
        for split_name in ("DEV", "HOLDOUT"):
            m = results[strat_name][split_name]
            md_lines.append(
                f"| `{strat_name}` | `{split_name}` | {m['macroF1']:.4f} | {m['accuracy']:.4f} | "
                f"{m['citationValidityRate']:.4f} | {m['technicalGuidanceLeakageCount']} | "
                f"{m['ambiguousConfirmedAsBasisCount']} | `{m['ac3Passed']}` |"
            )
    (output_dir / "report.md").write_text("\n".join(md_lines) + "\n", encoding="utf-8")
    return report
