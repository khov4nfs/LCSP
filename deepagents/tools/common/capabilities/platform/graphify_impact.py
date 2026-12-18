"""Candidate code-change impact over an old and a new Graphify export (pure, no I/O).

Graph schema (read, never written) as consumed by this module
-------------------------------------------------------------
PROVENANCE: the pinned Graphify (graphifyy==0.9.129, installed only in the repository sandbox image by
setup-graphify.sh) was NOT available when this module was written, so no live probe of a generated graph.json was
possible. The field names below are derived from the existing readers (graphify_trace.py, graphify_retrieval.py), their
regression fixtures (tests/test_graphify_trace.py, tests/test_graphify_retrieval.py) and the extract command in
graphify_runtime.py (``graphify extract <root> --out ... --code-only --no-dedup --no-cluster``). Fields that no existing
reader consumes (``source_location``, the import relations, ``unresolved_dispatch``) are read defensively: when absent
the module widens the result instead of narrowing it. Re-verify them against a real export before relying on narrowing.

- Graph: ``{"nodes": [...], "links": [...]}`` (``edges`` is accepted as an alias of ``links``).
- Node: ``id`` (str), ``label`` (``"name()"`` for callables, the file name for a file-level node), ``source_file``
  (POSIX path relative to the hydrated root; ``/workspace/repository/`` and ``/workspace/repositories/`` prefixes are
  stripped; in a multi-repository graph the first path segment is the repository key), ``source_location`` (start line,
  ``"L42"`` or ``"L42-L60"`` or an int; only the START line is relied on, so a node is assumed to span from its start
  to the line before the next node of the same file), optional ``unresolved_dispatch`` (truthy marks a node whose
  dynamic dispatch the extractor could not resolve).
- Edge: ``source``/``target`` node ids (``_src``/``_tgt`` keep the original call direction when Graphify canonicalises
  endpoints), ``relation``. Traversable relations are ``calls`` and ``indirect_call`` (``CALL_RELATIONS`` from
  graphify_trace.py). ``imports``/``imports_from`` edges, when present, mark the source node's file as importing the
  target node's file; if a graph carries none the module relies on call edges plus file-level membership.

Soundness (decision D2): this module can only WIDEN the impacted set. Anything it cannot prove (missing graph, a changed
code file without nodes, a changed file in a language the graph does not cover, an indirect-call target, an unresolved dispatch marker, a truncated walk) yields UNRESOLVED.
"""
from __future__ import annotations

import hashlib
import json
import re
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import Any

from tools.common.capabilities.platform.graphify_trace import CALL_RELATIONS, bounded_walk

IMPORT_RELATIONS = frozenset({"imports", "imports_from"})
INDIRECT_RELATION = "indirect_call"
CODE_EXTENSIONS = frozenset({
    ".py", ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".java", ".go", ".rs", ".rb", ".php", ".c", ".h", ".cc",
    ".cpp", ".hpp", ".cs", ".kt", ".kts", ".swift", ".scala", ".lua", ".zig", ".ex", ".exs", ".ps1",
})
INERT_EXTENSIONS = frozenset({
    ".md", ".mdx", ".txt", ".rst", ".adoc", ".png", ".jpg", ".jpeg", ".gif", ".svg", ".ico", ".webp", ".pdf",
})
ADDED_STATUSES = frozenset({"ADDED", "COPIED"})
REMOVED_STATUSES = frozenset({"REMOVED", "DELETED"})
STATUS_RESOLVED, STATUS_UNRESOLVED = "RESOLVED", "UNRESOLVED"
_PREFIXES = ("/workspace/repositories/", "/workspace/repository/")
_LINE = re.compile(r"\d+")
_FOREVER = 1 << 60

FileKey = tuple[str | None, str]


@dataclass(frozen=True)
class ChangedFile:
    """One changed file of a repository change set.

    ``ranges`` are new-side ``(start, count)`` hunks and ``old_ranges`` old-side hunks; an empty tuple means the whole
    file. ``count == 0`` marks a pure insertion/deletion point and is treated as touching the line and its successor.
    """

    path: str
    status: str
    old_path: str | None = None
    ranges: tuple[tuple[int, int], ...] = ()
    old_ranges: tuple[tuple[int, int], ...] = ()
    repository_key: str | None = None


