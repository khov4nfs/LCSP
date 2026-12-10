"""Bounded, non-authoritative Markdown views of pinned repository documents.

This is deliberately separate from managed legal sources and from accepted
line-based REPOSITORY_SOURCE evidence. The original repository is never edited.
"""
from __future__ import annotations

import hashlib
import io
import json
import re
import shlex
import sys
import zipfile
from pathlib import Path, PurePosixPath

CONVERTER_VERSION = "lcsp-document-markdown-v1"
MAX_INPUT_BYTES = 10 * 1024 * 1024
MAX_XML_BYTES = 8 * 1024 * 1024
MAX_PAGES = 100
MAX_BLOCKS = 2000
MAX_TEXT_CHARS = 256_000
MAX_WINDOW_CHARS = 16_000
MAX_WINDOW_LINES = 200
DOCUMENT_SUFFIXES = frozenset({".pdf", ".docx"})
_WORD_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def _sha(data: bytes) -> str:
    """Business purpose: Produce a digest for original or extracted document bytes.

    Business rules:
    - Hash exact supplied bytes, not a model-supplied digest.
    Execution flow:
    1. Compute SHA-256 and attach the algorithm prefix.
    Failure cases:
    - Non-byte input is rejected by the hash implementation.
    Side effects:
    - Pure computation.
    """
    return "sha256:" + hashlib.sha256(data).hexdigest()


def _word_text(element) -> str:
    """Business purpose: Read visible Word text within one source block.

    Business rules:
    - Read literal text, tabs and line breaks only; do not resolve links or embedded objects.
    Execution flow:
    1. Walk XML descendants in document order.
    2. Collect text and explicit whitespace markers.
    Failure cases:
    - Unsupported elements are not interpreted as text.
    Side effects:
    - Read-only XML traversal.
    """
    parts = []
    for node in element.iter():
        if node.tag == _WORD_NS + "t":
            parts.append(node.text or "")
        elif node.tag == _WORD_NS + "tab":
            parts.append("\t")
        elif node.tag in {_WORD_NS + "br", _WORD_NS + "cr"}:
            parts.append("\n")
    return "".join(parts)


def _docx_blocks(data: bytes) -> list[tuple[str, str]]:
    """Business purpose: Extract bounded main-body text with original Word block locators.

    Business rules:
    - Read only word/document.xml, with a bounded uncompressed size and hardened XML parser.
    - Preserve body order and use original 1-based body child positions; tables retain row/cell coordinates.
    Execution flow:
    1. Open the ZIP in memory and reject duplicate or oversized document parts.
    2. Parse the main document body without resolving external entities.
    3. Extract paragraphs and table cells, recording unsupported body elements as gaps.
    Failure cases:
    - Malformed, encrypted, oversized or ambiguous XML/ZIP data fails conversion.
    Side effects:
    - No archive extraction to disk, network, model calls or source writes.
    """
    from defusedxml import ElementTree

    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = [item for item in archive.infolist() if item.filename == "word/document.xml"]
        if len(entries) != 1 or entries[0].file_size > MAX_XML_BYTES or entries[0].flag_bits & 1:
            raise ValueError("Invalid Word document part")
        with archive.open(entries[0]) as stream:
            xml = stream.read(MAX_XML_BYTES + 1)
        if len(xml) > MAX_XML_BYTES:
            raise ValueError("Word XML exceeds limit")
    root = ElementTree.fromstring(xml)
    body = root.find(_WORD_NS + "body")
    if body is None:
        raise ValueError("Missing Word body")
    blocks = []
    for position, element in enumerate(body, 1):
        locator = f"DOCX body block {position}"
        if element.tag == _WORD_NS + "p":
            blocks.append((locator + " paragraph", _word_text(element)))
        elif element.tag == _WORD_NS + "tbl":
            for row_index, row in enumerate(element.findall(_WORD_NS + "tr"), 1):
                for cell_index, cell in enumerate(row.findall(_WORD_NS + "tc"), 1):
                    paragraphs = [_word_text(p) for p in cell.findall(_WORD_NS + "p")]
                    # Nested tables and other unsupported cell structures are gaps, not inferred text.
                    if any(child.tag not in {_WORD_NS + "tcPr", _WORD_NS + "p"} for child in cell):
                        blocks.append((f"{locator} table row {row_index} cell {cell_index} unsupported structure", ""))
                    blocks.append((f"{locator} table row {row_index} cell {cell_index}", "\n".join(paragraphs)))
                    if len(blocks) > MAX_BLOCKS:
                        raise ValueError("Word block limit exceeded")
        elif element.tag != _WORD_NS + "sectPr":
            blocks.append((locator + " unsupported structure", ""))
        if len(blocks) > MAX_BLOCKS:
            raise ValueError("Word block limit exceeded")
    return blocks


