"""Root instructions must give a path to MET and limit abstention (T36-11 / T35-11, 2026-12-16).

Production runs on repositories whose gold verdict was compliant ended NON_COMPLIANT or
INSUFFICIENT_EVIDENCE: Root judged a library primitive instead of the shipped path, required
per-dependency provenance the proposition never named, and abstained without a missing observation.
"""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EN = ROOT / "instructions/modules/en/assessment-root.system/08-evidence-invariants.md"
VI = ROOT / "instructions/modules/vi/assessment-root.system/12-evidence-invariants.md"
MIRRORS = (ROOT / "assessment_root/instructions.vi.md", ROOT / "instructions/candidates/r1/assessment-root.system.txt")


def test_en_instructions_name_the_shipped_path_and_the_decisive_missing_observation() -> None:
    text = EN.read_text()
    assert "Reaching `MET`" in text
    assert "the path the product ships" in text
    assert "name the one decisive observation that is missing" in text
    assert "never add a duty" in text
    assert "delivers its output or effect through it" in text


def test_vi_instructions_carry_the_same_guidance() -> None:
    text = VI.read_text()
    assert "Đạt `MET`" in text
    assert "đường đi mà sản phẩm thực sự phát hành" in text
    assert "một quan sát quyết định còn thiếu" in text
    assert "trả đầu ra hoặc tạo hiệu ứng qua đường đó" in text


def test_the_guidance_reaches_the_generated_mirrors() -> None:
    assert "đường đi mà sản phẩm thực sự phát hành" in MIRRORS[0].read_text()
    assert "the path the product ships" in MIRRORS[1].read_text()


HUMAN_EN = ROOT / "instructions/modules/en/assessment-root.system/11-human-fact-resolution.md"
HUMAN_VI = ROOT / "instructions/modules/vi/assessment-root.system/15-human-fact-resolution.md"


def test_operator_channel_duties_are_settled_by_one_business_question_not_by_code_silence() -> None:
    en = HUMAN_EN.read_text()
    assert "through its own channels" in en
    assert "the repository's silence is not `NOT_MET`" in en
    assert "never a legal judgment" in en
    vi = HUMAN_VI.read_text()
    assert "qua kênh riêng của mình" in vi
    assert "sự im lặng của repository không phải là `NOT_MET`" in vi


def test_the_operator_channel_bullet_does_not_split_the_customer_answer_bullet() -> None:
    lines = HUMAN_EN.read_text().split("\n")
    start = next(i for i, line in enumerate(lines) if line.startswith("- A customer answer is a claim"))
    assert lines[start + 1].startswith("  conflict in the rationale")


def test_an_unobservable_part_does_not_keep_a_whole_criterion_open() -> None:
    en = EN.read_text()
    assert "keeps open only the part nobody can read" in en
    assert "A record the shipped code never emits cannot be retained elsewhere" in en
    vi = VI.read_text()
    assert "chỉ để ngỏ đúng phần không ai đọc được" in vi
    assert "Bản ghi mà mã phát hành không hề tạo ra" in vi
