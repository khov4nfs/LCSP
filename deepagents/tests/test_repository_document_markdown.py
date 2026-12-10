"""Document Markdown provenance and failure boundaries."""
from __future__ import annotations

import hashlib
import io
import json
import zipfile
from types import SimpleNamespace

import pytest
from defusedxml.common import DefusedXmlException
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from tools.common.capabilities.platform import repository_document_markdown as doc


@pytest.fixture(autouse=True)
def isolated_engine_double(monkeypatch):
    # The real, pinned Microsoft engine runs in the candidate Docker integration.
    # These tests isolate LCSP source-coordinate and cache invariants.
    monkeypatch.setattr(doc, "_engine_fingerprint", lambda: "sha256:" + "b" * 64)
    monkeypatch.setattr(doc, "_markitdown", lambda _data, _suffix: "# Converted document")


def sample_docx() -> bytes:
    xml = """<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:body>
      <w:p><w:r><w:t>Retention policy 7 days</w:t></w:r></w:p>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Approval required</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      <w:sdt/><w:sectPr/>
    </w:body></w:document>"""
    return docx_bytes(xml)


def docx_bytes(xml: str) -> bytes:
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as archive:
        archive.writestr("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        archive.writestr("_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
        archive.writestr("word/document.xml", xml)
    return stream.getvalue()


def sample_pdf() -> bytes:
    writer = PdfWriter()
    page = writer.add_blank_page(width=612, height=792)
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    })
    page[NameObject("/Resources")] = DictionaryObject({
        NameObject("/Font"): DictionaryObject({NameObject("/F1"): font}),
    })
    contents = DecodedStreamObject()
    contents.set_data(b"BT /F1 12 Tf 50 700 Td (PDF retention policy) Tj ET")
    page[NameObject("/Contents")] = writer._add_object(contents)
    writer.add_blank_page(width=612, height=792)
    stream = io.BytesIO()
    writer.write(stream)
    return stream.getvalue()


@pytest.mark.parametrize(("name", "factory", "expected"), [
    ("docs/policy.DOCX", sample_docx, "DOCX body block 2 table row 1 cell 1"),
    ("docs/policy.pdf", sample_pdf, "PDF page 2"),
])
def test_original_identity_and_locators_are_preserved(name, factory, expected):
    data = factory()
    kwargs = dict(path=name, snapshot_id="snapshot", commit="a" * 40, repository_key="backend")
    markdown = doc.render_markdown(data, **kwargs)
    assert markdown == doc.render_markdown(data, **kwargs)
    metadata = json.loads(markdown.splitlines()[1].removeprefix("Source provenance: "))
    assert metadata["markdownEngine"] == "Microsoft MarkItDown/0.1.10"
    assert "> # Converted document" in markdown
    assert metadata["path"] == name
    assert metadata["commitSha"] == "a" * 40
    assert metadata["snapshotId"] == "snapshot"
    assert metadata["repositoryKey"] == "backend"
    assert metadata["originalSha256"] == "sha256:" + hashlib.sha256(data).hexdigest()
    assert expected in markdown
    assert "CANDIDATE_ONLY" in markdown and "Coverage gap" in markdown
    assert "Extracted text SHA-256" in markdown
    if name.endswith(".DOCX"):
        assert "> Approval required" in markdown
        assert "sha256:" + hashlib.sha256(b"Approval required").hexdigest() in markdown
    else:
        assert "> PDF retention policy" in markdown


def test_rejects_invalid_oversized_encrypted_or_entity_bearing_documents(monkeypatch):
    kwargs = dict(path="x.pdf", snapshot_id="s", commit="a" * 40)
    with pytest.raises(Exception):  # parser-specific error is intentionally not model-facing
        doc.render_markdown(b"not a PDF", **kwargs)
    writer = PdfWriter()
    writer.add_blank_page(width=100, height=100)
    writer.encrypt("secret")
    stream = io.BytesIO()
    writer.write(stream)
    with pytest.raises(ValueError, match="Encrypted"):
        doc.render_markdown(stream.getvalue(), **kwargs)
    xml = '<!DOCTYPE x [<!ENTITY x SYSTEM "file:///etc/passwd">]><x>&x;</x>'
    with pytest.raises(DefusedXmlException):
        doc.render_markdown(docx_bytes(xml), **{**kwargs, "path": "x.docx"})
    monkeypatch.setattr(doc, "MAX_INPUT_BYTES", 4)
    with pytest.raises(ValueError, match="oversized"):
        doc.render_markdown(b"12345", **kwargs)


