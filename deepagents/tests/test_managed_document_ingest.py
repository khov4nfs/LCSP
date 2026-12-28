"""Managed Legal Source document ingestion: extraction, structure profiles, the boundary hand-off.

Provider-free and network-free. Gazette regressions use the checked-in corpus.
"""

from __future__ import annotations

import re
import zipfile
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace

import pytest

from tools.common.capabilities.agent_runtime.boundary import (
    NonRetryableAgentBoundaryError,
    RetryableAgentBoundaryError,
)
from tools.common.capabilities.agent_runtime.invocation import AGENT_INVOCATION_BOUNDARIES
from tools.legal.managed_documents.boundary import (
    LEGAL_SOURCE_DOCUMENT_INGEST_COMMAND,
    ManagedDocumentIngestBoundary,
)
from tools.legal.managed_documents.chunker import (
    CONFIG_PATH,
    MAX_CHUNKS,
    ChunkingResult,
    UnknownStructureProfile,
    chunk_document,
    load_profiles,
    sha256_ref,
)
from tools.legal.managed_documents.client import IngestionApiError, StoredOriginal
from tools.legal.managed_documents.extract import (
    MEDIA_DOCX,
    MEDIA_HTML,
    MEDIA_PDF,
    MEDIA_TEXT,
    ExtractionError,
    extract_document,
)
from tools.legal.managed_documents.ingest import (
    FAILURE_CHUNK_LIMIT_EXCEEDED,
    FAILURE_NO_CHUNKS,
    ingest_document,
)

STATUTE = """\
QUỐC HỘI
Luật số 99/2099/QH99

Chương I
QUY ĐỊNH CHUNG
Điều 1. Phạm vi điều chỉnh
Luật này quy định về việc mẫu.
Điều 2. Nghĩa vụ chung
Tổ chức thực hiện phải:
1. Lập hồ sơ theo mẫu và lưu giữ hồ sơ đó.
a) Hồ sơ phải đầy đủ;
b) Hồ sơ phải đúng hạn.
2. Báo cáo định kỳ theo quy định tại Điều 1 của Luật này.
Điều 3. Hiệu lực
Luật này có hiệu lực từ ngày ký.
"""

ENGLISH = """\
Preamble words that precede any heading.
Article 1. Scope
This Act applies to samples.
Article 2: Duties
1. Keep records.
2. Report yearly.
Article 3 - Entry into force
Applies from signature.
"""

OUTLINE = """\
Intro text before the outline.
1 Purpose
Why this exists.
1.1 Background
Some background.
2 Rules
The rules apply.
2.1 Records
Keep records.
"""


def locators(result) -> list[str]:
    return [chunk["locator"] for chunk in result.chunks]


class TestHeadingTreeProfile:
    def test_splits_articles_and_clauses_with_hierarchy(self):
        result = chunk_document([STATUTE], profile="ARTICLES", retain_context_chunks=True)

        assert result.profile == "ARTICLES"
        assert locators(result) == [
            "art-1",
            "art-2",
            "art-2::cl-1",
            "art-2::cl-1::pt-a",
            "art-2::cl-1::pt-b",
            "art-2::cl-2",
            "art-3",
        ]
        by_locator = {chunk["locator"]: chunk for chunk in result.chunks}
        assert "chap-i" not in by_locator and "front-matter" not in by_locator
        assert by_locator["art-2"]["hierarchy"]["independentlySubstantive"] is False
        assert by_locator["art-2"]["content"] == "Điều 2. Nghĩa vụ chung\nTổ chức thực hiện phải:"
        clause = by_locator["art-2::cl-1"]
        assert clause["hierarchy"]["articleNumber"] == "2"
        assert clause["hierarchy"]["clauseNumber"] == "1"
        assert clause["hierarchy"]["independentlySubstantive"] is True
        assert "articleLeadIn" in clause["hierarchy"]
        # Points are independently addressable; cross-reference prose does not open an article.
        assert by_locator["art-2::cl-1::pt-b"]["content"] == "b) Hồ sơ phải đúng hạn."
        assert "Điều 1 của Luật này" in by_locator["art-2::cl-2"]["content"]
        point_hierarchy = by_locator["art-2::cl-1::pt-a"]["hierarchy"]
        assert point_hierarchy["articleHeading"].startswith("Điều 2.")
        assert point_hierarchy["articleLeadIn"].endswith(":")
        assert point_hierarchy["clauseNumbering"] == "1."

    def test_points_preserve_unicode_labels_continuations_and_distinct_status_addresses(self):
        text = "Article 1. Duties\n1. The following:\na) First point.\nIts continuation.\nd) Fourth.\nđ) Distinct fifth.\n2. Next clause."
        result = chunk_document([text], profile="ARTICLES", retain_context_chunks=True)
        assert locators(result) == [
            "art-1::cl-1",
            "art-1::cl-1::pt-a",
            "art-1::cl-1::pt-d",
            "art-1::cl-1::pt-đ",
            "art-1::cl-2",
        ]
        by_locator = {chunk["locator"]: chunk for chunk in result.chunks}
        assert by_locator["art-1::cl-1"]["content"] == "1. The following:"
        assert by_locator["art-1::cl-1"]["hierarchy"]["independentlySubstantive"] is False
        assert by_locator["art-1::cl-1"]["contentSha256"] == sha256_ref("1. The following:")
        assert by_locator["art-1::cl-1::pt-a"]["content"] == "a) First point.\nIts continuation."
        assert by_locator["art-1::cl-1::pt-đ"]["hierarchy"]["pointLabel"] == "đ"
        point_hierarchy = by_locator["art-1::cl-1::pt-a"]["hierarchy"]
        assert point_hierarchy["articleHeading"] == "Article 1. Duties"
        assert point_hierarchy["clauseNumbering"] == "1."
        assert point_hierarchy["clauseLeadIn"] == "The following:"
        assert "independentlySubstantive" not in point_hierarchy
        legacy = chunk_document([text], profile="ARTICLES")
        assert locators(legacy) == locators(result)[1:]
        assert [
            (chunk["locator"], chunk["contentSha256"]) for chunk in legacy.chunks
        ] == [
            (chunk["locator"], chunk["contentSha256"]) for chunk in result.chunks[1:]
        ]
        assert by_locator["art-1::cl-2"]["content"] == "2. Next clause."

    def test_front_matter_is_counted_but_not_emitted_as_a_provision(self):
        result = chunk_document([STATUTE], profile="ARTICLES")
        assert result.front_matter_characters > 0
        assert all(chunk["locator"] != "front-matter" for chunk in result.chunks)
        extracted = extract_document(MEDIA_TEXT, STATUTE.encode("utf-8"))
        assert extracted.pages == [STATUTE]
        assert "QUỐC HỘI" in extracted.pages[0]
        assert "Luật số 99/2099/QH99" in extracted.pages[0]

    def test_hashes_are_of_the_exact_stored_text(self):
        result = chunk_document([STATUTE], profile="ARTICLES")
        for chunk in result.chunks:
            assert chunk["contentSha256"] == sha256_ref(chunk["content"])

    def test_headings_come_from_configuration_not_code(self):
        result = chunk_document([ENGLISH], profile="ARTICLES")
        assert locators(result) == ["art-1", "art-2::cl-1", "art-2::cl-2", "art-3"]
        assert result.chunks[0]["hierarchy"]["articleTitle"] == "Scope"

    def test_only_the_next_clause_number_opens_a_clause(self):
        text = "Article 1. Scope\n1. First.\n3. Not the next clause.\n2. Second.\n"
        result = chunk_document([text], profile="ARTICLES")
        by_locator = {chunk["locator"]: chunk["content"] for chunk in result.chunks}
        assert sorted(by_locator) == ["art-1::cl-1", "art-1::cl-2"]
        assert "3. Not the next clause." in by_locator["art-1::cl-1"]

    def test_a_repeated_heading_keeps_its_text_under_a_distinct_locator(self):
        text = "Article 1. Scope\nfirst body\nArticle 1. Scope again\nsecond body\n"
        result = chunk_document([text], profile="ARTICLES")
        assert locators(result) == ["art-1", "art-1::dup-2"]
        assert "second body" in result.chunks[1]["content"]


