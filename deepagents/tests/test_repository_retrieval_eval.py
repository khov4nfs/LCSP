"""Exercise the Graphify diagnostic's evidence and source trust boundaries."""

from hashlib import sha256
from types import SimpleNamespace

import pytest
from evals.repository_retrieval import (
    GoldSpan,
    Location,
    RetrievalCase,
    _evidence,
    _candidate_locations,
    _native_locations,
    _run_snapshot,
    _score,
    _source_files,
)


def test_candidate_graph_output_is_only_mapped_to_pinned_source():
    result = SimpleNamespace(status="CANDIDATES", text=(
        "NODE send [src=service.py loc=L5 community=0]\n"
        "NODE secret [src=../outside.py loc=L2 community=0]\n"
        "NODE stale [src=service.py loc=L100 community=0]"
    ))
    assert _candidate_locations(result, {"service.py": ["x"] * 10}) == [Location("service.py", 1, 9)]
    result.status = "AMBIGUOUS"
    assert not _candidate_locations(result, {"service.py": ["x"] * 10})


def test_native_queries_use_only_question_not_gold():
    case = RetrievalCase(id="test", category="DIRECT", symbols=(), query="Find the model caller",
                         gold=(GoldSpan(path="hidden.py", start=1, end=1, anchor="secret", kind="SOURCE"),))
    calls = []

    def grep(term, **kwargs):
        calls.append(term)
        return SimpleNamespace(error=None, truncated=True, matches=[
            {"path": "/app.py", "line": 5}, {"path": "/../hidden.py", "line": 1},
        ])

    locations, gaps = _native_locations(SimpleNamespace(grep=grep), case, {"app.py": ["x"] * 8})
    assert calls == ["model", "caller"]
    assert locations == [Location("app.py", 1, 8)] * 2
    assert gaps == ["NATIVE_SEARCH_TRUNCATED:model", "NATIVE_SEARCH_TRUNCATED:caller"]


def test_negative_evidence_scoring_only_measures_source_coverage():
    case = RetrievalCase(
        id="dormant", category="DEAD_CODE", symbols=("unused",), query="Check an unused provider",
        gold=(GoldSpan(path="app.py", start=2, end=3, anchor="create", kind="DORMANT_INVOCATION"),),
    )
    missed = _score(case, [])["5"]
    found = _score(case, [{"path": "app.py", "start_line": 1, "end_line": 3}])["5"]
    assert missed["negativeEvidenceCovered"] == 0
    assert found["negativeEvidenceCovered"] == found["negativeEvidenceTotal"] == 1
    assert missed["missedInvocations"] == found["missedInvocations"] == 0


def test_evidence_rejects_out_of_scope_and_does_not_credit_partial_spans(tmp_path):
    source = tmp_path / "source"
    source.mkdir()
    excerpt = "if enabled:\n    request()"
    (source / "app.py").write_text(excerpt + "\n")
    (tmp_path / "outside.py").write_text("outside\n")
    files = _source_files(source)
    locations = [
        Location("../outside.py", 1, 1), Location(str(tmp_path / "outside.py"), 1, 1),
        Location("app.py", 2, 9), Location("app.py", 2, 2), Location("app.py", 1, 2),
    ]
    evidence, rejected = _evidence(source, files, locations, "fixture", "pinned")
    assert rejected == 3
    assert evidence[-1]["contentSha256"] == sha256(excerpt.encode()).hexdigest()
    case = RetrievalCase(
        id="conditional", category="CONDITIONAL", symbols=("entry",), query="Trace the branch.",
        gold=(GoldSpan(path="app.py", start=1, end=2, anchor="request()", kind="INVOCATION"),),
    )
    scores = _score(case, evidence)
    assert scores["1"]["missedInvocations"] == 1
    assert scores["3"]["complete"]
    assert scores["3"]["precision"] == 1 / 3


def test_fixture_symlink_is_rejected_before_any_source_is_read_through_it(tmp_path):
    outside = tmp_path / "outside.py"
    outside.write_text("raise AssertionError('fixture source was executed')\n")
    source = tmp_path / "fixture"
    source.mkdir()
    (source / "alias.py").symlink_to(outside)
    with pytest.raises(ValueError, match="Symlink in fixture"):
        _source_files(source)


def test_untrusted_source_can_be_cited_as_text_without_importing_it(tmp_path):
    source = tmp_path / "fixture.py"
    source.write_text("raise AssertionError('fixture source was executed')\n")
    evidence, rejected = _evidence(
        tmp_path, _source_files(tmp_path), [Location("fixture.py", 1, 1)], "fixture", "pinned",
    )
    assert rejected == 0
    assert evidence[0]["path"] == "fixture.py"


def test_snapshot_rejects_pin_before_graph_start(tmp_path, monkeypatch):
    (tmp_path / "app.py").write_text("invalidated snapshot\n")
    monkeypatch.setattr("evals.repository_retrieval.DockerSandboxBackend",
                        lambda *_: pytest.fail("started graph for stale source"))
    with pytest.raises(ValueError, match="Fixture tree pin mismatch"):
        _run_snapshot(tmp_path, "bad-pin", "repo", [], "unused")


def test_context_character_budget_is_shared(tmp_path, monkeypatch):
    monkeypatch.setattr("evals.repository_retrieval._MAX_CHARS", 4)
    (tmp_path / "app.py").write_text("abc\ndef\n")
    evidence, rejected = _evidence(
        tmp_path, _source_files(tmp_path),
        [Location("app.py", 1, 1), Location("app.py", 2, 2)], "repo", "pin",
    )
    assert len(evidence) == rejected == 1
