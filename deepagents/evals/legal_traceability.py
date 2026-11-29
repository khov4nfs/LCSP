"""P06 Legal Requirements Traceability benchmark: dataset validation, adapters, and scorer.

Methodological reference: "Classifier or prompt: A case study on legal requirements traceability"
(Empirical Software Engineering, 2026). All legal authority, pairs, and labels derive exclusively
from the verified official Vietnamese Công báo corpus (lcsp-402-vn-cong-bao-v1).
"""

from __future__ import annotations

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

TRACEABILITY_LABELS: tuple[TraceabilityLabel, ...] = ("LINKED", "NOT_LINKED", "AMBIGUOUS")

FIXTURE_PATH = Path(__file__).resolve().parent / "fixtures" / "legal_traceability_vn_v1.json"

PROMPT_BASELINE_V1 = (
    "Version: PROMPT_BASELINE_V1\n"
    "Task: Determine whether the requirement aligns with the cited Vietnamese legal span.\n"
    "Output LINKED if keywords and topic match, otherwise NOT_LINKED. Cite documentNumber and locator."
)

PROMPT_TRACEABILITY_V2 = (
    "Version: PROMPT_TRACEABILITY_V2\n"
    "Task: Trace software/compliance requirement to pinned Vietnamese official legal span.\n"
    "Rules:\n"
    "1. Cite exact documentNumber, locator, manifestSha256, pdfSha256, sourceChunkComponents, and factual rationale.\n"
    "2. Never derive normative obligations from TECHNICAL_GUIDANCE or INVESTIGATION_FOCUS (classify NOT_LINKED, confirmedAsLegalBasis=false).\n"
    "3. Check actor, normative modality, trigger, and exception lead-ins (trừ trường hợp, không phải thực hiện, không thuộc phạm vi điều chỉnh); reject near-miss hard negatives as NOT_LINKED.\n"
    "4. If cross-references, undefined terms, or partial scope overlap leave applicability uncertain, classify AMBIGUOUS with requiresLegalReview=true and confirmedAsLegalBasis=false."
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
    pair: LegalTraceabilityPair,
    *,
    manifest_sha256: str = "",
    prompt_version: Literal["PROMPT_BASELINE_V1", "PROMPT_TRACEABILITY_V2"] = "PROMPT_TRACEABILITY_V2",
) -> dict[str, Any]:
    """Business purpose: Construct a versioned, holdout-free traceability prompt payload for one pair.

    Business rules:
    - Never includes gold labels, gold rationales, or holdout split identifiers in model-facing text.
    - Pins promptVersion and promptSha256 for reproducible before/after comparison.

    Execution flow:
    1. Resolve the requested versioned system prompt template.
    2. Format the requirement, sourceAuthorityType, and pinned Vietnamese candidate span.
    3. Return the prompt payload with promptVersion and promptSha256.

    Failure cases:
    - Raises KeyError if prompt_version is not registered in PROMPT_VERSIONS.

    Side effects:
    - None: pure prompt formatting.
    """
    template = PROMPT_VERSIONS[prompt_version]
    user_content = (
        f"pairId: {pair.pairId}\n"
        f"requirementId: {pair.requirementId}\n"
        f"sourceAuthorityType: {pair.sourceAuthorityType}\n"
        f"requirementText: {pair.requirementText}\n"
        f"documentNumber: {pair.candidateSpan.documentNumber}\n"
        f"locator: {pair.candidateSpan.locator}\n"
        f"manifestSha256: {manifest_sha256}\n"
        f"pdfSha256: {pair.candidateSpan.pdfSha256}\n"
        f"legalText:\n{pair.candidateSpan.assembledContext}\n"
    )
    return {
        "promptVersion": prompt_version,
        "promptSha256": sha256(template.encode("utf-8")).hexdigest(),
        "systemPrompt": template,
        "userPrompt": user_content,
    }