class TestOtherProfiles:
    def test_numbered_sections_nest_by_number(self):
        result = chunk_document([OUTLINE], profile="NUMBERED_SECTIONS")
        assert locators(result) == [
            "sec-1",
            "sec-1::sec-1.1",
            "sec-2",
            "sec-2::sec-2.1",
        ]
        assert result.front_matter_characters > 0
        assert all(
            chunk["hierarchy"]["structureClassification"] == "UNCLASSIFIED"
            for chunk in result.chunks
        )

    def test_paragraph_windows_cover_all_text_and_carry_pages(self):
        pages = ["alpha " * 400, "beta " * 400, "gamma " * 400]
        result = chunk_document(pages, profile="PARAGRAPHS")
        assert result.profile == "PARAGRAPHS"
        assert all(len(chunk["content"]) <= load_profiles()["maxChunkCharacters"] for chunk in result.chunks)
        assert result.chunks[0]["pageStart"] == 1
        assert result.chunks[-1]["pageEnd"] == 3

    def test_auto_picks_the_first_profile_with_enough_headings_else_paragraphs(self):
        assert chunk_document([STATUTE], profile="AUTO").profile == "ARTICLES"
        outline = chunk_document([OUTLINE], profile="AUTO")
        assert outline.profile == "PARAGRAPHS"
        assert all(
            chunk["hierarchy"]["structureClassification"] == "UNCLASSIFIED"
            for chunk in outline.chunks
        )
        plain = chunk_document(["just some words\nwith no structure at all\n"], profile="AUTO")
        assert plain.profile == "PARAGRAPHS"
        assert plain.chunks

    def test_a_structured_profile_with_no_structure_still_keeps_the_text(self):
        result = chunk_document(["nothing that looks like a heading here\n"], profile="ARTICLES")
        assert result.profile == "PARAGRAPHS"
        assert result.chunks[0]["content"].startswith("nothing")

    def test_unknown_profile_is_refused(self):
        with pytest.raises(UnknownStructureProfile):
            chunk_document(["x"], profile="NOT_A_PROFILE")

    def test_an_oversized_provision_is_split_into_parts_that_keep_its_ancestry(self):
        long_clause = "Article 1. Scope\n1. " + "word " * 3000 + "\n"
        result = chunk_document([long_clause], profile="ARTICLES")
        parts = [loc for loc in locators(result) if "::part-" in loc]
        assert len(parts) >= 2
        assert all(loc.startswith("art-1::cl-1::part-") for loc in parts)
        assert all(
            chunk["hierarchy"].get("partOf") == "art-1::cl-1"
            for chunk in result.chunks
            if "::part-" in chunk["locator"]
        )

    def test_markdown_heading_markers_do_not_hide_numbered_sections(self):
        result = chunk_document(["# 1 Purpose\ntext\n## 1.1 Detail\nmore\n# 2 Rules\nx\n"], profile="NUMBERED_SECTIONS", markdown=True)
        assert locators(result) == ["sec-1", "sec-1::sec-1.1", "sec-2"]


def minimal_pdf(lines: list[str], *, final_break: bool = False) -> bytes:
    """A one-page PDF with a Helvetica text layer, built by hand (no PDF writer needed)."""
    stream = "BT /F1 12 Tf 14 TL 50 750 Td " + " T* ".join(f"({line}) Tj" for line in lines) + " ET"
    # Model a PDF that advances the line after the final text run.
    if final_break:
        stream = stream.removesuffix(" ET") + " T* ET"
    objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
        "/Resources << /Font << /F1 5 0 R >> >> >>",
        f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    body = b"%PDF-1.4\n"
    offsets = []
    for number, content in enumerate(objects, start=1):
        offsets.append(len(body))
        body += f"{number} 0 obj\n{content}\nendobj\n".encode()
    xref = len(body)
    body += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    for offset in offsets:
        body += f"{offset:010d} 00000 n \n".encode()
    body += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF".encode()
    return body


def minimal_docx(paragraphs: list[str]) -> bytes:
    ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    body = "".join(f'<w:p><w:r><w:t xml:space="preserve">{p}</w:t></w:r></w:p>' for p in paragraphs)
    xml = f'<?xml version="1.0"?><w:document xmlns:w="{ns}"><w:body>{body}</w:body></w:document>'
    buffer = BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("word/document.xml", xml)
    return buffer.getvalue()


