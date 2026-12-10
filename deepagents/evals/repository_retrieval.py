"""Diagnostic retrieval evaluation using the production Graphify sandbox and native source search."""

from __future__ import annotations

import json
import re
import time
from dataclasses import dataclass
from hashlib import sha256
from itertools import zip_longest
from pathlib import Path
from statistics import mean
from typing import Literal
from uuid import uuid4

from assessment_root.search_matches import match_locations
from tools.common.capabilities.platform.docker_sandbox import DockerSandboxBackend, DockerSandboxSpec
from tools.common.capabilities.platform.graphify_index import ensure_graphify_index
from tools.common.capabilities.platform.graphify_retrieval import query_graphify
from tools.common.capabilities.platform.graphify_runtime import GRAPHIFY_UPSTREAM, GRAPHIFY_VERSION
from tools.common.capabilities.platform.repository_sandbox import repository_database_backend

from pydantic import BaseModel, ConfigDict, Field
from tools.common.capabilities.platform.repository_scanner import (
    scan_repository_discovery,
)

from evals.benchmark_runner import (
    DEEPAGENTS_ROOT,
    _hash_repo_fixture_tree,
    load_benchmark_cases,
)
from evals.run_manifest import save_runtime_manifest, stable_hash
from evals.scorer import verify_evidence_integrity

_FIXTURES = DEEPAGENTS_ROOT / "evals/fixtures/benchmark"
_CONFIG_FILES = {"config.py", "requirements.txt", "pyproject.toml", "package.json"}
_K = (1, 3, 5, 10)
_MAX_CHARS = 12_000
_MAX_LINES = 24
_MAX_FILES = 100
_MAX_FILE_BYTES = 64_000
_MAX_SOURCE_BYTES = 512_000
_NEGATIVE_CATEGORIES = {"BYPASS", "DEAD_CODE", "EXAMPLE_ONLY", "HARD_NEGATIVE", "TEST_ONLY"}


class GoldSpan(BaseModel):
    """One source assertion identified during annotation, including negative evidence."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    path: str
    start: int = Field(ge=1)
    end: int = Field(ge=1)
    anchor: str = Field(min_length=1)
    kind: Literal["SOURCE", "CALL", "INVOCATION", "BRANCH", "UNREACHABLE", "DORMANT_INVOCATION", "IMPORT"]


class RetrievalCase(BaseModel):
    """A fixed retrieval query and independently specified source requirements."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    id: str
    symbols: tuple[str, ...] = Field(max_length=2)
    query: str = Field(min_length=1)
    category: str
    gold: tuple[GoldSpan, ...] = Field(min_length=1)
    pilotCaseId: str | None = None


@dataclass(frozen=True)
class Location:
    path: str
    start: int
    end: int


def _source_files(root: Path) -> dict[str, list[str]]:
    """Business purpose: Establish the original source inventory for the hybrid retriever.
    Business rules:
    - A fixture consists only of regular, UTF-8 Python or named config files.
    Execution flow:
    1. Reject links and unsupported entries. 2. Read text by workspace-relative path.
    Failure cases:
    - Unreadable, noncanonical or unsupported source fails the run.
    Side effects:
    - Read-only inspection of fixture files.
    """
    files = {}
    total_bytes = 0
    for path in sorted(root.rglob("*")):
        # Exact inventory validation happens before the P14 tree hasher or native indexer reads it.
        if path.is_symlink():
            raise ValueError(f"Symlink in fixture: {path.name}")
        if path.is_dir():
            continue
        if not path.is_file() or (path.suffix != ".py" and path.name not in _CONFIG_FILES):
            raise ValueError(f"Unsupported fixture entry: {path.name}")
        size = path.stat().st_size
        total_bytes += size
        if len(files) >= _MAX_FILES or size > _MAX_FILE_BYTES or total_bytes > _MAX_SOURCE_BYTES:
            raise ValueError("Fixture exceeds the shared source inventory budget")
        files[path.relative_to(root).as_posix()] = path.read_text(encoding="utf-8").splitlines()
    if not files:
        raise ValueError("Fixture contains no source files")
    return files