def _pdf_blocks(data: bytes) -> list[tuple[str, str]]:
    """Business purpose: Extract native PDF text with original page locators.

    Business rules:
    - Limit pages, reject encrypted PDFs and never make OCR or model calls.
    Execution flow:
    1. Open the pinned bytes with pypdf.
    2. Extract page text in original page order, retaining empty pages as gaps.
    Failure cases:
    - Encrypted, malformed or oversized documents fail conversion.
    Side effects:
    - Read-only in-memory extraction.
    """
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(data))
    if reader.is_encrypted or len(reader.pages) > MAX_PAGES:
        raise ValueError("Encrypted PDF or page limit exceeded")
    blocks = []
    total = 0
    for page_number, page in enumerate(reader.pages, 1):
        text = page.extract_text() or ""
        total += len(text)
        if total > MAX_TEXT_CHARS:
            raise ValueError("PDF text limit exceeded")
        blocks.append((f"PDF page {page_number}", text))
    return blocks


def render_markdown(data: bytes, *, path: str, snapshot_id: str, commit: str, repository_key: str | None = None) -> str:
    """Business purpose: Convert repository document bytes to a reproducible Markdown investigation view.

    Business rules:
    - Record immutable source identity, exact original-byte SHA-256 and per-block extracted-text digests.
    - Markdown is derived and untrusted; its line numbers are never source evidence coordinates.
    - Missing text or unsupported structures are explicit limitations, not proof of absence.
    Execution flow:
    1. Validate the format and input size, then extract original-coordinate blocks.
    2. Render provenance metadata and quote document text beneath each locator.
    3. Return a bounded Markdown representation without editing the original file.
    Failure cases:
    - Unsupported, oversized, encrypted or invalid content raises a conversion error.
    Side effects:
    - Pure conversion with no provider calls or source mutation.
    """
    suffix = PurePosixPath(path).suffix.lower()
    if suffix not in DOCUMENT_SUFFIXES or not data or len(data) > MAX_INPUT_BYTES:
        raise ValueError("Unsupported or oversized document")
    if suffix == ".pdf":
        from pypdf import __version__ as parser_version
        extractor = f"pypdf/{parser_version}"
        blocks = _pdf_blocks(data)
        limitation = "Native text only; images, scanned pages and layout may be missing. No OCR."
    else:
        extractor = "defusedxml/word-main-body"
        blocks = _docx_blocks(data)
        limitation = "Main-body paragraphs and table cells only; headers, footnotes, drawings, embedded objects and nested structures may be missing."
    if sum(len(text) for _, text in blocks) > MAX_TEXT_CHARS:
        raise ValueError("Extracted text limit exceeded")
    provenance = {
        "path": path, "snapshotId": snapshot_id, "commitSha": commit,
        "repositoryKey": repository_key, "originalSha256": _sha(data),
        "converterVersion": CONVERTER_VERSION, "extractor": extractor,
    }
    lines = [
        "# Derived document Markdown — investigation only",
        "Source provenance: " + json.dumps(provenance, ensure_ascii=True, sort_keys=True),
        "Authority: CANDIDATE_ONLY. Markdown lines are not original source lines; do not cite them with cite_repository_source.",
        "Coverage limitation: " + limitation,
    ]
    if not blocks:
        lines.append("Coverage gap: no supported text blocks.")
    for locator, text in blocks:
        lines.extend(["", "## " + locator, "Extracted text SHA-256: " + _sha(text.encode("utf-8"))])
        if not text.strip():
            lines.append("> [Coverage gap: no native text or unsupported structure]")
        else:
            # Keep source content under Markdown quotation and bound individual line lengths.
            for line in text.splitlines():
                clean = "".join(c if ord(c) >= 32 or c == "\t" else "\ufffd" for c in line)
                for start in range(0, max(1, len(clean)), 800):
                    lines.append("> " + clean[start:start + 800])
    return "\n".join(lines) + "\n"


