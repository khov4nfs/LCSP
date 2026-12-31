"""Autonomous Business Context & Governed Semantic Fact Resolution (Tasks 04, 05, 10, P0-03).

Uses Unicode-aware tokenization (EN + VI), polarity/negation extraction, and
operational-first category classification so lexical overlap can retrieve candidates
without ever falsely deduplicating opposite-polarity facts or blocking operational HITL.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from difflib import SequenceMatcher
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
    "external processor", "external risk", "external record", "outside the repository",
    "supervisory authority", "regulatory authority", "impact assessment", "dpia",
    "filed with", "registered with", "organization", "company",
    "dossier", "contract", "vận hành", "triển khai thực tế",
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
    """Business purpose: Extract statement polarity ('POSITIVE', 'NEGATIVE', or 'UNCERTAIN') in EN/VI.

    Business rules:
    - Trailing Vietnamese interrogative particles ('... không?', '... hay không?', '... phải không?')
      in questions are stripped so yes/no questions are not misclassified as NEGATIVE statements.

    Execution flow:
    1. Strip trailing Vietnamese yes/no question particles when the input is a question.
    2. Check uncertainty markers and count negation tokens to classify polarity.

    Failure cases:
    - Empty or ambiguous inputs with uncertainty tokens return 'UNCERTAIN'.

    Side effects:
    - None: pure string classification.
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


_SUBJECT_ACTOR_GROUPS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("ORGANIZATION", ("company", "organization", "org", "enterprise", "employer", "firm", "công ty", "doanh nghiệp", "tổ chức")),
    ("THIRD_PARTY", ("third-party", "third party", "vendor", "subprocessor", "external processor", "bên thứ ba")),
    ("SYSTEM", ("system", "application", "app", "service", "model", "pipeline", "tool", "hệ thống", "ứng dụng")),
    ("USER", ("user", "customer", "candidate", "applicant", "reviewer", "người dùng", "khách hàng", "ứng viên")),
)

_PREDICATE_GROUPS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("USE", ("use", "uses", "used", "using", "utilize", "operate", "sử dụng", "dùng", "vận hành")),
    ("PROCESS", ("process", "processes", "processing", "handle", "collect", "xử lý", "thu thập")),
    ("DEPLOY", ("deploy", "deployed", "deployment", "run in production", "triển khai")),
    ("ENCRYPT", ("encrypt", "encrypted", "encryption", "mã hóa")),
    ("LOG", ("log", "logs", "logging", "ghi nhật ký")),
    ("RETAIN", ("retain", "retention", "store", "stored", "lưu trữ")),
    ("SCORE_RANK", ("score", "scoring", "rank", "ranking", "phân loại", "xếp hạng")),
    ("REVIEW_APPROVE", ("approve", "approval", "human review", "review gate", "oversight", "phê duyệt", "giám sát")),
    ("AUDIT", ("audit", "certificate", "certified", "kiểm toán", "chứng nhận")),
)

_OBJECT_GROUPS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("CV_RANKING", ("cv", "resume", "candidate", "hồ sơ ứng viên", "ứng viên", "ranker")),
    ("BIOMETRIC_DATA", ("biometric", "facial", "face recognition", "liveness", "sinh trắc học", "khuôn mặt")),
    ("PERSONAL_DATA", ("personal data", "pii", "email", "phone", "user record", "dữ liệu cá nhân")),
    ("AUDIT_CERT", ("audit certificate", "audit contract", "chứng nhận kiểm toán")),
    ("LOGS", ("log", "logs", "audit log", "nhật ký")),
)

_PURPOSE_GROUPS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("COMMERCIAL_HIRING", ("commercial hiring", "hiring", "recruitment", "tuyển dụng")),
    ("EXTERNAL_CUSTOMERS", ("external customers", "customers", "khách hàng")),
    ("MARKETING", ("marketing", "advertising", "quảng cáo")),
)


def _match_canonical_group(lowered: str, groups: tuple[tuple[str, tuple[str, ...]], ...]) -> str:
    """Business purpose: Map normalized lowercase text to a canonical proposition dimension value.

    Business rules:
    - Returns the first matching canonical group label or 'UNSPECIFIED'.

    Execution flow:
    1. Iterate canonical marker groups in priority order and return the first match.

    Failure cases:
    - Returns 'UNSPECIFIED' when no marker matches.

    Side effects:
    - None: pure lookup helper.
    """
    for canonical, markers in groups:
        if any(m in lowered for m in markers):
            return canonical
    return "UNSPECIFIED"


def extract_proposition_identity(text: str) -> dict[str, str]:
    """Business purpose: Extract canonical proposition dimensions (subject, predicate,
    object, purpose, polarity, modality, temporalScope, operationalScope) for
    cross-rule semantic fact equivalence.

    Business rules:
    - Combines semantic profile attributes with canonical actor, predicate, object, and purpose.

    Execution flow:
    1. Extract governed semantic profile attributes.
    2. Match canonical subject, predicate, object, and purpose groups.

    Failure cases:
    - Unrecognized dimensions default to 'UNSPECIFIED'.

    Side effects:
    - None: pure extraction helper.
    """
    profile = extract_semantic_profile(text)
    lowered = text.lower()
    # An instrumental clause describes how a preceding action is performed;
    # it does not replace that action with the generic USE predicate.
    main_clause = re.split(r"\busing\b", lowered, maxsplit=1)[0].strip()
    main_predicate = _match_canonical_group(main_clause, _PREDICATE_GROUPS)
    predicate = (
        main_predicate if main_predicate != "UNSPECIFIED"
        else _match_canonical_group(lowered, _PREDICATE_GROUPS)
    )
    return {
        "subject": _match_canonical_group(lowered, _SUBJECT_ACTOR_GROUPS),
        "predicate": predicate,
        "object": _match_canonical_group(lowered, _OBJECT_GROUPS),
        "purpose": _match_canonical_group(lowered, _PURPOSE_GROUPS),
        **profile,
    }


def _propositions_equivalent(a: dict[str, str], b: dict[str, str]) -> bool:
    """Business purpose: Determine whether two FACTUAL propositions express the same canonical claim.

    Business rules:
    - Requires matching, specified subject and predicate and a shared object or purpose.
    - Any conflicting specified object or purpose rejects equivalence, even when another dimension agrees.

    Execution flow:
    1. Verify subject and predicate are specified and equal.
    2. Reject conflicting specified object/purpose before checking shared identity.

    Failure cases:
    - Unspecified or mismatched dimensions return False.

    Side effects:
    - None: pure predicate comparison.
    """
    if a["subject"] == "UNSPECIFIED" or b["subject"] == "UNSPECIFIED" or a["subject"] != b["subject"]:
        return False
    if a["predicate"] == "UNSPECIFIED" or b["predicate"] == "UNSPECIFIED" or a["predicate"] != b["predicate"]:
        return False
    # Why: A shared purpose does not establish a shared object, and vice versa.
    # Unknown dimensions are not conflicts, but at least one known identity
    # dimension must agree before a canonical candidate can be reused.
    for key in ("object", "purpose"):
        if a[key] != "UNSPECIFIED" and b[key] != "UNSPECIFIED" and a[key] != b[key]:
            return False
    return any(a[key] != "UNSPECIFIED" and a[key] == b[key] for key in ("object", "purpose"))