def _scanner_locations(
    discovery: dict, symbols: tuple[str, ...], files: dict[str, list[str]], query: str,
) -> list[Location]:
    """Business purpose: Rank scanner candidate spans using the same query anchors.
    Business rules:
    - Preserve the scanner's own order for equal anchor matches.
    Execution flow:
    1. Prioritize matching symbols or lexical overlap with the query.
    2. Project scanner ranges with one context line.
    Failure cases:
    - Empty scanner results stay empty.
    Side effects:
    - Pure projection of scanner metadata.
    """
    # Keep scanner candidate generation constant and rank only the ranges it actually emitted.
    terms = {word for word in re.findall(r"[a-z]{3,}", query.lower()) if word not in {"the", "and", "with", "from", "its"}}
    ranked = []
    for row in discovery["sourceRanges"]:
        lines = files.get(row["path"], [])
        location = Location(row["path"], max(1, row["startLine"] - 1), min(len(lines), row["endLine"] + 1))
        if symbols:
            matches = int(row["symbol"] in symbols)
        else:
            text = " ".join([row["symbol"] or "", *lines[location.start - 1:location.end]])
            matches = len(terms.intersection(re.findall(r"[a-z]{3,}", text.lower())))
        ranked.append((matches, location))
    return [
        location for _, location in sorted(ranked, key=lambda item: -item[0])
    ]


def _evidence(root: Path, files: dict[str, list[str]], locations: list[Location], repo_id: str, pin: str) -> tuple[list[dict], int]:
    """Business purpose: Admit only bounded evidence read back from the pinned original files.
    Business rules:
    - Reject paths outside the shared inventory and invalid spans. Deduplicate covered spans.
    Execution flow:
    1. Limit ranges and budget. 2. Hash the source excerpt. 3. Verify with P14 integrity checks.
    Failure cases:
    - Invalid coordinates cannot become evidence; source integrity failure aborts the run.
    Side effects:
    - Read-only verification against staged source.
    """
    items: list[dict] = []
    used_chars = rejected = 0
    for location in locations:
        lines = files.get(location.path)
        if not lines or not 1 <= location.start <= location.end <= len(lines):
            rejected += 1
            continue
        end = min(location.end, location.start + _MAX_LINES - 1)
        if any(item["path"] == location.path and item["start_line"] <= location.start <= end <= item["end_line"] for item in items):
            continue
        excerpt = "\n".join(lines[location.start - 1:end])
        if used_chars + len(excerpt) > _MAX_CHARS:
            rejected += 1
            continue
        used_chars += len(excerpt)
        items.append({
            "evidenceType": "REPOSITORY_SOURCE", "path": location.path, "start_line": location.start,
            "end_line": end, "contentSha256": sha256(excerpt.encode()).hexdigest(),
            "repositoryId": repo_id, "commitSha": pin,
        })
        if len(items) == max(_K):
            break
    records = {str(index): item for index, item in enumerate(items)}
    if not verify_evidence_integrity(
        required_refs=records, observed_refs=records, observed_evidence_records=records,
        expected_repo_id=repo_id, expected_commit_sha=pin, repo_fixture_root=root,
    ):
        raise ValueError("P14 evidence integrity failed")
    return items, rejected


