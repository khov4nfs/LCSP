"""Autonomous Business Context & Governed Semantic Fact Resolution (Tasks 04, 05, 10, P0-03).

Uses Unicode-aware tokenization (EN + VI), polarity/negation extraction, and
operational-first category classification so lexical overlap can retrieve candidates
without ever falsely deduplicating opposite-polarity facts or blocking operational HITL.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from assessment_root.evidence_policy import FACT_CATEGORIES

_TOKEN_RE = re.compile(r"[^\W_]+", re.UNICODE)

_STOP_WORDS = frozenset({
    "a", "an", "and", "are", "as", "at", "be", "by", "do", "does", "for",
    "from", "has", "have", "if", "in", "is", "it", "of", "on", "or", "that",
    "the", "this", "to", "use", "used", "using", "whether", "with", "system",
    "hệ", "thống", "có", "được", "hay", "là", "của", "và", "trong",
    "cho", "để", "này", "khi", "nào", "đang", "thực", "tế", "liệu",
})

_NEGATION_TOKENS = frozenset({
    "not", "no", "never", "without", "disabled", "false", "lack", "lacks",
    "lacking", "absent", "none", "neither", "nor", "cannot", "cant", "dont",
    "doesnt", "isnt", "arent", "wasnt", "werent", "wont", "shouldnt",
    "không", "chưa", "thiếu", "tắt", "vô", "hiệu",
})

_UNCERTAINTY_TOKENS = frozenset({
    "may", "might", "could", "possibly", "perhaps", "unclear", "unknown",
    "unverified", "partially", "sometimes", "tạm", "chắc", "rõ",
})

_HYPOTHETICAL_MODALITY_MARKERS = (
    "would ", "could ", "might ", "if ", "suppose", "assuming", "hypothetical",
    "giả sử", "nếu ", "có thể ", "nên ", "must ", "should ",
)

_PLANNED_TEMPORAL_MARKERS = (
    "will ", "planned", "roadmap", "future", "upcoming", "next release",
    "sẽ ", "dự kiến", "kế hoạch", "tương lai",
)

_HISTORICAL_TEMPORAL_MARKERS = (
    "previously", "used to", "deprecated", "legacy", "in the past",
    "trước đây", "đã từng", "cũ ",
)

_DEV_TEST_SCOPE_MARKERS = (
    "development", "dev ", "staging", "sandbox", "local", "test ", "mock", "demo",
    "thử nghiệm", "kiểm thử", "môi trường dev",
)

_PROD_SCOPE_MARKERS = (
    "production", "prod ", "live", "actual users", "real-world", "commercial",
    "vận hành", "triển khai thực tế", "thực tế",
)

_OPERATIONAL_MARKERS = (
    "production", "deployed", "deployment", "actual users", "real-world",
    "customers", "hiring", "recruitment", "commercial", "sla", "incident",
    "training", "ethics", "committee", "governance", "sop", "policy",
    "actively used", "in practice", "audit certificate", "third-party",
    "external processor", "contract", "vận hành", "triển khai thực tế",
    "tuyển dụng", "khách hàng", "doanh nghiệp", "thực tế",
)

_TECHNICAL_MARKERS = (
    "source code", "codebase", "repository", "endpoint", "api", "schema",
    "database", "dockerfile", "docker", "kubernetes", "ci/cd", "auth",
    "authentication", "authorization", "rbac", "logging", "audit log",
    "encryption", "encrypted", "plaintext", "model inference", "llm", "prompt",
    "embedding", "validation", "middleware", "config", "package.json",
    "pyproject.toml", "function", "caller", "call path", "log-writing",
    "logging path", "redact", "redacted", "redaction", "approval gate",
    "review gate", "human approval", "automatically reject", "oversight",
    "workflow", "enforces", "enforce", "handler", "route", "token", "jwt",
    "storage", "biometric", "liveness", "scoring", "implementation", "invoked",
    "mã nguồn", "cơ sở dữ liệu", "cấu hình", "hàm", "module", "mã hóa",
)

_LEGAL_MARKERS = (
    "article", "clause", "statutory", "regulation", "decree", "law",
    "legal obligation", "điều", "khoản", "nghị định", "luật", "nghĩa vụ pháp lý",
)


_TRAILING_VI_INTERROGATIVE_RE = re.compile(
    r"(?:\bhay\s+không|\bphải\s+không|\bkhông)\s*\?*\s*$",
    re.UNICODE | re.IGNORECASE,
)


def extract_polarity(text: str) -> str:
    """Extract statement polarity ('POSITIVE', 'NEGATIVE', or 'UNCERTAIN') in EN/VI.

    Strips trailing Vietnamese interrogative particles ('... không?', '... hay không?',
    '... phải không?') when the sentence is a question so yes/no questions are not
    misclassified as NEGATIVE statements.
    """
    stripped = text.strip()
    if stripped.endswith("?") or stripped.lower().startswith(("có ", "liệu ")):
        stripped = _TRAILING_VI_INTERROGATIVE_RE.sub("", stripped).strip()
    lowered = stripped.lower()
    raw_tokens = _TOKEN_RE.findall(lowered.replace("'", ""))
    if any(tok in _UNCERTAINTY_TOKENS for tok in raw_tokens):
        return "UNCERTAIN"
    neg_count = sum(1 for tok in raw_tokens if tok in _NEGATION_TOKENS)
    if "không có" in lowered or "chưa có" in lowered or "n't" in lowered:
        neg_count = max(neg_count, 1)
    return "NEGATIVE" if neg_count % 2 == 1 else "POSITIVE"


def extract_semantic_profile(text: str) -> dict[str, str]:
    """Extract governed semantic attributes: polarity, modality, temporal_scope, operational_scope."""
    lowered = text.lower()
    polarity = extract_polarity(text)
    modality = (
        "CONDITIONAL_OR_OBLIGATION"
        if any(m in lowered for m in _HYPOTHETICAL_MODALITY_MARKERS)
        else "FACTUAL"
    )
    if any(m in lowered for m in _PLANNED_TEMPORAL_MARKERS):
        temporal_scope = "PLANNED"
    elif any(m in lowered for m in _HISTORICAL_TEMPORAL_MARKERS):
        temporal_scope = "HISTORICAL"
    else:
        temporal_scope = "CURRENT"

    if any(m in lowered for m in _DEV_TEST_SCOPE_MARKERS):
        operational_scope = "DEVELOPMENT_OR_TEST"
    elif any(m in lowered for m in _PROD_SCOPE_MARKERS):
        operational_scope = "PRODUCTION"
    else:
        operational_scope = "UNSPECIFIED"

    return {
        "polarity": polarity,
        "modality": modality,
        "temporalScope": temporal_scope,
        "operationalScope": operational_scope,
    }


def _normalized_tokens(text: str) -> set[str]:
    tokens: set[str] = set()
    for tok in _TOKEN_RE.findall(text.lower()):
        if len(tok) <= 2 or tok in _STOP_WORDS or tok in _NEGATION_TOKENS:
            continue
        if tok.isascii() and len(tok) > 4 and tok.endswith("s") and not tok.endswith("ss"):
            tok = tok[:-1]
        tokens.add(tok)
    return tokens


def classify_fact_category(text: str) -> str:
    """Business purpose: Classify a fact or question into OPERATIONAL, TECHNICAL, LEGAL, or BUSINESS.

    Business rules:
    - Operational markers take precedence over technical markers so questions about whether
      an API or feature is actually deployed/used in production are never misclassified as TECHNICAL.
    - Technical facts observable in source code/config must be resolved from the repository.
    """
    lowered = text.lower()
    if any(marker in lowered for marker in _OPERATIONAL_MARKERS):
        return FACT_CATEGORIES["OPERATIONAL"]
    if any(marker in lowered for marker in _TECHNICAL_MARKERS):
        return FACT_CATEGORIES["TECHNICAL"]
    if any(marker in lowered for marker in _LEGAL_MARKERS):
        return FACT_CATEGORIES["LEGAL"]
    return FACT_CATEGORIES["BUSINESS"]


@dataclass(frozen=True)
class FactResolutionMatch:
    """Represents a semantic match against an already-accepted fact or resolved FactNeed."""

    source_kind: str  # "ACCEPTED_FACT" | "RESOLVED_FACT_NEED"
    record_id: str
    statement: str
    overlap_score: float
    polarity: str


def find_matching_accepted_fact(
    query_text: str,
    accepted_facts: list[dict[str, Any]],
    fact_needs: list[dict[str, Any]] | None = None,
    *,
    expected_case_revision: int | None = None,
    min_overlap: float = 0.65,
) -> FactResolutionMatch | None:
    """Business purpose: Locate an already-accepted fact with matching subject, polarity, modality,
    temporal scope, operational scope, revision, and provenance.

    Business rules:
    - Lexical overlap retrieves candidates only; polarity, modality (FACTUAL), temporalScope (CURRENT),
      operationalScope, caseRevision, and provenance MUST align before suppressing HITL.
    """
    query_tokens = _normalized_tokens(query_text)
    if len(query_tokens) < 2:
        return None
    query_profile = extract_semantic_profile(query_text)
    if query_profile["polarity"] == "UNCERTAIN" or query_profile["modality"] != "FACTUAL":
        return None

    best: FactResolutionMatch | None = None

    for fact in accepted_facts:
        if fact.get("state") and fact.get("state") != "ACCEPTED":
            continue
        if expected_case_revision is not None and fact.get("caseRevision") is not None:
            if int(fact["caseRevision"]) > expected_case_revision:
                continue
        if fact.get("authority") == "EVIDENCE_CITED" and not fact.get("evidenceIds"):
            continue
        statement = str(fact.get("statement") or fact.get("summary") or "").strip()
        if not statement:
            continue
        fact_profile = extract_semantic_profile(statement)
        if (
            fact_profile["polarity"] != query_profile["polarity"]
            or fact_profile["modality"] != "FACTUAL"
            or fact_profile["temporalScope"] != query_profile["temporalScope"]
            or (
                query_profile["operationalScope"] != "UNSPECIFIED"
                and fact_profile["operationalScope"] not in ("UNSPECIFIED", query_profile["operationalScope"])
            )
        ):
            continue
        fact_tokens = _normalized_tokens(statement)
        if len(fact_tokens) < 2:
            continue
        shared = len(query_tokens & fact_tokens)
        if shared < 2:
            continue
        score = shared / min(len(query_tokens), len(fact_tokens))
        if score >= min_overlap and (best is None or score > best.overlap_score):
            best = FactResolutionMatch(
                source_kind="ACCEPTED_FACT",
                record_id=str(fact.get("factId") or fact.get("id") or ""),
                statement=statement,
                overlap_score=round(score, 4),
                polarity=fact_profile["polarity"],
            )

    for need in fact_needs or []:
        if need.get("status") != "RESOLVED":
            continue
        statement = str(need.get("statement") or need.get("question") or need.get("predicate") or "").strip()
        if not statement:
            continue
        need_profile = extract_semantic_profile(statement)
        if (
            need_profile["polarity"] != query_profile["polarity"]
            or need_profile["modality"] != "FACTUAL"
            or need_profile["temporalScope"] != query_profile["temporalScope"]
        ):
            continue
        need_tokens = _normalized_tokens(statement)
        if len(need_tokens) < 2:
            continue
        shared = len(query_tokens & need_tokens)
        if shared < 2:
            continue
        score = shared / min(len(query_tokens), len(need_tokens))
        if score >= min_overlap and (best is None or score > best.overlap_score):
            best = FactResolutionMatch(
                source_kind="RESOLVED_FACT_NEED",
                record_id=str(need.get("factNeedId") or need.get("id") or ""),
                statement=statement,
                overlap_score=round(score, 4),
                polarity=need_profile["polarity"],
            )

    return best


def has_conflicting_fact_polarity(
    facts: list[dict[str, Any]],
    *,
    min_overlap: float = 0.65,
) -> bool:
    """Detect whether two ACCEPTED facts share the same subject tokens but have opposite polarity."""
    accepted = [
        (str(f.get("statement") or f.get("summary") or "").strip())
        for f in facts
        if not f.get("state") or f.get("state") == "ACCEPTED"
    ]
    parsed = [(stmt, _normalized_tokens(stmt), extract_polarity(stmt)) for stmt in accepted if stmt]
    for i in range(len(parsed)):
        _, toks_a, pol_a = parsed[i]
        if len(toks_a) < 2 or pol_a == "UNCERTAIN":
            continue
        for j in range(i + 1, len(parsed)):
            _, toks_b, pol_b = parsed[j]
            if len(toks_b) < 2 or pol_b == "UNCERTAIN" or pol_a == pol_b:
                continue
            shared = len(toks_a & toks_b)
            if shared >= 2 and (shared / min(len(toks_a), len(toks_b))) >= min_overlap:
                return True
    return False


_ZERO_HIT_MARKERS = (
    "0 hits", "zero hits", "no hits", "no matches", "not found", "returned 0",
)

_CODE_WIRING_MARKERS = (
    "this function", "this helper", "this logging", "this event-formatting",
    "call this", "calls this", "logging path", "log-writing path",
    "route email", "approval gate", "logging implementation",
)


def is_repository_observable_question(
    question: str,
    unresolved_fact: str,
    resolution_attempts: list[str] | tuple[str, ...] = (),
) -> bool:
    """Detect when a proposed HITL question asks for technical facts observable in the repo.

    Business purpose: Prevent unnecessary HITL interrupts for code-level or technical
    facts (including call paths, function wiring, and implementation behavior) that
    must be resolved from the pinned repository snapshot rather than asked to humans.

    Business rules:
    - Operational/organizational questions (production deployment, commercial use,
      external audit certificates) take precedence and are never blocked here.
    - Technical questions asking whether an already-inspected function or code path
      is wired/called are always blocked, even if resolution_attempts cites a search.
    - Technical questions after a genuine zero-hit search (e.g. '0 hits') for an
      absent artifact are allowed only when they do not ask about code wiring of an
      already-located function.

    Execution flow:
    1. Combine question and unresolved_fact and classify into a canonical fact category.
    2. If not TECHNICAL, return False.
    3. If a zero-hit search is documented and no code-wiring markers are present, return False.
    4. Otherwise return True.

    Failure cases:
    - Empty or operational questions return False so genuine operational HITL proceeds.

    Side effects:
    - None: pure classification check.
    """
    combined = f"{question} {unresolved_fact}".strip()
    category = classify_fact_category(combined)
    attempts_text = " ".join(resolution_attempts).lower()
    if category in (FACT_CATEGORIES["OPERATIONAL"], FACT_CATEGORIES["LEGAL"]):
        return False
    inspected_source_file = any(
        m in attempts_text for m in ("/src/", ".py", ".ts", ".js", "helper", "review_gate")
    )
    if category != FACT_CATEGORIES["TECHNICAL"] and not inspected_source_file:
        return False
    combined_with_attempts = f"{combined.lower()} {attempts_text}"
    if any(m in combined_with_attempts for m in _CODE_WIRING_MARKERS):
        return True
    has_zero_hit_search = any(m in attempts_text for m in _ZERO_HIT_MARKERS)
    return not has_zero_hit_search