class TestExtraction:
    def test_scanned_pages_use_existing_ocr_and_preserve_page_numbers_and_original(self, monkeypatch):
        from tools.legal.sources.scripts.ocr_legal_pdf import LegalPdfOcr, OcrPage

        source = b"original-pdf-bytes"
        pages = [
            SimpleNamespace(extract_text=lambda: "Article 1. Scope and existing text.", images=[]),
            SimpleNamespace(extract_text=lambda: "", images=[object()]),
            SimpleNamespace(extract_text=lambda: "", images=[]),
        ]
        monkeypatch.setattr("pypdf.PdfReader", lambda _: SimpleNamespace(is_encrypted=False, pages=pages))

        def recognize(self, *, pdf_path, page_numbers):
            assert pdf_path.read_bytes() == source
            assert page_numbers == [2]
            return [OcrPage(2, "Điều 2. Nội dung được nhận dạng từ trang gốc.", "sha256:ocr")]

        monkeypatch.setattr(LegalPdfOcr, "extract_pages", recognize)
        document = extract_document(MEDIA_PDF, source)
        assert document.pages[0] == "Article 1. Scope and existing text."
        assert document.pages[1] == "Điều 2. Nội dung được nhận dạng từ trang gốc."
        assert document.pages[2] == ""
        assert document.gaps == [{"page": 3, "kind": "NO_TEXT_LAYER"}]
        assert "tesseract:vie+eng@300dpi" in document.tool

    def test_scanned_pdf_ocr_failure_is_not_reported_ready(self, monkeypatch):
        from tools.legal.sources.scripts.ocr_legal_pdf import LegalPdfOcr

        page = SimpleNamespace(extract_text=lambda: "", images=[object()])
        monkeypatch.setattr("pypdf.PdfReader", lambda _: SimpleNamespace(is_encrypted=False, pages=[page]))

        def unavailable(self, **kwargs):
            raise RuntimeError("OCR prerequisite unavailable")

        monkeypatch.setattr(LegalPdfOcr, "extract_pages", unavailable)
        result = ingest_document(data=b"original", media_type=MEDIA_PDF, structure_profile="AUTO", attempt=2)
        assert result == {"outcome": "FAILED", "attempt": 2, "failureCode": "EXTRACTION_FAILED"}

    def test_mixed_pdf_matrix_native_scanned_blank_and_ocr_gap(self, monkeypatch):
        from tools.legal.sources.scripts.ocr_legal_pdf import LegalPdfOcr, OcrPage

        source = b"mixed-pdf-source-bytes"
        pages = [
            SimpleNamespace(extract_text=lambda: "Article 1. Scope of the instrument.", images=[]),
            SimpleNamespace(extract_text=lambda: "", images=[object()]),
            SimpleNamespace(extract_text=lambda: "", images=[]),
            SimpleNamespace(extract_text=lambda: "Điều 3. Hiệu lực thi hành từ ngày ký.", images=[]),
        ]
        monkeypatch.setattr("pypdf.PdfReader", lambda _: SimpleNamespace(is_encrypted=False, pages=pages))

        def recognize(self, *, pdf_path, page_numbers):
            assert page_numbers == [2]
            return [OcrPage(2, "Điều 2. Nội dung được nhận dạng qua OCR.", "sha256:ocr2")]

        monkeypatch.setattr(LegalPdfOcr, "extract_pages", recognize)
        document = extract_document(MEDIA_PDF, source)

        assert document.page_count == 4
        assert document.pages[0] == "Article 1. Scope of the instrument."
        assert document.pages[1] == "Điều 2. Nội dung được nhận dạng qua OCR."
        assert document.pages[2] == ""
        assert document.pages[3] == "Điều 3. Hiệu lực thi hành từ ngày ký."
        assert document.gaps == [{"page": 3, "kind": "NO_TEXT_LAYER"}]
        assert "pypdf+tesseract:vie+eng@300dpi" in document.tool

        # Verify through ingest_document
        result = ingest_document(data=source, media_type=MEDIA_PDF, structure_profile="AUTO", attempt=1)
        assert result["outcome"] == "READY"
        assert result["extraction"]["pageCount"] == 4
        assert result["extraction"]["gaps"] == [{"page": 3, "kind": "NO_TEXT_LAYER"}]
        assert result["extraction"]["pages"] == document.pages

    @pytest.mark.parametrize("final_break", [False, True])
    def test_pdf_preserves_only_explicit_final_line_break(self, final_break):
        # One terminal newline changes the frozen page digest even when chunks match.
        lines = ["Article 1. Scope", "This Act applies to samples."]
        pdf = minimal_pdf(lines, final_break=final_break)
        expected = "\n".join(lines) + ("\n" if final_break else "")
        assert extract_document(MEDIA_PDF, pdf).pages == [expected]

    def test_pdf_text_layer_is_read(self):
        pdf = minimal_pdf(["Article 1. Scope", "This Act applies to samples.", "Article 2. Duties", "Keep records."])
        document = extract_document(MEDIA_PDF, pdf)
        assert document.page_count == 1
        assert "Article 1. Scope" in document.pages[0]
        assert document.tool == "pypdf"

    def test_a_pdf_without_a_text_layer_is_reported_not_guessed(self):
        with pytest.raises(ExtractionError) as raised:
            extract_document(MEDIA_PDF, minimal_pdf([]))
        assert raised.value.code == "NO_EXTRACTABLE_TEXT"

    def test_a_corrupt_pdf_is_an_extraction_failure(self):
        with pytest.raises(ExtractionError) as raised:
            extract_document(MEDIA_PDF, b"%PDF-1.7 this is not a pdf")
        assert raised.value.code == "EXTRACTION_FAILED"

    def test_docx_paragraphs_are_read(self):
        document = extract_document(MEDIA_DOCX, minimal_docx(["Article 1. Scope", "Applies to samples and more."]))
        assert document.pages == ["Article 1. Scope\nApplies to samples and more."]

    def test_docx_windows_part_separators_are_read_without_changing_original_bytes(self):
        original = minimal_docx(["Article 1. Scope", "Applies to samples and more."])
        buffer = BytesIO()
        with zipfile.ZipFile(BytesIO(original)) as source, zipfile.ZipFile(buffer, "w") as target:
            for part in source.infolist():
                target.writestr(part.filename.replace("/", "\\"), source.read(part))
        assert extract_document(MEDIA_DOCX, buffer.getvalue()).pages == extract_document(MEDIA_DOCX, original).pages

    def test_docx_ambiguous_part_aliases_fail_closed(self):
        buffer = BytesIO(minimal_docx(["Article 1. Scope", "Applies to samples and more."]))
        with zipfile.ZipFile(buffer, "a") as archive:
            archive.writestr("word\\document.xml", archive.read("word/document.xml"))
        with pytest.raises(ExtractionError) as raised:
            extract_document(MEDIA_DOCX, buffer.getvalue())
        assert raised.value.code == "EXTRACTION_FAILED"

    def test_a_docx_that_is_not_a_zip_is_an_extraction_failure(self):
        with pytest.raises(ExtractionError) as raised:
            extract_document(MEDIA_DOCX, b"PK\x03\x04 broken")
        assert raised.value.code == "EXTRACTION_FAILED"

    def test_html_text_keeps_blocks_and_drops_scripts(self):
        html = (
            b"<html><head><title>t</title><style>x{}</style></head><body>"
            b"<h1>Article 1. Scope</h1><p>Applies &amp; binds.</p><script>alert(1)</script>"
            b"<p>Second paragraph here.</p></body></html>"
        )
        text = extract_document(MEDIA_HTML, html).pages[0]
        assert "alert" not in text and "x{}" not in text
        assert "Applies & binds." in text
        assert text.index("Article 1. Scope") < text.index("Second paragraph")

    def test_text_is_nfc_and_free_of_control_characters(self):
        decomposed = "Phạm vi".replace("ạ", "ạ") + "\x00 hết\r\nDòng hai kéo dài đủ ký tự"
        text = extract_document(MEDIA_TEXT, decomposed.encode()).pages[0]
        assert "\x00" not in text and "\r" not in text
        assert "Phạm" in text

    def test_an_unsupported_type_is_refused(self):
        with pytest.raises(ExtractionError) as raised:
            extract_document("application/zip", b"anything long enough to read")
        assert raised.value.code == "UNSUPPORTED_MEDIA_TYPE"