def test_read_windows_reassemble_exact_markdown(monkeypatch):
    markdown = doc.render_markdown(sample_docx(), path="policy.docx", snapshot_id="s", commit="a" * 40)
    monkeypatch.setattr(doc, "MAX_WINDOW_LINES", 2)
    offset, parts = 0, []
    while offset is not None:
        page = doc.markdown_window(markdown, offset, 2000)
        assert page["start_line"] == offset + 1
        parts.append(page["file_data"]["content"])
        offset = page["next_offset"]
    assert "".join(parts) == markdown
    assert doc.markdown_window(markdown, -1, 10)["error"]
    assert doc.markdown_window(markdown, 10_000, 10)["error"]


def test_parser_command_refuses_traversal_metadata_and_malformed_results():
    commands = []
    backend = SimpleNamespace(
        layout=SimpleNamespace(root="/workspace/repository"),
        execute=lambda *a, **kw: commands.append((a, kw)) or SimpleNamespace(exit_code=0, output="bad JSON"),
    )
    for path in ("../evil.pdf", "/.lcsp/agent/evil.pdf", "//etc/passwd.pdf", "/a/../b.pdf"):
        assert doc.read_repository_document(backend, path, 0, 10).error
    assert not commands
    assert doc.read_repository_document(backend, "/docs/a; echo evil.pdf", 0, 10).error
    assert len(commands) == 1
    command = commands[0][0][0]
    assert "'docs/a; echo evil.pdf'" in command
    assert "env -i" in command and "python3 -I" in command


def test_materialized_markdown_receipt_reuse_invalidation_and_tampering(tmp_path, monkeypatch):
    data = sample_docx()
    cache_dir = tmp_path / "documents"
    args = dict(path="docs/policy.docx", snapshot_id="s", commit="a" * 40,
                assessment_id="assessment", cache_dir=cache_dir)
    original = doc.materialize_markdown(data, **args)
    markdown_path, = cache_dir.glob("*.md")
    receipt_path, = cache_dir.glob("*.json")
    receipt = json.loads(receipt_path.read_text())
    assert receipt["source"]["originalSha256"] == "sha256:" + hashlib.sha256(data).hexdigest()
    assert receipt["markdownSha256"] == "sha256:" + hashlib.sha256(markdown_path.read_bytes()).hexdigest()
    assert receipt["authority"] == "CANDIDATE_ONLY"
    assert markdown_path.read_text() == original

    renderer = doc.render_markdown
    calls = []
    monkeypatch.setattr(doc, "render_markdown", lambda *a, **kw: calls.append(kw) or renderer(*a, **kw))
    assert doc.materialize_markdown(data, **args) == original
    assert calls == []
    markdown_path.write_text("tampered")
    assert doc.materialize_markdown(data, **args) == original
    assert len(calls) == 1
    doc.materialize_markdown(data, **{**args, "commit": "b" * 40})
    doc.materialize_markdown(data, **{**args, "assessment_id": "another"})
    assert len(list(cache_dir.glob("*.md"))) == 3
    monkeypatch.setattr(doc, "MAX_CACHE_ENTRIES", 3)
    assert doc.materialize_markdown(data, **{**args, "snapshot_id": "new"})
    assert len(list(cache_dir.glob("*.md"))) == 3


def test_runtime_cache_rejects_symlinked_artifacts(tmp_path):
    data = sample_docx()
    cache_dir = tmp_path / "documents"
    args = dict(path="policy.docx", snapshot_id="s", commit="a" * 40, cache_dir=cache_dir)
    doc.materialize_markdown(data, **args)
    markdown_path, = cache_dir.glob("*.md")
    target = tmp_path / "outside"
    target.write_text("unchanged")
    markdown_path.unlink()
    markdown_path.symlink_to(target)
    with pytest.raises(ValueError, match="Unsafe document cache artifact"):
        doc.materialize_markdown(data, **args)
    assert target.read_text() == "unchanged"