def _score(case: RetrievalCase, evidence: list[dict]) -> dict:
    """Business purpose: Score ranked source evidence against author-checked source coordinates.
    Business rules:
    - A hit must cover the full gold span; branch semantics and legal outcomes remain ungraded.
    Execution flow:
    1. Match each rank to covered spans. 2. Compute precision, recall and F1 at each cutoff.
    Failure cases:
    - Empty evidence yields zero scores; missing invocation spans remain explicit.
    Side effects:
    - Pure metric calculation.
    """
    # Counterevidence can itself contain real SDK code. Covering it never predicts reachability.
    negative = {
        idx for idx, gold in enumerate(case.gold)
        if case.category in _NEGATIVE_CATEGORIES and gold.kind != "INVOCATION"
    }
    metrics = {}
    for k in _K:
        hits = [
            {idx for idx, gold in enumerate(case.gold)
             if item["path"] == gold.path and item["start_line"] <= gold.start <= gold.end <= item["end_line"]}
            for item in evidence[:k]
        ]
        found = set().union(*hits)
        # Only a rank that adds a new gold span contributes to precision.
        seen: set[int] = set()
        useful = 0
        for matches in hits:
            useful += bool(matches - seen)
            seen.update(matches)
        precision = useful / k
        recall = len(found) / len(case.gold)
        missed = [gold for idx, gold in enumerate(case.gold) if idx not in found]
        metrics[str(k)] = {
            "precision": precision, "recall": recall,
            "f1": 2 * precision * recall / (precision + recall) if precision + recall else 0,
            "matchedPaths": sorted({case.gold[idx].path for idx in found}),
            "pathRecall": len({case.gold[idx].path for idx in found}) / len({gold.path for gold in case.gold}),
            "complete": not missed,
            "missedInvocations": sum(gold.kind == "INVOCATION" for gold in missed),
            "negativeEvidenceCovered": len(found & negative),
            "negativeEvidenceTotal": len(negative),
            "missedSpans": [gold.model_dump() for gold in missed],
        }
    return metrics


def _candidate_locations(result, files: dict[str, list[str]]) -> list[Location]:
    """Business purpose: Translate graph leads to bounded original-source coordinates.

    Business rules:
    - Only CANDIDATES results and files in the verified fixture inventory can yield locations.
    - Expand the reported line by a small context window, never using gold spans for retrieval.
    Execution flow:
    1. Parse the production graph output format.
    2. Validate and expand locations against the original source inventory.
    Failure cases:
    - Missing, malformed, ambiguous or out-of-scope graph results yield no candidate.
    Side effects:
    - Pure metadata projection; does not accept evidence.
    """
    if result.status != "CANDIDATES":
        return []
    rows = match_locations("search_code_graph", {}, "Graphify status: CANDIDATES\n" + result.text)
    locations = []
    for row in rows:
        path = row["path"].lstrip("/")
        lines = files.get(path, [])
        start, end = row.get("startLine"), row.get("endLine")
        if type(start) is not int or type(end) is not int or not 1 <= start <= end <= len(lines):
            continue
        locations.append(Location(path, max(1, start - 4), min(len(lines), end + 4)))
    return locations


def _native_locations(repository, case: RetrievalCase, files: dict[str, list[str]]) -> tuple[list[Location], list[str]]:
    """Business purpose: Retrieve complementary source candidates using actual native literal search.

    Business rules:
    - Search terms come only from the supplied question or allowed symbol hints, never gold annotations.
    - Bound native calls and discard any locations outside the verified source inventory.
    Execution flow:
    1. Select a limited set of distinct literal query terms.
    2. Search the sandbox and project positive matches to bounded source spans.
    3. Record search failures and truncation rather than interpreting silence as absence.
    Failure cases:
    - Failed search contributes a coverage gap and no evidence.
    Side effects:
    - Read-only native repository access, no model calls.
    """
    stop = {"the", "and", "with", "from", "its", "actual", "whether", "inspect", "find", "resolve", "check", "trace"}
    terms = list(dict.fromkeys([*case.symbols, *(w for w in re.findall(r"[A-Za-z_][A-Za-z_0-9]{2,}", case.query)
                                                if w.lower() not in stop)]))[:8]
    locations, gaps = [], []
    for term in terms:
        result = repository.grep(term, path="/", max_count=20)
        if result.error:
            gaps.append("NATIVE_SEARCH_FAILED:" + term)
            continue
        if result.truncated:
            gaps.append("NATIVE_SEARCH_TRUNCATED:" + term)
        for row in result.matches or []:
            path, line = str(row.get("path", "")).lstrip("/"), row.get("line")
            lines = files.get(path, [])
            if type(line) is int and 1 <= line <= len(lines):
                locations.append(Location(path, max(1, line - 4), min(len(lines), line + 4)))
    return locations, gaps


