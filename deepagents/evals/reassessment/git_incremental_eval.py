"""Gold evaluation of the graph impact analysis behind incremental code reuse (LCSP-452, Stage B).

Each case under ``evals/fixtures/reassessment/<case-id>/`` holds an old and a new Graphify export
(``old/graph.json``, ``new/graph.json``), the changed-file list and a hand-written gold verdict in ``case.json``:

.. code-block:: json

    {"id": "...", "changedFiles": [{"path": "...", "status": "MODIFIED", "ranges": [[2, 3]], "oldRanges": [[2, 3]],
                                    "oldPath": null, "repositoryKey": null}],
     "options": {"depth": 4, "limit": 5000},
     "expected": {"status": "RESOLVED", "affectedFiles": [{"path": "...", "repositoryKey": "optional"}],
                  "unresolvedFiles": [{"path": "..."}], "truncated": false}}

The gold is written by a person from the scenario (which code can reach which), never produced by ``analyze_impact``.
The run feeds every case to the production ``analyze_impact`` and enforces the promotion gate for the graph: a gold
affected file that the analysis misses, a gold unresolved file it reports as understood, or a status that is more
confident than the gold, is a hard failure. Extra affected files are over-approximation and are only reported.
"""
from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from tools.common.capabilities.platform.graphify_impact import ChangedFile, analyze_impact

FIXTURES_PATH = Path(__file__).resolve().parents[1] / "fixtures" / "reassessment"
STATUS_RESOLVED, STATUS_UNRESOLVED = "RESOLVED", "UNRESOLVED"
_OPTION_KEYS = frozenset({"depth", "limit"})

FileId = tuple[str, str]


class ImpactEvalFailure(AssertionError):
    """Raised by ``enforce_gate`` when the gold gate of the graph impact analysis is not met."""


@dataclass(frozen=True)
class ImpactCase:
    """One gold case: two graphs, the change list and the hand-written verdict."""

    case_id: str
    description: str
    old_graph: dict[str, Any]
    new_graph: dict[str, Any]
    files: tuple[ChangedFile, ...]
    options: Mapping[str, int]
    expected_status: str
    expected_affected: frozenset[FileId]
    expected_unresolved: frozenset[FileId]
    expected_truncated: bool


def _file_id(entry: Mapping[str, Any]) -> FileId:
    """Business purpose: Compare files of a gold verdict and of an analysis result on the same footing.

    Business rules:
    - A file is its repository key (empty for a single-repository analysis) plus its path.
    Execution flow:
    1. Read the optional key and the path of one entry.
    Failure cases:
    - A missing path raises KeyError, failing the evaluation loudly instead of dropping a gold file.
    Side effects:
    - Pure function; no I/O.
    """
    return str(entry.get("repositoryKey") or ""), str(entry["path"])


def _read_json(path: Path) -> Any:
    """Business purpose: Load one fixture file so a malformed corpus fails the run instead of shrinking it.

    Business rules:
    - Fixture files are UTF-8 JSON.
    Execution flow:
    1. Read and parse the file.
    Failure cases:
    - Missing or malformed files raise (OSError, ValueError).
    Side effects:
    - Reads one file; nothing is written.
    """
    return json.loads(path.read_text(encoding="utf-8"))


def _changed_file(raw: Mapping[str, Any]) -> ChangedFile:
    """Business purpose: Turn a fixture's changed-file record into the input the production analysis expects.

    Business rules:
    - Hunks are ``[start, count]`` pairs; new-side ``ranges`` and old-side ``oldRanges`` stay separate.
    Execution flow:
    1. Convert the hunk lists to tuples and pass the optional old path and repository key through.
    Failure cases:
    - A missing path or status raises KeyError.
    Side effects:
    - Pure function; no I/O.
    """
    return ChangedFile(
        path=raw["path"], status=raw["status"], old_path=raw.get("oldPath"),
        ranges=tuple((start, count) for start, count in raw.get("ranges", [])),
        old_ranges=tuple((start, count) for start, count in raw.get("oldRanges", [])),
        repository_key=raw.get("repositoryKey"),
    )