class TestIngestResult:
    def test_ready_result_has_the_contract_shape(self):
        result = ingest_document(data=STATUTE.encode(), media_type=MEDIA_TEXT, structure_profile="AUTO", attempt=3)

        assert result["outcome"] == "READY" and result["attempt"] == 3
        assert set(result["extraction"]) == {
            "tool",
            "toolVersion",
            "structureProfile",
            "pageCount",
            "textSha256",
            "characterCount",
            "frontMatterCharacters",
            "pages",
            "gaps",
        }
        assert result["extraction"]["gaps"] == []  # checked, nothing missing
        assert result["extraction"]["structureProfile"] == "ARTICLES"
        assert set(result["chunks"][0]) == {
            "locator",
            "content",
            "contentSha256",
            "hierarchy",
            "pageStart",
            "pageEnd",
        }

    def test_document_problems_become_failure_codes(self):
        assert ingest_document(data=b"x" * 5, media_type=MEDIA_TEXT, structure_profile="AUTO", attempt=1) == {
            "outcome": "FAILED",
            "attempt": 1,
            "failureCode": "NO_EXTRACTABLE_TEXT",
        }
        assert ingest_document(data=b"x" * 50, media_type="image/png", structure_profile="AUTO", attempt=2)[
            "failureCode"
        ] == "UNSUPPORTED_MEDIA_TYPE"
        assert ingest_document(data=STATUTE.encode(), media_type=MEDIA_TEXT, structure_profile="BOGUS", attempt=1)[
            "failureCode"
        ] == "EXTRACTION_FAILED"

    def test_configured_profile_names_match_the_contract_value_set(self):
        # The API contract accepts exactly these ids; the runtime must define each of them.
        assert set(load_profiles()["profiles"]) == {"ARTICLES", "NUMBERED_SECTIONS", "PARAGRAPHS"}
        assert CONFIG_PATH.exists()

    def test_chunk_boundary_matrix_zero_19999_20000_20001(self, monkeypatch):
        # Synthetic boundary harness isolating the 0, 19999, 20000, 20001 chunk threshold
        import tools.legal.managed_documents.ingest as ingest_mod

        def synthetic_chunk(i: int) -> dict:
            content = f"Article {i}. Rule text."
            return {
                "locator": f"art-{i}",
                "content": content,
                "contentSha256": sha256_ref(content),
                "hierarchy": {"articleNumber": str(i)},
                "pageStart": 1,
                "pageEnd": 1,
            }

        # 0 chunks -> NO_CHUNKS failure
        monkeypatch.setattr(
            ingest_mod,
            "chunk_document",
            lambda *_, **__: ChunkingResult(profile="ARTICLES", chunks=[], front_matter_characters=0),
        )
        res_zero = ingest_document(data=STATUTE.encode(), media_type=MEDIA_TEXT, structure_profile="AUTO", attempt=1)
        assert res_zero == {
            "outcome": "FAILED",
            "attempt": 1,
            "failureCode": FAILURE_NO_CHUNKS,
        }

        # 19,999 chunks -> READY
        chunks_19999 = [synthetic_chunk(i) for i in range(1, 20000)]
        monkeypatch.setattr(
            ingest_mod,
            "chunk_document",
            lambda *_, **__: ChunkingResult(profile="ARTICLES", chunks=chunks_19999, front_matter_characters=0),
        )
        res_19999 = ingest_document(data=STATUTE.encode(), media_type=MEDIA_TEXT, structure_profile="AUTO", attempt=2)
        assert res_19999["outcome"] == "READY"
        assert res_19999["attempt"] == 2
        assert len(res_19999["chunks"]) == 19999

        # 20,000 chunks (exact boundary limit) -> READY
        chunks_20000 = [synthetic_chunk(i) for i in range(1, 20001)]
        monkeypatch.setattr(
            ingest_mod,
            "chunk_document",
            lambda *_, **__: ChunkingResult(profile="ARTICLES", chunks=chunks_20000, front_matter_characters=0),
        )
        res_20000 = ingest_document(data=STATUTE.encode(), media_type=MEDIA_TEXT, structure_profile="AUTO", attempt=3)
        assert res_20000["outcome"] == "READY"
        assert res_20000["attempt"] == 3
        assert len(res_20000["chunks"]) == 20000

        # 20,001 chunks (exceeds limit by 1) -> CHUNK_LIMIT_EXCEEDED failure
        chunks_20001 = [synthetic_chunk(i) for i in range(1, 20002)]
        monkeypatch.setattr(
            ingest_mod,
            "chunk_document",
            lambda *_, **__: ChunkingResult(profile="ARTICLES", chunks=chunks_20001, front_matter_characters=0),
        )
        res_20001 = ingest_document(data=STATUTE.encode(), media_type=MEDIA_TEXT, structure_profile="AUTO", attempt=4)
        assert res_20001 == {
            "outcome": "FAILED",
            "attempt": 4,
            "failureCode": FAILURE_CHUNK_LIMIT_EXCEEDED,
        }
        # Fail-closed: ensure no partial chunk list is emitted
        assert "chunks" not in res_20001

    def test_over_limit_refuses_partial_chunk_list(self, monkeypatch):
        import tools.legal.managed_documents.ingest as ingest_mod

        overflow = [
            {"locator": f"art-{i}", "content": "x", "contentSha256": sha256_ref("x"), "hierarchy": {}, "pageStart": 1, "pageEnd": 1}
            for i in range(MAX_CHUNKS + 10)
        ]
        monkeypatch.setattr(
            ingest_mod,
            "chunk_document",
            lambda *_, **__: ChunkingResult(profile="ARTICLES", chunks=overflow, front_matter_characters=0),
        )
        result = ingest_document(data=STATUTE.encode(), media_type=MEDIA_TEXT, structure_profile="AUTO", attempt=1)
        assert result["outcome"] == "FAILED"
        assert result["failureCode"] == "CHUNK_LIMIT_EXCEEDED"
        assert "chunks" not in result


MESSAGE = {"documentRowId": "5e3a4a0c-0a3e-4a86-9b88-1f0c3b9a8e11", "attempt": 2}