def extract_semantic_profile(text: str) -> dict[str, str]:
    """Business purpose: Extract governed semantic attributes (polarity, modality, temporalScope, operationalScope).

    Business rules:
    - Distinguishes factual statements from conditional/hypothetical obligations and current vs planned/historical scope.

    Execution flow:
    1. Extract polarity and modality markers.
    2. Classify temporalScope and operationalScope from governed marker sets.

    Failure cases:
    - Unmatched operational scope defaults to 'UNSPECIFIED'.

    Side effects:
    - None: pure profile extraction.
    """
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
    """Business purpose: Tokenize English and Vietnamese text into normalized content tokens for lexical retrieval.

    Business rules:
    - Excludes stop words, negation tokens, and short tokens (<= 2 chars), and strips simple ASCII plurals.

    Execution flow:
    1. Extract Unicode word tokens and filter out stop/negation words.
    2. Normalize simple ASCII plural suffixes.

    Failure cases:
    - Empty input returns an empty set.

    Side effects:
    - None: pure tokenization helper.
    """
    tokens: set[str] = set()
    for tok in _TOKEN_RE.findall(text.lower()):
        if len(tok) <= 2 or tok in _STOP_WORDS or tok in _NEGATION_TOKENS:
            continue
        if tok.isascii() and len(tok) > 4 and tok.endswith("s") and not tok.endswith("ss"):
            tok = tok[:-1]
        tokens.add(tok)
    return tokens


def _has_category_marker(lowered: str, markers: tuple[str, ...]) -> bool:
    """Business purpose: Match category markers without false substring collisions inside unrelated words.

    Business rules:
    - Single alphanumeric markers (e.g. 'auth', 'api', 'sop') require whole-word boundaries (allowing optional plural 's') so 'auth' does not match 'authority' while 'sop' still matches 'sops'.
    - Multi-word or punctuated markers match by normalized substring.

    Execution flow:
    1. Check each marker using Unicode word-boundary regex for single alphanumeric tokens or substring match otherwise.
    2. Return True on first match, False if none match.

    Failure cases:
    - Empty input or empty marker tuple returns False.

    Side effects:
    - Pure deterministic string matching with no state mutations.
    """
    for marker in markers:
        if marker.isalnum():
            if re.search(rf"(?<!\w){re.escape(marker)}s?(?!\w)", lowered, re.UNICODE):
                return True
        elif marker in lowered:
            return True
    return False