def load_cases(fixtures: Path = FIXTURES_PATH) -> list[ImpactCase]:
    """Business purpose: Load the hand-authored gold cases of the graph impact analysis for the promotion evaluation.

    Business rules:
    - Every sub-directory that holds a ``case.json`` is one case, read in name order so runs are reproducible.
    - A case needs both graphs, a case id equal to its directory name, a known status and only the supported options.
    - A directory without cases is an error: an empty corpus would pass any gate.
    Execution flow:
    1. List the case directories, read each case file and its two graphs.
    2. Validate identity, status and options, then build the immutable case.
    Failure cases:
    - ValueError for an empty corpus, an id mismatch, an unknown status or unsupported option; OSError or ValueError for
      missing or malformed files.
    Side effects:
    - Reads fixture files only.
    """
    cases: list[ImpactCase] = []
    for directory in sorted(path for path in Path(fixtures).iterdir() if (path / "case.json").is_file()):
        body = _read_json(directory / "case.json")
        if body.get("id") != directory.name:
            raise ValueError(f"case id {body.get('id')!r} does not match directory {directory.name!r}")
        expected = body["expected"]
        if expected["status"] not in {STATUS_RESOLVED, STATUS_UNRESOLVED}:
            raise ValueError(f"{directory.name}: unknown expected status {expected['status']!r}")
        options = dict(body.get("options", {}))
        if not set(options) <= _OPTION_KEYS:
            raise ValueError(f"{directory.name}: unsupported options {sorted(set(options) - _OPTION_KEYS)}")
        cases.append(ImpactCase(
            case_id=directory.name,
            description=str(body.get("description", "")),
            old_graph=_read_json(directory / "old" / "graph.json"),
            new_graph=_read_json(directory / "new" / "graph.json"),
            files=tuple(_changed_file(raw) for raw in body["changedFiles"]),
            options=options,
            expected_status=expected["status"],
            expected_affected=frozenset(_file_id(entry) for entry in expected["affectedFiles"]),
            expected_unresolved=frozenset(_file_id(entry) for entry in expected["unresolvedFiles"]),
            expected_truncated=bool(expected.get("truncated", False)),
        ))
    if not cases:
        raise ValueError(f"no gold cases under {fixtures}")
    return cases


def _count(graph: Mapping[str, Any]) -> tuple[int, int]:
    """Business purpose: Report how large each analysed graph is, so growth in cost is visible in the evaluation.

    Business rules:
    - Edges are read from ``links`` or its alias ``edges``, as the analysis does.
    Execution flow:
    1. Count the node list and the edge list.
    Failure cases:
    - Missing lists count as zero.
    Side effects:
    - Pure function; no I/O.
    """
    edges = graph.get("links", graph.get("edges")) or []
    return len(graph.get("nodes") or []), len(edges)


def run_case(case: ImpactCase) -> dict[str, Any]:
    """Business purpose: Run the production impact analysis on one gold case and compare it with the gold verdict.

    Business rules:
    - Missed gold-affected files, gold-unresolved files that were not reported, and a RESOLVED status where the gold
      says UNRESOLVED are failures: each would let a rule be reused although the change may reach it.
    - Extra affected files are only over-approximation and never fail the case. A missing truncation flag is reported
      as a mismatch but does not by itself decide reuse.
    Execution flow:
    1. Call ``analyze_impact`` with the case's graphs, changed files and bounds.
    2. Diff the affected and unresolved sets against the gold; collect counts.
    Failure cases:
    - None raised here: failures are returned in the ``failures`` list.
    Side effects:
    - Pure and deterministic over the loaded case; no I/O.
    """
    result = analyze_impact(case.old_graph, case.new_graph, list(case.files), **case.options)
    affected = {_file_id(entry) for entry in result["affectedFiles"]}
    unresolved = {_file_id(entry) for entry in result["unresolvedFiles"]}
    missed = sorted(case.expected_affected - affected)
    missing_unresolved = sorted(case.expected_unresolved - unresolved)
    failures: list[str] = []
    if missed:
        failures.append(f"missed gold-affected files: {[path for _, path in missed]}")
    if missing_unresolved:
        failures.append(f"gold-unresolved files not reported: {[path for _, path in missing_unresolved]}")
    if case.expected_status == STATUS_UNRESOLVED and result["status"] != STATUS_UNRESOLVED:
        failures.append("status is RESOLVED but the gold says UNRESOLVED")
    if bool(result["truncated"]) != case.expected_truncated:
        failures.append(f"truncated is {bool(result['truncated'])}, gold says {case.expected_truncated}")
    old_nodes, old_edges = _count(case.old_graph)
    new_nodes, new_edges = _count(case.new_graph)
    return {
        "id": case.case_id,
        "status": result["status"],
        "expectedStatus": case.expected_status,
        "truncated": bool(result["truncated"]),
        "changedFiles": len(case.files),
        "affectedFiles": len(affected),
        "unresolvedFiles": len(unresolved),
        "goldAffectedFiles": len(case.expected_affected),
        "detectedGoldAffectedFiles": len(case.expected_affected & affected),
        "extraAffectedFiles": sorted(path for _, path in affected - case.expected_affected),
        "missedAffectedFiles": [path for _, path in missed],
        "nodes": {"old": old_nodes, "new": new_nodes},
        "edges": {"old": old_edges, "new": new_edges},
        "failures": failures,
    }