class FakeClient:
    def __init__(self, *, original=None, fetch_error=None, post_errors=None):
        self.original = original or StoredOriginal(STATUTE.encode(), MEDIA_TEXT, "AUTO")
        self.fetch_error = fetch_error
        self.post_errors = list(post_errors or [])
        self.posted: list[dict] = []

    def fetch_original(self, document_row_id, attempt):
        if self.fetch_error:
            raise self.fetch_error
        return self.original

    def post_result(self, document_row_id, result):
        self.posted.append(result)
        if self.post_errors:
            raise self.post_errors.pop(0)
        return {"applied": True, "state": result["outcome"]}


def boundary(client):
    config = SimpleNamespace(nestjs_api_base_url="http://api", worker_api_key="k")
    return ManagedDocumentIngestBoundary(config, client=client)


class TestBoundary:
    def test_is_registered_for_its_command(self):
        entries = [b for b in AGENT_INVOCATION_BOUNDARIES if b.source_event == LEGAL_SOURCE_DOCUMENT_INGEST_COMMAND]
        assert len(entries) == 1
        assert entries[0].target.endswith("ManagedDocumentIngestBoundary")
        assert ManagedDocumentIngestBoundary.source_event == LEGAL_SOURCE_DOCUMENT_INGEST_COMMAND

    def test_ingests_and_posts_the_result_for_the_requested_attempt(self):
        client = FakeClient()
        outcome = boundary(client).handle(MESSAGE, "corr")
        assert outcome == {"state": "READY", "applied": True}
        assert client.posted[0]["attempt"] == 2 and client.posted[0]["outcome"] == "READY"

    def test_a_bad_command_is_not_retried(self):
        for message in ({}, {"documentRowId": "nope", "attempt": 1}, {**MESSAGE, "attempt": 0}, {**MESSAGE, "attempt": "1"}):
            with pytest.raises(NonRetryableAgentBoundaryError):
                boundary(FakeClient()).handle(message, "corr")

    def test_a_stale_or_settled_delivery_is_skipped(self):
        client = FakeClient(fetch_error=IngestionApiError(409, "LEGAL_SOURCE_DOCUMENT_NOT_RETRYABLE"))
        assert boundary(client).handle(MESSAGE, "corr") == {
            "state": "SKIPPED",
            "reason": "LEGAL_SOURCE_DOCUMENT_NOT_RETRYABLE",
        }
        assert client.posted == []

    def test_a_deleted_documents_404_fetch_is_settled_without_retry(self):
        client = FakeClient(fetch_error=IngestionApiError(404, "LEGAL_SOURCE_DOCUMENT_NOT_FOUND"))

        assert boundary(client).handle(MESSAGE, "corr") == {
            "state": "SKIPPED",
            "reason": "LEGAL_SOURCE_DOCUMENT_NOT_FOUND",
        }
        assert client.posted == []

    def test_a_deleted_documents_404_callback_is_settled_without_retry(self):
        client = FakeClient(post_errors=[IngestionApiError(404, "LEGAL_SOURCE_DOCUMENT_NOT_FOUND")])

        assert boundary(client).handle(MESSAGE, "corr") == {
            "state": "SKIPPED",
            "reason": "LEGAL_SOURCE_DOCUMENT_NOT_FOUND",
        }
        assert len(client.posted) == 1

    def test_a_server_error_is_left_to_the_queue_to_redeliver(self):
        with pytest.raises(RetryableAgentBoundaryError):
            boundary(FakeClient(fetch_error=IngestionApiError(503, "HTTP_503"))).handle(MESSAGE, "corr")

    def test_an_api_transport_failure_is_left_to_the_queue_to_redeliver(self):
        import httpx

        with pytest.raises(RetryableAgentBoundaryError):
            boundary(
                FakeClient(fetch_error=httpx.ConnectError("connection refused"))
            ).handle(MESSAGE, "corr")

    def test_a_callback_transport_failure_is_left_to_the_queue_to_redeliver(self):
        import httpx

        with pytest.raises(RetryableAgentBoundaryError):
            boundary(
                FakeClient(post_errors=[httpx.ConnectError("connection lost")])
            ).handle(MESSAGE, "corr")

    def test_a_rejected_request_is_terminal(self):
        with pytest.raises(NonRetryableAgentBoundaryError):
            boundary(FakeClient(fetch_error=IngestionApiError(403, "FORBIDDEN"))).handle(MESSAGE, "corr")

    def test_a_document_that_cannot_be_read_is_recorded_as_failed_not_lost(self):
        client = FakeClient(original=StoredOriginal(b"%PDF-1.7 broken", MEDIA_PDF, "AUTO"))
        assert boundary(client).handle(MESSAGE, "corr") == {"state": "FAILED", "applied": True}
        assert client.posted == [{"outcome": "FAILED", "attempt": 2, "failureCode": "EXTRACTION_FAILED"}]

    def test_a_result_the_api_refuses_is_recorded_as_a_failed_document(self):
        client = FakeClient(post_errors=[IngestionApiError(422, "LEGAL_SOURCE_INGESTION_RESULT_INVALID")])
        boundary(client).handle(MESSAGE, "corr")
        assert [p["outcome"] for p in client.posted] == ["READY", "FAILED"]

    def test_a_parser_crash_settles_as_a_failed_document(self, monkeypatch):
        import tools.legal.managed_documents.boundary as module

        monkeypatch.setattr(module, "ingest_document", lambda **_: (_ for _ in ()).throw(RuntimeError("boom")))
        client = FakeClient()
        boundary(client).handle(MESSAGE, "corr")
        assert client.posted[0]["failureCode"] == "EXTRACTION_FAILED"

    def test_chunk_limit_exceeded_settles_as_failed_document(self, monkeypatch):
        import tools.legal.managed_documents.boundary as module

        monkeypatch.setattr(
            module,
            "ingest_document",
            lambda **kwargs: {"outcome": "FAILED", "attempt": kwargs["attempt"], "failureCode": "CHUNK_LIMIT_EXCEEDED"},
        )
        client = FakeClient()
        outcome = boundary(client).handle(MESSAGE, "corr")
        assert outcome == {"state": "FAILED", "applied": True}
        assert client.posted == [{"outcome": "FAILED", "attempt": 2, "failureCode": "CHUNK_LIMIT_EXCEEDED"}]


class TestLawAgnostic:
    """What the platform reasons over is data an administrator manages, never code."""

    IDENTITY = re.compile(r"\b\d{1,4}[-/]\d{4}[-/][A-Z]{2,}\d*\b|VN-LEGAL|vbpl\.vn|congbao|Quốc hội", re.IGNORECASE)

    def test_managed_ingestion_code_names_no_instrument(self):
        package = Path(__file__).resolve().parents[1] / "tools" / "legal" / "managed_documents"
        for file in sorted(package.glob("*.py")):
            assert not self.IDENTITY.search(file.read_text(encoding="utf-8")), file.name

    def test_structure_profiles_define_headings_not_instruments(self):
        text = CONFIG_PATH.read_text(encoding="utf-8")
        assert not self.IDENTITY.search(text)