def _canonical_path(value: str) -> bool:
    """Business purpose: Check a literal repository-relative document coordinate.

    Business rules:
    - No absolute paths, traversal, reserved directories, control characters or ambiguous separators.
    Execution flow:
    1. Validate characters and path segments.
    Failure cases:
    - Noncanonical paths return false before filesystem access.
    Side effects:
    - Pure validation.
    """
    return bool(value and value == value.strip() and len(value) <= 1024
                and not re.search(r"[\x00-\x1f\x7f\\:%]", value)
                and all(part not in {"", ".", "..", "~", ".git", ".lcsp"} for part in value.split("/")))


def _read_pinned_document(root: str, relative: str) -> str:
    """Business purpose: Bind a document conversion to the trusted hydrated repository marker.

    Business rules:
    - Only fixed sandbox layouts and canonical paths are allowed; reject symlinks and out-of-scope paths.
    - Read the original bytes once under a strict size bound.
    Execution flow:
    1. Resolve the repository key, original path and marker for the selected layout.
    2. Check marker identity, scope, regular-file identity and bounded input.
    3. Render the document from the pinned bytes.
    Failure cases:
    - Invalid scope, missing pins, links or inaccessible sources fail closed.
    Side effects:
    - Read-only access inside the repository sandbox.
    """
    if root not in {"/workspace/repository", "/workspace/repositories"} or not _canonical_path(relative):
        raise ValueError("Invalid repository document coordinate")
    key = None
    if root.endswith("/repositories"):
        key, separator, relative = relative.partition("/")
        if not separator or not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,39}", key):
            raise ValueError("Invalid repository key")
    repository = Path(root) / key if key else Path(root)
    marker_path = repository / ".lcsp" / "repository.json"
    if marker_path.resolve(strict=True) != marker_path or not marker_path.is_file():
        raise ValueError("Invalid hydration marker")
    with marker_path.open("rb") as stream:
        marker = json.loads(stream.read(1_000_001))
    if not isinstance(marker, dict):
        raise ValueError("Invalid hydration marker")
    snapshot, commit = marker.get("snapshotId"), marker.get("commitSha")
    if not isinstance(snapshot, str) or not snapshot or not isinstance(commit, str) or not re.fullmatch(r"[0-9a-fA-F]{40,64}", commit):
        raise ValueError("Missing pinned document identity")
    if marker.get("repositoryRoot", str(repository)) != str(repository):
        raise ValueError("Conflicting repository marker")
    prefix = marker.get("sourcePathPrefix")
    if prefix is not None and (not isinstance(prefix, str) or not _canonical_path(prefix)
                              or not (relative == prefix or relative.startswith(prefix + "/"))):
        raise ValueError("Document outside pinned source scope")
    original = repository / relative
    if original.resolve(strict=True) != original or not original.is_file():
        raise ValueError("Invalid document source")
    with original.open("rb") as stream:
        data = stream.read(MAX_INPUT_BYTES + 1)
    return render_markdown(data, path=relative, snapshot_id=snapshot, commit=commit, repository_key=key)


