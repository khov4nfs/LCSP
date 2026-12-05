"""Autonomous Business Context & Fact Resolution (Tasks 04, 05, 10).

Prevents duplicate human questions and repository-observable technical questions
by resolving accepted facts, FactNeeds, and repository evidence first.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from assessment_root.evidence_policy import FACT_CATEGORIES

_TOKEN_RE = re.compile(r"[a-z0-9_]+")

_STOP_WORDS = frozenset({
    "a", "an", "and", "are", "as", "at", "be", "by", "do", "does", "for",
    "from", "has", "have", "if", "in", "is", "it", "of", "on", "or", "that",
    "the", "this", "to", "use", "used", "using", "whether", "with", "system",
    "he", "thống", "có", "được", "không", "hay", "là", "của", "và", "trong",
    "cho", "để", "này", "khi", "nào", "đang", "thực", "tế",
})

_TECHNICAL_MARKERS = (
    "source code", "codebase", "repository", "endpoint", "api", "schema",
    "database", "dockerfile", "docker", "kubernetes", "ci/cd", "auth",
    "authentication", "authorization", "rbac", "logging", "audit log",
    "encryption", "model inference", "llm", "prompt", "embedding",
    "validation", "middleware", "config", "package.json", "pyproject.toml",
    "mã nguồn", "cơ sở dữ liệu", "cấu hình", "hàm", "module",
)

_OPERATIONAL_MARKERS = (
    "production", "deployed", "deployment", "actual users", "customers",
    "hiring", "recruitment", "commercial", "sla", "incident", "training",
    "ethics", "committee", "governance", "sop", "policy", "real-world",
    "vận hành", "triển khai thực tế", "tuyển dụng", "khách hàng", "doanh nghiệp",
)

_LEGAL_MARKERS = (
    "article", "clause", "statutory", "regulation", "decree", "law",
    "legal obligation", "điều", "khoản",
    "nghị định", "luật", "nghĩa vụ pháp lý",
)


def _normalized_tokens(text: str) -> set[str]:
    tokens: set[str] = set()
    for tok in _TOKEN_RE.findall(text.lower()):
        if len(tok) <= 2 or tok in _STOP_WORDS:
            continue
        if len(tok) > 4 and tok.endswith("s") and not tok.endswith("ss"):
            tok = tok[:-1]
        tokens.add(tok)
    return tokens


def classify_fact_category(text: str) -> str:
    """Business purpose: Classify a fact or question into TECHNICAL, OPERATIONAL, LEGAL, or BUSINESS.

    Business rules:
    - Technical facts observable in source code/config must be resolved from the repository.
    - Operational/business/legal facts may require Discovery or HITL if not evidenced in code.

    Execution flow:
    1. Scan normalized text against canonical domain markers.
    2. Return the matching FACT_CATEGORIES value.

    Failure cases:
    - Unmatched text defaults to BUSINESS rather than assuming TECHNICAL.

    Side effects:
    - Pure classification; no state changes.
    """
    lowered = text.lower()
    if any(marker in lowered for marker in _TECHNICAL_MARKERS):
        return FACT_CATEGORIES["TECHNICAL"]
    if any(marker in lowered for marker in _OPERATIONAL_MARKERS):
        return FACT_CATEGORIES["OPERATIONAL"]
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


def find_matching_accepted_fact(
    query_text: str,
    accepted_facts: list[dict[str, Any]],
    fact_needs: list[dict[str, Any]] | None = None,
    *,
    min_overlap: float = 0.6,
) -> FactResolutionMatch | None:
    """Business purpose: Locate an already-accepted fact or resolved FactNeed before asking the user.

    Business rules:
    - Only ACCEPTED facts and RESOLVED FactNeeds are eligible for reuse.
    - Prevents duplicate HITL questions on the same assessment snapshot.

    Execution flow:
    1. Tokenize `query_text` excluding stop-words.
    2. Score token Jaccard overlap against accepted facts and resolved FactNeeds.
    3. Return the highest-scoring match at or above `min_jaccard`, or None.

    Failure cases:
    - Empty or stop-word-only queries return None safely.

    Side effects:
    - Pure read-only matching.
    """
    query_tokens = _normalized_tokens(query_text)
    if not query_tokens:
        return None

    best: FactResolutionMatch | None = None

    for fact in accepted_facts:
        if fact.get("state") and fact.get("state") != "ACCEPTED":
            continue
        statement = str(fact.get("statement") or fact.get("summary") or "").strip()
        if not statement:
            continue
        fact_tokens = _normalized_tokens(statement)
        if not fact_tokens:
            continue
        denom = min(len(query_tokens), len(fact_tokens))
        score = len(query_tokens & fact_tokens) / denom
        if score >= min_overlap and (best is None or score > best.overlap_score):
            best = FactResolutionMatch(
                source_kind="ACCEPTED_FACT",
                record_id=str(fact.get("factId") or fact.get("id") or ""),
                statement=statement,
                overlap_score=round(score, 4),
            )

    for need in fact_needs or []:
        if need.get("status") != "RESOLVED":
            continue
        statement = str(need.get("statement") or need.get("question") or need.get("predicate") or "").strip()
        if not statement:
            continue
        need_tokens = _normalized_tokens(statement)
        if not need_tokens:
            continue
        denom = min(len(query_tokens), len(need_tokens))
        score = len(query_tokens & need_tokens) / denom
        if score >= min_overlap and (best is None or score > best.overlap_score):
            best = FactResolutionMatch(
                source_kind="RESOLVED_FACT_NEED",
                record_id=str(need.get("factNeedId") or need.get("id") or ""),
                statement=statement,
                overlap_score=round(score, 4),
            )

    return best


def is_repository_observable_question(
    question: str,
    unresolved_fact: str,
    resolution_attempts: list[str] | tuple[str, ...] = (),
) -> bool:
    """Business purpose: Detect when a proposed HITL question asks for technical facts observable in the repo.

    Business rules:
    - Technical facts (code, API, schema, auth, logging, model inference, config) must be resolved
      by inspecting the repository rather than asking the customer.
    - Only if explicit bounded search coverage attempts failed to locate an external config may
      an external operational/config question proceed.

    Execution flow:
    1. Classify the combined question and unresolved_fact text.
    2. If TECHNICAL and no bounded search coverage attempt is recorded, return True (block HITL).

    Failure cases:
    - Never blocks genuine OPERATIONAL/BUSINESS questions.

    Side effects:
    - Pure check.
    """
    combined = f"{question} {unresolved_fact}".strip()
    category = classify_fact_category(combined)
    if category != FACT_CATEGORIES["TECHNICAL"]:
        return False
    # If the agent has not even recorded repository inspection/search attempts, it must inspect the repo first.
    has_repo_attempt = any(
        any(kw in attempt.lower() for kw in ("search", "read", "grep", "rg", "cite", "coverage", "inspect"))
        for attempt in resolution_attempts
    )
    return not has_repo_attempt
