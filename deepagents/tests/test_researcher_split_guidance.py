"""Researchers must split multi-surface questions among child researchers (T31-T37 trace review, 2026-12-16).

Over 1022 production researcher turns only one called ``task``: the instruction let each researcher
"investigate directly when that is faster", so a quota above 1 was never used.
"""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODULES = ROOT / "instructions/modules"


def _text(relative: str) -> str:
    return (MODULES / relative).read_text()


def test_the_researcher_is_told_to_split_independent_surfaces_in_one_parallel_turn() -> None:
    en = _text("en/repository-researcher.system/03-delegation.md")
    assert "two or more independent source surfaces" in en
    assert "in one parallel `task` turn" in en
    assert "Never split only to repeat an inventory" in en
    assert "may split independent source questions" not in en
    vi = _text("vi/repository-researcher.system/05-delegation.md")
    assert "từ hai bề mặt source độc lập trở lên" in vi
    assert "tự điều tra nếu\nnhanh hơn" not in vi


def test_no_per_task_quota_is_asked_of_the_model() -> None:
    en = _text("en/assessment-root.system/10-delegation.md")
    assert "quota" not in en.lower()
    assert "Choose the delegate by the source dependencies" in en
    assert "quota" not in _text("en/repository-researcher.system/03-delegation.md")
    vi = _text("vi/assessment-root.system/14-delegation.md")
    assert "quota" not in vi.lower()
    assert "Chọn loại researcher theo phụ thuộc mã nguồn" in vi
    assert "quota" not in _text("vi/repository-researcher.system/05-delegation.md")


def test_the_guidance_reaches_the_generated_mirrors() -> None:
    assert "từ hai bề mặt source độc lập trở lên" in (ROOT / "assessment_root/researcher.vi.md").read_text()
    assert "two or more independent source surfaces" in (ROOT / "instructions/candidates/r1/repository-researcher.system.txt").read_text()
    assert "Chọn loại researcher theo phụ thuộc mã nguồn" in (ROOT / "assessment_root/instructions.vi.md").read_text()