def classify_fact_category(text: str) -> str:
    """Business purpose: Classify a fact or question into OPERATIONAL, TECHNICAL, LEGAL, or BUSINESS.

    Business rules:
    - Operational markers take precedence over technical markers so questions about whether
      an API or feature is actually deployed/used in production are never misclassified as TECHNICAL.
    - Technical facts observable in source code/config must be resolved from the repository.

    Execution flow:
    1. Check operational, technical, and legal markers in precedence order.
    2. Default to BUSINESS when no specialized markers match.

    Failure cases:
    - Empty text falls back to BUSINESS.

    Side effects:
    - None: pure classification helper.
    """
    lowered = text.lower()
    if _has_category_marker(lowered, _OPERATIONAL_MARKERS):
        return FACT_CATEGORIES["OPERATIONAL"]
    if _has_category_marker(lowered, _TECHNICAL_MARKERS):
        return FACT_CATEGORIES["TECHNICAL"]
    if _has_category_marker(lowered, _LEGAL_MARKERS):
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
    authority: str = "HUMAN_PROVIDED"
    case_revision: int | None = None
    evidence_ids: tuple[str, ...] = ()
    operational_scope: str = "UNSPECIFIED"
    temporal_scope: str = "CURRENT"
    # Canonical CONFIRMED_FACT ID when available (None for FactNeeds lacking a linked factId).
    fact_id: str | None = None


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
    - Canonical proposition equivalence enables cross-rule reuse without lowering min_overlap.

    Execution flow:
    1. Extract query tokens and canonical proposition identity; reject UNCERTAIN or non-FACTUAL queries.
    2. Scan accepted facts and resolved FactNeeds for matching semantic profile and lexical/proposition match.

    Failure cases:
    - Returns None when no verified, revision-valid, matching fact exists.

    Side effects:
    - None: pure lookup against supplied snapshots.
    """
    query_tokens = _normalized_tokens(query_text)
    if len(query_tokens) < 2:
        return None
    query_prop = extract_proposition_identity(query_text)
    if query_prop["polarity"] == "UNCERTAIN" or query_prop["modality"] != "FACTUAL":
        return None

    best: FactResolutionMatch | None = None

    # A resolved FactNeed is an address of an answer, not the answer itself.
    # Its linked accepted fact is evaluated by the identical lookup below;
    # the original question/predicate can never synthesize a factual proposition.
    resolved_ids = {
        str(need["resolvedFactId"]) for need in (fact_needs or [])
        if need.get("status") == "RESOLVED" and need.get("resolvedFactId")
    }
    for fact in accepted_facts:
        if fact.get("state") and fact.get("state") != "ACCEPTED":
            continue
        fact_id = fact.get("factId") or fact.get("id")
        if not isinstance(fact_id, str) or not fact_id:
            continue
        if expected_case_revision is not None:
            revision = fact.get("caseRevision")
            if (
                fact.get("state") != "ACCEPTED"
                or not isinstance(revision, int)
                or isinstance(revision, bool)
                or not 0 <= revision <= expected_case_revision
                or not fact.get("authority")
            ):
                continue
        if fact.get("authority") == "EVIDENCE_CITED" and not fact.get("evidenceIds"):
            continue
        statement = str(fact.get("statement") or fact.get("summary") or "").strip()
        if not statement:
            continue
        fact_prop = extract_proposition_identity(statement)
        if (
            fact_prop["polarity"] != query_prop["polarity"]
            or fact_prop["modality"] != "FACTUAL"
            or fact_prop["temporalScope"] != query_prop["temporalScope"]
            or (
                query_prop["operationalScope"] != "UNSPECIFIED"
                and fact_prop["operationalScope"] != query_prop["operationalScope"]
            )
        ):
            continue
        fact_tokens = _normalized_tokens(statement)
        if len(fact_tokens) < 2:
            continue
        shared = len(query_tokens & fact_tokens)
        score = shared / min(len(query_tokens), len(fact_tokens))
        # Allow operator/system passive voice equivalence ("company uses X for P" vs "system is used for P")
        # only for matching USE/PROCESS/DEPLOY predicate and non-UNSPECIFIED purpose/object; never blur THIRD_PARTY/USER.
        operator_system_pair = (
            {query_prop["subject"], fact_prop["subject"]} == {"ORGANIZATION", "SYSTEM"}
            and query_prop["predicate"] == fact_prop["predicate"]
            and query_prop["predicate"] in {"USE", "PROCESS", "DEPLOY"}
            and (
                (query_prop["purpose"] != "UNSPECIFIED" and query_prop["purpose"] == fact_prop["purpose"])
                or (query_prop["object"] != "UNSPECIFIED" and query_prop["object"] == fact_prop["object"])
            )
            and shared >= 2
            and score >= max(min_overlap, 0.65)
        )
        # Lexical retrieval must not override a known conflicting dimension.
        if any(
            query_prop[key] != "UNSPECIFIED"
            and fact_prop[key] != "UNSPECIFIED"
            and query_prop[key] != fact_prop[key]
            and not (key == "subject" and operator_system_pair)
            for key in ("subject", "predicate", "object", "purpose")
        ):
            continue
        # An identical statement does not need a taxonomy label to identify
        # itself. Keep punctuation within the proposition and preserve order,
        # negation, quantities and all scope words (unlike a token-set score).
        exact_statement = (
            " ".join(query_text.casefold().strip().rstrip(".").split())
            == " ".join(statement.casefold().strip().rstrip(".").split())
        )
        prop_equiv = _propositions_equivalent(query_prop, fact_prop) or operator_system_pair
        # Lexical overlap retrieves candidates ONLY; require verified proposition equivalence
        # (canonical group match, or strict dimension alignment with high token overlap).
        # When the query omits an explicit canonical object ('UNSPECIFIED') but all query
        # tokens are entailed by a more specific accepted fact (score == 1.0, shared >= 3),
        # allow object refinement without relaxing subject/predicate/purpose alignment.
        object_compatible = (
            fact_prop["object"] == query_prop["object"]
            or (
                query_prop["object"] == "UNSPECIFIED"
                and fact_prop["object"] != "UNSPECIFIED"
                and shared >= 3
                and query_tokens <= fact_tokens
            )
        )
        subject_compatible = fact_prop["subject"] == query_prop["subject"] or operator_system_pair
        strict_dims_match = (
            subject_compatible
            and object_compatible
            and fact_prop["purpose"] == query_prop["purpose"]
            and fact_prop["predicate"] == query_prop["predicate"]
            and query_prop["subject"] != "UNSPECIFIED"
            and query_prop["predicate"] != "UNSPECIFIED"
            and (
                any(query_prop[key] != "UNSPECIFIED" for key in ("object", "purpose"))
                or (
                    fact_prop["object"] != "UNSPECIFIED"
                    and shared >= 3
                    and query_tokens <= fact_tokens
                )
            )
        )
        # Known contradictory dimensions and temporal/polarity mismatches
        # have already been rejected. An unspecified query object may be
        # refined only by a more specific fact containing every query token.
        is_equivalent = exact_statement or prop_equiv or (
            strict_dims_match and shared >= 3 and score >= max(min_overlap, 0.75)
        )
        if is_equivalent:
            effective_score = 1.0 if exact_statement else (max(score, 0.85) if prop_equiv else score)
            if best is None or effective_score > best.overlap_score:
                best = FactResolutionMatch(
                    source_kind="RESOLVED_FACT_NEED" if fact_id in resolved_ids else "ACCEPTED_FACT",
                    record_id=fact_id,
                    statement=statement,
                    overlap_score=round(effective_score, 4),
                    polarity=fact_prop["polarity"],
                    authority=str(fact.get("authority") or "UNSPECIFIED"),
                    case_revision=int(fact["caseRevision"]) if fact.get("caseRevision") is not None else None,
                    evidence_ids=tuple(str(e) for e in (fact.get("evidenceIds") or []) if e),
                    operational_scope=fact_prop["operationalScope"],
                    temporal_scope=fact_prop["temporalScope"],
                    fact_id=str(fact.get("factId") or fact.get("id") or "") or None,
                )

    # A resolved need with no currently accepted linked fact is not reusable.
    # The server-owned typed FactNeed flow can reload or resolve that dependency.

    return best


def has_conflicting_fact_polarity(
    facts: list[dict[str, Any]],
    *,
    min_overlap: float = 0.65,
) -> bool:
    """Business purpose: Detect whether two ACCEPTED facts share the same subject tokens but have opposite polarity.

    Business rules:
    - Only ACCEPTED (or stateless) facts with at least 2 normalized tokens and known polarity are compared.
    - Opposite polarity with token overlap >= min_overlap signals a material conflict.

    Execution flow:
    1. Filter accepted fact statements and extract normalized tokens and polarity.
    2. Compare pairs for opposite polarity and sufficient token overlap.

    Failure cases:
    - Fewer than two valid facts or uncertain polarities return False.

    Side effects:
    - Pure read-only analysis; no state or I/O.
    """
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
    "call this", "calls this", "call the ", "handlers call", "request handler",
    "logging path", "log-writing path", "route email", "approval gate",
    "logging implementation", "wired to", "connected to",
)


# shortcut: catches direct decision-path questions, extend using reviewed false negatives.
_IMPLEMENTED_DECISION_QUESTION = re.compile(
    r"\bwho (?:makes|has) (?:the )?(?:final )?(?:decision|approval authority)\b"
    r"|\bwho (?:decides|approves|authorizes)\b"
    r"|\b(?:does|can) (?:the|this) (?:system|application|model) automatically "
    r"(?:decide|approve|reject|apply|execute|trigger)\b"
    r"|\b(?:does|can) (?:the|this) (?:third-party )?(?:api|http|gateway|proxy)"
    r" response (?:determine|decide|trigger|approve|reject)\b"
    r"|\b(?:response|phản hồi) từ (?:http )?(?:api|gateway|proxy) có quyết định\b"
    r"|\bai (?:là người )?(?:ra )?quyết định\b"
    r"|\b(?:hệ thống|ứng dụng|mô hình) (?:có )?tự động "
    r"(?:quyết định|phê duyệt|từ chối|thực thi|kích hoạt)\b",
    re.IGNORECASE,
)
_EXTERNAL_DECISION_CONTEXT = (
    "outside this repository", "outside the repository", "outside the application",
    "off-platform", "live deployment", "deployed instance", "actual production",
    "ngoài repo", "ngoài kho mã", "ngoài ứng dụng", "triển khai thực tế",
    "môi trường đang chạy", "hệ thống khác",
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
    - Questions about who authorizes an implemented action or whether software applies it
      automatically require tracing unless the question identifies a live or off-repository workflow.
    - Technical questions asking whether an already-inspected function or code path
      is wired/called are always blocked, even if resolution_attempts cites a search.
    - Technical questions after a genuine zero-hit search (e.g. '0 hits') for an
      absent artifact are allowed only when they do not ask about code wiring of an
      already-located function.

    Execution flow:
    1. Check direct decision-path questions for an explicit external workflow boundary.
    2. Classify the remaining question and unresolved fact, preserving external facts.
    3. Block code wiring questions even after a zero-hit search.
    4. For other technical questions, allow only the existing zero-hit exception.

    Failure cases:
    - Empty or operational questions return False so genuine operational HITL proceeds.

    Side effects:
    - None: pure classification check.
    """
    # The requested fact determines the scope. Agent-authored rationale cannot
    # turn a code-path question into a production or organizational unknown.
    normalized_question = " ".join(question.lower().split())
    if _IMPLEMENTED_DECISION_QUESTION.search(normalized_question):
        return not _has_category_marker(normalized_question, _EXTERNAL_DECISION_CONTEXT)

    combined = f"{question} {unresolved_fact}".strip()
    combined_lower = combined.lower()
    attempts_text = " ".join(resolution_attempts).lower()
    # External/legal facts remain external even if investigation notes mention
    # a code path. Never let wording in attempted searches override materiality.
    # An intended workflow describes how people should use the feature. Other technical
    # terms in the question still require investigation of the actual implementation.
    category = classify_fact_category(combined_lower.replace("intended workflow", ""))
    if category in (FACT_CATEGORIES["OPERATIONAL"], FACT_CATEGORIES["LEGAL"]):
        return False
    if any(m in combined_lower for m in _CODE_WIRING_MARKERS):
        return True
    # Searching a source file does not convert an organizational question
    # (including unfamiliar external facts) into a technical question.
    if category != FACT_CATEGORIES["TECHNICAL"]:
        return False
    has_zero_hit_search = any(m in attempts_text for m in _ZERO_HIT_MARKERS)
    return not has_zero_hit_search


