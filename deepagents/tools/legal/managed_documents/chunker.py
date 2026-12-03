"""Split extracted text into addressable chunks using a configured structure profile.

The heading vocabulary of every profile lives in ``config/legal_structure_profiles.json``; this
module only applies the patterns it is given. Legacy locators remain retrieval/provenance addresses.
Canonical legal hierarchy and semantic accounting use the derived document AST and Agent claim graph.

Article-profile chunks follow the deepest recognized Article–Clause–Point level. Source pages remain
the lossless record: unclassified preamble and structural headings are not given legal chunk locators.
Repeated provision locators keep distinct text under ``::dup-N``; oversized chunks are bounded with
``::part-N`` while retaining their source hashes and hierarchy metadata.
"""

from __future__ import annotations

import json
import re
import unicodedata
from dataclasses import dataclass, field
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
from typing import Any

PROFILE_AUTO = "AUTO"
PROFILE_PARAGRAPHS = "PARAGRAPHS"
CONFIG_PATH = Path(__file__).resolve().parents[3] / "config" / "legal_structure_profiles.json"
LOCATOR_SEPARATOR = "::"
FRONT_MATTER_LOCATOR = "front-matter"
MAX_CHUNKS = 20000  # the API contract refuses more
_SPACES = re.compile(r"[ \t]+")
_LEGAL_PROVISION_PREFIX = re.compile(
    r"^(?:ĐIỀU|KHOẢN|ĐIỂM|CHƯƠNG|MỤC|PHẦN|PHỤ\s+LỤC|ARTICLE|CLAUSE|POINT|CHAPTER|SECTION|ANNEX)\b"
    r"|^\d+[.)]\s|^[A-ZĐ]+[.)]\s",
    re.IGNORECASE,
)


def _page_edge_skeleton(text: str) -> str | None:
    """Business purpose: Normalize a page-edge line to detect repeating running headers/footers across pages.

    Business rules:
    - Strip leading or trailing standalone page-number tokens (1-4 digits) without hardcoding header text.
    - Exclude purely numeric lines and legal provision headings/items.
    - Exclude lines that end like a sentence or list item (period, colon, semicolon, comma): a running header is a title, so such a line is body text that merely sits at a page edge.
    Execution flow:
    1. Uppercase and collapse whitespace for stable cross-page comparison.
    2. Strip leading/trailing page numbers and return the skeleton if non-provision.
    Failure cases:
    - Empty, numeric-only, or provision-prefixed lines return None.
    Side effects:
    - None: pure string normalization.
    """
    normalized = " ".join(unicodedata.normalize("NFC", text).upper().split())
    if (
        not normalized
        or re.fullmatch(r"\d{1,4}", normalized)
        or _LEGAL_PROVISION_PREFIX.match(normalized)
        or normalized.endswith((".", ":", ";", ","))
    ):
        return None
    skeleton = re.sub(r"^(?:\d{1,4}\s+)|(?:\s+\d{1,4})$", "", normalized).strip()
    if not skeleton or re.fullmatch(r"\d{1,4}", skeleton) or _LEGAL_PROVISION_PREFIX.match(skeleton):
        return None
    return skeleton


class UnknownStructureProfile(ValueError):
    pass


@dataclass(frozen=True)
class Line:
    text: str
    page: int | None


@dataclass
class Chunk:
    locator: str
    lines: list[Line]
    hierarchy: dict[str, Any] = field(default_factory=dict)

    @property
    def content(self) -> str:
        """Business purpose: Expose the source text assigned to one structural chunk for API validation and retrieval.

        Business rules:
        - Stored line order is preserved and line boundaries are represented with newline separators.
        - Leading and trailing whitespace around the combined chunk is removed; the property does not add or infer legal text.

        Execution flow:
        1. Join the chunk's line text in source order.
        2. Trim the combined text and return it.

        Failure cases:
        - An empty line list returns an empty string; malformed line entries propagate ordinary attribute errors.

        Side effects:
        - None: the property reads the chunk lines without mutating them.
        """
        return "\n".join(line.text for line in self.lines).strip()

    @property
    def pages(self) -> tuple[int | None, int | None]:
        """Business purpose: Report the source-page range represented by one chunk for citation and review metadata.

        Business rules:
        - Only non-null page numbers contribute to the range; the range is not a claim that every intervening page has text.
        - Chunks with no page provenance return `(None, None)` rather than an invented page.

        Execution flow:
        1. Collect the line page numbers that are present.
        2. Return their minimum and maximum, or two null values when none are known.

        Failure cases:
        - No page numbers is a valid provenance state; incomparable malformed values propagate Python's comparison error.

        Side effects:
        - None: page metadata is read from the chunk's lines only.
        """
        numbers = [line.page for line in self.lines if line.page is not None]
        return (min(numbers), max(numbers)) if numbers else (None, None)


@dataclass(frozen=True)
class ChunkingResult:
    profile: str
    chunks: list[dict[str, Any]]
    front_matter_characters: int


@lru_cache(maxsize=1)
def load_profiles() -> dict[str, Any]:
    """Business purpose: Load the configured legal-document structure profiles used to choose chunk boundaries and locators.

    Business rules:
    - The JSON profile file is the source of supported profile names, patterns, ordering, and chunk limits.
    - The module caches one parsed mapping; callers must treat it as shared configuration rather than a per-call copy.

    Execution flow:
    1. Read the configured JSON file as UTF-8 on the first call.
    2. Parse and return the profile mapping, reusing the cached value on later calls.

    Failure cases:
    - Missing, unreadable, or malformed configuration propagates the underlying filesystem or JSON parsing error.

    Side effects:
    - Reads the local structure-profile file once per process cache lifetime; it does not modify the file.
    """
    return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))