def test_gazette_pdf_glyph_spacing_is_repaired_before_chunking():
    # Real PDF positioning adjustments can split an accented syllable before chunking.
    corpus = Path(__file__).resolve().parents[1] / "evals/corpora/vn-cong-bao-v1"
    data = (corpus / "02-71-2025-QH15.pdf").read_bytes()
    actual = ingest_document(data=data, media_type=MEDIA_PDF, structure_profile="AUTO", attempt=1)
    assert actual["outcome"] == "READY"
    extraction = actual["extraction"]
    pages = extraction["pages"]
    assert extraction["pageCount"] == len(pages) == 31
    assert "chuyển sang sử dụng trên sản phẩm" in pages[15]
    assert "giải quyết khó khăn" in pages[30]
    assert "Việt Nam khóa XV" in pages[30]
    assert "Điểm b khoản 1 Điều 3" in pages[29]
    assert extraction["textSha256"] == sha256_ref("\n".join(pages))
    chunk = next(chunk for chunk in actual["chunks"] if chunk["locator"] == "art-26::cl-2")
    assert chunk["pageStart"] == chunk["pageEnd"] == 16
    assert "chuyển sang sử dụng trên sản phẩm" in chunk["content"]
    assert chunk["contentSha256"] == sha256_ref(chunk["content"])


def test_gazette_pdf_repairs_verified_phrase_when_layout_also_has_a_gap():
    # This source draws the two parts of “mạng” far apart, even in layout mode.
    corpus = Path(__file__).resolve().parents[1] / "evals/corpora/vn-cong-bao-v1"
    document = extract_document(MEDIA_PDF, (corpus / "01-134-2025-QH15.pdf").read_bytes())
    assert "tính mạng, sức" in document.pages[2]


def test_pdf_layout_cannot_remove_citation_unit_table_or_line_boundaries():
    from tools.legal.managed_documents.extract import _repair_pdf_syllable_spacing

    # Layout may print separate labels, units or columns as a single token.
    # Only the uniquely aligned inline glyph gap is eligible for removal.
    native = "Điểm b ở khoản 2, cách 10 m ở đây.\nTr  ên | c\tấp\ng iải\ng iải\nchuy ển sang\nViệ\nt Nam"
    layout = "Điểm bở khoản 2, cách 10 mở đây.\nTrên | cấp\ngiải\ngiải\nchuyển sang\nViệt Nam"
    page = SimpleNamespace(extract_text=lambda **_options: layout)
    assert _repair_pdf_syllable_spacing(page, native) == native.replace("chuy ển", "chuyển")


def test_architecture_acceptance_pdf_matches_provider_free_extraction_receipt():
    import json
    fixture = Path(__file__).resolve().parents[2] / "tests/fixtures/legal-graph"
    data = (fixture / "source.pdf").read_bytes()
    expected = json.loads((fixture / "extraction.json").read_text())
    # Keep the frozen v1.3 receipt verifiable without rewriting historical evidence.
    legacy = ingest_document(data=data, media_type="application/pdf", structure_profile="ARTICLES", attempt=1, retain_context_chunks=False)
    assert legacy == expected
    # New hierarchy metadata is not retroactively added to the frozen receipt.
    actual = ingest_document(data=data, media_type="application/pdf", structure_profile="ARTICLES", attempt=1)
    assert actual["outcome"] == "READY"
    assert actual["extraction"] == {**expected["extraction"], "toolVersion": "1.6.0"}
    for old in expected["chunks"]:
        current = next(chunk for chunk in actual["chunks"] if chunk["locator"] == old["locator"])
        assert current["content"] == old["content"]
        assert current["contentSha256"] == old["contentSha256"]
    assert actual["extraction"]["pageCount"] == 3


def test_managed_ingestion_versions_context_chunks_without_rewriting_legacy_receipts():
    text = b"Article 1. Duties\n1. The following:\na) First point.\n2. Next clause."
    current = ingest_document(data=text, media_type=MEDIA_TEXT, structure_profile="ARTICLES", attempt=1, leaf_only=False)
    legacy = ingest_document(data=text, media_type=MEDIA_TEXT, structure_profile="ARTICLES", attempt=1, retain_context_chunks=False)
    assert current["outcome"] == legacy["outcome"] == "READY"
    assert current["extraction"]["toolVersion"] == "1.6.0"
    assert legacy["extraction"]["toolVersion"] == "1.3.0"
    assert current["chunks"][0]["locator"] == "art-1::cl-1"
    assert current["chunks"][0]["hierarchy"]["independentlySubstantive"] is False
    assert current["chunks"][0]["hierarchy"]["chunkRole"] == "CONTEXT"
    assert [
        (chunk["locator"], chunk["contentSha256"]) for chunk in current["chunks"][1:]
    ] == [
        (chunk["locator"], chunk["contentSha256"]) for chunk in legacy["chunks"]
    ]
    assert current["chunks"][1]["hierarchy"]["pointHeading"] == "a) First point."
    assert "chunkRole" not in current["chunks"][1]["hierarchy"]


def test_pdf_margin_multi_issue_header_and_alternating_page_numbers():
    from tools.legal.managed_documents.extract import (
        _pdf_layout_noise_keys, _remove_positionally_confirmed_pdf_lines,
    )

    masthead = "CÔNG BÁO/SỐ 123 + 124/NGÀY 01-02-2026"
    pages = [
        (f"{masthead}\n12\nĐiều 1. Phạm vi\nNội dung pháp luật.",
         [(masthead, 760), ("12", 760), ("Điều 1. Phạm vi", 690), ("Nội dung pháp luật.", 650)], 0, 800, 0),
        (f"{masthead}\nNội dung tiếp theo.\n13",
         [(masthead, 760), ("Nội dung tiếp theo.", 680), ("13", 30)], 0, 800, 0),
    ]
    keys = _pdf_layout_noise_keys(pages)
    assert _remove_positionally_confirmed_pdf_lines(pages[0][0], keys[0]) == "Điều 1. Phạm vi\nNội dung pháp luật."
    assert _remove_positionally_confirmed_pdf_lines(pages[1][0], keys[1]) == "Nội dung tiếp theo."
    # Identical wording in a body quotation must not be removed by a margin match.
    assert masthead in _remove_positionally_confirmed_pdf_lines(f"{masthead}\n{masthead}", keys[0])