def _run_snapshot(source: Path, pin: str, repo_id: str, cases: list[RetrievalCase], image: str) -> tuple[dict, list[dict]]:
    """Business purpose: Execute the production graph/native retrieval path against one pinned fixture.

    Business rules:
    - Validate source and gold before touching a sandbox; only trusted synthetic fixtures are admitted.
    - Use a fresh production-style network-isolated sandbox per snapshot, one graph receipt, and original source verification.
    - Score one hybrid pipeline, never compare against a retired graph engine.
    Execution flow:
    1. Validate fixture pin and gold coordinates.
    2. Stage and verify original bytes, then prepare Graphify and scanner candidates.
    3. Retrieve bounded graph and native source leads, re-read source and score coverage.
    4. Verify reuse and unchanged source, and always clean up the sandbox.
    Failure cases:
    - Invalid pin, source upload, graph preparation or evidence integrity aborts the run.
    Side effects:
    - Creates disposable sandbox state; no model calls, production writes or legal verdicts.
    """
    files = _source_files(source)
    if _hash_repo_fixture_tree(source) != pin:
        raise ValueError(f"Fixture tree pin mismatch: {repo_id}")
    for case in cases:
        for gold in case.gold:
            lines = files.get(gold.path, [])
            if not 1 <= gold.start <= gold.end <= len(lines) or gold.anchor not in "\n".join(lines[gold.start - 1:gold.end]):
                raise ValueError(f"Gold span no longer matches source: {case.id} {gold.path}")
    backend = DockerSandboxBackend(DockerSandboxSpec(f"graphify-retrieval-{uuid4()}", image=image))
    try:
        backend.ensure_running()
        repository = repository_database_backend(backend)
        # The production hydration boundary is exercised separately by Docker E2E.
        # These synthetic fixtures stage exact bytes and compare every byte before indexing.
        uploads = [(path, (source / path).read_bytes()) for path in files]
        written = repository.upload_files(uploads)
        if len(written) != len(uploads) or any(item.error for item in written):
            raise ValueError("Fixture upload failed")
        observed = repository.download_files([path for path, _ in uploads])
        if len(observed) != len(uploads) or any(item.error or item.content != data
                                               for item, (_, data) in zip(observed, uploads, strict=True)):
            raise ValueError("Staged fixture bytes differ from original")
        marker = repository.write(".lcsp/repository.json", json.dumps({"snapshotId": repo_id, "commitSha": pin}))
        if marker.error:
            raise ValueError("Fixture pin marker could not be written")
        started = time.perf_counter()
        receipt = ensure_graphify_index(backend, ("repository",))
        index_seconds = time.perf_counter() - started
        if receipt.reused:
            raise ValueError("Fresh fixture unexpectedly reused a prior graph")
        discovery = scan_repository_discovery(
            source, repository_id=repo_id, commit_sha=pin, max_scanned_files=_MAX_FILES,
            max_source_size_bytes=_MAX_FILE_BYTES, max_total_source_bytes=_MAX_SOURCE_BYTES, max_ranges=1000,
        )
        common = [Location(path, 1, len(lines)) for path, lines in files.items() if lines and Path(path).name in _CONFIG_FILES]
        rows = []
        for case in cases:
            started = time.perf_counter()
            query = " ".join([case.query, *case.symbols])
            result = query_graphify(backend, receipt, query)
            graph = _candidate_locations(result, files)
            native, gaps = _native_locations(repository, case, files)
            scanner = _scanner_locations(discovery, case.symbols, files, case.query)
            # Interleave one bounded hybrid context; never produce comparison arms.
            candidates = [loc for group in zip_longest(graph, native, scanner) for loc in group if loc is not None]
            evidence, rejected = _evidence(source, files, common + candidates, repo_id, pin)
            if result.status != "CANDIDATES" or result.truncated:
                gaps.append("GRAPHIFY_" + ("TRUNCATED" if result.truncated else result.status))
            rows.append({
                "caseId": case.id, "category": case.category, "pilotCaseId": case.pilotCaseId,
                "cohort": "symbolConditioned" if case.symbols else "queryOnly",
                "repositoryId": repo_id, "graphStatus": result.status, "graphCandidates": len(graph),
                "nativeCandidates": len(native), "scannerCandidates": len(scanner), "knownGaps": gaps,
                "querySeconds": time.perf_counter() - started,
                "evidence": evidence, "rejectedCandidates": rejected, "metrics": _score(case, evidence),
            })
        reused = ensure_graphify_index(backend, ("repository",))
        if not reused.reused or reused.identity != receipt.identity:
            raise ValueError("Graph receipt changed within fixture")
        final = repository.download_files([path for path, _ in uploads])
        if len(final) != len(uploads) or any(item.error or item.content != data
                                            for item, (_, data) in zip(final, uploads, strict=True)):
            raise ValueError("Sandbox source changed during evaluation")
        if _hash_repo_fixture_tree(source) != pin:
            raise ValueError(f"Source changed during measurement: {repo_id}")
        return {
            "repositoryId": repo_id, "fixtureSha256": pin, "sourceFiles": len(files),
            "graphIndexSeconds": index_seconds, "graphReceipt": receipt.identity.stamp,
            "graphReused": True, "scannerCoverage": discovery["resourceLedger"],
            "scannerGaps": discovery["knownGaps"],
        }, rows
    finally:
        backend.cleanup()