@dataclass(frozen=True)
class HITLNecessityResult:
    """Structured outcome of evidence-driven HITL necessity resolution (Task 01)."""

    allow_hitl: bool
    disposition: str
    code: str
    reason: str
    matched_fact: FactResolutionMatch | None = None


_NON_MATERIAL_IMPACT_MARKERS = (
    "nice to have", "stylistic", "cosmetic", "informational only", "non-material",
    "not required for decision", "optional clarification",
)


# The repository assessment can ask about intended use, but cannot establish external
# events through questionnaires. Match operational phrasing, not legal-anchor keywords.
_OUTSIDE_REPOSITORY_QUESTION = re.compile(
    r"\b(?:upload|provide|send|submit)\s+(?:the\s+)?(?:entire|complete|all|full)\s+"
    r"(?:[\w/-]+\s+){0,5}(?:dossiers?|records?|documents?|paperwork|filings?)\b"
    r"|\b(?:gửi|nộp|cung cấp|tải lên)\s+(?:toàn bộ|tất cả|đầy đủ)\s+"
    r"(?:hồ sơ|giấy tờ|tài liệu|văn bản)\b"
    r"|\b(?:incidents?|breaches?)\b[^?.!]{0,80}\b(?:already reported|been reported|were reported)\b"
    r"|\b(?:sự cố|vi phạm)\b[^?.!]{0,60}\b(?:đã|được) báo cáo\b"
    r"|\b(?:notice|letter|decision|document)\s+(?:already\s+)?issued\b"
    r"|\b(?:văn bản|thông báo|quyết định)\b[^?.!]{0,45}\b(?:đã ban hành|đã gửi)\b",
    re.IGNORECASE,
)

# An internal deletion step is eligible only with an actual erasure anchor and contrasting impacts.
_INTERNAL_ERASURE = re.compile(
    r"\b(?:tổ chức|doanh nghiệp|công ty|đơn vị)\b[^?.!]{0,80}\bquy trình\b"
    r"[^?.!]{0,80}\b(?:xóa|xoá|hủy)\b"
    r"|\b(?:your (?:organization|organisation|company)|internal|manual)\b[^?.!]{0,80}"
    r"\b(?:procedures?|process|workflow)\b[^?.!]{0,80}\b(?:delet\w*|eras\w*|purge)\b", re.IGNORECASE,
)
# Match the question and server-supplied predicate independently, including cross-language pairs.
# These topics route investigation only. They confer no authority over the legal finding.
_OPERATOR_TOPICS = tuple(re.compile(pattern, re.IGNORECASE) for pattern in (
    r"retention|retained|how long|kept|lưu (?:giữ|trữ|bao lâu)|thời (?:gian|hạn) lưu",
    r"storage|stored|hosting|cloud|lưu trữ|lưu ở|đám mây|máy chủ",
    r"back(?:ed)?[ -]?up|restore|sao lưu|khôi phục",
    r"monitoring|security alerts?|giám sát|cảnh báo",
    r"delet|erasur|purge|xóa|xoá|hủy",
    # Match both the fresh question and its authoritative anchor, including non-UI channels.
    r"consent|withdraw|restrict(?:ion of)? processing|đồng ý|rút lại|hạn chế xử lý",
    r"\bIP\b|địa chỉ mạng",
    r"takedown|remove (?:an? )?(?:app|service)|gỡ bỏ|ngăn chặn chia sẻ",
))
# Market served is a condition distinct from where a server is hosted.
_SERVICE_TERRITORY = re.compile(
    r"Viet ?Nam|countries|which country|markets? served|quốc gia|Việt Nam|nước nào|thị trường", re.IGNORECASE,
)
_DEPLOYMENT_QUESTION = re.compile(
    r"\b(?:been deployed|live deployment|actual deployment|production deployment|deployed in production)\b"
    r"|\b(?:đã|đang|được) triển khai\b"
    r"|\b(?:hiện có được dùng|trong hoạt động hiện tại|trong vận hành thực tế)\b"
    r"|\bhiện tại\b[^?.!]{0,140}\b(?:có xử lý|có sử dụng|có được dùng|có vận hành)\b",
    re.IGNORECASE,
)