def test_generic_repeating_page_headers_stripped_in_extract_and_chunker():
    from tools.legal.managed_documents.chunker import chunk_document
    from tools.legal.managed_documents.extract import (
        _pdf_layout_noise_keys, _remove_positionally_confirmed_pdf_lines,
    )

    # Arbitrary non-hardcoded running header with alternating page numbers in margin.
    pages_geo = [
        ("TẠP CHÍ PHÁP LUẬT / SỐ 12 / NGÀY 01-02-2026 14\nĐiều 15. Quản lý\n1. Nội dung một.",
         [("TẠP CHÍ PHÁP LUẬT / SỐ 12 / NGÀY 01-02-2026 14", 760), ("Điều 15. Quản lý", 690), ("1. Nội dung một.", 650)], 0, 800, 0),
        ("15 TẠP CHÍ PHÁP LUẬT / SỐ 12 / NGÀY 01-02-2026\n2. Nội dung hai.",
         [("15 TẠP CHÍ PHÁP LUẬT / SỐ 12 / NGÀY 01-02-2026", 760), ("2. Nội dung hai.", 650)], 0, 800, 0),
    ]
    keys = _pdf_layout_noise_keys(pages_geo)
    assert _remove_positionally_confirmed_pdf_lines(pages_geo[0][0], keys[0]) == "Điều 15. Quản lý\n1. Nội dung một."
    assert _remove_positionally_confirmed_pdf_lines(pages_geo[1][0], keys[1]) == "2. Nội dung hai."

    # Chunker must also strip repeating page-edge headers without hardcoding any publication name.
    chunked = chunk_document(
        [
            "Điều 15. Quản lý hệ thống\n1. Nội dung khoản 1.\nCÔNG BÁO/Số 278/Ngày 18-05-2026 14",
            "CÔNG BÁO/Số 278/Ngày 18-05-2026 15\n2. Nội dung khoản 2.",
            "CÔNG BÁO/Số 278/Ngày 18-05-2026 16\n3. Nội dung khoản 3.",
        ],
        profile="ARTICLES",
    )
    all_content = "\n".join(c["content"] for c in chunked.chunks)
    assert "CÔNG BÁO" not in all_content
    assert "Nội dung khoản 1." in all_content
    assert "Nội dung khoản 2." in all_content
    assert "Nội dung khoản 3." in all_content


SECTIONED_STATUTE = """\
Chương II
HẠ TẦNG
Điều 20. Hạ tầng công nghiệp
1. Nhà nước đầu tư hạ tầng.
2. Chính phủ quy định chi tiết Điều này.
Mục 4
HẠ TẦNG CÔNG NGHIỆP CÔNG NGHỆ SỐ
Điều 21. Khu công nghệ số
Khu công nghệ số được ưu đãi theo quy định.
Mục 5. HỖ TRỢ ĐẦU TƯ
Điều 22. Hỗ trợ
Nhà nước hỗ trợ đầu tư.
"""


def test_section_heading_closes_article_and_is_not_chunk_text():
    result = chunk_document([SECTIONED_STATUTE], profile="ARTICLES")
    by_locator = {chunk["locator"]: chunk["content"] for chunk in result.chunks}

    assert by_locator["art-20::cl-2"] == "2. Chính phủ quy định chi tiết Điều này."
    assert by_locator["art-21"].endswith("theo quy định.")
    assert all("Mục" not in text and "HẠ TẦNG CÔNG NGHIỆP" not in text for text in by_locator.values())
    assert not any(locator.startswith("unstructured-") for locator in by_locator)


def test_body_line_starting_with_muc_is_not_a_section_heading():
    result = chunk_document(
        ["Điều 1. Phạm vi\n1. Nội dung.\nMục 4 Điều này áp dụng cho mọi tổ chức.\n2. Nội dung hai."],
        profile="ARTICLES",
    )
    by_locator = {chunk["locator"]: chunk["content"] for chunk in result.chunks}

    assert "Mục 4 Điều này áp dụng cho mọi tổ chức." in by_locator["art-1::cl-1"]


def test_appendix_heading_closes_article_and_keeps_appendix_as_unclassified_source():
    result = chunk_document(
        [
            "Điều 5. Hiệu lực\n1. Thông tư có hiệu lực từ ngày ký.\n2. Báo cáo vướng mắc về Bộ.\nBỘ TRƯỞNG\nPHỤ LỤC I\n"
            "HƯỚNG DẪN SỬ DỤNG\nNội dung hướng dẫn phụ lục.\nPHỤ LỤC II\nMẪU PHIẾU\nNội dung mẫu phiếu."
        ],
        profile="ARTICLES",
    )
    by_locator = {chunk["locator"]: chunk for chunk in result.chunks}

    assert "PHỤ LỤC" not in by_locator["art-5::cl-2"]["content"]
    appendix_text = "\n".join(c["content"] for loc, c in by_locator.items() if loc.startswith("unstructured-"))
    assert "Nội dung hướng dẫn phụ lục." in appendix_text and "Nội dung mẫu phiếu." in appendix_text
    assert all(c["hierarchy"].get("structureClassification") == "UNCLASSIFIED" for loc, c in by_locator.items() if loc.startswith("unstructured-"))


def test_wrapped_appendix_cross_reference_stays_inside_its_clause():
    result = chunk_document(
        [
            "Điều 3. Tổ chức thực hiện\n1. Thực hiện nhiệm vụ theo\nPhụ lục II\n"
            "ban hành kèm theo Quyết định này.\n2. Báo cáo định kỳ."
        ],
        profile="ARTICLES",
    )
    by_locator = {chunk["locator"]: chunk["content"] for chunk in result.chunks}

    assert "ban hành kèm theo Quyết định này." in by_locator["art-3::cl-1"]
    assert "art-3::cl-2" in by_locator
    assert not any(locator.startswith("unstructured-") for locator in by_locator)


SIGNED_CIRCULAR = (
    "Điều 5. Trách nhiệm thi hành\n"
    "1. Thông tư có hiệu lực từ ngày ký.\n"
    "2. Trong quá trình thực hiện, nếu phát sinh khó khăn, vướng mắc, đề nghị\n"
    "các cơ quan, tổ chức, cá nhân phản ánh về Bộ Khoa học và Công nghệ để nghiên\n"
    "cứu, sửa đổi, bổ sung cho phù hợp./.\n"
    "BỘ TRƯỞNG\n"
    "Nguyễn Mạnh Hùng\n"
    "PHỤ LỤC I\n"
    "HƯỚNG DẪN SỬ DỤNG\n"
    "b) Bảo đảm minh bạch phù hợp.\n"
)