def markdown_window(markdown: str, offset: int, limit: int) -> dict:
    """Business purpose: Return a bounded native read_file page of derived Markdown.

    Business rules:
    - Preserve exact line offsets; cap each response by lines and characters.
    - Continuation offsets identify derived Markdown lines only.
    Execution flow:
    1. Validate the requested window and select complete Markdown lines.
    2. Return content and exact pagination metadata.
    Failure cases:
    - Invalid or out-of-range offsets return an explicit error.
    Side effects:
    - Pure pagination, without file or evidence writes.
    """
    lines = markdown.splitlines(keepends=True)
    if type(offset) is not int or type(limit) is not int or offset < 0 or limit <= 0 or offset >= len(lines):
        return {"error": "document_markdown_invalid_window"}
    end = offset
    size = 0
    while end < min(len(lines), offset + limit, offset + MAX_WINDOW_LINES):
        if size + len(lines[end]) > MAX_WINDOW_CHARS:
            break
        size += len(lines[end])
        end += 1
    if end == offset:
        return {"error": "document_markdown_line_exceeds_limit"}
    return {
        "file_data": {"content": "".join(lines[offset:end]), "encoding": "utf-8"},
        "total_lines": len(lines), "start_line": offset + 1, "end_line": end,
        "next_offset": end if end < len(lines) else None,
    }


def read_repository_document(backend, path: str, offset: int, limit: int):
    """Business purpose: Serve derived document Markdown through the existing read-only agent filesystem.

    Business rules:
    - Use a fixed isolated sandbox parser; never execute model-selected commands or pass provider credentials.
    - The native original-byte download path remains unchanged.
    Execution flow:
    1. Validate the agent-relative path and read window.
    2. Invoke the trusted conversion script inside the existing sandbox with bounded resources.
    3. Return only validated Markdown read metadata or a stable failure.
    Failure cases:
    - Parser failures, missing files, bad scopes and malformed responses return a non-authoritative read error.
    Side effects:
    - Read-only repository access and temporary parser process; no source modification or model invocation.
    """
    from deepagents.backends.protocol import ReadResult

    relative = path[1:] if path.startswith("/") else path
    if not _canonical_path(relative) or type(offset) is not int or type(limit) is not int or not 0 <= offset <= MAX_TEXT_CHARS or not 1 <= limit <= 100_000:
        return ReadResult(error="document_markdown_invalid_request")
    command = shlex.join([
        "env", "-i", "PATH=/app/deepagents/.venv/bin:/usr/local/bin:/usr/bin:/bin",
        "timeout", "--kill-after=2s", "20s", "python3", "-I",
        "/app/deepagents/tools/common/capabilities/platform/repository_document_markdown.py",
        backend.layout.root, relative, str(offset), str(limit),
    ])
    try:
        result = backend.execute(command + " 2>/dev/null", timeout=25)
        if result.exit_code != 0 or len(result.output) > MAX_WINDOW_CHARS * 12:
            return ReadResult(error="document_markdown_unavailable")
        payload = json.loads(result.output)
        if payload.get("error"):
            return ReadResult(error="document_markdown_unavailable")
        data = payload["file_data"]
        if data["encoding"] != "utf-8" or not isinstance(data["content"], str) or len(data["content"]) > MAX_WINDOW_CHARS:
            return ReadResult(error="document_markdown_invalid_response")
        return ReadResult(file_data=data, total_lines=payload["total_lines"],
                          start_line=payload["start_line"], end_line=payload["end_line"],
                          next_offset=payload["next_offset"])
    except (AttributeError, KeyError, OSError, RuntimeError, TypeError, ValueError):
        return ReadResult(error="document_markdown_unavailable")


if __name__ == "__main__":
    import resource

    # Bound parser expansion, CPU and output even for malicious compressed documents.
    resource.setrlimit(resource.RLIMIT_AS, (768 * 1024 * 1024, 768 * 1024 * 1024))
    resource.setrlimit(resource.RLIMIT_CPU, (15, 16))
    root_arg, path_arg, offset_arg, limit_arg = sys.argv[1:]
    print(json.dumps(markdown_window(_read_pinned_document(root_arg, path_arg), int(offset_arg), int(limit_arg)), ensure_ascii=True))