# The retention rule may ask for the effective configuration of the specific
# log stream under assessment. Other deployment questions retain the default scope.
_LOG_RETENTION_QUESTION = re.compile(
    r"\b(?:log retention|retention (?:period|days)|how long.{0,60}logs?.{0,32}(?:kept|retained)|thời hạn lưu|số ngày lưu|nhật ký.{0,60}bao lâu)\b",
    re.IGNORECASE,
)


# An out-of-repository auditability question names the phase and the missing
# observation surface. A source-code question still belongs to repository research.
_EXTERNAL_CI_QUESTION = re.compile(
    r"\b(?:external ci|external build|outside the repository|ngoài (?:repo|kho mã))\b",
    re.IGNORECASE,
)
_CI_RECORD_QUESTION = re.compile(
    r"\b(?:artifact|test results?|source commit|kết quả kiểm thử|phiên bản nguồn)\b",
    re.IGNORECASE,
)
_OPERATION_RECORD_QUESTION = re.compile(
    r"\b(?:application logs?|inference logs?|request records?|telemetry|nhật ký|dấu vết yêu cầu)\b",
    re.IGNORECASE,
)


# Effective controls must name both a concrete safeguard and the application
# path it protects. A generic deployment question cannot use this exception.
_AI_CONTROL_QUESTION = re.compile(
    r"\b(?:rate limit\w*|request[- ]size limit\w*|monitoring|waf|timeout|giới hạn tần suất|giới hạn kích thước|giám sát|thời gian chờ)\b",
    re.IGNORECASE,
)
_AI_PATH_QUESTION = re.compile(
    r"\b(?:endpoint|route|inference api|điểm cuối|đường xử lý|api suy luận)\b",
    re.IGNORECASE,
)


# A license question must identify a distributed component rather than request
# a blanket inventory. Accept artifact names, source coordinates and pinned dependencies.
_LICENSE_COMPONENT = re.compile(
    r"(?<!\w)(?:[\w.-]+/[\w./-]+|[\w.-]+(?:@|==)\d[\w.-]*|"
    r"[\w.-]+\.(?:zip|tar|gz|pt|pth|onnx|safetensors|mp3|wav|png|jpe?g|py|js|ts|bin))\b",
    re.IGNORECASE,
)
_LICENSE_FACT_QUESTION = re.compile(
    r"\b(?:licen[cs]e|permission|provenance|attribution|source commit|giấy phép|nguồn gốc|ghi nhận tác giả)\b",
    re.IGNORECASE,
)
_LICENSE_JUDGMENT_QUESTION = re.compile(
    r"\b(?:legally compliant|legal(?:ly)? required|license compatibility|tuân thủ pháp luật|"
    r"tương thích giấy phép|vi phạm bản quyền)\b",
    re.IGNORECASE,
)


# shortcut: catches explicit verdict phrasing, extend with reviewed examples when paraphrases escape.
_AUDIT_JUDGMENT_QUESTION = re.compile(
    r"\b(?:has|is|was) (?:this|the|your) (?:ai )?system (?:been )?"
    r"(?:(?:classified|determined|designated) as )?(?:an? )?(?:high|medium|low)[ -]risk\b"
    r"|\bhas (?:this|the|your) system been assigned (?:a |the )?statutory risk class\b"
    r"|\b(?:hệ thống (?:này )?(?:đã được (?:xác định|phân loại) là )?"
    r"(?:hệ thống )?(?:ai )?(?:có |thuộc nhóm )?rủi ro (?:cao|trung bình|thấp))"
    r"(?= (?:chưa|không|hay))"
    r"|\bis (?:this|the) (?:rule|obligation|requirement) applicable\b"
    r"|\bdoes (?:this|the|your) system comply with (?:this|the) (?:rule|obligation|requirement)\b"
    r"|\bwhat risk level (?:would|do) you (?:assign|give|choose)\b"
    r"|\b(?:quy định|nghĩa vụ|điều khoản) này có áp dụng\b"
    r"|\bhệ thống (?:này |của bạn )?có tuân thủ (?:quy định|nghĩa vụ|điều khoản)\b"
    r"|\bbạn (?:đánh giá|xếp|chọn) (?:mức độ |mức )?rủi ro\b"
    # Match a request to classify the subject while allowing a question about an issued determination.
    r"|\b(?:which|what) (?:statutory |legal )?risk (?:category|class|tier|level) "
    r"(?:does [^?.!]{1,60} (?:fall into|belong to)|is [^?.!]{1,60} in|(?:should|would) (?:we|you) (?:assign|record|use))\b"
    r"|\b(?:which|what) (?:compliance|legal) (?:verdict|classification|conclusion) (?:should|would|do) (?:we|you)\b"
    r"|\b(?:thuộc|xếp vào) (?:nhóm|mức|loại) rủi ro nào(?=\s*(?:theo (?:luật|quy định)\b|[?.!]?\s*$))"
    # Require a hypothetical effect, so a polite modal asking for a past report stays factual.
    r"|\b(?:có thể|có khả năng) (?:(?:gây(?: ra)?|dẫn đến) [^?.!]{0,60})?"
    r"(?:thiệt hại|tổn hại|ảnh hưởng|rủi ro) (?:đáng kể|nghiêm trọng)\b"
    r"|\b(?:can|could|would|might) [^?.!]{0,80}\b(?:"
    r"(?:cause|pose|lead to|result in) significant (?:harm|damage|impact|risk)|"
    r"significantly (?:harm|damage|impact|affect))\b",
    re.IGNORECASE,
)

