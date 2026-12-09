"""Deterministic, config-driven relevance scoring for legal discovery candidates (no LLM)."""

from __future__ import annotations

import json
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import unquote

from tools.legal.discovery.models import RawCandidate

REASON_EXCLUDED_TYPE = "excluded-type"
REASON_TYPE_NOT_ALLOWED = "type-not-allowed"
REASON_ISSUING_BODY = "issuing-body"


def normalize_text(value: str) -> str:
    """Business purpose: Put titles, keywords and document types in one comparable form so a law is found whether
    or not its source wrote Vietnamese diacritics.

    Business rules:
    - Matching is case-insensitive and diacritic-insensitive; đ and Đ fold to d.
    - Whitespace runs collapse to one space so line breaks in a feed title never hide a phrase.

    Execution flow:
    1. Fold đ/Đ, decompose to NFD and drop combining marks.
    2. Casefold, collapse whitespace and trim.

    Failure cases:
    - None raised; an empty string normalizes to an empty string.

    Side effects:
    - Pure: no I/O, persistence or network.
    """
    decomposed = unicodedata.normalize("NFD", value.replace("đ", "d").replace("Đ", "D"))
    stripped = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    return re.sub(r"\s+", " ", stripped.casefold()).strip()


def _phrase_pattern(phrase: str) -> re.Pattern[str]:
    """Business purpose: Turn a configured keyword into a whole-phrase matcher so a short keyword cannot fire
    inside an unrelated longer word.

    Business rules:
    - The phrase is matched after normalization and only at word boundaries (letters and digits).

    Execution flow:
    1. Normalize and escape the phrase.
    2. Wrap it in negative look-around for adjacent letters or digits and compile it.

    Failure cases:
    - None raised; an empty phrase compiles to a pattern that matches only empty boundaries.

    Side effects:
    - Pure: no I/O, persistence or network.
    """
    return re.compile(rf"(?<![a-z0-9]){re.escape(normalize_text(phrase))}(?![a-z0-9])")


@dataclass(frozen=True)
class RelevanceResult:
    """Score in 0..1, the reasons that produced it, and whether the candidate should reach admin review."""

    score: float
    reasons: tuple[str, ...]
    passed: bool


@dataclass(frozen=True)
class BackfillSettings:
    """How a VBPL backfill batch behaves: what to leave out, how many gateway reads per batch, when to give up."""

    excluded_number_suffixes: frozenset[str]
    max_gateway_reads: int
    max_consecutive_failures: int


DEFAULT_BACKFILL_SETTINGS = BackfillSettings(frozenset({"UBND", "HDND"}), 100, 10)


@dataclass(frozen=True)
class _KeywordGroup:
    name: str
    weight: float
    patterns: tuple[re.Pattern[str], ...]


