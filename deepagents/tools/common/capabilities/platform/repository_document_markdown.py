"""Bounded, non-authoritative Markdown views of pinned repository documents.

This is deliberately separate from managed legal sources and from accepted
line-based REPOSITORY_SOURCE evidence. The original repository is never edited.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import re
import shlex
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

CONVERTER_VERSION = "lcsp-document-markdown-v2"
MARKITDOWN_VERSION = "0.1.10"
MARKITDOWN_PYTHON = "/opt/lcsp-markitdown/bin/python"
MARKITDOWN_DEPENDENCY_HASH = Path("/opt/lcsp-markitdown/dependency-sha256")
MAX_INPUT_BYTES = 10 * 1024 * 1024
MAX_XML_BYTES = 8 * 1024 * 1024
MAX_DOCX_ARCHIVE_BYTES = 64 * 1024 * 1024
MAX_DOCX_ARCHIVE_MEMBERS = 2048
MAX_PAGES = 100
MAX_BLOCKS = 2000
MAX_TEXT_CHARS = 256_000
MAX_WINDOW_CHARS = 16_000
MAX_WINDOW_LINES = 200
MAX_MARKDOWN_BYTES = 2 * 1024 * 1024
MAX_CACHE_ENTRIES = 32
DOCUMENT_CACHE_ROOT = Path("/workspace/runtime/document-markdown")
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


def _unsupported_word_text(element) -> bool:
    """Business purpose: Refuse original text coordinates whose visible meaning requires unsupported Word features.

    Business rules:
    - Tracked changes, hidden text, fields and embedded structures cannot silently become accepted excerpts.
    Execution flow:
    1. Inspect descendant element names for unsupported visible-text features.
    Failure cases:
    - An unsupported feature marks the coordinate as a coverage gap.
    Side effects:
    - Pure XML inspection.
    """
    unsupported = {"ins", "del", "moveFrom", "moveTo", "vanish", "webHidden", "fldSimple",
                   "fldChar", "instrText", "drawing", "object", "pict", "sdt", "altChunk", "footnoteReference", "endnoteReference"}
    return any(node.tag in {_WORD_NS + name for name in unsupported} for node in element.iter())


def _docx_blocks(data: bytes) -> list[tuple[str, str]]:
    """Business purpose: Extract bounded main-body text with original Word block locators.

    Business rules:
    - Bound the whole ZIP before passing it to either parser; reject duplicate or encrypted members.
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
        members = archive.infolist()
        if (len(members) > MAX_DOCX_ARCHIVE_MEMBERS
                or sum(item.file_size for item in members) > MAX_DOCX_ARCHIVE_BYTES
                or len({item.filename for item in members}) != len(members)
                or any(item.flag_bits & 1 for item in members)):
            raise ValueError("Unsafe Word archive")
        entries = [item for item in members if item.filename == "word/document.xml"]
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
            blocks.append((locator + " paragraph", "" if _unsupported_word_text(element) else _word_text(element)))
        elif element.tag == _WORD_NS + "tbl":
            for row_index, row in enumerate(element.findall(_WORD_NS + "tr"), 1):
                for cell_index, cell in enumerate(row.findall(_WORD_NS + "tc"), 1):
                    paragraphs = [_word_text(p) for p in cell.findall(_WORD_NS + "p")]
                    # Nested tables and other unsupported cell structures are gaps, not inferred text.
                    if _unsupported_word_text(cell) or any(child.tag not in {_WORD_NS + "tcPr", _WORD_NS + "p"} for child in cell):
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


def _engine_fingerprint() -> str:
    """Business purpose: Bind cached Markdown to the installed conversion dependency set.

    Business rules:
    - The build-owned dependency fingerprint must be a canonical SHA-256.
    Execution flow:
    1. Read and validate the isolated conversion environment's fingerprint.
    Failure cases:
    - A missing or malformed fingerprint fails closed; do not reuse a different engine.
    Side effects:
    - Read-only access to image metadata.
    """
    fingerprint = MARKITDOWN_DEPENDENCY_HASH.read_text(encoding="ascii").strip()
    if not re.fullmatch(r"[0-9a-f]{64}", fingerprint):
        raise ValueError("Invalid MarkItDown dependency fingerprint")
    return "sha256:" + fingerprint