@pytest.mark.parametrize(
    "signature",
    [
        "BỘ TRƯỞNG\nNguyễn Mạnh Hùng",
        "TM. CHÍNH PHỦ\nKT. THỦ TƯỚNG\nPHÓ THỦ TƯỚNG\nHồ Quốc Dũng",
        "CHỦ TỊCH QUỐC HỘI\nTrần Thanh Mẫn",
    ],
)
def test_signature_block_is_not_part_of_the_last_provision(signature):
    text = SIGNED_CIRCULAR.replace("BỘ TRƯỞNG\nNguyễn Mạnh Hùng", signature)
    result = chunk_document([text], profile="ARTICLES")
    by_locator = {chunk["locator"]: chunk["content"] for chunk in result.chunks}

    assert by_locator["art-5::cl-1"] == "1. Thông tư có hiệu lực từ ngày ký."
    assert by_locator["art-5::cl-2"].endswith("sửa đổi, bổ sung cho phù hợp./.")
    joined = "\n".join(by_locator.values())
    for fragment in signature.split("\n"):
        assert fragment not in joined
    assert "PHỤ LỤC I" in joined  # appendix stays citable source, never part of the Article


def test_wrapped_title_words_in_a_sentence_are_not_a_signature():
    result = chunk_document(
        ["Điều 3. Thẩm quyền\n1. Việc này do\nThủ tướng\nChính phủ quyết định.\n2. Báo cáo định kỳ."],
        profile="ARTICLES",
    )
    by_locator = {chunk["locator"]: chunk["content"] for chunk in result.chunks}

    assert "Thủ tướng" in by_locator["art-3::cl-1"]


def _margin_pages(margin_line: str, with_line: set[int], total: int):
    pages = []
    for index in range(total):
        body = f"Nội dung trang {index}"
        lines = [(body, 400)]
        if index in with_line:
            lines.append((margin_line, 780))
        text = "\n".join(line for line, _y in sorted(lines, key=lambda item: -item[1]))
        pages.append((text, lines, 0, 800, 0))
    return pages


def test_margin_line_repeated_on_few_pages_is_kept_as_source_text():
    from tools.legal.managed_documents.extract import _pdf_layout_noise_keys

    # A table header or repeated phrase on 2 of 6 pages is content, not a running header.
    pages = _margin_pages("Đơn vị/cá", {1, 2}, 6)
    assert all(not keys for keys in _pdf_layout_noise_keys(pages))


def test_sentence_like_margin_line_is_never_treated_as_running_header():
    from tools.legal.managed_documents.extract import _pdf_layout_noise_keys

    pages = _margin_pages("quá trình tham gia thực hiện Chiến lược.", set(range(4)), 4)
    assert all(not keys for keys in _pdf_layout_noise_keys(pages))


def test_running_header_on_most_pages_is_still_removed():
    from tools.legal.managed_documents.extract import _pdf_layout_noise_keys

    pages = _margin_pages("TẠP CHÍ PHÁP LUẬT SỐ 12", {0, 1, 2, 3}, 5)
    keys = _pdf_layout_noise_keys(pages)
    assert any("TẠP CHÍ PHÁP LUẬT SỐ 12" in key for page_keys in keys for key in page_keys)


def test_chunker_keeps_page_edge_text_repeated_on_few_pages():
    pages = [f"Điều 1. Phạm vi\n1. Khoản một.\nđơn vị phụ trách" if i in (1, 2) else f"Nội dung trang {i}" for i in range(6)]
    pages[0] = "Điều 1. Phạm vi\n1. Khoản một."
    pages[1] = "đơn vị phụ trách\n2. Khoản hai.\nđơn vị phụ trách"
    pages[2] = "đơn vị phụ trách\n3. Khoản ba."
    result = chunk_document(pages, profile="ARTICLES")
    joined = "\n".join(chunk["content"] for chunk in result.chunks)

    assert joined.count("đơn vị phụ trách") == 3


def test_chunker_keeps_sentence_like_page_edge_line():
    pages = [
        "Điều 1. Phạm vi\n1. Khoản một.\nquá trình thực hiện Chiến lược.",
        "quá trình thực hiện Chiến lược.\n2. Khoản hai.",
        "3. Khoản ba.\nquá trình thực hiện Chiến lược.",
    ]
    result = chunk_document(pages, profile="ARTICLES")
    joined = "\n".join(chunk["content"] for chunk in result.chunks)

    assert joined.count("quá trình thực hiện Chiến lược.") == 3


def test_ingest_document_is_leaf_only_and_ignores_appendix_articles():
    text = (
        "CHÍNH PHỦ\n"
        "NGHỊ ĐỊNH Quy định chi tiết Luật Trí tuệ nhân tạo\n"
        "Chương I\n"
        "QUY ĐỊNH CHUNG\n"
        "Giới thiệu chương.\n"
        "Điều 1. Phạm vi điều chỉnh\n"
        "Quy định chung của Điều 1.\n"
        "1. Nghị định này quy định chi tiết:\n"
        "a) Khoản 4 Điều 8.\n"
        "2. Đối tượng áp dụng.\n"
        "Điều 2. Giải thích từ ngữ\n"
        "Nội dung Điều 2.\n"
        "PHỤ LỤC I\n"
        "Mẫu số 01\n"
        "Điều 1. Thông tin tổ chức và hệ thống thử nghiệm\n"
        "Tên tổ chức: ....\n"
    ).encode()
    result = ingest_document(data=text, media_type=MEDIA_TEXT, structure_profile="ARTICLES", attempt=1)
    assert result["outcome"] == "READY"
    assert [chunk["locator"] for chunk in result["chunks"]] == [
        "art-1::cl-1::pt-a",
        "art-1::cl-2",
        "art-2",
    ]
    point_hierarchy = result["chunks"][0]["hierarchy"]
    assert point_hierarchy["articleHeading"] == "Điều 1. Phạm vi điều chỉnh"
    assert point_hierarchy["articleLeadIn"] == "Quy định chung của Điều 1."
    assert point_hierarchy["clauseHeading"] == "1. Nghị định này quy định chi tiết:"
    assert point_hierarchy["clauseLeadIn"] == "Nghị định này quy định chi tiết:"
    assert point_hierarchy["pointHeading"] == "a) Khoản 4 Điều 8."
    assert result["extraction"]["pages"][0].startswith("CHÍNH PHỦ")
    assert result["extraction"]["frontMatterCharacters"] > 0


def test_gazette_masthead_with_collapsed_visitor_spaces_is_removed():
    from tools.legal.managed_documents.extract import (
        _pdf_layout_noise_keys,
        _remove_positionally_confirmed_pdf_lines,
    )

    pages = [
        (
            " CÔNG BÁO/Số 40/Ngày 22-01-2026 9 \nĐiều 8. Cổng thông tin",
            [("CÔNG BÁO/Số40/Ngày 22-01-20269", 800.5), ("Điều 8. Cổng thông tin", 700.0)],
            0.0,
            841.92,
            0,
        )
    ]
    keys = _pdf_layout_noise_keys(pages, extended_mastheads=True)
    cleaned = _remove_positionally_confirmed_pdf_lines(pages[0][0], keys[0])
    assert cleaned == "Điều 8. Cổng thông tin"