class RelevanceFilter:
    """Scores candidates against keyword groups, document-type rules and issuing-body hints from config."""

    def __init__(self, config: dict[str, Any]) -> None:
        self._threshold = _require_number(config, "threshold")
        groups = config.get("keywordGroups")
        if not isinstance(groups, dict) or not groups:
            raise ValueError("relevance config requires a non-empty keywordGroups")
        self._groups = tuple(
            _KeywordGroup(
                name=name,
                weight=_require_number(group, "weight", where=f"keywordGroups.{name}"),
                patterns=tuple(_phrase_pattern(word) for word in _require_list(group, "keywords", where=name)),
            )
            for name, group in groups.items()
        )
        types = config.get("documentTypes")
        if not isinstance(types, dict):
            raise ValueError("relevance config requires documentTypes")
        self._allowed_types = tuple(normalize_text(t) for t in _require_list(types, "allowed", where="documentTypes"))
        self._excluded_types = tuple(normalize_text(t) for t in _require_list(types, "excluded", where="documentTypes"))
        self.backfill = _read_backfill(config.get("backfill"))
        bodies = config.get("issuingBodies") or {}
        self._body_weight = float(bodies.get("weight", 0.0))
        self._body_codes = frozenset(str(code).upper() for code in bodies.get("codes", []))
        self._body_names = tuple(normalize_text(name) for name in bodies.get("names", []))

    @classmethod
    def from_file(cls, path: Path) -> RelevanceFilter:
        """Business purpose: Load the deploy-time relevance vocabulary that decides which new laws reach admin review.

        Business rules:
        - The config is the only place the vocabulary lives; the product owner edits it without code changes.
        - A config missing the threshold, keyword groups or document-type rules is rejected, never defaulted.

        Execution flow:
        1. Read and parse the JSON file.
        2. Validate the required sections and numeric weights.
        3. Pre-compile accent-insensitive whole-phrase patterns for every keyword.

        Failure cases:
        - Missing file, invalid JSON or a missing/ill-typed required key raises ValueError or OSError, so the
          worker fails the job instead of silently proposing everything or nothing.

        Side effects:
        - Reads one file; no writes, network or persistence.
        """
        return cls(json.loads(Path(path).read_text(encoding="utf-8")))

    def evaluate(self, candidate: RawCandidate) -> RelevanceResult:
        """Business purpose: Decide whether a newly published document is relevant enough for an administrator to review.

        Business rules:
        - Score is the sum of matched keyword-group weights plus a small issuing-body hint, capped at 1.0; the
          issuing-body hint alone can never reach the threshold.
        - A document type on the excluded list (consolidated texts) or outside the allowed list is never passed,
          whatever its topic; an unknown type is not penalised.
        - Matching ignores case and diacritics, on whole phrases only.

        Execution flow:
        1. Normalize the title and test every keyword group, collecting matched group names.
        2. Add the issuing-body hint from the document-number suffix or the issuing-body name.
        3. Apply the document-type gates, then compare the capped score with the threshold.

        Failure cases:
        - None raised: a candidate that fails the gates or threshold returns passed=False with its reasons.

        Side effects:
        - Pure: no I/O, persistence or network.
        """
        title = normalize_text(candidate.title)
        matched = sorted(group.name for group in self._groups if any(p.search(title) for p in group.patterns))
        score = sum(group.weight for group in self._groups if group.name in matched)
        reasons = list(matched)
        if self._body_weight and self._matches_issuing_body(candidate):
            score += self._body_weight
            reasons.append(REASON_ISSUING_BODY)
        score = round(min(score, 1.0), 4)

        gate_reason = self._type_gate(candidate.document_type)
        if gate_reason:
            reasons.append(gate_reason)
        return RelevanceResult(score=score, reasons=tuple(reasons), passed=gate_reason is None and score >= self._threshold)

    def matches_slug(self, slug: str) -> bool:
        """Business purpose: Decide from a document's web address alone whether its subject is one we track, so the
        VBPL backfill only asks the source for documents that can matter.

        Business rules:
        - The slug is the title written without accents and with dashes; it is read as ordinary words, so the same
          accent-insensitive whole-phrase keyword groups apply. Only keyword groups count (no type or body rules).
        - Percent-encoded characters are decoded first; a keyword inside a longer word does not match.

        Execution flow:
        1. Decode the slug, turn dashes and underscores into spaces and normalize it.
        2. Test every keyword group's phrases.

        Failure cases:
        - None raised; a slug with no tracked subject simply returns False.

        Side effects:
        - Pure: no I/O, persistence or network.
        """
        text = normalize_text(unquote(slug).replace("-", " ").replace("_", " "))
        return any(pattern.search(text) for group in self._groups for pattern in group.patterns)

    def _type_gate(self, document_type: str | None) -> str | None:
        """Business purpose: Keep documents that are not new normative law (for example consolidated texts) out of
        the admin review queue however well their topic matches.

        Business rules:
        - A type containing an excluded phrase is rejected with `excluded-type`.
        - When an allowed list exists, a known type outside it is rejected with `type-not-allowed`.
        - An unknown (empty) type is never penalised, because a source may not state one.

        Execution flow:
        1. Return no gate for an unknown type.
        2. Normalize the type and check the excluded phrases, then the allowed list.

        Failure cases:
        - None raised; the rejection is returned as a reason string for the caller to record.

        Side effects:
        - Pure: no I/O, persistence or network.
        """
        if not document_type:
            return None
        normalized = normalize_text(document_type)
        if any(excluded in normalized for excluded in self._excluded_types):
            return REASON_EXCLUDED_TYPE
        if self._allowed_types and normalized not in self._allowed_types:
            return REASON_TYPE_NOT_ALLOWED
        return None

    def _matches_issuing_body(self, candidate: RawCandidate) -> bool:
        """Business purpose: Give a small relevance hint to documents issued by bodies of interest, using the
        number suffix because the Công báo feed states no issuing body.

        Business rules:
        - A configured body code appearing as a segment of the document number (for example `BKHCN` in
          `05-2026-TT-BKHCN`) counts as a match.
        - A configured body name contained in the issuing-body text also counts.
        - The hint is only a weight; it can never pass a candidate alone.

        Execution flow:
        1. Split the normalized document number into segments and intersect with the configured codes.
        2. Otherwise compare the normalized issuing-body text with the configured names.

        Failure cases:
        - None raised; missing number or body text simply yields no match.

        Side effects:
        - Pure: no I/O, persistence or network.
        """
        if candidate.document_number:
            tokens = {token.upper() for token in re.split(r"[^A-Za-z0-9]+", normalize_text(candidate.document_number)) if token}
            if tokens & self._body_codes:
                return True
        if candidate.issuing_body:
            body = normalize_text(candidate.issuing_body)
            return any(name in body for name in self._body_names)
        return False