# shortcut: catches opinion-seeking, role/scope-classifying and confirm-my-conclusion phrasings; extend with reviewed false negatives.
_JUDGMENT_ELICITING_QUESTION = re.compile(
    r"\bdo you (?:consider|believe|think|regard|deem|classify|categori[sz]e)\b"
    r"|\bin your (?:opinion|view|judg(?:e)?ment|assessment|estimation)\b"
    r"|\bwould you (?:classify|consider|categori[sz]e|rate|deem)\b"
    r"|\bdo you agree\b"
    # Match a request to confirm a conclusion separately from the repository-scope check.
    r"|\bplease confirm (?:that )?(?:the |this |your )?(?:audit )?"
    r"(?:conclusion|finding|classification|verdict|risk (?:rating|classification|level))\b"
    r"|\bplease confirm (?:that )?[^?.!]{0,100}\b(?:high[- ]risk|(?:is|are) (?:not )?(?:non[- ]?)?compliant|"
    r"complies with|meets (?:the |this )?(?:legal |statutory )?(?:requirement|obligation)|"
    r"(?:applies to|is applicable to|is subject to))\b"
    r"|\b(?:is|are) (?:this|the|your) (?:ai )?(?:system|use case|use|deployment|application|service|activity) "
    r"(?:considered|regarded|deemed|classified|categori[sz]ed|designated|treated) (?:as|to be)\b"
    r"|\bdoes (?:this|the|your) (?:ai )?(?:system|use case|application|service) "
    r"(?:qualify|fall (?:within|under)|count as|constitute)\b"
    r"|\b(?:is|are) (?:this|the|your) (?:ai )?(?:system|use|deployment|application|service|activity) "
    r"(?:subject to|covered by|regulated by|governed by|within the scope of)\b"
    r"|\b(?:are|is) (?:you|your (?:organi[sz]ation|company|team|business|entity))(?: an?| the)? "
    r"[^?.]{0,60}\b(?:under|within(?: the (?:meaning|definition|scope) of)?|according to|pursuant to|as defined (?:by|in)) (?:the )?"
    r"(?:law|act|regulation|decree|decision|statute|legislation)\b"
    r"|\b(?:high|medium|low|unacceptable)[- ]risk (?:ai )?(?:system|category|class|tier|level)\b"
    r"|\btheo (?:bạn|quý (?:vị|công ty)|anh|chị)\b"
    r"|\b(?:bạn|công ty|tổ chức) có (?:cho rằng|cho là|coi|xem|nhận định|đánh giá|phân loại)\b"
    r"|\bbạn có đồng ý\b"
    r"|\bxác nhận (?:rằng )?(?:kết luận|đánh giá|phân loại|mức rủi ro)\b"
    r"|\b(?:hệ thống|ứng dụng|dịch vụ) (?:này |của bạn )?(?:có |được )?(?:thuộc|nằm trong|rơi vào) (?:phạm vi|diện|nhóm)\b"
    r"|\b(?:bạn|công ty|tổ chức) (?:có phải là|là) [^?.]{0,60}\b"
    r"(?:theo|căn cứ|trong phạm vi|được định nghĩa (?:bởi|trong)) (?:luật|nghị định|quy định|thông tư|pháp luật)\b",
    re.IGNORECASE,
)

# shortcut: counts copied words, so a fully paraphrased legal test passes; add the reviewed example above.
_RESTATED_LAW_WORDS = 8


def _restates_legal_text(question: str, legal_texts: tuple[str, ...]) -> bool:
    """Business purpose: Detect a customer question that only repeats the legal test back to the customer.

    Business rules:
    - A run of _RESTATED_LAW_WORDS consecutive words copied from an anchored condition or criterion
      asks the customer to decide that element, which is the assessor's job.

    Execution flow:
    1. Normalize both texts to case-folded words.
    2. Find the longest run of consecutive words each anchor shares with the question.

    Failure cases:
    - Without anchor text nothing matches; short shared terms remain allowed.

    Side effects:
    - None: pure text comparison.
    """

    asked, *anchors = (
        _TOKEN_RE.findall(unicodedata.normalize("NFC", text).casefold()) for text in (question, *legal_texts)
    )
    return any(
        SequenceMatcher(None, asked, anchor, autojunk=False).find_longest_match().size >= _RESTATED_LAW_WORDS
        for anchor in anchors
    )


# This exact prefix is authored in the reviewed catalog, never in a tool argument.
CATALOG_EVIDENCE_GUIDANCE_PREFIX = "Phân định chứng cứ và HITL: "


