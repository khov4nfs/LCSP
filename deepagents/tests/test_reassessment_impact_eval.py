"""Gold evaluation of the graph impact analysis (LCSP-452 B5): corpus, metrics, hard failure and the CLI subcommand."""
import json
import shutil
from pathlib import Path

import pytest

from evals import cli
from evals.reassessment import git_incremental_eval as impact_eval
from evals.reassessment.git_incremental_eval import (
    FIXTURES_PATH,
    ImpactEvalFailure,
    enforce_gate,
    evaluate,
    load_cases,
    run_case,
    run_reassessment_impact_eval,
)

# The scenarios the Task B5 brief names; every one needs at least one case directory.
REQUIRED_CASES = {
    "bypass-uncited-route",
    "unrelated-module",
    "caller-changed",
    "callee-changed",
    "new-call-path-new-graph-only",
    "removed-dependency-old-graph-only",
    "dynamic-dispatch-indirect-call",
    "cross-repository-call-edge",
    "unsupported-language-file",
    "truncated-walk",
}


@pytest.fixture()
def corpus(tmp_path):
    target = tmp_path / "reassessment"
    shutil.copytree(FIXTURES_PATH, target)
    return target


def case_ids(cases):
    return {case.case_id for case in cases}


def test_corpus_covers_every_scenario_of_the_brief():
    assert REQUIRED_CASES <= case_ids(load_cases(FIXTURES_PATH))


def test_every_case_has_two_graphs_and_a_gold_verdict():
    for case in load_cases(FIXTURES_PATH):
        assert case.old_graph["nodes"] and case.new_graph["nodes"]
        assert case.files
        assert case.expected_status in {"RESOLVED", "UNRESOLVED"}


def test_gold_is_met_by_the_production_analysis():
    report = run_reassessment_impact_eval()
    assert report["failures"] == []
    assert report["gatePassed"] is True
    assert report["impactDetectionRecall"] == 1.0
    enforce_gate(report)


def test_report_carries_counts_and_truncation_rate():
    report = run_reassessment_impact_eval()
    assert report["cases"] == len(load_cases(FIXTURES_PATH))
    assert report["nodes"]["old"] > 0 and report["nodes"]["new"] > 0
    assert report["affectedFiles"] > 0
    assert report["truncatedCases"] == 1
    assert report["truncationRate"] == pytest.approx(1 / report["cases"])
    assert report["unresolvedCases"] >= report["truncatedCases"]
    by_id = {result["id"]: result for result in report["results"]}
    assert by_id["truncated-walk"]["truncated"] is True
    assert by_id["truncated-walk"]["status"] == "UNRESOLVED"
    assert by_id["caller-changed"]["nodes"]["new"] > 0 and by_id["caller-changed"]["edges"]["new"] > 0
    json.dumps(report)


def test_unsound_resolutions_are_caught():
    by_id = {result["id"]: result for result in run_reassessment_impact_eval()["results"]}
    assert by_id["unsupported-language-file"]["status"] == "UNRESOLVED"
    assert by_id["dynamic-dispatch-indirect-call"]["status"] == "UNRESOLVED"
    # Only the old graph holds the removed dependency and only the new graph the added one.
    removed = next(case for case in load_cases(FIXTURES_PATH) if case.case_id == "removed-dependency-old-graph-only")
    assert ("", "src/store.ts") in removed.expected_affected
    added = next(case for case in load_cases(FIXTURES_PATH) if case.case_id == "new-call-path-new-graph-only")
    assert ("", "src/middleware/audit-logging.ts") in added.expected_affected


def test_a_missed_gold_affected_file_is_a_hard_failure(corpus):
    path = corpus / "caller-changed" / "case.json"
    body = json.loads(path.read_text(encoding="utf-8"))
    body["expected"]["affectedFiles"].append({"path": "src/billing/invoice.ts"})
    path.write_text(json.dumps(body), encoding="utf-8")

    report = run_reassessment_impact_eval(corpus)

    assert report["gatePassed"] is False
    assert report["impactDetectionRecall"] < 1.0
    assert report["failures"][0]["id"] == "caller-changed"
    assert "src/billing/invoice.ts" in report["failures"][0]["failures"][0]
    with pytest.raises(ImpactEvalFailure, match="caller-changed"):
        enforce_gate(report)