@dataclass(frozen=True)
class ChangedNodes:
    """Graph nodes touched by the change set, plus the files that could not be mapped."""

    old_ids: frozenset[str]
    new_ids: frozenset[str]
    files: frozenset[FileKey]
    unresolved: tuple[tuple[FileKey, str], ...]
    missing_graphs: tuple[str, ...]


@dataclass(frozen=True)
class Expansion:
    """Changed nodes plus every caller, callee and importer reached in each graph."""

    old_ids: frozenset[str]
    new_ids: frozenset[str]
    files: frozenset[FileKey]
    truncated: bool


@dataclass(frozen=True)
class _Node:
    file: FileKey
    label: str
    line: int | None
    file_level: bool
    unresolved_dispatch: bool


class _Index:
    """Nodes, call adjacency and import edges of one graph, built once per analysis."""

    def __init__(self, graph: dict[str, Any], keyed: bool) -> None:
        self.nodes: dict[str, _Node] = {}
        self.by_file: dict[FileKey, list[str]] = defaultdict(list)
        self.outgoing: dict[str, set[str]] = defaultdict(set)
        self.incoming: dict[str, set[str]] = defaultdict(set)
        self.importers: dict[FileKey, set[FileKey]] = defaultdict(set)
        self.indirect_targets: set[str] = set()
        self.dangling: set[str] = set()
        for raw in graph["nodes"]:
            node_id = raw.get("id") if isinstance(raw, dict) else None
            file = _node_file(raw.get("source_file"), keyed) if isinstance(node_id, str) else None
            if file is None:
                continue
            label = raw.get("label") if isinstance(raw.get("label"), str) else ""
            name = label.strip().removesuffix("()").lstrip(".")
            file_level = name == PurePosixPath(file[1]).name or name == file[1]
            self.nodes[node_id] = _Node(file, name, _start_line(raw.get("source_location")), file_level,
                                        bool(raw.get("unresolved_dispatch")))
            self.by_file[file].append(node_id)
        self.spans = _spans(self.nodes, self.by_file)
        for edge in graph.get("links", graph.get("edges")) or []:
            self._add_edge(edge)

    def _add_edge(self, edge: object) -> None:
        """Business purpose: Record one call or import edge so impact can follow it in either direction.

        Business rules:
        - Only call and import relations count; an edge with an unknown endpoint marks the known endpoint as having a hidden dependency; a target of indirect_call is remembered because its callers cannot be proven.
        Execution flow:
        1. Read the original call direction, classify the relation, then register adjacency, importer or flag.
        Failure cases:
        - Malformed edges are ignored; edges with one unknown endpoint widen to UNRESOLVED later.
        Side effects:
        - Mutates only the index being built.
        """
        if not isinstance(edge, dict):
            return
        relation = edge.get("relation")
        if relation not in CALL_RELATIONS and relation not in IMPORT_RELATIONS:
            return
        src = edge.get("_src") or edge.get("source")
        tgt = edge.get("_tgt") or edge.get("target")
        known = [end for end in (src, tgt) if isinstance(end, str) and end in self.nodes]
        if len(known) < 2:
            # A traversable edge with an unknown endpoint hides a dependency of the known endpoint.
            self.dangling.update(known)
            return
        if relation in IMPORT_RELATIONS:
            if self.nodes[src].file != self.nodes[tgt].file:
                self.importers[self.nodes[tgt].file].add(self.nodes[src].file)
            return
        self.outgoing[src].add(tgt)
        self.incoming[tgt].add(src)
        if relation == INDIRECT_RELATION:
            self.indirect_targets.add(tgt)


