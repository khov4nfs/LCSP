"""Relevance filter for legal discovery candidates: deterministic, config-driven, no LLM."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from tools.legal.discovery.models import RawCandidate
from tools.legal.discovery.relevance import RelevanceFilter

CONFIG_PATH = Path(__file__).resolve().parents[1] / "config" / "legal_discovery_relevance.json"


def candidate(title: str, *, document_type: str | None = "Nghị định", number: str | None = None) -> RawCandidate:
    return RawCandidate(
        source="CONG_BAO",
        external_id="1",
        document_number=number,
        title=title,
        document_type=document_type,
        issuing_body=None,
        issued_date=None,
        effective_date=None,
        source_url="https://congbao.chinhphu.vn/van-ban/x-1.htm",
    )


@pytest.fixture(scope="module")
def relevance() -> RelevanceFilter:
    return RelevanceFilter.from_file(CONFIG_PATH)


def test_passes_an_ai_law_with_an_ai_reason(relevance: RelevanceFilter) -> None:
    result = relevance.evaluate(candidate("Luật Trí tuệ nhân tạo", document_type="Luật"))
    assert result.passed is True
    assert "artificial_intelligence" in result.reasons


def test_matches_regardless_of_diacritics(relevance: RelevanceFilter) -> None:
    result = relevance.evaluate(candidate("luat tri tue nhan tao", document_type="Luật"))
    assert result.passed is True
    assert "artificial_intelligence" in result.reasons


def test_fails_an_agriculture_decree_below_threshold(relevance: RelevanceFilter) -> None:
    result = relevance.evaluate(candidate("Quy định chi tiết về trồng và thu hoạch lúa"))
    assert result.passed is False
    assert result.score < 0.3
    assert result.reasons == ()


def test_returns_matched_group_names_as_sorted_reasons(relevance: RelevanceFilter) -> None:
    result = relevance.evaluate(candidate("Về bảo vệ dữ liệu cá nhân và an ninh mạng"))
    assert result.reasons == ("cybersecurity", "data_protection")


def test_excludes_consolidated_texts_even_when_the_topic_matches(relevance: RelevanceFilter) -> None:
    result = relevance.evaluate(
        candidate("Hợp nhất Nghị định về an ninh mạng", document_type="Văn bản hợp nhất")
    )
    assert result.passed is False
    assert "excluded-type" in result.reasons


def test_issuing_body_code_adds_weight_but_cannot_pass_alone(relevance: RelevanceFilter) -> None:
    plain = relevance.evaluate(candidate("Quy định về đo lường", document_type="Thông tư"))
    coded = relevance.evaluate(
        candidate("Quy định về đo lường", document_type="Thông tư", number="05-2026-TT-BKHCN")
    )
    assert coded.score > plain.score
    assert coded.passed is False


def test_score_never_exceeds_one(relevance: RelevanceFilter) -> None:
    title = "Trí tuệ nhân tạo, an ninh mạng, bảo vệ dữ liệu cá nhân, chuyển đổi số, giao dịch điện tử"
    assert relevance.evaluate(candidate(title, document_type="Luật")).score <= 1.0


def test_from_file_rejects_a_config_missing_threshold(tmp_path: Path) -> None:
    broken = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    del broken["threshold"]
    path = tmp_path / "broken.json"
    path.write_text(json.dumps(broken), encoding="utf-8")
    with pytest.raises(ValueError, match="threshold"):
        RelevanceFilter.from_file(path)