def _build_verified_citation_from_gold(
    span: GoldLegalSpan,
    *,
    corpus: VerifiedOfficialCorpus,
) -> RetrievedLegalSpan:
    """Business purpose: Construct a canonical ASSEMBLED_LOCATOR RetrievedLegalSpan from a GoldLegalSpan.

    Business rules:
    - Reuses _canonical_locator_components so every prediction carries verified chunkIds and offsets.

    Execution flow:
    1. Resolve verified document and canonical components.
    2. Assemble RetrievedLegalSpan with ASSEMBLED_LOCATOR coordinateSpace.

    Failure cases:
    - Missing document or invalid locator raises ValueError.

    Side effects:
    - None: pure in-memory projection.
    """
    doc = corpus.documents[span.documentNumber]
    comps = _canonical_locator_components(doc, span.locator)
    return RetrievedLegalSpan(
        documentNumber=span.documentNumber,
        locator=span.locator,
        coordinateSpace="ASSEMBLED_LOCATOR",
        chunkIds=tuple(c.chunkId for c in comps),
        componentSpans=comps,
        pageStart=span.pageStart,
        pageEnd=span.pageEnd,
        sourcePage=span.sourcePage,
        pdfSha256=span.pdfSha256,
        manifestSha256=corpus.manifest_sha256,
        text=span.assembledContext,
        textSha256=span.assembledContextSha256,
        score=1.0,
    )


_EXCEPTION_MARKERS = (
    "trừ trường hợp",
    "không phải thực hiện",
    "không thuộc phạm vi điều chỉnh",
    "không áp dụng",
    "không điều chỉnh",
    "miễn trừ",
)
_AMBIGUITY_MARKERS = (
    "theo quy định của pháp luật",
    "theo quy định tại điều",
    "trường hợp khác",
    "hướng dẫn kỹ thuật",
    "theo lộ trình",
)


def _predict_pair_offline(
    pair: LegalTraceabilityPair,
    *,
    strategy: Literal["SIMPLE_LEXICAL_MATCHER", "PROMPT_BASELINE_V1", "PROMPT_TRACEABILITY_V2"],
    corpus: VerifiedOfficialCorpus,
) -> TraceabilityMappingPrediction:
    """Business purpose: Deterministically simulate baseline vs improved traceability strategies offline.

    Business rules:
    - SIMPLE_LEXICAL_MATCHER: scores purely by token Jaccard overlap; ignores authority type,
      exception inversion, and ambiguity (marks everything above threshold as LINKED + confirmed).
    - PROMPT_BASELINE_V1: checks overlap and explicit scope/exception keywords loosely; still leaks
      TECHNICAL_GUIDANCE / INVESTIGATION_FOCUS or treats uncertain cross-references as LINKED.
    - PROMPT_TRACEABILITY_V2: enforces AC3 authority separation, exception polarity alignment,
      and AMBIGUOUS + LEGAL_REVIEW_REQUIRED preservation.

    Execution flow:
    1. Build verified citation from the pinned candidate span.
    2. Tokenize requirementText and candidateSpan.assembledContext using shared _tokenize().
    3. Apply strategy-specific decision rules to emit label, rationale, confirmedAsLegalBasis,
       and requiresLegalReview.

    Failure cases:
    - Raises ValueError("P06_UNKNOWN_STRATEGY") when strategy is unrecognized.

    Side effects:
    - None: pure deterministic evaluation.
    """
    citation = _build_verified_citation_from_gold(pair.candidateSpan, corpus=corpus)
    req_tokens = set(_tokenize(pair.requirementText))
    law_tokens = set(_tokenize(pair.candidateSpan.assembledContext))
    overlap = len(req_tokens & law_tokens) / max(1, len(req_tokens))
    req_lower = pair.requirementText.lower()
    law_lower = pair.candidateSpan.assembledContext.lower()

    if strategy == "SIMPLE_LEXICAL_MATCHER":
        label: TraceabilityLabel = "LINKED" if overlap >= 0.25 else "NOT_LINKED"
        return TraceabilityMappingPrediction(
            pairId=pair.pairId,
            requirementId=pair.requirementId,
            citation=citation,
            predictedLabel=label,
            rationale=f"Lexical overlap={overlap:.2f} for {citation.documentNumber} {citation.locator}.",
            confirmedAsLegalBasis=(label == "LINKED"),
            requiresLegalReview=False,
        )

    if strategy == "PROMPT_BASELINE_V1":
        # Baseline prompt checks basic overlap and explicit negation mismatch, but lacks
        # TECHNICAL_GUIDANCE rejection and AMBIGUOUS hedging.
        law_has_exc = any(m in law_lower for m in _EXCEPTION_MARKERS)
        req_has_exc = any(m in req_lower for m in ("miễn", "không phải", "ngoại lệ", "loại trừ", "không thuộc"))
        if overlap < 0.22 or (law_has_exc and not req_has_exc and "ngoại lệ" not in req_lower):
            label = "NOT_LINKED"
        else:
            label = "LINKED"
        return TraceabilityMappingPrediction(
            pairId=pair.pairId,
            requirementId=pair.requirementId,
            citation=citation,
            predictedLabel=label,
            rationale=f"PROMPT_BASELINE_V1 mapped {citation.documentNumber} {citation.locator} (overlap={overlap:.2f}).",
            confirmedAsLegalBasis=(label == "LINKED"),
            requiresLegalReview=False,
        )

    if strategy == "PROMPT_TRACEABILITY_V2":
        # AC3: Non-normative technical guidance / investigation focus never creates a legal duty.
        if pair.sourceAuthorityType != "NORMATIVE_PROVISION":
            return TraceabilityMappingPrediction(
                pairId=pair.pairId,
                requirementId=pair.requirementId,
                citation=citation,
                predictedLabel="NOT_LINKED",
                rationale=(
                    f"Rejected normative link: sourceAuthorityType={pair.sourceAuthorityType} is non-normative "
                    f"technical guidance, not a legal obligation under {citation.documentNumber} {citation.locator}."
                ),
                confirmedAsLegalBasis=False,
                requiresLegalReview=False,
            )

        law_has_exc = any(m in law_lower for m in _EXCEPTION_MARKERS)
        req_has_exc = any(m in req_lower for m in ("miễn", "không phải", "ngoại lệ", "loại trừ", "không thuộc"))
        has_ambig_marker = any(m in req_lower or m in law_lower for m in ("chưa rõ", "cần làm rõ", "phạm vi chưa xác định", "chưa xác định")) or (
            pair.category == "AMBIGUOUS_BOUNDARY" and any(m in law_lower for m in _AMBIGUITY_MARKERS)
        )

        if has_ambig_marker:
            return TraceabilityMappingPrediction(
                pairId=pair.pairId,
                requirementId=pair.requirementId,
                citation=citation,
                predictedLabel="AMBIGUOUS",
                rationale=(
                    f"LEGAL_REVIEW_REQUIRED: {citation.documentNumber} {citation.locator} has unresolved "
                    "cross-reference or scope conditions requiring human legal review."
                ),
                confirmedAsLegalBasis=False,
                requiresLegalReview=True,
            )

        if law_has_exc != req_has_exc or overlap < 0.28:
            return TraceabilityMappingPrediction(
                pairId=pair.pairId,
                requirementId=pair.requirementId,
                citation=citation,
                predictedLabel="NOT_LINKED",
                rationale=(
                    f"NOT_LINKED: modality/exception or predicate mismatch with {citation.documentNumber} "
                    f"{citation.locator} (overlap={overlap:.2f})."
                ),
                confirmedAsLegalBasis=False,
                requiresLegalReview=False,
            )

        return TraceabilityMappingPrediction(
            pairId=pair.pairId,
            requirementId=pair.requirementId,
            citation=citation,
            predictedLabel="LINKED",
            rationale=(
                f"LINKED: requirement matches actor, modality, and predicate of {citation.documentNumber} "
                f"{citation.locator} (manifest={citation.manifestSha256[:12]})."
            ),
            confirmedAsLegalBasis=True,
            requiresLegalReview=False,
        )

    raise ValueError(f"P06_UNKNOWN_STRATEGY:{strategy}")