def evaluate_hitl_necessity(
    *,
    question: str,
    unresolved_fact: str,
    decision_impact: list[str] | tuple[str, ...] = (),
    resolution_attempts: list[str] | tuple[str, ...] = (),
    accepted_facts: list[dict[str, Any]] = (),
    fact_needs: list[dict[str, Any]] | None = None,
    accepted_evidence: list[dict[str, Any]] = (),
    criterion_ids: list[str] | None = None,
    condition_ref: dict[str, Any] | None = None,
    repository_view: dict[str, Any] | None = None,
    pinned_commit: str | None = None,
    expected_case_revision: int | None = None,
    assessment_rule_id: str = "",
    authoritative_anchors: tuple[str, ...] = (),
    skip_duplicate_check: bool = False,
    require_material_impact: bool = False,
) -> HITLNecessityResult:
    """Business purpose: Determine whether a proposed human request is truly necessary
    before interrupting execution (Task 01).

    Business rules:
    - Evaluates four dimensions: (1) existing accepted facts / resolved FactNeeds,
      (2) repository observability (including structural source/symbol evidence),
      (3) materiality to an anchored criterion or applicability condition, and
      (4) material & unresolved external facts.
    - Reviewed catalog rules require an investigated, single-anchor question with contrasting outcomes.
    - Root owns applicability, compliance, and risk judgments. A decisive, answerable
      missing intended-use fact or operational setting can qualify after investigation when its
      topic matches the pinned anchor. Keep bulk requests and unrelated deployment questions out.
    - License HITL requires a named component, factual provenance or terms, and distinct outcomes.

    Execution flow:
    1. Check materiality (must anchor to a criterion/condition with non-trivial decision_impact).
    2. Reject questions that delegate an audit judgment to the customer, including ones that copy the
       anchored legal condition or criterion back to them.
    3. Reject outside-scope requests and check repository observability against scoped evidence.
    4. Check already-established facts via canonical proposition identity + lexical overlap.
    5. Otherwise allow native HITL.

    Failure cases:
    - Outside-scope, delegated, non-material, repo-observable, and duplicate requests are refused.

    Side effects:
    - None: pure necessity evaluation.
    """
    impact_text = " ".join(str(x) for x in decision_impact).strip().lower()
    if (not criterion_ids and not condition_ref) or not impact_text or any(
        m in impact_text for m in _NON_MATERIAL_IMPACT_MARKERS
    ):
        return HITLNecessityResult(
            allow_hitl=False,
            disposition="CONTINUE_ASSESSMENT",
            code="NON_MATERIAL_HUMAN_REQUEST",
            reason="Human request lacks material impact on an anchored criterion or applicability condition.",
        )

    # Legal anchors can mention outside duties. Classify the words the customer is asked to answer.
    normalized_question = " ".join(unicodedata.normalize("NFC", question).split())
    if (
        _AUDIT_JUDGMENT_QUESTION.search(normalized_question)
        or _JUDGMENT_ELICITING_QUESTION.search(normalized_question)
        or re.search(r"(?:legally required|statutory|legal minimum).{0,45}(?:retention|period)|"
                     r"(?:theo luật|pháp luật quy định).{0,50}(?:lưu|bao lâu)|"
                     r"(?:lưu|bao lâu).{0,50}(?:theo luật|theo quy định pháp luật)", normalized_question, re.I)
        or _restates_legal_text(question, authoritative_anchors)
    ):
        return HITLNecessityResult(
            allow_hitl=False,
            disposition="INVESTIGATE_FURTHER",
            code="AUDIT_JUDGMENT_REQUIRES_ROOT",
            reason=(
                "Root must determine applicability, compliance and risk from pinned law and evidence; the "
                "customer is never asked to judge their own system and rewording this question does not help. "
                "Decide the element yourself from what the system does in the repository (product purpose, users, "
                "inputs, outputs and downstream actions) and accepted business facts, then record "
                "ESTABLISHED or REFUTED with that evidence. Ask only for a plain business fact the repository "
                "cannot show, in everyday words. Never presume an answerable material business fact."
            ),
        )

    # Require distinct outcomes for the effective setting before allowing a
    # deployment question. Source controls and legal thresholds stay with Root.
    effective_retention = (
        assessment_rule_id.endswith(":check-system-log-retention")
        and set(criterion_ids or ()) == {"system-log-effective-retention"}
        and not condition_ref
    )
    auditability = assessment_rule_id.endswith(":check-auditability") and not condition_ref
    anchors = set(criterion_ids or ())
    deployment_question = bool(_DEPLOYMENT_QUESTION.search(normalized_question))
    # Production geography is an operator fact even when a schema is in the repository.
    # Require a matching storage anchor, never infer a market from a hosting location.
    external_fact_question = bool(
        re.search(r"môi trường sản xuất.{0,80}cơ sở dữ liệu.{0,90}đặt tại (?:quốc gia|vùng|đâu)"
                  r"|which country hosts the production database", normalized_question, re.IGNORECASE)
        and any(re.search(r"storage|stored|hosting|lưu trữ|máy chủ", text, re.IGNORECASE)
                for text in authoritative_anchors)
    )
    if external_fact_question:
        require_material_impact = True
    if effective_retention:
        external_fact_question = bool(_LOG_RETENTION_QUESTION.search(normalized_question)) and (
            deployment_question or bool(authoritative_anchors)
        )
    elif auditability:
        # The development and operation evidence cannot substitute for one another.
        external_fact_question = (
            anchors == {"development-traceability"}
            and not deployment_question
            and bool(_EXTERNAL_CI_QUESTION.search(normalized_question))
            and bool(_CI_RECORD_QUESTION.search(normalized_question))
        ) or (
            anchors == {"operation-auditability"}
            and deployment_question
            and bool(_OPERATION_RECORD_QUESTION.search(normalized_question))
        )
    ai_security = assessment_rule_id.endswith(":check-ai-security-controls") and not condition_ref
    if ai_security:
        # The legal basis and source controls stay with Root. Only a concrete
        # safeguard on the same application path can justify external HITL.
        external_fact_question = (
            anchors == {"ai-security-effective-controls"}
            and deployment_question
            and bool(_AI_CONTROL_QUESTION.search(normalized_question))
            and bool(_AI_PATH_QUESTION.search(normalized_question))
        )
    licensing = assessment_rule_id.endswith(":check-ip-compliance") and not condition_ref
    if licensing:
        # Ask for the actual provenance or terms. Compatibility and infringement
        # remain judgments based on those terms and the evidenced distribution.
        external_fact_question = (
            anchors in ({"third-party-license-compatibility"}, {"attribution-and-license-terms"})
            and not deployment_question
            and bool(_LICENSE_COMPONENT.search(normalized_question))
            and bool(_LICENSE_FACT_QUESTION.search(normalized_question))
            and not _LICENSE_JUDGMENT_QUESTION.search(normalized_question)
        )
    scoped_exception = effective_retention or auditability or ai_security or licensing
    # A territorial scope question must be reachable even for a specialist rule.
    # Never use this route to ask for a statutory threshold or a source finding.
    if (condition_ref and not anchors and deployment_question
            and condition_ref.get("kind") in ("OPERATIVE_SCOPE", "APPLICABILITY_CONDITION")
            and _SERVICE_TERRITORY.search(normalized_question)
            and any(_SERVICE_TERRITORY.search(text) for text in authoritative_anchors)):
        external_fact_question = True
        require_material_impact = True
    # Keep specialist constraints for the whole log rule, including its legal and source criteria.
    internal_erasure = bool(_INTERNAL_ERASURE.search(normalized_question))
    if (not scoped_exception and not assessment_rule_id.endswith(":check-system-log-retention")
            and (deployment_question or internal_erasure)
            and any(topic.search(normalized_question) and any(topic.search(text) for text in authoritative_anchors)
                    for topic in _OPERATOR_TOPICS)):
        external_fact_question = True
        require_material_impact = True
    # "In production" can qualify a customer-facing workflow, not just a technical setting.
    # Keep one pinned anchor, actual attempts and two distinct impacts mandatory for this route.
    if not scoped_exception and authoritative_anchors and deployment_question and re.search(
        r"who (?:uses|reviews|receives)|what (?:purpose|decision)|how are users informed|"
        r"ai (?:sử dụng|xem xét|nhận kết quả)|để làm gì|mục đích sử dụng|"
        r"người dùng (?:có )?(?:được thông báo|nhận biết|nhìn thấy)",
        normalized_question, re.IGNORECASE,
    ):
        external_fact_question = True
        require_material_impact = True
    if require_material_impact or scoped_exception:
        # The catalog opts into structured impacts without widening the existing
        # deployment scope exception or granting authority to the answer.
        expected_outcomes = ("ESTABLISHED", "REFUTED") if condition_ref else ("MET", "NOT_MET")
        first, second = expected_outcomes
        anchor_count = len(anchors) + bool(condition_ref)
        consequences = {}
        for impact in decision_impact:
            outcome, _, consequence = impact.partition(":")
            if consequence.strip():
                consequences[outcome.strip().upper()] = consequence.strip().casefold()
        if (
            (scoped_exception and not external_fact_question)
            or (require_material_impact and (anchor_count != 1 or not authoritative_anchors))
            or not any(attempt.strip() for attempt in resolution_attempts)
            or not set(expected_outcomes) <= consequences.keys()
            or consequences[first] == consequences[second]
        ):
            return HITLNecessityResult(
                allow_hitl=False,
                disposition="CONTINUE_ASSESSMENT",
                code="NON_MATERIAL_HUMAN_REQUEST",
                reason=(
                    # A transport rejection supplies no negative observation about the operator.
                    "This rejection supplies no evidence. Check the pinned decisionBinding and resolution_attempts. "
                    "If still material, retry one exact anchor with a decision_impact object using distinct effects "
                    f"({first}: supporting consequence, {second}: contrary consequence). Never infer an answer."
                ),
            )

    # Classify the requested action, not incidental words in the agent-authored fact label.
    if _OUTSIDE_REPOSITORY_QUESTION.search(normalized_question) or (
        (deployment_question or internal_erasure) and not external_fact_question
    ):
        return HITLNecessityResult(
            allow_hitl=False,
            disposition="CONTINUE_ASSESSMENT",
            code="OUTSIDE_REPOSITORY_ASSESSMENT_SCOPE",
            reason=(
                "Assess the pinned implementation and accepted facts. Keep external operating events outside "
                "the finding scope unless a concrete control matches the pinned anchor. Decide what the repository shows, "
                "preserve any material verification boundary, and continue with the other criteria. "
                "Ask only for decisive missing product or operating facts tied to this anchor."
            ),
        )

    if not external_fact_question and is_repository_observable_question(question, unresolved_fact, resolution_attempts):
        return HITLNecessityResult(
            allow_hitl=False,
            disposition="INVESTIGATE_FURTHER",
            code="REPOSITORY_OBSERVABLE_FACT_REQUIRES_INVESTIGATION",
            reason=(
                "Trace the pinned implementation from entrypoint to the consequential effect. "
                "Check the final writer, authorization, approval gates, branch configuration and bypasses. "
                "Ask only for a missing non-repository business fact when it would change the result."
            ),
        )

    # A matching purpose or an unrelated repository excerpt cannot establish
    # an external operational fact. Evaluate accepted answers through the
    # canonical lookup for eligible intended-use questions.
    combined = f"{question} {unresolved_fact}".strip()
    category = classify_fact_category(combined)

    # Bind SEARCH_COVERAGE to BOTH pinned_commit AND the actual unresolved proposition
    # so unrelated search coverage (e.g. auth search) cannot suppress HITL for another domain (e.g. biometric).
    # Ignore schema keys, generic software vocabulary and agent-authored
    # fallback reasons. Only actual search terms and inspected source paths
    # can retrieve a relevant coverage candidate; one shared word is insufficient.
    generic_terms = {
        "system", "application", "software", "repository", "source", "code",
        "function", "implementation", "data", "file", "search", "query",
        "scope", "path", "whether", "process", "processing", "used",
    }
    prop_tokens = _normalized_tokens(combined) - generic_terms
    anchor_tokens = [
        _normalized_tokens(text) - generic_terms
        for text in authoritative_anchors if text.strip()
    ]

    def _coverage_matches_proposition(ev: dict[str, Any]) -> bool:
        """Business purpose: Verify that a SEARCH_COVERAGE artifact is complete and bound to the unresolved proposition.

        Business rules:
        - Requires accepted SEARCH_COVERAGE at the pinned repositoryCommit with no knownGaps or truncated queries.
        - Requires relevant actual searches to overlap both the unresolved proposition and an authoritative criterion/condition.
        - Lexical relevance never establishes an external fact or proves a legal conclusion.

        Execution flow:
        1. Validate evidence type, acceptance state, pinned commit, and completeness flags.
        2. Compare normalized coverage tokens against the unresolved proposition tokens.

        Failure cases:
        - Returns False for stale, incomplete, truncated, or unrelated search coverage.

        Side effects:
        - None: pure predicate helper.
        """
        if not isinstance(ev, dict) or ev.get("type") != "SEARCH_COVERAGE":
            return False
        if ev.get("state") != "ACCEPTED" or not pinned_commit or ev.get("repositoryCommit") != pinned_commit:
            return False
        payload = ev.get("payload")
        if not isinstance(payload, dict) or payload.get("knownGaps") != []:
            return False
        queries = payload.get("queries")
        if not isinstance(queries, list) or any(
            not isinstance(q, dict) or q.get("truncated") is not False for q in queries
        ):
            return False
        terms = [
            str(q.get("query") or q.get("pattern") or "") for q in queries
        ]
        terms.extend(str(p) for p in (payload.get("inspectedEntryPoints") or []) if isinstance(p, str))
        terms.extend(
            str(f.get("path") or "") for f in (payload.get("directSourceFallbacks") or [])
            if isinstance(f, dict)
        )
        cov_tokens = _normalized_tokens(re.sub(r"[_/.-]+", " ", " ".join(terms))) - generic_terms
        shared = prop_tokens & cov_tokens
        # A coverage artifact without a known legal anchor is only search
        # history. Match the same meaningful terms against that anchor as well.
        return (
            len(shared) >= 2
            and len(shared) / max(1, len(prop_tokens)) >= 0.5
            and any(len(shared & anchor) >= 2 for anchor in anchor_tokens)
        )

    has_complete_coverage = (
        isinstance(repository_view, dict)
        and repository_view.get("coverageLimited") is False
        and any(_coverage_matches_proposition(ev) for ev in accepted_evidence)
    )
    _EXTERNAL_ONLY_MARKERS = (
        "deployed in production", "external customer", "commercial", "hiring",
        "third-party", "audit certificate", "operator", "company", "organization",
        "supervisory authority", "regulatory authority", "impact assessment", "dpia",
    )
    if (
        has_complete_coverage
        and not external_fact_question
        and category == FACT_CATEGORIES["TECHNICAL"]
        and not any(m in combined.lower() for m in _EXTERNAL_ONLY_MARKERS)
    ):
        return HITLNecessityResult(
            allow_hitl=False,
            disposition="CONTINUE_ASSESSMENT",
            code="REPOSITORY_OBSERVABLE_FACT_REQUIRES_INVESTIGATION",
            reason=(
                "Relevant bounded SEARCH_COVERAGE on the pinned repository supports technical investigation; "
                "evaluate its actual scope against the legal condition before deciding. Do not infer external "
                "operations or a refuted condition merely from absence."
            ),
        )

    if not skip_duplicate_check:
        match = find_matching_accepted_fact(
            f"{question} {unresolved_fact}",
            list(accepted_facts),
            fact_needs,
            expected_case_revision=expected_case_revision,
        )
        if match and match.record_id:
            return HITLNecessityResult(
                allow_hitl=False,
                disposition="AUTO_ACCEPT",
                code="DUPLICATE_FACT_ALREADY_ACCEPTED",
                reason="An equivalent ACCEPTED fact or resolved FactNeed already establishes this proposition.",
                matched_fact=match,
            )

    return HITLNecessityResult(
        allow_hitl=True,
        disposition="ASK_HUMAN",
        code="HITL_REQUIRED",
        reason="Material external fact is unresolved and not observable in the repository.",
    )