def _node_file(value: object, keyed: bool) -> FileKey | None:
    """Business purpose: Identify which repository file a graph node belongs to, so changed files match their nodes.

    Business rules:
    - Sandbox root prefixes are stripped; absolute, parent-traversal and reserved metadata paths are rejected; in a multi-repository graph the first segment is the repository key.
    Execution flow:
    1. Normalize separators and prefixes, validate components, split off the repository key when keyed.
    Failure cases:
    - Invalid values return None and the node is ignored.
    Side effects:
    - Pure computation over supplied values; no I/O, persistence or audit.
    """
    if not isinstance(value, str) or not value:
        return None
    text = value.replace("\\", "/")
    for prefix in _PREFIXES:
        if text.startswith(prefix):
            text = text[len(prefix):]
            break
    text = text.removeprefix("./")
    path = PurePosixPath(text)
    if path.is_absolute() or not path.parts or any(part in {"..", ".lcsp", ".git"} for part in path.parts):
        return None
    if keyed and len(path.parts) > 1:
        return path.parts[0], PurePosixPath(*path.parts[1:]).as_posix()
    return None, path.as_posix()


def _start_line(value: object) -> int | None:
    """Business purpose: Read where a graph node starts so changed line ranges can be matched to it.

    Business rules:
    - Accepts an integer or text such as L42 or L42-L60; only the start line is relied on.
    Execution flow:
    1. Reject booleans, return integers as-is, otherwise take the first number in the text.
    Failure cases:
    - Unreadable locations return None and the node is then treated as spanning its whole file.
    Side effects:
    - Pure computation over supplied values; no I/O, persistence or audit.
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    match = _LINE.search(value) if isinstance(value, str) else None
    return int(match.group()) if match else None


def _spans(nodes: dict[str, _Node], by_file: dict[FileKey, list[str]]) -> dict[str, tuple[int, int]]:
    """Business purpose: Estimate which lines each callable covers, since the graph only records where it starts.

    Business rules:
    - A node spans from its start line to the line before the next node of the same file; the last node runs to the end; file-level nodes are excluded and nodes without a line span the whole file (conservative).
    Execution flow:
    1. Sort distinct start lines per file, then assign each node its start and the next boundary.
    Failure cases:
    - None; missing locations widen rather than fail.
    Side effects:
    - Pure computation over supplied values; no I/O, persistence or audit.
    """
    spans: dict[str, tuple[int, int]] = {}
    for ids in by_file.values():
        located = sorted({nodes[i].line for i in ids if nodes[i].line is not None and not nodes[i].file_level})
        for node_id in ids:
            node = nodes[node_id]
            if node.file_level:
                continue
            if node.line is None:
                spans[node_id] = (1, _FOREVER)
                continue
            later = [line for line in located if line > node.line]
            spans[node_id] = (node.line, later[0] - 1 if later else _FOREVER)
    return spans


def _usable(graph: object) -> bool:
    """Business purpose: Decide whether an exported graph can support an impact analysis at all.

    Business rules:
    - A graph needs a non-empty node list and an edge list; anything else cannot prove absence of impact.
    Execution flow:
    1. Check the container type, then the node and edge lists.
    Failure cases:
    - Unusable graphs return False and the analysis becomes UNRESOLVED.
    Side effects:
    - Pure computation over supplied values; no I/O, persistence or audit.
    """
    if not isinstance(graph, dict) or not isinstance(graph.get("nodes"), list) or not graph["nodes"]:
        return False
    return isinstance(graph.get("links", graph.get("edges")), list)


def _is_code(path: str | None) -> bool:
    """Business purpose: Separate source files that the code graph covers from documentation and configuration.

    Business rules:
    - Only known source extensions are graph candidates; other files are not scoped by the graph.
    Execution flow:
    1. Compare the lower-cased suffix against the supported source extensions.
    Failure cases:
    - Missing paths return False.
    Side effects:
    - Pure computation over supplied values; no I/O, persistence or audit.
    """
    return bool(path) and PurePosixPath(path).suffix.lower() in CODE_EXTENSIONS


def _is_inert(path: str | None) -> bool:
    """Business purpose: Recognise changed files that are documentation or media and cannot change program behaviour.

    Business rules:
    - Only prose documents and images are inert; any other file that is not a covered source language (SQL, shell,
      COBOL, templates, data files, extensionless files) may be executed or read by code and is never ignored.
    Execution flow:
    1. Compare the lower-cased suffix against the inert suffixes.
    Failure cases:
    - Missing paths are not inert.
    Side effects:
    - Pure computation over supplied values; no I/O, persistence or audit.
    """
    return bool(path) and PurePosixPath(path).suffix.lower() in INERT_EXTENSIONS


def _touches(span: tuple[int, int], ranges: Sequence[tuple[int, int]]) -> bool:
    """Business purpose: Decide whether a code change falls inside a callable.

    Business rules:
    - Any overlapping hunk counts; a zero-count hunk (pure insertion or deletion point) touches its anchor line and the next one.
    Execution flow:
    1. Convert each hunk to an inclusive line interval and test it against the span.
    Failure cases:
    - None; empty ranges never touch (callers handle the whole-file case).
    Side effects:
    - Pure computation over supplied values; no I/O, persistence or audit.
    """
    for start, count in ranges:
        last = start + max(count, 2) - 1 if count <= 0 else start + count - 1
        if span[0] <= last and start <= span[1]:
            return True
    return False


def _side_ids(index: _Index, file: FileKey, ranges: Sequence[tuple[int, int]]) -> set[str]:
    """Business purpose: Select the nodes of one changed file on one side of the change.

    Business rules:
    - File-level nodes always count so importers are reached; callables count when a hunk overlaps them, or always when no hunks are given.
    Execution flow:
    1. Walk the file's nodes and keep file-level, whole-file or overlapping ones.
    Failure cases:
    - A file absent from the graph yields an empty set; the caller reports it unresolved.
    Side effects:
    - Pure computation over supplied values; no I/O, persistence or audit.
    """
    found = set()
    for node_id in index.by_file.get(file, ()):
        if index.nodes[node_id].file_level or not ranges or _touches(index.spans[node_id], ranges):
            found.add(node_id)
    return found


def _node_reasons(index: _Index, ids: Iterable[str]) -> list[str]:
    """Business purpose: Explain why a changed node's impact cannot be proven from static call edges.

    Business rules:
    - Indirect-call targets, nodes with unresolved dispatch markers and nodes with edges to unknown nodes have callers or callees the graph cannot show.
    Execution flow:
    1. Check each changed node against the three conditions in sorted order and collect reasons.
    Failure cases:
    - No reasons means the node is provable; any reason makes the file UNRESOLVED.
    Side effects:
    - Pure computation over supplied values; no I/O, persistence or audit.
    """
    reasons: list[str] = []
    for node_id in sorted(ids):
        if node_id in index.indirect_targets:
            reasons.append(f"changed node {index.nodes[node_id].label} is an indirect_call target")
        if index.nodes[node_id].unresolved_dispatch:
            reasons.append(f"changed node {index.nodes[node_id].label} has unresolved dispatch")
        if node_id in index.dangling:
            reasons.append(f"changed node {index.nodes[node_id].label} has an edge to an unknown node")
    return reasons


def _indexes(old_graph: object, new_graph: object, keyed: bool) -> tuple[_Index | None, _Index | None]:
    """Business purpose: Prepare both graphs for lookup, tolerating a missing one.

    Business rules:
    - An unusable graph yields no index so the analysis can be marked unresolved instead of failing.
    Execution flow:
    1. Index the old graph, then the new graph, when each is usable.
    Failure cases:
    - Unusable graphs yield None.
    Side effects:
    - Pure computation over supplied values; no I/O, persistence or audit.
    """
    return (_Index(old_graph, keyed) if _usable(old_graph) else None,  # type: ignore[arg-type]
            _Index(new_graph, keyed) if _usable(new_graph) else None)  # type: ignore[arg-type]


def map_changed_files_to_nodes(old_graph: dict[str, Any] | None, new_graph: dict[str, Any] | None,
                               files: Sequence[ChangedFile]) -> ChangedNodes:
    """Business purpose: Find which graph nodes a repository change set touched, before and after the change.

    Business rules:
    - Added files are read from the new graph, removed files from the old graph, modified and renamed files from both.
    - A hunk selects the callables whose line span overlaps it (new-side hunks in the new graph, old-side hunks in the
      old graph); no hunks, or modified files lacking old-side hunks, select the whole file. File-level nodes always count.
    - Documentation and media files (``INERT_EXTENSIONS``) are not graph candidates. Any other changed file outside the
      covered source languages cannot be followed by the graph and is reported unresolved. A changed code file with no node, a changed indirect-call target, an
      unresolved dispatch marker or an unusable graph can never be proven and is reported unresolved.
    Execution flow:
    1. Index both graphs once; note which of them is unusable.
    2. For every changed code file pick its side(s) and path(s) by status.
    3. Collect overlapping node ids per side and the reasons the change cannot be proven.
    Failure cases:
    - No node on any side: unresolved with a reason. Unusable graph: every changed code file is unresolved.
    Side effects:
    - Pure projection of the supplied graphs; no I/O, persistence or audit.
    """
    keyed = any(f.repository_key for f in files)
    old_index, new_index = _indexes(old_graph, new_graph, keyed)
    missing = tuple(name for name, index in (("old", old_index), ("new", new_index)) if index is None)
    old_ids: set[str] = set()
    new_ids: set[str] = set()
    resolved: set[FileKey] = set()
    unresolved: dict[FileKey, list[str]] = defaultdict(list)
    for changed in files:
        old_path = changed.old_path or changed.path
        if not (_is_code(changed.path) or _is_code(old_path)):
            if _is_inert(changed.path) and _is_inert(old_path):
                continue
            # A behavioural file in a language the graph does not cover (for example COBOL, SQL or shell) can affect any
            # code and cannot be followed: widen instead of narrowing.
            unresolved[(changed.repository_key, changed.path)].append(
                "changed file is in a language the graph does not cover")
            continue
        key = changed.repository_key
        status = changed.status.upper()
        new_file, old_file = (key, changed.path), (key, old_path)
        if missing:
            unresolved[new_file].append(f"{' and '.join(missing)} graph unavailable")
            continue
        old_hit: set[str] = set()
        new_hit: set[str] = set()
        if status not in ADDED_STATUSES:
            old_ranges = changed.old_ranges if status not in REMOVED_STATUSES else ()
            old_hit = _side_ids(old_index, old_file, old_ranges)  # type: ignore[arg-type]
        if status not in REMOVED_STATUSES:
            new_hit = _side_ids(new_index, new_file, changed.ranges)  # type: ignore[arg-type]
        if not old_hit and not new_hit:
            unresolved[new_file].append("changed code file has no node in the old or new graph")
            continue
        old_ids |= old_hit
        new_ids |= new_hit
        resolved.add(old_file if status in REMOVED_STATUSES else new_file)
        if status not in ADDED_STATUSES:
            resolved.add(old_file)
        reasons = _node_reasons(old_index, old_hit) + _node_reasons(new_index, new_hit)  # type: ignore[arg-type]
        if reasons:
            unresolved[new_file].extend(dict.fromkeys(reasons))
    return ChangedNodes(frozenset(old_ids), frozenset(new_ids), frozenset(resolved),
                        tuple(sorted((file, "; ".join(dict.fromkeys(reasons))) for file, reasons in unresolved.items())),
                        missing)


def expand_dependencies(old_graph: dict[str, Any] | None, new_graph: dict[str, Any] | None, changed: ChangedNodes, *,
                        depth: int = 4, limit: int = 5000, keyed: bool = False) -> Expansion:
    """Business purpose: Widen the changed nodes to everything that could behave differently because of them.

    Business rules:
    - Callers and callees over ``calls``/``indirect_call`` edges are followed in BOTH graphs, so a dependency that was
      removed (old graph only) or introduced (new graph only) is still reached. Files importing a changed file count.
    - Hitting the depth or result bound reports truncation; the result is then only a lower bound.
    Execution flow:
    1. Index each usable graph (``keyed`` must match the mapping call for multi-repository graphs).
    2. Walk callers and callees from the changed nodes with the shared bounded walk.
    3. Union the files of every reached node and of every importer of a changed file.
    Failure cases:
    - An unusable graph contributes nothing; the caller reports it unresolved. Bounds report ``truncated``.
    Side effects:
    - Pure traversal of the supplied graphs; no I/O.
    """
    old_index, new_index = _indexes(old_graph, new_graph, keyed)
    files: set[FileKey] = set(changed.files)
    truncated = False
    reached: dict[str, frozenset[str]] = {}
    for side, index, starts in (("old", old_index, changed.old_ids), ("new", new_index, changed.new_ids)):
        ids = set(starts)
        if index is not None and starts:
            for adjacency in (index.outgoing, index.incoming):
                found, cut = bounded_walk(starts, adjacency, depth=depth, limit=limit)
                ids |= found
                truncated |= cut
            files.update(index.nodes[i].file for i in ids)
            for file in changed.files:
                files.update(index.importers.get(file, ()))
        reached[side] = frozenset(ids)
    return Expansion(reached["old"], reached["new"], frozenset(files), truncated)


def _canonical_hash(graph: object) -> str:
    """Business purpose: Fingerprint a graph when no stored receipt is supplied, so the digest still pins the inputs.

    Business rules:
    - Equal graphs hash equally regardless of key order.
    Execution flow:
    1. Serialize with sorted keys and compact separators, then hash with SHA-256.
    Failure cases:
    - None; unserializable values are stringified.
    Side effects:
    - Pure computation over supplied values; no I/O, persistence or audit.
    """
    payload = json.dumps(graph, sort_keys=True, separators=(",", ":"), default=str, ensure_ascii=True)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _entry(file: FileKey, **extra: str) -> dict[str, str]:
    """Business purpose: Shape one result entry for the API, carrying the repository key only for multi-repository changes.

    Business rules:
    - repositoryKey appears exactly when the file belongs to a keyed repository.
    Execution flow:
    1. Start from the optional key, add the path, then any extra fields such as the reason.
    Failure cases:
    - Cannot fail for string inputs; every file maps to one entry.
    Side effects:
    - Pure computation over supplied values; no I/O, persistence or audit.
    """
    key, path = file
    return ({"repositoryKey": key} if key else {}) | {"path": path} | extra


def analyze_impact(old_graph: dict[str, Any] | None, new_graph: dict[str, Any] | None, files: Sequence[ChangedFile], *,
                   depth: int = 4, limit: int = 5000, old_graph_hash: str | None = None,
                   new_graph_hash: str | None = None) -> dict[str, Any]:
    """Business purpose: Tell the reassessment which files a code change can affect, so rules whose evidence lives
    elsewhere can be reused and the rest reassessed.

    Business rules:
    - The result is a candidate set that can only widen the conservative policy; RESOLVED means the static graphs
      fully explain the change, UNRESOLVED means the caller must fall back to the conservative path.
    - Unresolved when: either graph is unusable, a changed code file has no node, a changed node is an indirect-call
      target or has unresolved dispatch, or a traversal bound was hit (``truncated``).
    - Ranges are new-side for the new graph and old-side (``old_ranges``) for the old graph.
    Execution flow:
    1. Map the change set to nodes in both graphs.
    2. Expand to callers, callees and importers in both graphs.
    3. Sort the affected and unresolved files and digest graph hashes plus the file list.
    Failure cases:
    - Never raises on graph shape; problems become UNRESOLVED entries with a reason.
    Side effects:
    - Pure and deterministic; no I/O, persistence or audit. Identical inputs give an identical result and digest.
    """
    keyed = any(f.repository_key for f in files)
    changed = map_changed_files_to_nodes(old_graph, new_graph, files)
    expansion = expand_dependencies(old_graph, new_graph, changed, depth=depth, limit=limit, keyed=keyed)
    affected = set(expansion.files)
    if changed.missing_graphs:
        affected |= {(f.repository_key, f.path) for f in files if _is_code(f.path) or _is_code(f.old_path)}
    unresolved = list(changed.unresolved)
    status = STATUS_UNRESOLVED if unresolved or expansion.truncated else STATUS_RESOLVED
    records = sorted([f.repository_key or "", f.path, f.status.upper(), f.old_path or "", [list(r) for r in f.ranges],
                      [list(r) for r in f.old_ranges]] for f in files)
    digest = hashlib.sha256(json.dumps({
        "oldGraph": old_graph_hash or _canonical_hash(old_graph), "newGraph": new_graph_hash or _canonical_hash(new_graph),
        "files": records, "depth": depth, "limit": limit,
    }, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()
    order = lambda file: (file[0] or "", file[1])  # noqa: E731
    return {
        "status": status,
        "affectedFiles": [_entry(file) for file in sorted(affected, key=order)],
        "unresolvedFiles": [_entry(file, reason=reason) for file, reason in sorted(unresolved, key=lambda u: order(u[0]))],
        "truncated": expansion.truncated,
        "digest": f"sha256:{digest}",
    }