def test_engine_failure_does_not_publish_a_legacy_fallback(tmp_path, monkeypatch):
    def unavailable(*_args):
        raise ValueError("MarkItDown conversion unavailable")
    monkeypatch.setattr(doc, "_markitdown", unavailable)
    cache = tmp_path / "documents"
    with pytest.raises(ValueError, match="MarkItDown"):
        doc.materialize_markdown(sample_docx(), path="policy.docx", snapshot_id="s",
                                 commit="a" * 40, cache_dir=cache)
    assert not list(cache.glob("*.md")) and not list(cache.glob("*.json"))

def test_word_archive_limits_are_checked_before_upstream_conversion(monkeypatch):
    data = sample_docx()
    monkeypatch.setattr(doc, "MAX_DOCX_ARCHIVE_BYTES", 1)
    called = []
    monkeypatch.setattr(doc, "_markitdown", lambda *_args: called.append(True))
    with pytest.raises(ValueError, match="Unsafe Word archive"):
        doc.render_markdown(data, path="policy.docx", snapshot_id="s", commit="a" * 40)
    assert not called


def test_engine_dependency_change_invalidates_markdown_cache(tmp_path, monkeypatch):
    args = dict(path="policy.docx", snapshot_id="s", commit="a" * 40,
                cache_dir=tmp_path / "documents")
    data = sample_docx()
    doc.materialize_markdown(data, **args)
    monkeypatch.setattr(doc, "_engine_fingerprint", lambda: "sha256:" + "c" * 64)
    doc.materialize_markdown(data, **args)
    assert len(list(args["cache_dir"].glob("*.md"))) == 2


@pytest.mark.parametrize(("factory", "path", "locator", "expected"), [
    (sample_pdf, "policy.pdf", {"kind": "PDF_PAGE", "page": 1}, "PDF retention policy"),
    (sample_docx, "policy.docx", {"kind": "DOCX_PARAGRAPH", "block": 1}, "Retention policy 7 days"),
    (sample_docx, "policy.docx", {"kind": "DOCX_TABLE_CELL", "block": 2, "row": 1, "cell": 1}, "Approval required"),
])
def test_original_document_evidence_does_not_consult_markdown(factory, path, locator, expected, monkeypatch):
    data = factory()
    def forbidden(*_args):
        raise AssertionError("MarkItDown cannot authorize evidence")
    monkeypatch.setattr(doc, "_markitdown", forbidden)
    result = doc.extract_original_document_evidence(data, path, locator)
    assert expected in result["excerpt"]
    assert result["locator"] == locator
    assert result["originalSha256"] == "sha256:" + hashlib.sha256(data).hexdigest()
    assert result["excerptSha256"] == "sha256:" + hashlib.sha256(result["excerpt"].encode()).hexdigest()


@pytest.mark.parametrize("locator", [
    {"kind": "PDF_PAGE", "page": 2},
    {"kind": "PDF_PAGE", "page": 101},
    {"kind": "PDF_PAGE", "page": True},
    {"kind": "PDF_PAGE", "page": 1, "excerptSha256": "fake"},
    {"kind": "DOCX_PARAGRAPH", "block": 1},
])
def test_original_pdf_evidence_rejects_empty_wrong_or_model_supplied_coordinates(locator):
    with pytest.raises(ValueError):
        doc.extract_original_document_evidence(sample_pdf(), "policy.pdf", locator)


def test_original_docx_rejects_tracked_or_hidden_text():
    xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:ins><w:r><w:t>Unaccepted change</w:t></w:r></w:ins></w:p></w:body></w:document>'
    with pytest.raises(ValueError, match="coordinate unavailable"):
        doc.extract_original_document_evidence(docx_bytes(xml), "policy.docx", {"kind": "DOCX_PARAGRAPH", "block": 1})
