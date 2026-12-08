from __future__ import annotations

import json
from pathlib import Path

import pytest

from tools.common.capabilities.platform.repository_scanner import (
    scan_repository_discovery,
)

FIXTURES = Path(__file__).parent / "fixtures" / "discovery_marking"


def test_gold_anchors_match_fixture_lines() -> None:
    gold = json.loads((FIXTURES / "gold.json").read_text(encoding="utf-8"))
    # Exact line intervals keep the hand-labeled positions independent of scanner output.
    for repo in ("repo_media", "repo_chat"):
        assert gold[repo]
        for span in gold[repo]:
            lines = (FIXTURES / repo / span["path"]).read_text(encoding="utf-8").splitlines()
            assert 1 <= span["start"] <= span["end"] <= len(lines), span
            assert span["anchor"] in "\n".join(lines[span["start"] - 1 : span["end"]]), span


def test_negatives_exist() -> None:
    gold = json.loads((FIXTURES / "gold.json").read_text(encoding="utf-8"))
    # A negative is meaningful only while the potentially misleading text is present.
    assert gold["negatives"]
    for span in gold["negatives"]:
        lines = (FIXTURES / span["path"]).read_text(encoding="utf-8").splitlines()
        assert 1 <= span["start"] <= span["end"] <= len(lines), span
        assert span["anchor"] in "\n".join(lines[span["start"] - 1 : span["end"]]), span


@pytest.mark.parametrize("repo", ["repo_media", "repo_chat"])
def test_scanner_covers_every_gold_span(repo: str) -> None:
    gold = json.loads((FIXTURES / "gold.json").read_text(encoding="utf-8"))
    discovery = scan_repository_discovery(FIXTURES / repo, repository_id=repo, commit_sha="a" * 40)
    # Match source locations because range IDs and artifact signatures depend on scanner metadata.
    observed = {
        (item["path"], item["startLine"], item["endLine"])
        for item in discovery["sourceRanges"]
        if item["signalType"] == "CONTROL" and "TRANSPARENCY_MARKING" in item["explanation"]
    }
    assert {(span["path"], span["start"], span["end"]) for span in gold[repo]} <= observed


def test_scanner_ignores_negatives() -> None:
    gold = json.loads((FIXTURES / "gold.json").read_text(encoding="utf-8"))
    discovery = scan_repository_discovery(
        FIXTURES / "repo_media", repository_id="repo_media", commit_sha="a" * 40
    )
    marked_locations = {
        (item["path"], item["startLine"])
        for item in discovery["sourceRanges"]
        if item["signalType"] == "CONTROL" and "TRANSPARENCY_MARKING" in item["explanation"]
    }
    for span in gold["negatives"]:
        path = Path(span["path"]).relative_to("repo_media").as_posix()
        assert all((path, line) not in marked_locations for line in range(span["start"], span["end"] + 1))