def run_repository_retrieval(image: str, output_dir: Path) -> dict:
    """Business purpose: Produce a diagnostic Graphify hybrid retrieval report on pinned fixtures.
    Business rules:
    - Only checked-in synthetic fixtures may enter the run. Reuse P14's pilot repository pins.
    Execution flow:
    1. Load fixture and pilot case metadata. 2. Run the hybrid production retrieval path. 3. Save receipts.
    Failure cases:
    - Missing prerequisites or incompatible engine stops evaluation without a success receipt.
    Side effects:
    - Writes only scratch graph state and the requested manifest and report.
    """
    # The release image's build smoke test and Docker E2E validate the pinned binary.
    # The image reference is recorded, not represented as an independently verified image digest.
    if not image.strip():
        raise ValueError("A Graphify sandbox image is required")
    adapter_hash = sha256(Path(__file__).read_bytes()).hexdigest()
    output_dir = output_dir.resolve()
    if output_dir.is_relative_to(_FIXTURES.resolve()):
        raise ValueError("Report output must stay outside fixture source")
    if (output_dir / "report.json").exists():
        raise FileExistsError("A benchmark report already exists in the output directory")
    fixture = json.loads((_FIXTURES / "cross_file_cases.json").read_text())
    cases = [RetrievalCase.model_validate(raw) for raw in fixture["cases"]]
    if len(cases) < 20 or len({case.id for case in cases}) != len(cases):
        raise ValueError("At least 20 uniquely identified cases are required")
    # Replay the cross-file questions without their exact-symbol hints or P14 symbol-name prompts.
    cross_file = [case for case in cases if not case.pilotCaseId]
    if any(re.search(rf"\b{re.escape(symbol)}\b", case.query, re.IGNORECASE)
           for case in cross_file for symbol in case.symbols):
        raise ValueError("Discovery query must not contain its exact seed symbol")
    cases.extend(case.model_copy(update={"id": f"query-{case.id}", "symbols": ()}) for case in cross_file)
    pilot_cases = {case.case_id: case for case in load_benchmark_cases(_FIXTURES / "cases.json", split="HOLDOUT")}
    pilot_manifest = json.loads((DEEPAGENTS_ROOT / "evals/reports/pilot-v1/manifest.json").read_text())
    # P14 seals a digest of the complete repository pin map. Reconstruct and validate it
    # before reusing any individual fixture tree, including the negative controls.
    if stable_hash({k: v for k, v in pilot_manifest.items() if k != "manifestSha256"}) != pilot_manifest["manifestSha256"]:
        raise ValueError("P14 pilot manifest digest mismatch")
    pilot_pins = {}
    for pilot in pilot_cases.values():
        repo = pilot.repo_pin
        if repo.repo_id not in pilot_pins:
            if repo.snapshot_kind != "SYNTHETIC_FIXTURE":
                raise ValueError("Host retrieval benchmark requires trusted synthetic fixtures")
            source = DEEPAGENTS_ROOT / repo.portable_fixture_dir
            if source.is_symlink() or not source.resolve().is_relative_to((_FIXTURES / "repos").resolve()):
                raise ValueError("P14 source must be a checked-in fixture directory")
            _source_files(source)
            pilot_pins[repo.repo_id] = {
                "snapshotKind": repo.snapshot_kind, "commitSha": repo.commit_sha,
                "treeSha256": _hash_repo_fixture_tree(source),
            }
    if stable_hash(pilot_pins) != pilot_manifest["sourcePins"]["repoPinsSha256"]:
        raise ValueError("P14 repository pin map mismatch")
    groups = {}
    for case in cases:
        if case.pilotCaseId:
            pilot = pilot_cases[case.pilotCaseId]
            pin = pilot_pins[pilot.repo_pin.repo_id]["treeSha256"]
            source = DEEPAGENTS_ROOT / pilot.repo_pin.portable_fixture_dir
        else:
            pin = fixture["fixtureSha256"]
            source = _FIXTURES / "repos" / fixture["fixture"]
        if source.is_symlink() or not source.resolve().is_relative_to((_FIXTURES / "repos").resolve()):
            raise ValueError("Benchmark source must be a checked-in fixture directory")
        groups.setdefault((source, pin), []).append(case)

    snapshots, rows = [], []
    for (source, pin), group_cases in groups.items():
        snapshot, results = _run_snapshot(source, pin, source.name, group_cases, image)
        snapshots.append(snapshot)
        rows.extend(results)
    manifest = {
        "mode": "OFFLINE_GRAPHIFY_HYBRID_RETRIEVAL", "locale": "en",
        "engine": "graphifyy " + GRAPHIFY_VERSION, "upstreamRevision": GRAPHIFY_UPSTREAM,
        "sandboxImageReference": image, "isolation": "DOCKER_TRUSTED_SYNTHETIC_FIXTURES_ONLY",
        "casesSha256": stable_hash(fixture),
        "pilotManifestSha256": pilot_manifest["manifestSha256"],
        "adapterSha256": adapter_hash,
        "scannerSha256": sha256(Path(scan_repository_discovery.__code__.co_filename).read_bytes()).hexdigest(),
        "retrieval": {
            "k": _K, "maxChars": _MAX_CHARS, "maxLinesPerSpan": _MAX_LINES,
            "indexMode": "code-only", "traceDepth": 2, "maxNativeQueries": 8,
            "maxFiles": _MAX_FILES, "maxFileBytes": _MAX_FILE_BYTES, "maxSourceBytes": _MAX_SOURCE_BYTES,
        },
        "sourcePins": {row["repositoryId"]: row["fixtureSha256"] for row in snapshots},
        "cohorts": {mode: [row["caseId"] for row in rows if row["cohort"] == mode]
                    for mode in ("symbolConditioned", "queryOnly")},
        "model": None, "prompt": None, "skill": None,
    }
    manifest["manifestSha256"] = stable_hash(manifest)
    # The paired cohorts are reported separately; there are no comparison arms.
    summary = {}
    for cohort in manifest["cohorts"]:
        summary[cohort] = {}
        for k in _K:
            metrics = [row["metrics"][str(k)] for row in rows if row["cohort"] == cohort]
            if metrics:
                summary[cohort][str(k)] = {
                    **{field: mean(item[field] for item in metrics) for field in ("precision", "recall", "f1", "pathRecall")},
                    "completeCases": sum(item["complete"] for item in metrics),
                    **{field: sum(item[field] for item in metrics) for field in
                       ("missedInvocations", "negativeEvidenceCovered", "negativeEvidenceTotal")},
                }
    report = {
        "manifestSha256": manifest["manifestSha256"], "caseCount": len(rows),
        "snapshots": snapshots, "cases": rows, "summary": summary,
        "providerCalls": 0, "tokens": 0, "providerCost": 0, "isDiagnosticOnly": True,
        "semanticAcceptancePassed": False, "promotionAllowed": False, "downstreamAccuracy": None,
        "downstreamInvocationFalsePositiveRate": None,
    }
    save_runtime_manifest(output_dir / "manifest.json", manifest)
    # Exclusive creation preserves the first run's measurements and blocks output symlinks.
    with (output_dir / "report.json").open("x", encoding="utf-8") as output:
        json.dump(report, output, indent=2)
        output.write("\n")
    return report