def test_a_resolved_status_where_the_gold_says_unresolved_is_a_hard_failure(corpus):
    path = corpus / "unrelated-module" / "case.json"
    body = json.loads(path.read_text(encoding="utf-8"))
    body["expected"]["status"] = "UNRESOLVED"
    path.write_text(json.dumps(body), encoding="utf-8")

    report = run_reassessment_impact_eval(corpus)

    assert report["gatePassed"] is False
    with pytest.raises(ImpactEvalFailure):
        enforce_gate(report)


def test_extra_affected_files_are_reported_but_do_not_fail(corpus):
    path = corpus / "caller-changed" / "case.json"
    body = json.loads(path.read_text(encoding="utf-8"))
    body["expected"]["affectedFiles"] = [entry for entry in body["expected"]["affectedFiles"]
                                         if entry["path"] != "src/main.ts"]
    path.write_text(json.dumps(body), encoding="utf-8")

    report = run_reassessment_impact_eval(corpus)

    assert report["gatePassed"] is True
    assert next(result for result in report["results"] if result["id"] == "caller-changed")["extraAffectedFiles"] == [
        "src/main.ts"]


def test_the_gate_catches_a_weakened_analysis(monkeypatch):
    """The unsupported-language gold fails when the analysis ignores such files (the pre-fix behaviour)."""
    real = impact_eval.analyze_impact

    def forgetful(old, new, files, **options):
        covered = [file for file in files if not file.path.endswith(".cob")]
        return real(old, new, covered, **options)

    monkeypatch.setattr(impact_eval, "analyze_impact", forgetful)

    report = run_reassessment_impact_eval()

    assert report["gatePassed"] is False
    assert {item["id"] for item in report["failures"]} == {
        "unsupported-language-file", "unsupported-language-with-supported-change"}


def test_loading_rejects_an_empty_or_inconsistent_corpus(tmp_path, corpus):
    with pytest.raises(ValueError, match="no gold cases"):
        load_cases(tmp_path)
    path = corpus / "caller-changed" / "case.json"
    body = json.loads(path.read_text(encoding="utf-8"))
    body["id"] = "someone-else"
    path.write_text(json.dumps(body), encoding="utf-8")
    with pytest.raises(ValueError, match="does not match directory"):
        load_cases(corpus)


def test_run_case_reports_counts_for_one_case():
    case = next(case for case in load_cases(FIXTURES_PATH) if case.case_id == "unrelated-module")
    result = run_case(case)
    assert result["failures"] == []
    assert result["affectedFiles"] == 1 and result["goldAffectedFiles"] == 1
    assert evaluate([case])["impactDetectionRecall"] == 1.0


def test_cli_subcommand_prints_the_report_and_exits_zero(capsys):
    code = cli.main(["reassessment-impact", "--fixtures", str(FIXTURES_PATH)])
    report = json.loads(capsys.readouterr().out)
    assert code == 0
    assert report["gatePassed"] is True and report["impactDetectionRecall"] == 1.0


def test_cli_subcommand_exits_nonzero_when_the_gate_fails(capsys, corpus):
    path = corpus / "caller-changed" / "case.json"
    body = json.loads(path.read_text(encoding="utf-8"))
    body["expected"]["affectedFiles"].append({"path": "src/billing/invoice.ts"})
    path.write_text(json.dumps(body), encoding="utf-8")

    code = cli.main(["reassessment-impact", "--fixtures", str(corpus)])

    assert code == 1
    assert json.loads(capsys.readouterr().out)["gatePassed"] is False


def test_cli_default_fixture_directory_is_the_committed_corpus(capsys):
    assert cli.main(["reassessment-impact"]) == 0
    assert json.loads(capsys.readouterr().out)["cases"] == len(load_cases(FIXTURES_PATH))


def test_fixture_directory_is_where_the_brief_puts_it():
    assert FIXTURES_PATH == Path(__file__).resolve().parents[1] / "evals" / "fixtures" / "reassessment"