def _markitdown(data: bytes, suffix: str) -> str:
    """Business purpose: Convert original bytes through Microsoft's local document engine.

    Business rules:
    - Only the fixed PDF/DOCX converters may run; no URL resolution, plugins, OCR, Azure or LLM.
    - Send bounded original bytes through stdin and use a clean, resource-bounded child process.
    Execution flow:
    1. Select the explicit converter from the validated extension.
    2. Run the isolated interpreter on an in-memory stream and validate its output.
    Failure cases:
    - A missing engine, timeout, parser error or oversized response fails conversion without silent fallback.
    Side effects:
    - Local conversion process only; no source mutation or model calls.
    """
    if suffix not in DOCUMENT_SUFFIXES or not data or len(data) > MAX_INPUT_BYTES:
        raise ValueError("Invalid MarkItDown request")
    program = """
import io, sys
from importlib.metadata import version
from markitdown import StreamInfo
from markitdown.converters import DocxConverter, PdfConverter
assert version("markitdown") == "0.1.10"
suffix = sys.argv[1]
converter = PdfConverter() if suffix == ".pdf" else DocxConverter()
result = converter.convert(io.BytesIO(sys.stdin.buffer.read()), StreamInfo(extension=suffix))
markdown = result.markdown
if not isinstance(markdown, str) or len(markdown) > 256000:
    raise ValueError("MarkItDown output exceeds limit")
sys.stdout.buffer.write(markdown.encode("utf-8"))
"""
    result = subprocess.run(
        [MARKITDOWN_PYTHON, "-I", "-c", program, suffix],
        input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        env={"PATH": "/opt/lcsp-markitdown/bin:/usr/local/bin:/usr/bin:/bin",
             "HOME": "/workspace/runtime", "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1"},
        timeout=15, check=False,
    )
    if result.returncode or len(result.stdout) > MAX_TEXT_CHARS * 4:
        raise ValueError("MarkItDown conversion unavailable")
    return result.stdout.decode("utf-8")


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
    - Local MarkItDown conversion and original-coordinate extraction; no provider calls or source mutation.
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
        "markdownEngine": "Microsoft MarkItDown/" + MARKITDOWN_VERSION,
        "engineDependencySha256": _engine_fingerprint(),
    }
    lines = [
        "# Derived document Markdown — investigation only",
        "Source provenance: " + json.dumps(provenance, ensure_ascii=True, sort_keys=True),
        "Authority: CANDIDATE_ONLY. Markdown lines are not original source lines; only cite_repository_document with an original typed locator can mint document evidence.",
        "Coverage limitation: " + limitation,
    ]
    markdown = _markitdown(data, suffix)
    lines.extend(["", "## Microsoft MarkItDown — document-wide retrieval view",
                  "Document-wide conversion has no page/block alignment; verify against the original-coordinate section below.",
                  "MarkItDown output SHA-256: " + _sha(markdown.encode("utf-8"))])
    if not markdown.strip():
        lines.append("> [Coverage gap: MarkItDown returned no text]")
    for line in markdown.splitlines():
        clean = "".join(ch if ord(ch) >= 32 or ch == "\t" else "\ufffd" for ch in line)
        for start in range(0, max(1, len(clean)), 800):
            lines.append("> " + clean[start:start + 800])
    lines.extend(["", "## Original-coordinate verification view"])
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