def sha256_ref(content: str) -> str:
    """Business purpose: Produce the content digest stored with legal-source chunks and extraction text.

    Business rules:
    - The supplied string is encoded as UTF-8 and the returned digest uses the `sha256:` scheme prefix.
    - The helper hashes exact input text; canonicalization and source-boundary choices belong to the caller.

    Execution flow:
    1. Encode the text as UTF-8.
    2. Calculate SHA-256 and return its hexadecimal digest with the scheme prefix.

    Failure cases:
    - Encoding errors propagate rather than yielding a fabricated hash.

    Side effects:
    - None: hashing is local and does not alter or persist the text.
    """
    return f"sha256:{sha256(content.encode('utf-8')).hexdigest()}"


def to_lines(pages: list[str], *, strip_markdown_markers: bool = False) -> list[Line]:
    """Convert extracted pages into non-empty, whitespace-normalised source lines.

    Business purpose: Prepare extracted legal-source text for deterministic chunking while retaining page provenance when page boundaries exist.

    Business rules:
    - Runs of spaces and tabs collapse to one space, surrounding whitespace is removed, and empty lines are omitted.
    - Page numbers are attached only when the input contains more than one page; optional Markdown heading markers are removed before storage.

    Execution flow:
    1. Determine whether the source has multiple pages for page attribution.
    2. Walk each page and physical line in input order, normalize whitespace, and optionally strip Markdown heading markers.
    3. Return only non-empty lines with their 1-based page when available.

    Failure cases:
    - Empty page text produces no lines; malformed page values propagate ordinary string-operation errors.

    Side effects:
    - None: normalized Line objects are created in memory and the extracted pages are not changed.
    """
    paged = len(pages) > 1
    page_lines_list: list[list[str]] = []
    edge_hits: dict[str, set[int]] = {}
    for index, page in enumerate(pages):
        page_texts: list[str] = []
        for raw in page.split("\n"):
            text = _SPACES.sub(" ", raw).strip()
            if strip_markdown_markers:
                text = re.sub(r"^#{1,6}\s+", "", text)
            if text:
                page_texts.append(text)
        page_lines_list.append(page_texts)
        if paged and page_texts:
            for edge_text in (page_texts[0], page_texts[-1]):
                skeleton = _page_edge_skeleton(edge_text)
                if skeleton:
                    edge_hits.setdefault(skeleton, set()).add(index)
    # A running header or footer repeats on most pages; a phrase repeated on a few pages is content.
    minimum_pages = max(2, (len(pages) + 1) // 2)
    repeating_skeletons = {s for s, page_indices in edge_hits.items() if len(page_indices) >= minimum_pages}
    lines: list[Line] = []
    for index, page_texts in enumerate(page_lines_list, start=1):
        last_idx = len(page_texts) - 1
        for pos, text in enumerate(page_texts):
            if paged and (pos == 0 or pos == last_idx):
                skeleton = _page_edge_skeleton(text)
                if skeleton and skeleton in repeating_skeletons:
                    continue
            lines.append(Line(text, index if paged else None))
    return lines


# --- profile: heading tree (chapter > article > clause) -------------------------------------------


def _compile(pattern: str) -> re.Pattern[str]:
    """Business purpose: Compile one profile-owned heading pattern using the case-insensitive matching rule shared by the chunker.

    Business rules:
    - The profile supplies the full regular expression; this helper adds no legal vocabulary or fallback pattern.
    - Matching is case-insensitive and otherwise preserves the profile's anchors and capture groups.

    Execution flow:
    1. Compile the supplied pattern with `re.IGNORECASE`.
    2. Return the compiled expression to the profile-specific chunking routine.

    Failure cases:
    - Invalid regular-expression syntax propagates `re.error` so the bad profile is not silently accepted.

    Side effects:
    - None: compilation creates an in-memory pattern object.
    """
    return re.compile(pattern, re.IGNORECASE)


def _signature_block_length(lines: list[Line], index: int, spec: dict[str, Any], boundaries: list[re.Pattern[str]]) -> int:
    """Return how many source lines form a signing block starting at `index`, or 0 when none does.

    Business purpose: Keep the signature of a promulgated text (an authority title and the signer's name) out of the last legal provision it follows.

    Business rules:
    - A signing block is one to `maxTitleLines` short upper-case lines without digits or closing punctuation (authority and role titles) followed by a person-name line.
    - A name line is two to five words that each start with a capital letter, is not entirely upper case, has no digits or sentence punctuation and stays within the profile's character limit.
    - The block must end the text: it is followed by nothing or by a structural heading (chapter, section, appendix or article). Anything else is body text, so wrapped words inside a sentence, a heading and its title, or a form field are never taken for a signature.
    - No institution or person is named in code or configuration; only the layout of a signing block is recognised.

    Execution flow:
    1. Count consecutive short upper-case title lines that are not themselves structural headings.
    2. Require a plausible person-name line right after them.
    3. Require the end of the text or a structural heading right after the name.
    4. Return the number of title lines plus the name line.

    Failure cases:
    - A missing title, implausible name or any other text after the name returns 0 so the text stays in its provision.

    Side effects:
    - None: pure inspection of source lines.
    """
    titles = 0
    max_titles = int(spec.get("maxTitleLines", 4))
    max_title_characters = int(spec.get("maxTitleCharacters", 60))
    while index + titles < len(lines) and titles < max_titles:
        text = lines[index + titles].text.strip()
        if (
            not text
            or len(text) > max_title_characters
            or text != text.upper()
            or text == text.lower()
            or any(ch.isdigit() for ch in text)
            or text.endswith((":", ";", ",", "."))
            or any(boundary.match(text) for boundary in boundaries)
        ):
            break
        titles += 1
    if titles == 0 or index + titles >= len(lines):
        return 0
    name = lines[index + titles].text.strip()
    low, high = spec.get("nameWordRange", [2, 5])
    words = name.split()
    if (
        len(name) > int(spec.get("maxNameCharacters", 40))
        or name == name.upper()
        or not low <= len(words) <= high
        or any(not word[:1].isupper() or any(ch.isdigit() or ch in ".,;:()" for ch in word) for word in words)
    ):
        return 0
    after = index + titles + 1
    if after < len(lines) and not any(boundary.match(lines[after].text.strip()) for boundary in boundaries):
        return 0
    return titles + 1


def _chunk_heading_tree(lines: list[Line], profile: dict[str, Any], *, retain_context_chunks: bool = False, leaf_only: bool = False) -> tuple[Chunk | None, list[Chunk], int]:
    """Return Article–Clause–Point chunks and the count of source text before the first Article.

    Business purpose: Build retrieval chunks from actual Article, Clause, and Point provisions while preserving source wording and hierarchy context.

    Business rules:
    - Heading patterns and locator prefixes come only from the selected structure profile.
    - A Clause opens only when its number is the next sequential clause; other numbered lines remain with their current provision.
    - Articles without Clauses produce Article chunks; Clauses with Points produce Point chunks, with Article and Clause lead-ins retained in hierarchy metadata.
    - Independently substantive Article or Clause text remains its own chunk; setup-only lead-ins remain exact citable context chunks, never independent duties.
    - Preamble and chapter heading lines remain in extracted source pages and do not become legal chunks; non-heading chapter introduction text is retained as explicitly unclassified content.
    - A signing-authority block (title lines plus signer name) after the last provision ends the Article and is not provision text.
    - A section (Mục) heading and its title end the open Article and are never body text of its last Clause or Point; an appendix (PHỤ LỤC) heading ends the Article too and the appendix body is retained as unclassified source, so appendix list items or table rows are never mistaken for provisions of the preceding Article. A wrapped cross-reference to an appendix (next line continues in lower case) is body text, not a heading.

    Execution flow:
    1. Compile the selected profile's Article, Clause, Point, and optional chapter, section and appendix patterns.
    2. Walk source lines in order, recording chapter metadata while excluding chapter and section heading lines from chunk bodies and closing the open Article at every section or appendix boundary.
    3. Assign Article, sequential Clause, and Point text to the deepest applicable chunk and attach parent lead-ins as hierarchy context.
    4. Retain non-heading chapter introduction text as unclassified, close all provisions, and report pre-Article source length.

    Failure cases:
    - Missing required profile keys or invalid configured patterns propagate errors; unrecognized lines stay attached to a provision or are explicitly marked unclassified.

    Side effects:
    - Mutates only in-memory chunk lists and hierarchy state; no source file or persisted legal-source record is changed.
    """
    levels = {level["name"]: level for level in profile["levels"]}
    chapter = levels.get("chapter")
    section = levels.get("section")
    appendix = levels.get("appendix")
    signature = levels.get("signature")
    article = levels["article"]
    clause = levels["clause"]
    point = levels.get("point")
    chapter_re = _compile(chapter["pattern"]) if chapter else None
    section_re = _compile(section["pattern"]) if section else None
    appendix_re = _compile(appendix["pattern"]) if appendix else None
    article_re = _compile(article["pattern"])
    boundary_res = [r for r in (chapter_re, section_re, appendix_re, article_re) if r is not None]
    clause_re = _compile(clause["pattern"])
    point_re = _compile(point["pattern"]) if point else None
    article_prefix, clause_prefix = article["locatorPrefix"], clause["locatorPrefix"]
    chunks: list[Chunk] = []
    front: list[Line] = []
    chapter_info: dict[str, Any] = {}
    chapter_intro: list[Line] = []
    current_article: dict[str, Any] | None = None
    article_locator = ""
    intro: list[Line] = []
    clause_chunks: list[Chunk] = []
    current_clause: Chunk | None = None
    current_point: Chunk | None = None
    last_clause = 0
    unclassified_number = 0
    in_appendix = False

    def preserve_unclassified(source_lines: list[Line], metadata: dict[str, Any]) -> Chunk | None:
        """Retain non-heading source text without assigning it an Article–Clause–Point identity.

        Business purpose: Keep potentially operative text that falls outside the configured legal hierarchy visible with an explicit classification limitation.

        Business rules:
        - Only non-empty source lines are retained, in their original order.
        - The returned locator is unstructured and its hierarchy marks the text UNCLASSIFIED; it is not a legal provision locator.

        Execution flow:
        1. Ignore an empty line group.
        2. Allocate a unique unstructured locator and attach the supplied source context plus the classification warning.

        Failure cases:
        - Malformed line or metadata values propagate ordinary Python errors; no legal structure is inferred to repair them.

        Side effects:
        - Increments only this parser's in-memory unclassified locator counter.
        """
        nonlocal unclassified_number
        if not source_lines:
            return None
        unclassified_number += 1
        return Chunk(
            f"unstructured-{unclassified_number:04d}",
            list(source_lines),
            {
                **metadata,
                "structureClassification": "UNCLASSIFIED",
                "classificationNote": "No Article-Clause-Point locator could be assigned without inference.",
            },
        )

    def close_article() -> None:
        """Business purpose: Finalize the current article's introductory and clause chunks before another article begins.

        Business rules:
        - An Article with no Clause keeps its heading and body in one Article chunk; a heading with no body does not become a chunk.
        - With Clauses, retain substantive Article text and setup-only lead-ins as exact Article chunks; explicitly mark context-only text.
        - Clause/Point chunks remain in source order; Point chunks carry their Clause lead-in as hierarchy context.

        Execution flow:
        1. Return without changes when no article is open.
        2. Keep body-bearing Article text at Article level and retain exact setup context above child chunks with a non-substantive marker.
        3. Append all collected Clause/Point chunks and reset article-local state for the next Article.

        Failure cases:
        - A heading-only Article is omitted from retrieval chunks but remains in extracted source pages; malformed state errors propagate normally.

        Side effects:
        - Appends finalized chunks and resets variables captured from the enclosing in-memory parser.
        """
        nonlocal intro, clause_chunks, current_clause, current_point, current_article, last_clause
        if current_article is None:
            return
        article_body = intro[1:]
        article_lead_in = "\n".join(line.text for line in article_body).strip()
        article_has_prior_sentence = any(
            line.text.rstrip().endswith((".", ";", "?", "!")) for line in article_body[:-1]
        )
        if clause_chunks:
            # Why: In leaf-only mode, Articles with Clauses are never emitted as standalone chunks;
            # their heading and lead-in remain in each Clause/Point's hierarchy metadata.
            if not leaf_only:
                independent = not article_lead_in.endswith(":") or article_has_prior_sentence
                if article_body and (independent or retain_context_chunks):
                    hierarchy = {**current_article, "independentlySubstantive": independent}
                    if not independent or retain_context_chunks:
                        hierarchy["articleLeadIn"] = article_lead_in
                    if retain_context_chunks:
                        hierarchy["chunkRole"] = "CONTEXT"
                    chunks.append(Chunk(article_locator, list(intro), hierarchy))
            chunks.extend(clause_chunks)
        elif article_body:
            chunks.append(Chunk(article_locator, list(intro), dict(current_article)))
        intro, clause_chunks, current_clause, last_clause = [], [], None, 0
        current_article = None
        current_point = None

    def close_chapter() -> None:
        """Business purpose: Retain any chapter introduction without creating a chunk for the chapter heading.

        Business rules:
        - Chapter heading and title lines are structural metadata, not legal chunk bodies.
        - Non-heading text before the first Article remains available as an unclassified chunk with its chapter metadata.
        - No chunk is created when the chapter contains only its heading.

        Execution flow:
        1. Check whether unclassified chapter introduction text exists.
        2. Append it with an explicit classification warning and clear the introduction buffer.

        Failure cases:
        - An empty introduction is a valid no-op; malformed source metadata propagates without inventing legal hierarchy.

        Side effects:
        - Appends at most one in-memory unclassified chunk and clears the captured introduction lines.
        """
        nonlocal chapter_intro
        # Why: Leaf-only mode emits only Article/Clause/Point provisions and omits unclassified chapter intros and appendices.
        if not leaf_only:
            retained = preserve_unclassified(chapter_intro, chapter_info)
            if retained is not None:
                chunks.append(retained)
        chapter_intro = []

    index = 0
    while index < len(lines):
        line = lines[index]
        text = line.text
        following_text = lines[index + 1].text if index + 1 < len(lines) else ""
        # A wrapped cross-reference ("... theo / Phụ lục I / ban hành kèm ...") continues in lower case;
        # a real appendix heading is followed by its title or content, never by a lower-case continuation.
        signature_span = (
            _signature_block_length(lines, index, signature, boundary_res)
            if signature and not in_appendix and current_article is not None
            else 0
        )
        if signature_span:
            # The signing block ends the Article; neither the title nor the signer's name belongs to its last provision.
            close_article()
            close_chapter()
            index += signature_span - 1
        elif appendix_re and appendix_re.match(text) and not following_text[:1].islower():
            # An appendix heading ends the last Article; the appendix body stays citable source,
            # explicitly unclassified, instead of being folded into the preceding Clause or Point.
            close_article()
            close_chapter()
            in_appendix = True
            chapter_intro = [line]
        # Why: Once an appendix (PHỤ LỤC) starts, form templates inside it often use "Điều 1.", "Mục", or "Chương".
        # How: Guard structural heading branches with `not in_appendix` so appendix forms stay in appendix mode
        # and never collide with main-body Article locators (e.g. `art-1`).
        elif not in_appendix and section_re and (match := section_re.match(text)):
            # A section ("Mục") heading is structure, like a chapter heading: it ends the open
            # Article and neither it nor its title becomes text of the Article's last provision.
            close_article()
            close_chapter()
            in_appendix = False
            if not match.group(2).strip() and section.get("titleOnNextLine") and index + 1 < len(lines):
                following = lines[index + 1].text
                if not (
                    article_re.match(following)
                    or clause_re.match(following)
                    or (chapter_re and chapter_re.match(following))
                    or section_re.match(following)
                ) and len(following) <= 160:
                    index += 1
        elif not in_appendix and chapter_re and (match := chapter_re.match(text)):
            close_article()
            close_chapter()
            in_appendix = False
            title = match.group(2).strip()
            if not title and chapter.get("titleOnNextLine") and index + 1 < len(lines):
                following = lines[index + 1].text
                if not (article_re.match(following) or clause_re.match(following)) and len(following) <= 160:
                    title = following
                    index += 1
            chapter_info = {"chapterNumber": match.group(1), "chapterTitle": title}
            chapter_intro = []
        elif not in_appendix and (match := article_re.match(text)):
            close_article()
            close_chapter()
            in_appendix = False
            number = match.group(1)
            current_article = {
                **chapter_info,
                "articleNumber": number,
                "articleTitle": match.group(2).strip(),
                "articleHeading": line.text,
            }
            article_locator = f"{article_prefix}{number.lower()}"
            intro = [line]
        elif (
            current_article is not None
            and (match := clause_re.match(text))
            and int(match.group(1)) == last_clause + 1
        ):
            # Only the next clause number opens a clause; other numbered lines are part of the text.
            number = match.group(1)
            last_clause += 1
            article_lead_in = "\n".join(line.text for line in intro[1:]).strip()
            article_body = intro[1:]
            article_has_prior_sentence = any(
                item.text.rstrip().endswith((".", ";", "?", "!"))
                for item in article_body[:-1]
            )
            article_is_setup_only = article_lead_in.endswith(":") and not article_has_prior_sentence
            clause_numbering = re.match(r"^\s*\d+[.)]", line.text)
            clause_hierarchy = {
                **current_article,
                "clauseNumber": number,
                "clauseHeading": line.text,
                "clauseNumbering": clause_numbering.group(0).strip() if clause_numbering else f"{number}.",
            }
            if article_lead_in and (article_is_setup_only or retain_context_chunks):
                clause_hierarchy["articleLeadIn"] = article_lead_in
            current_clause = Chunk(
                f"{article_locator}{LOCATOR_SEPARATOR}{clause_prefix}{number}",
                [line],
                clause_hierarchy,
            )
            clause_chunks.append(current_clause)
            current_point = None
        elif current_clause is not None and point_re and (match := point_re.match(text)):
            label = match.group(1).lower()
            clause_match = clause_re.match(current_clause.lines[0].text)
            clause_context_lines = (
                [clause_match.group(2).strip()] if clause_match and clause_match.group(2).strip() else []
            )
            clause_context_lines.extend(line.text for line in current_clause.lines[1:])
            clause_lead_in = "\n".join(clause_context_lines).strip()
            clause_has_prior_sentence = any(
                text.rstrip().endswith((".", ";", "?", "!")) for text in clause_context_lines[:-1]
            )
            clause_is_setup_only = clause_lead_in.endswith(":") and not clause_has_prior_sentence
            if clause_is_setup_only:
                current_clause.hierarchy["clauseLeadIn"] = clause_lead_in
            elif clause_lead_in:
                current_clause.hierarchy["independentlySubstantive"] = True
            if retain_context_chunks:
                current_clause.hierarchy["clauseLeadIn"] = clause_lead_in
                current_clause.hierarchy["chunkRole"] = "CONTEXT"
            # A material lead-in must remain a source chunk for the child's actor,
            # scope and conditions. Only an empty numbering line is omitted.
            if clause_is_setup_only and retain_context_chunks and not leaf_only:
                # Keep the marker on the parent only; the child's operative text
                # must not inherit a false independent-substance classification.
                parent = Chunk(current_clause.locator, list(current_clause.lines),
                               {**current_clause.hierarchy, "independentlySubstantive": False})
                if current_clause in clause_chunks:
                    clause_chunks[clause_chunks.index(current_clause)] = parent
            # Why: In leaf-only mode, any Clause with Point children is omitted as a standalone chunk
            # while keeping its clauseLeadIn and clauseHeading on every child Point's hierarchy.
            if (leaf_only or not clause_lead_in or (clause_is_setup_only and not retain_context_chunks)) and current_clause in clause_chunks:
                clause_chunks.remove(current_clause)
            point_hierarchy = {**current_clause.hierarchy, "pointLabel": label}
            if retain_context_chunks:
                point_hierarchy.pop("chunkRole", None)
                point_hierarchy.pop("independentlySubstantive", None)
                point_hierarchy["pointHeading"] = line.text
            current_point = Chunk(
                f"{current_clause.locator}{LOCATOR_SEPARATOR}{point['locatorPrefix']}{label}",
                [line],
                point_hierarchy,
            )
            clause_chunks.append(current_point)
        elif current_article is not None:
            (current_point.lines if current_point else current_clause.lines if current_clause else intro).append(line)
        elif chapter_info or in_appendix:
            chapter_intro.append(line)
        else:
            front.append(line)
        index += 1
    close_article()
    close_chapter()
    return None, chunks, sum(len(line.text) + 1 for line in front)


def _heading_count(lines: list[Line], profile: dict[str, Any]) -> int:
    """Business purpose: Measure whether extracted source text contains enough configured headings to select a structured AUTO profile.

    Business rules:
    - Heading-tree profiles count article headings; numbered-outline profiles count matching configured outline headings.
    - Other profile kinds contribute zero so AUTO selection does not claim structure they do not define.

    Execution flow:
    1. Inspect the configured profile kind.
    2. Compile its article or outline pattern and count matching source lines.
    3. Return zero for profile kinds without an AUTO heading-count rule.

    Failure cases:
    - Missing required profile fields, absent article level, or invalid pattern syntax propagate configuration errors.

    Side effects:
    - None: the helper reads profile data and source lines without modifying them.
    """
    if profile["kind"] == "heading-tree":
        article_re = _compile(next(l for l in profile["levels"] if l["name"] == "article")["pattern"])
        return sum(1 for line in lines if article_re.match(line.text))
    if profile["kind"] == "numbered-outline":
        pattern = _compile(profile["pattern"])
        return sum(1 for line in lines if pattern.match(line.text))
    return 0


# --- profile: numbered outline (1 / 1.2 / 1.2.3) --------------------------------------------------


def _chunk_numbered_outline(lines: list[Line], profile: dict[str, Any]) -> tuple[Chunk | None, list[Chunk], int]:
    """Business purpose: Partition source lines into explicitly requested numbered-outline sections without assigning a locator to preamble text.

    Business rules:
    - A matching line opens a section only when it stays under the configured heading length and does not end in a continuation comma or semicolon.
    - Each dotted section number produces a hierarchical legacy locator; repeated locators are disambiguated later by `chunk_document`.
    - Lines that do not open a section remain attached to the prior section or stay in immutable extracted pages when no section exists.

    Execution flow:
    1. Compile the profile pattern and scan lines in order, opening eligible sections and accumulating their following text.
    2. Build chunks with dotted hierarchical locators and recorded section number/title metadata.
    3. Return section chunks and the size of text before the first section for provenance.

    Failure cases:
    - Missing profile keys or invalid patterns propagate errors; nonmatching text is preserved instead of discarded.

    Side effects:
    - Mutates only newly allocated in-memory section and chunk lists.
    """
    pattern = _compile(profile["pattern"])
    prefix = profile["locatorPrefix"]
    max_heading = int(profile.get("maxHeadingCharacters", 160))
    sections: list[tuple[str, str, list[Line]]] = []
    front: list[Line] = []
    for line in lines:
        match = pattern.match(line.text)
        if match and len(line.text) <= max_heading and not line.text.rstrip().endswith((";", ",")):
            sections.append((match.group(1), match.group(2).strip(), [line]))
        elif sections:
            sections[-1][2].append(line)
        else:
            front.append(line)
    chunks: list[Chunk] = []
    for number, title, body in sections:
        parts = number.split(".")
        locator = LOCATOR_SEPARATOR.join(f"{prefix}{'.'.join(parts[: depth + 1])}" for depth in range(len(parts)))
        # A number that restarts (list items inside a section) repeats the locator; ``chunk_document`` keeps
        # such a section under a ``::dup-N`` locator instead of dropping its text.
        chunks.append(Chunk(locator, body, {"sectionNumber": number, "sectionTitle": title}))
    return None, chunks, sum(len(line.text) + 1 for line in front)


# --- profile: paragraph windows -------------------------------------------------------------------


def _chunk_paragraphs(lines: list[Line], profile: dict[str, Any], limit: int) -> tuple[None, list[Chunk], int]:
    """Business purpose: Partition normalized source lines into sequential paragraph windows when no structural profile is usable.

    Business rules:
    - Window size uses the supplied character limit, counting one separator character after each line.
    - A line is never dropped to meet the limit; an individually oversized line is split by the later bounded-splitting stage.
    - Paragraph windows receive stable ordinal locators and no inferred hierarchy beyond that ordinal.

    Execution flow:
    1. Accumulate lines until adding the next line would exceed the limit.
    2. Emit each completed window with a sequential locator and ordinal metadata.
    3. Emit the remaining window and return no front-matter chunk.

    Failure cases:
    - Invalid profile fields propagate lookup errors; an empty line list returns no chunks.

    Side effects:
    - Creates in-memory chunk records only; source lines and profile values are not modified.
    """
    prefix = profile["locatorPrefix"]
    chunks: list[Chunk] = []
    window: list[Line] = []
    size = 0
    for line in lines:
        if window and size + len(line.text) + 1 > limit:
            chunks.append(Chunk(f"{prefix}{len(chunks) + 1:04d}", window, {"ordinal": len(chunks) + 1}))
            window, size = [], 0
        window.append(line)
        size += len(line.text) + 1
    if window:
        chunks.append(Chunk(f"{prefix}{len(chunks) + 1:04d}", window, {"ordinal": len(chunks) + 1}))
    return None, chunks, 0


def front_matter_locator() -> str:
    """Business purpose: Return the configured locator used to address text that precedes recognized document structure.

    Business rules:
    - A nonempty configured front-matter locator takes precedence over the module's stable fallback.
    - The value is a retrieval address only and does not assign legal hierarchy or effect.

    Execution flow:
    1. Load the cached structure profiles.
    2. Return the configured locator or `front-matter` when it is absent or empty.

    Failure cases:
    - Configuration read or JSON parse failures propagate from `load_profiles`.

    Side effects:
    - May trigger the first local profile-file read through the cached configuration loader.
    """
    return str(load_profiles().get("frontMatterLocator") or FRONT_MATTER_LOCATOR)


# --- splitting and output -------------------------------------------------------------------------


def _cut_line(text: str, limit: int) -> list[str]:
    """Pieces of one over-long line: each at most ``limit`` characters, cut at whitespace where possible.

    Whitespace between two pieces is dropped, so the pieces joined by one space give the line back. Without any
    whitespace in the window the cut is a hard one, moved back so it never separates a combining mark from its base.

    Business purpose: Split an individually over-limit source line into bounded retrieval pieces without separating a combining mark from its base character.

    Business rules:
    - The supplied limit bounds each returned piece; whitespace boundaries are preferred when one exists in the window.
    - Inter-piece whitespace is normalized away by trimming, so joining returned pieces with one space reconstructs normalized source text.

    Execution flow:
    1. While the remaining line is longer than the limit, search for a space within the allowed window.
    2. Cut at that space when possible; otherwise cut at the limit and move backward over combining marks.
    3. Append any remaining suffix as the final piece.

    Failure cases:
    - A nonpositive limit is not separately validated and may cause indexing or looping errors; callers use the configured positive chunk limit.

    Side effects:
    - None: pieces are returned in memory and the source string is immutable.
    """
    pieces: list[str] = []
    rest = text
    while len(rest) > limit:
        cut = rest.rfind(" ", 1, limit + 1)
        if cut > 0:
            pieces.append(rest[:cut].rstrip())
            rest = rest[cut + 1 :].lstrip()
            continue
        cut = limit
        while cut > 1 and unicodedata.combining(rest[cut]):
            cut -= 1
        pieces.append(rest[:cut])
        rest = rest[cut:]
    if rest:
        pieces.append(rest)
    return pieces


def _split_oversized(chunk: Chunk, limit: int) -> list[Chunk]:
    """Business purpose: Ensure a structural chunk fits the configured maximum while retaining its locator lineage and page metadata.

    Business rules:
    - Chunks already within the limit are returned unchanged.
    - Oversized multi-line chunks are partitioned into bounded `::part-N` windows. An individually oversized line is split alone; neighboring lines are never merged into its fragments.
    - Each generated part records its original locator in hierarchy metadata.

    Execution flow:
    1. Return the original chunk when its normalized content is within the bound.
    2. Walk source lines, flushing accumulated windows before oversized lines or when a window would exceed the limit.
    3. Split oversized lines, append all parts, and return them in source order.

    Failure cases:
    - Invalid limits are not normalized here; malformed content or hierarchy data propagates ordinary runtime errors.

    Side effects:
    - Creates in-memory part chunks and closure-local output state; it does not mutate source files or persisted records.
    """
    if len(chunk.content) <= limit:
        return [chunk]
    parts: list[Chunk] = []
    window: list[Line] = []
    size = 0

    def emit(lines: list[Line]) -> None:
        """Business purpose: Add one bounded line group as the next part of its original structural chunk.

        Business rules:
        - Part numbering follows append order and each generated locator is qualified by the original locator.
        - Hierarchy metadata preserves original fields and records `partOf` for provenance.

        Execution flow:
        1. Derive the next part locator from the current output count.
        2. Append a new Chunk with the supplied lines and copied hierarchy metadata.

        Failure cases:
        - Invalid captured chunk or list state propagates ordinary Python errors; no part is fabricated after such a failure.

        Side effects:
        - Appends one Chunk to the enclosing in-memory parts list.
        """
        parts.append(
            Chunk(
                f"{chunk.locator}{LOCATOR_SEPARATOR}part-{len(parts) + 1}",
                lines,
                {**chunk.hierarchy, "partOf": chunk.locator},
            )
        )

    def flush() -> None:
        """Business purpose: Close the current bounded line window before a source boundary or oversized line is handled.

        Business rules:
        - An empty window produces no part.
        - A nonempty window is emitted once and the accumulator resets for subsequent source text.

        Execution flow:
        1. Check whether the captured window contains lines.
        2. Emit that window and clear both the line list and its tracked size.

        Failure cases:
        - Empty windows are valid no-ops; an emit failure propagates and prevents a false successful split.

        Side effects:
        - May append a Chunk through `emit` and resets the enclosing parser's in-memory window state.
        """
        nonlocal window, size
        if window:
            emit(window)
            window, size = [], 0

    for line in chunk.lines:
        if len(line.text) > limit:
            # A piece of a cut line never shares a chunk with another line, so every part is either whole lines
            # or text of exactly one line.
            flush()
            for piece in _cut_line(line.text, limit):
                emit([Line(piece, line.page)])
            continue
        if window and size + len(line.text) + 1 > limit:
            flush()
        window.append(line)
        size += len(line.text) + 1
    flush()
    return parts


def chunk_document(pages: list[str], *, profile: str, markdown: bool = False, retain_context_chunks: bool = False, leaf_only: bool = False) -> ChunkingResult:
    """Chunk extracted pages for the requested profile; ``AUTO`` picks the first configured profile that fits.

    Business purpose: Produce a deterministic, addressable partition of extracted legal-source text for API ingestion and later retrieval.

    Business rules:
    - The configured profile file owns profile order, heading patterns, locator prefixes, and maximum chunk characters.
    - AUTO selects configured Article structure when present; paragraph fallback chunks are explicitly marked UNCLASSIFIED and are not legal provision locators.
    - Extracted pages remain the lossless source. Recognized preamble and chapter heading/title lines are not Article-profile chunks; generic paragraph windows are marked UNCLASSIFIED.
    - Hierarchy lead-ins and source page ranges remain available as metadata. Historical corpus reproduction uses the original projection by default; managed ingestion explicitly retains exact citable context chunks.
    - Oversized chunks become bounded `::part-N` windows; repeated locators receive `::dup-N` and each stored body receives its own content hash.
    - The API's maximum chunk-count acceptance rule is enforced by the ingestion caller, not by this chunking function.

    Execution flow:
    1. Load configuration and normalize extracted pages into source lines, optionally stripping Markdown heading markers.
    2. Select or validate the requested profile and run its heading-tree, numbered-outline, or paragraph partitioner.
    3. When no Article structure is available, retain generic text as paragraph windows marked UNCLASSIFIED rather than provision chunks.
    4. Split oversized chunks, preserve unique locators, and emit content hashes, hierarchy, and page ranges.

    Failure cases:
    - Unknown explicit profile names raise UnknownStructureProfile; missing or malformed profile configuration errors propagate.
    - Malformed source lines or structure patterns fail rather than returning incomplete accepted content.

    Side effects:
    - Reads the cached local structure-profile configuration and builds result objects in memory; it does not persist chunks or call the API.
    """
    config = load_profiles()
    profiles: dict[str, Any] = config["profiles"]
    limit = int(config["maxChunkCharacters"])
    lines = to_lines(pages, strip_markdown_markers=markdown)
    if profile == PROFILE_AUTO:
        minimum = int(config["autoMinimumHeadings"])
        chosen = next(
            (name for name in config["autoOrder"] if _heading_count(lines, profiles[name]) >= minimum),
            PROFILE_PARAGRAPHS,
        )
    elif profile in profiles:
        chosen = profile
    else:
        raise UnknownStructureProfile(profile)

    def run(name: str) -> tuple[Chunk | None, list[Chunk], int]:
        """Business purpose: Run the configured partition strategy selected for this document.

        Business rules:
        - Heading-tree and numbered-outline profile kinds use their dedicated locator builders.
        - Paragraph-window profiles omit configured chapter heading/title lines and use the configured character limit.

        Execution flow:
        1. Read the named profile specification and select the source lines to partition.
        2. Dispatch by its configured kind to the corresponding chunk-building function.

        Failure cases:
        - A missing profile name or malformed profile structure propagates its configuration lookup or parsing error.

        Side effects:
        - None beyond in-memory chunk construction; this helper does not change the selected profile or source lines.
        """
        spec = profiles[name]
        if spec["kind"] == "heading-tree":
            return _chunk_heading_tree(lines, spec, retain_context_chunks=retain_context_chunks, leaf_only=leaf_only)
        if spec["kind"] == "numbered-outline":
            return _chunk_numbered_outline(lines, spec)
        article_profile = profiles.get("ARTICLES")
        chapter = None
        if article_profile:
            chapter = next(
                (
                    level
                    for level in article_profile.get("levels", [])
                    if level.get("name") == "chapter"
                ),
                None,
            )
        if chapter:
            chapter_re = _compile(chapter["pattern"])
            article_re = _compile(
                next(
                    level["pattern"]
                    for level in article_profile["levels"]
                    if level["name"] == "article"
                )
            )
            clause_re = _compile(
                next(
                    level["pattern"]
                    for level in article_profile["levels"]
                    if level["name"] == "clause"
                )
            )
            filtered: list[Line] = []
            skip_chapter_title = False
            for line in lines:
                match = chapter_re.match(line.text)
                if match:
                    skip_chapter_title = bool(chapter.get("titleOnNextLine") and not match.group(2).strip())
                    continue
                if skip_chapter_title:
                    skip_chapter_title = False
                    if len(line.text) <= 160 and not (article_re.match(line.text) or clause_re.match(line.text)):
                        continue
                filtered.append(line)
            return _chunk_paragraphs(filtered, spec, limit)
        return _chunk_paragraphs(lines, spec, limit)

    front_chunk, structural, front = run(chosen)
    if not structural and not front_chunk and chosen != PROFILE_PARAGRAPHS:
        # Preserve unmatched source text as explicitly unclassified paragraph windows.
        unclassified_source_length = front
        chosen = PROFILE_PARAGRAPHS
        front_chunk, structural, front = run(chosen)
        front = max(front, unclassified_source_length)
    if chosen == PROFILE_PARAGRAPHS or profiles[chosen]["kind"] == "numbered-outline":
        for chunk in structural:
            chunk.hierarchy.update(
                {
                    "structureClassification": "UNCLASSIFIED",
                    "classificationNote": "No Article-Clause-Point locator could be assigned without inference.",
                }
            )
    raw = ([front_chunk] if front_chunk else []) + structural

    chunks: list[dict[str, Any]] = []
    used: set[str] = set()
    repeats: dict[str, int] = {}
    for chunk in raw:
        for part in _split_oversized(chunk, limit):
            content = part.content
            if not content:
                continue
            # A repeated heading keeps its text under a distinct locator instead of being dropped.
            base = part.locator
            repeats[base] = repeats.get(base, 0) + 1
            if repeats[base] > 1:
                part.locator = f"{base}{LOCATOR_SEPARATOR}dup-{repeats[base]}"
            while part.locator in used:  # defensive: a dup locator can never collide with another chunk
                repeats[base] += 1
                part.locator = f"{base}{LOCATOR_SEPARATOR}dup-{repeats[base]}"
            used.add(part.locator)
            start, end = part.pages
            chunks.append(
                {
                    "locator": part.locator,
                    "content": content,
                    "contentSha256": sha256_ref(content),
                    "hierarchy": part.hierarchy,
                    "pageStart": start,
                    "pageEnd": end,
                }
            )
    return ChunkingResult(chosen, chunks, front)