def _require_number(container: dict[str, Any], key: str, *, where: str = "relevance config") -> float:
    """Business purpose: Refuse a relevance config whose weights or threshold are not numbers, so the filter
    never silently scores everything as zero or one.

    Business rules:
    - The value must be a real number; booleans are rejected even though Python treats them as ints.

    Execution flow:
    1. Read the key from the section.
    2. Reject non-numeric values, otherwise return a float.

    Failure cases:
    - Raises ValueError naming the section and key, which fails the discovery job before any network call.

    Side effects:
    - Pure: no I/O, persistence or network.
    """
    value = container.get(key)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{where} requires a numeric {key}")
    return float(value)


def _require_list(container: dict[str, Any], key: str, *, where: str) -> list[str]:
    """Business purpose: Refuse a relevance config whose keyword or document-type lists are malformed, so a
    typo cannot quietly disable a topic.

    Business rules:
    - The value must be a list and every entry must be a string.

    Execution flow:
    1. Read the key from the section.
    2. Reject anything that is not a list of strings, otherwise return it.

    Failure cases:
    - Raises ValueError naming the section and key, which fails the discovery job before any network call.

    Side effects:
    - Pure: no I/O, persistence or network.
    """
    value = container.get(key)
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise ValueError(f"{where} requires a list of strings for {key}")
    return value


def _read_backfill(section: Any) -> BackfillSettings:
    """Business purpose: Read the backfill settings from config, refusing malformed values so a typo cannot make the
    scan unbounded or skip nothing.

    Business rules:
    - A missing section means the defaults; a present one must hold a list of suffix strings and positive integers.
    - Suffixes are compared in upper case without accents (`HDND` for `HĐND`).

    Execution flow:
    1. Return the defaults for a missing section.
    2. Validate the three keys and build the settings.

    Failure cases:
    - Raises ValueError naming the key, which fails the discovery job before any network call.

    Side effects:
    - Pure: no I/O, persistence or network.
    """
    if section is None:
        return DEFAULT_BACKFILL_SETTINGS
    if not isinstance(section, dict):
        raise ValueError("relevance config backfill must be an object")
    suffixes = _require_list(section, "excludedNumberSuffixes", where="backfill")
    limits: dict[str, int] = {}
    for key in ("maxGatewayReads", "maxConsecutiveFailures"):
        value = section.get(key)
        if isinstance(value, bool) or not isinstance(value, int) or value < 1:
            raise ValueError(f"relevance config backfill requires a positive integer {key}")
        limits[key] = value
    return BackfillSettings(
        frozenset(normalize_text(suffix).upper() for suffix in suffixes),
        limits["maxGatewayReads"],
        limits["maxConsecutiveFailures"],
    )