def _replace_bytes(path: Path, data: bytes) -> None:
    """Business purpose: Publish one bounded runtime artifact without partial-file reuse.

    Business rules:
    - Create temporary files with private permissions in the trusted cache directory.
    Execution flow:
    1. Write a temporary file and atomically replace the digest-named target.
    2. Remove an unpublished temporary file on failure.
    Failure cases:
    - Filesystem errors propagate to the caller; no successful receipt is fabricated.
    Side effects:
    - Writes only the runtime document cache.
    """
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".pending-", delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(data)
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def materialize_markdown(
    data: bytes, *, path: str, snapshot_id: str, commit: str,
    repository_key: str | None = None, assessment_id: str = "",
    cache_dir: Path = DOCUMENT_CACHE_ROOT,
) -> str:
    """Business purpose: Retain a reusable Markdown file and original-document receipt in the isolated runtime.

    Business rules:
    - Cache identity binds assessment, snapshot, commit, path, original byte hash, converter and parser version.
    - Only a matching receipt and verified Markdown bytes can be reused.
    - Cache size is bounded; a full cache does not prevent read-only conversion.
    Execution flow:
    1. Derive a content-addressed identity from trusted pins and original bytes.
    2. Serialize reads and publication under the sandbox-local lock.
    3. Verify any existing receipt and Markdown digest, or regenerate and atomically publish both.
    Failure cases:
    - Corrupt or missing cache entries are regenerated; unsafe paths or cache I/O errors fail closed.
    Side effects:
    - Writes private derived Markdown and JSON receipts outside the original repository; no domain evidence or model calls.
    """
    import fcntl
    import stat

    suffix = PurePosixPath(path).suffix.lower()
    if suffix not in DOCUMENT_SUFFIXES or not data or len(data) > MAX_INPUT_BYTES:
        raise ValueError("Unsupported or oversized document")
    if suffix == ".pdf":
        from pypdf import __version__ as parser_version
    else:
        from defusedxml import __version__ as parser_version
    pins = {
        "assessmentId": assessment_id, "snapshotId": snapshot_id, "commitSha": commit,
        "repositoryKey": repository_key, "path": path, "originalSha256": _sha(data),
        "converterVersion": CONVERTER_VERSION, "parserVersion": parser_version,
        "markdownEngine": "Microsoft MarkItDown/" + MARKITDOWN_VERSION,
        "engineDependencySha256": _engine_fingerprint(),
    }
    digest = hashlib.sha256(json.dumps(pins, sort_keys=True, ensure_ascii=True).encode()).hexdigest()
    cache_dir.mkdir(mode=0o700, exist_ok=True)
    if cache_dir.resolve(strict=True) != cache_dir or not cache_dir.is_dir():
        raise ValueError("Unsafe runtime document cache")
    markdown_path = cache_dir / (digest + ".md")
    receipt_path = cache_dir / (digest + ".json")
    lock_path = cache_dir / ".lock"
    lock_fd = os.open(lock_path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(lock_fd, "rb") as lock:
        if not stat.S_ISREG(os.fstat(lock.fileno()).st_mode):
            raise ValueError("Unsafe document cache lock")
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        if any(target.is_symlink() or (target.exists() and not target.is_file())
               for target in (markdown_path, receipt_path)):
            raise ValueError("Unsafe document cache artifact")
        if markdown_path.is_file() and receipt_path.is_file():
            try:
                with receipt_path.open("rb") as stream:
                    receipt = json.loads(stream.read(16_385))
                with markdown_path.open("rb") as stream:
                    cached = stream.read(MAX_MARKDOWN_BYTES + 1)
                if (isinstance(receipt, dict) and receipt.get("source") == pins
                        and len(cached) <= MAX_MARKDOWN_BYTES and cached
                        and receipt.get("markdownSha256") == _sha(cached)):
                    return cached.decode("utf-8")
            except (ValueError, UnicodeError):
                pass
        markdown = render_markdown(data, path=path, snapshot_id=snapshot_id,
                                   commit=commit, repository_key=repository_key)
        encoded = markdown.encode("utf-8")
        if len(encoded) > MAX_MARKDOWN_BYTES:
            raise ValueError("Markdown artifact limit exceeded")
        # Count both complete and interrupted publications. At capacity, do not
        # evict other documents or allocate more cache storage.
        entries = {entry.stem for entry in cache_dir.iterdir() if entry.name != ".lock"}
        if digest in entries or len(entries) < MAX_CACHE_ENTRIES:
            _replace_bytes(markdown_path, encoded)
            _replace_bytes(receipt_path, json.dumps({
                "source": pins, "markdownSha256": _sha(encoded),
                "authority": "CANDIDATE_ONLY",
            }, sort_keys=True, ensure_ascii=True).encode("utf-8"))
        return markdown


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


def _load_pinned_document(root: str, relative: str) -> tuple[bytes, dict, str, str | None]:
    """Business purpose: Bind a document conversion to the trusted hydrated repository marker.

    Business rules:
    - Only fixed sandbox layouts and canonical paths are allowed; reject symlinks and out-of-scope paths.
    - Read the original bytes once under a strict size bound.
    Execution flow:
    1. Resolve the repository key, original path and marker for the selected layout.
    2. Check marker identity, scope, regular-file identity and bounded input.
    3. Return the exact bytes and marker.
    Failure cases:
    - Invalid scope, missing pins, links or inaccessible sources fail closed.
    Side effects:
    - Reads pinned source bytes and hydration metadata without mutation.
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
    assessment_id = marker.get("assessmentId", "")
    if not isinstance(assessment_id, str):
        raise ValueError("Invalid assessment pin")
    if not data or len(data) > MAX_INPUT_BYTES:
        raise ValueError("Document input limit exceeded")
    return data, marker, relative, key


def _read_pinned_document(root: str, relative: str) -> str:
    """Business purpose: Serve the derived Markdown view of a pinned document.

    Business rules:
    - Only hydrated original bytes may select the cache.
    Execution flow:
    1. Load the original bytes and marker, then materialize Markdown.
    Failure cases:
    - Invalid original or cache errors propagate as unavailable.
    Side effects:
    - Writes derived cache only.
    """
    data, marker, path, key = _load_pinned_document(root, relative)
    return materialize_markdown(data, path=path, snapshot_id=marker["snapshotId"], commit=marker["commitSha"],
                                repository_key=key, assessment_id=marker.get("assessmentId", ""))


MAX_EVIDENCE_EXCERPT_BYTES = 16_000


def extract_original_document_evidence(data: bytes, path: str, locator: dict) -> dict:
    """Business purpose: Verify one typed locator directly against original document bytes.

    Business rules:
    - Never read Markdown, cache, model text or inferred page alignment as evidence.
    - Only one nonempty native PDF page, Word paragraph or Word table cell is accepted.
    - Reject unsupported, ambiguous or oversized coordinates rather than truncating cited text.
    Execution flow:
    1. Validate input and the closed locator shape against its document format.
    2. Re-extract exact original-coordinate text and reject gaps.
    3. Compute original and excerpt digests and bind the parser version.
    Failure cases:
    - Invalid, missing, empty, partial or oversized coordinates fail closed.
    Side effects:
    - Pure original-byte extraction; no cache or provider writes.
    """
    if not isinstance(locator, dict) or not data or len(data) > MAX_INPUT_BYTES:
        raise ValueError("Invalid document evidence")
    kind = locator.get("kind")
    fields = {"PDF_PAGE": ("page",), "DOCX_PARAGRAPH": ("block",), "DOCX_TABLE_CELL": ("block", "row", "cell")}.get(kind)
    if fields is None or set(locator) != {"kind", *fields}:
        raise ValueError("Invalid document locator")
    if any(type(locator[field]) is not int or not 1 <= locator[field] <= (MAX_PAGES if field == "page" else MAX_BLOCKS) for field in fields):
        raise ValueError("Invalid document coordinate")
    if kind == "PDF_PAGE" and path.lower().endswith(".pdf"):
        from pypdf import __version__ as version
        extractor = f"pypdf/{version}/lcsp-document-evidence-v1"
        label = f"PDF page {locator['page']}"
        blocks = _pdf_blocks(data)
    elif kind != "PDF_PAGE" and path.lower().endswith(".docx"):
        from defusedxml import __version__ as version
        extractor = f"defusedxml/{version}/lcsp-document-evidence-v1"
        label = f"DOCX body block {locator['block']}"
        label += " paragraph" if kind == "DOCX_PARAGRAPH" else f" table row {locator['row']} cell {locator['cell']}"
        blocks = _docx_blocks(data)
    else:
        raise ValueError("Locator and document format mismatch")
    matching = [text for name, text in blocks if name == label]
    if (len(matching) != 1 or not matching[0].strip()
            or any(name.startswith(label + " unsupported") for name, _ in blocks)):
        raise ValueError("Document coordinate unavailable")
    excerpt = matching[0]
    if len(excerpt.encode("utf-8")) > MAX_EVIDENCE_EXCERPT_BYTES:
        raise ValueError("Document evidence excerpt exceeds limit")
    return {"locator": locator, "originalSha256": _sha(data),
            "excerptSha256": _sha(excerpt.encode("utf-8")), "extractor": extractor, "excerpt": excerpt}


def read_original_document_evidence(backend, path: str, locator: dict, pins: dict) -> dict:
    """Business purpose: Extract one original document coordinate in the isolated sandbox.

    Business rules:
    - Runtime-owned pins select the original source; the agent supplies only path and typed locator.
    - The fixed offline parser enforces original-file, scope and resource guards.
    Execution flow:
    1. Validate the literal path and invoke the trusted script in evidence mode.
    2. Verify response shape and hashes; return only bounded evidence data.
    Failure cases:
    - Unavailable or malformed output raises a stable error.
    Side effects:
    - Reads pinned original bytes only; no Markdown or domain writes.
    """
    relative = path[1:] if path.startswith("/") else path
    if not _canonical_path(relative):
        raise ValueError("Invalid document path")
    command = shlex.join([
        "env", "-i", "PATH=/app/deepagents/.venv/bin:/usr/local/bin:/usr/bin:/bin",
        "timeout", "--kill-after=2s", "20s", "python3", "-I",
        "/app/deepagents/tools/common/capabilities/platform/repository_document_markdown.py",
        backend.layout.root, relative, "--evidence",
        json.dumps({"locator": locator, "pins": pins}, ensure_ascii=True),
    ])
    try:
        result = backend.execute(command + " 2>/dev/null", timeout=25)
        if result.exit_code != 0 or len(result.output) > MAX_EVIDENCE_EXCERPT_BYTES * 12:
            raise ValueError("Document evidence unavailable")
        payload = json.loads(result.output)
        excerpt = payload["excerpt"]
        if (payload["locator"] != locator or not isinstance(excerpt, str) or not excerpt.strip()
                or len(excerpt.encode("utf-8")) > MAX_EVIDENCE_EXCERPT_BYTES
                or payload["excerptSha256"] != _sha(excerpt.encode("utf-8"))
                or not re.fullmatch(r"sha256:[0-9a-f]{64}", payload["originalSha256"])
                or not re.fullmatch(r"(?:pypdf|defusedxml)/[a-zA-Z0-9.+-]+/lcsp-document-evidence-v1", payload["extractor"])):
            raise ValueError("Invalid document evidence response")
        return payload
    except (AttributeError, KeyError, OSError, RuntimeError, subprocess.SubprocessError, TypeError, ValueError) as exc:
        raise ValueError("Document evidence unavailable") from exc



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
    - Read-only source access and bounded runtime Markdown cache; no source modification or model invocation.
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
        start, end, total, next_offset = (payload[k] for k in ("start_line", "end_line", "total_lines", "next_offset"))
        if (any(type(v) is not int for v in (start, end, total)) or start != offset + 1
                or not start <= end <= total or end - offset > min(limit, MAX_WINDOW_LINES)
                or next_offset != (end if end < total else None)):
            return ReadResult(error="document_markdown_invalid_response")
        if data["encoding"] != "utf-8" or not isinstance(data["content"], str) or len(data["content"]) > MAX_WINDOW_CHARS:
            return ReadResult(error="document_markdown_invalid_response")
        return ReadResult(file_data=data, total_lines=payload["total_lines"],
                          start_line=payload["start_line"], end_line=payload["end_line"],
                          next_offset=payload["next_offset"])
    except (AttributeError, KeyError, OSError, RuntimeError, subprocess.SubprocessError, TypeError, ValueError):
        return ReadResult(error="document_markdown_unavailable")


if __name__ == "__main__":
    import resource

    # Bound parser expansion, CPU and output even for malicious compressed documents.
    resource.setrlimit(resource.RLIMIT_AS, (1024 * 1024 * 1024, 1024 * 1024 * 1024))
    resource.setrlimit(resource.RLIMIT_CPU, (15, 16))
    root_arg, path_arg, offset_arg, limit_arg = sys.argv[1:]
    if offset_arg == "--evidence":
        request = json.loads(limit_arg)
        data, marker, relative, key = _load_pinned_document(root_arg, path_arg)
        expected = request["pins"]
        if (set(expected) != {"assessmentId", "snapshotId", "commitSha", "sourcePathPrefix", "repositoryKey"}
                or any(marker.get(field) != value for field, value in expected.items() if field != "repositoryKey")
                or expected["repositoryKey"] != key
                or (key is not None and marker.get("repositoryKey") != key)):
            raise ValueError("Document evidence pin mismatch")
        print(json.dumps(extract_original_document_evidence(data, relative, request["locator"]), ensure_ascii=True))
    else:
        print(json.dumps(markdown_window(_read_pinned_document(root_arg, path_arg), int(offset_arg), int(limit_arg)), ensure_ascii=True))