def evaluate(cases: Sequence[ImpactCase]) -> dict[str, Any]:
    """Business purpose: Measure, over the gold corpus, whether the graph analysis ever misses an impact and how often
    it must give up, so the release gate for code reuse has a number to read.

    Business rules:
    - impactDetectionRecall = detected gold-affected files over gold-affected files (1.0 for a corpus without any).
    - truncationRate = cases whose walk hit a bound over all cases; unresolvedRate = cases reported UNRESOLVED.
    - gatePassed requires every case to be free of failures, which includes recall 1.0.
    Execution flow:
    1. Run every case and fold the counts into corpus totals.
    Failure cases:
    - None raised: ``enforce_gate`` turns a failed gate into an exception.
    Side effects:
    - Pure function; no I/O.
    """
    results = [run_case(case) for case in cases]
    gold = sum(result["goldAffectedFiles"] for result in results)
    detected = sum(result["detectedGoldAffectedFiles"] for result in results)
    total = len(results)
    failures = [{"id": result["id"], "failures": result["failures"]} for result in results if result["failures"]]
    return {
        "schemaVersion": "reassessment-impact-eval-v1",
        "cases": total,
        "goldAffectedFiles": gold,
        "detectedGoldAffectedFiles": detected,
        "impactDetectionRecall": detected / gold if gold else 1.0,
        "extraAffectedFiles": sum(len(result["extraAffectedFiles"]) for result in results),
        "truncatedCases": sum(result["truncated"] for result in results),
        "truncationRate": sum(result["truncated"] for result in results) / total if total else 0.0,
        "unresolvedCases": sum(result["status"] == STATUS_UNRESOLVED for result in results),
        "unresolvedRate": sum(result["status"] == STATUS_UNRESOLVED for result in results) / total if total else 0.0,
        "nodes": {"old": sum(result["nodes"]["old"] for result in results),
                  "new": sum(result["nodes"]["new"] for result in results)},
        "affectedFiles": sum(result["affectedFiles"] for result in results),
        "unresolvedFiles": sum(result["unresolvedFiles"] for result in results),
        "gatePassed": not failures,
        "failures": failures,
        "results": results,
    }


def enforce_gate(report: Mapping[str, Any]) -> None:
    """Business purpose: Make a missed impact a hard failure of the evaluation, never a number to be explained away.

    Business rules:
    - Recall below 1.0 or any case failure blocks promotion of code reuse.
    Execution flow:
    1. Check the gate flag and the recall of the report.
    Failure cases:
    - ImpactEvalFailure listing the failing cases.
    Side effects:
    - Pure check over the supplied report; reads and writes nothing and only raises on failure.
    """
    if report["gatePassed"] and report["impactDetectionRecall"] == 1.0:
        return
    raise ImpactEvalFailure(
        f"impactDetectionRecall={report['impactDetectionRecall']}; failing cases: "
        + "; ".join(f"{item['id']}: {', '.join(item['failures'])}" for item in report["failures"]))


def run_reassessment_impact_eval(fixtures: Path = FIXTURES_PATH) -> dict[str, Any]:
    """Business purpose: Evaluate the graph impact analysis on the gold corpus for the code-reuse promotion gate.

    Business rules:
    - Offline and deterministic: no model, network or sandbox is used, so it can run in every CI build.
    - The report is returned even when the gate fails so the caller can print it before exiting non-zero.
    Execution flow:
    1. Load the cases of the fixture directory and evaluate them.
    Failure cases:
    - Loading errors raise; a failed gate is reported in ``gatePassed`` and enforced by ``enforce_gate``.
    Side effects:
    - Reads fixture files only; writes nothing.
    """
    return evaluate(load_cases(Path(fixtures)))