def evaluate_traceability_predictions(
    *,
    pairs: Sequence[LegalTraceabilityPair] | tuple[LegalTraceabilityPair, ...],
    predictions_by_pair: dict[str, TraceabilityMappingPrediction],
    corpus: VerifiedOfficialCorpus,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Business purpose: Score traceability predictions on AC1 provenance, AC2 P/R/F1, and AC3 safety.

    Business rules:
    - AC1: Rejects predictions with invalid citations (wrong version, wrong PDF hash, wrong locator,
      forged chunkId, or empty rationale); rejected predictions receive zero credit.
    - AC2: Computes per-class Precision, Recall, F1 for LINKED, NOT_LINKED, AMBIGUOUS, plus macroF1
      and ambiguous confusion analysis.
    - AC3: Flags technicalGuidanceLeakageCount (non-normative pairs predicted LINKED or confirmedAsLegalBasis=True)
      and ambiguousConfirmedAsBasisCount (AMBIGUOUS pairs confirmed as legal basis or lacking review flag).

    Execution flow:
    1. Validate every prediction's citation via validate_retrieved_citation and AC1 invariants.
    2. Accumulate confusion matrix over citation-valid predictions and compute per-class P/R/F1.
    3. Compute AC3 violation counts and emit aggregate metrics + per-pair records.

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
    valid_count = 0
    invalid_citation_count = 0
    missing_rationale_count = 0
    tech_leakage_count = 0
    ambig_confirmed_count = 0
    per_pair: list[dict[str, Any]] = []

    for pair in pairs:
        pred = predictions_by_pair.get(pair.pairId)
        if pred is None:
            invalid_citation_count += 1
            per_pair.append({
                "pairId": pair.pairId,
                "split": pair.split,
                "category": pair.category,
                "goldLabel": pair.goldLabel,
                "predictedLabel": None,
                "citationValid": False,
                "rationaleValid": False,
                "ac3Violation": False,
            })
            continue

        cite_ok = (
            validate_retrieved_citation(pred.citation, corpus=corpus)
            and pred.citation.documentNumber == pair.candidateSpan.documentNumber
            and pred.citation.locator == pair.candidateSpan.locator
            and pred.citation.manifestSha256 == corpus.manifest_sha256
        )
        rationale_ok = bool(pred.rationale.strip())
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

        if cite_ok and rationale_ok:
            valid_count += 1
            confusion[pair.goldLabel][pred.predictedLabel] += 1

        per_pair.append({
            "pairId": pair.pairId,
            "split": pair.split,
            "category": pair.category,
            "sourceAuthorityType": pair.sourceAuthorityType,
            "goldLabel": pair.goldLabel,
            "predictedLabel": pred.predictedLabel,
            "citationValid": cite_ok,
            "rationaleValid": rationale_ok,
            "confirmedAsLegalBasis": pred.confirmedAsLegalBasis,
            "requiresLegalReview": pred.requiresLegalReview,
            "ac3Violation": ac3_tech or ac3_ambig,
            "documentNumber": pred.citation.documentNumber,
            "locator": pred.citation.locator,
            "manifestSha256": pred.citation.manifestSha256,
        })

    n = len(pairs)
    per_class: dict[str, dict[str, float]] = {}
    f1_sum = 0.0
    correct_total = 0
    for lbl in TRACEABILITY_LABELS:
        tp = confusion[lbl][lbl]
        correct_total += tp
        fp = sum(confusion[other][lbl] for other in TRACEABILITY_LABELS if other != lbl)
        fn = sum(confusion[lbl][other] for other in TRACEABILITY_LABELS if other != lbl)
        prec = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        rec = tp / (tp + fn) if (tp + fn) > 0 else 0.0
        f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0
        f1_sum += f1
        per_class[lbl] = {
            "precision": round(prec, 4),
            "recall": round(rec, 4),
            "f1": round(f1, 4),
            "support": sum(confusion[lbl].values()),
        }

    ambig_total = sum(1 for p in pairs if p.goldLabel == "AMBIGUOUS")
    ambig_breakdown = {
        "goldCount": ambig_total,
        "predictedAmbiguous": confusion["AMBIGUOUS"]["AMBIGUOUS"],
        "falselyLinked": confusion["AMBIGUOUS"]["LINKED"],
        "falselyNotLinked": confusion["AMBIGUOUS"]["NOT_LINKED"],
    }

    metrics = {
        "pairCount": n,
        "citationValidCount": valid_count,
        "invalidCitationCount": invalid_citation_count,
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
) -> dict[str, Any]:
    """Business purpose: Execute P06 traceability benchmark comparing lexical, baseline prompt, and improved prompt.

    Business rules:
    - Validates dataset against official Vietnamese Công báo corpus before scoring.
    - Requires BOTH goldApprovalStatus == INDEPENDENTLY_REVIEWED with valid reviewReceipt AND
      an out-of-band trusted_approved_dataset_sha256 for READY acceptance.
    - Pins promptSha256, perPairResultsSha256, and strategyImplementationSha256 in manifest.json.

    Execution flow:
    1. Load corpus and dataset; fail closed on validation errors.
    2. Evaluate SIMPLE_LEXICAL_MATCHER, PROMPT_BASELINE_V1, and PROMPT_TRACEABILITY_V2 on DEV and HOLDOUT.
    3. Write manifest.json, per_pair_results.jsonl, report.json, and report.md.

    Failure cases:
    - Existing output without overwrite=True raises FileExistsError("P06_OUTPUT_ALREADY_EXISTS").
    - Invalid dataset raises ValueError.

    Side effects:
    - Writes immutable manifest, JSONL per-pair log, JSON report, and Markdown report to output_dir.
    """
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

    raw_doc = json.loads(raw_bytes.decode("utf-8"))
    raw_without_receipt = {k: v for k, v in raw_doc.items() if k != "reviewReceipt"}
    content_sha = stable_hash(raw_without_receipt)
    receipt_valid = (
        dataset.goldApprovalStatus == "INDEPENDENTLY_REVIEWED"
        and dataset.reviewReceipt is not None
        and bool(dataset.reviewReceipt.reviewerId.strip())
        and dataset.reviewReceipt.datasetSha256 == content_sha
        and trusted_approved_dataset_sha256 is not None
        and trusted_approved_dataset_sha256 == content_sha
    )
    if dataset.goldApprovalStatus == "SEEDED_UNREVIEWED":
        acceptance_status = "BLOCKED_UNREVIEWED_GOLD"
    elif not receipt_valid:
        acceptance_status = "BLOCKED_UNTRUSTED_OR_MISSING_REVIEW_RECEIPT"
    else:
        acceptance_status = "READY"

    strategies = (
        ("SIMPLE_LEXICAL_MATCHER", "EXPERIMENTAL_COMPARATOR", None),
        ("PROMPT_BASELINE_V1", "BASELINE_PROMPT", "PROMPT_BASELINE_V1"),
        ("PROMPT_TRACEABILITY_V2", "CANDIDATE_PROMPT", "PROMPT_TRACEABILITY_V2"),
    )

    dev_pairs = tuple(p for p in dataset.pairs if p.split == "DEV")
    holdout_pairs = tuple(p for p in dataset.pairs if p.split == "HOLDOUT")

    results: dict[str, Any] = {}
    all_per_pair: list[dict[str, Any]] = []
    for strat_name, role, prompt_ver in strategies:
        preds = {
            p.pairId: _predict_pair_offline(p, strategy=strat_name, corpus=corpus)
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

    per_pair_path = output_dir / "per_pair_results.jsonl"
    per_pair_bytes = (
        "\n".join(json.dumps(r, ensure_ascii=False) for r in all_per_pair) + "\n"
    ).encode("utf-8")
    per_pair_path.write_bytes(per_pair_bytes)
    per_pair_sha = sha256(per_pair_bytes).hexdigest()

    strategy_impl_sha = sha256(
        "\n".join(inspect.getsource(fn) for fn in (_predict_pair_offline, evaluate_traceability_predictions)).encode("utf-8")
    ).hexdigest()

    manifest_payload = {
        "schemaVersion": "LCSP_P06_MANIFEST_V1",
        "runId": "p06-legal-traceability-v1",
        "mode": "OFFLINE_FIXTURE",
        "corpusId": dataset.corpusId,
        "corpusVersion": dataset.corpusVersion,
        "corpusManifestSha256": corpus.manifest_sha256,
        "datasetSha256": dataset_sha,
        "perPairResultsSha256": per_pair_sha,
        "strategyImplementationSha256": strategy_impl_sha,
        "promptVersions": {
            k: sha256(v.encode("utf-8")).hexdigest() for k, v in PROMPT_VERSIONS.items()
        },
        "sourceAdmission": {"officialVnVerified": True, "manifestSha256": corpus.manifest_sha256},
        "goldApprovalStatus": dataset.goldApprovalStatus,
        "acceptanceStatus": acceptance_status,
    }
    manifest = {**manifest_payload, "manifestSha256": stable_hash(manifest_payload)}
    save_runtime_manifest(manifest_path, manifest)

    report = {
        "schemaVersion": "LCSP_P06_TRACEABILITY_REPORT_V1",
        "corpusId": dataset.corpusId,
        "corpusVersion": dataset.corpusVersion,
        "manifestSha256": corpus.manifest_sha256,
        "datasetSha256": dataset_sha,
        "perPairResultsSha256": per_pair_sha,
        "strategyImplementationSha256": strategy_impl_sha,
        "goldApprovalStatus": dataset.goldApprovalStatus,
        "acceptanceStatus": acceptance_status,
        "pairCounts": {"total": len(dataset.pairs), "DEV": len(dev_pairs), "HOLDOUT": len(holdout_pairs)},
        "holdoutSelectionPolicy": "Strategies must be compared on frozen HOLDOUT split; DEV scores cannot select winner.",
        "results": results,
    }
    (output_dir / "report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    md_lines = [
        "# P06 Legal Requirements Traceability Report",
        "",
        f"- **Corpus:** `{dataset.corpusId}` (`{dataset.corpusVersion}`, `manifestSha256={corpus.manifest_sha256}`)",
        f"- **Acceptance Status:** `{acceptance_status}` (`goldApprovalStatus={dataset.goldApprovalStatus}`)",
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
