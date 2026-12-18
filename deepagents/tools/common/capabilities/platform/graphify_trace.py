"""Read static call candidates from Graphify's exported graph, not source text."""
from __future__ import annotations

import json
import sys
from collections import defaultdict, deque
from collections.abc import Iterable, Mapping
from pathlib import PurePosixPath
from typing import Any

CALL_RELATIONS = frozenset({"calls", "indirect_call"})
MAX_VISITED = 5_000
MAX_LABEL_CHARS = 500
MAX_TRACE_TARGETS = 50


def _source_path(value: object, root: str) -> str | None:
    """Business purpose: Normalize candidate source locations within the pinned repository.

    Business rules:
    - Reject absolute, parent-traversal and reserved metadata paths after removing the expected root.
    Execution flow:
    1. Validate the input string.
    2. Normalize its relative POSIX path and reject forbidden components.
    Failure cases:
    - Invalid paths return None.
    Side effects:
    - Pure path processing; opens no files.
    """
    if not isinstance(value, str) or not value or "\\" in value:
        return None
    if value.startswith(root + "/"):
        value = value[len(root) + 1:]
    path = PurePosixPath(value)
    if path.is_absolute() or not path.parts or any(p in {"..", ".lcsp", ".git"} for p in path.parts):
        return None
    return path.as_posix()


def _symbol(value: object) -> str:
    """Business purpose: Normalize a candidate callable label for lookup.

    Business rules:
    - Only string labels may participate in matching.
    Execution flow:
    1. Reject non-string input.
    2. Trim whitespace and display punctuation.
    Failure cases:
    - Non-string input returns an empty label.
    Side effects:
    - Pure string normalization.
    """
    if not isinstance(value, str):
        return ""
    return value.strip().removesuffix("()").lstrip(".")


def bounded_walk(
    starts: Iterable[str], adjacency: Mapping[str, set[str]], *, depth: int, limit: int, max_visited: int = MAX_VISITED,
) -> tuple[set[str], bool]:
    """Business purpose: Traverse call edges breadth-first from one or more start nodes within fixed bounds.

    Business rules:
    - Depth, visited-node and result limits constrain traversal; a bound that hides unseen neighbors reports truncation.
    - Start nodes are never part of the returned reachable set.
    Execution flow:
    1. Seed the frontier with every start node at hop zero.
    2. Expand neighbors in sorted order, stopping at the depth, result or visited-node bound.
    3. Return the reached nodes and whether any bound hid further neighbors.
    Failure cases:
    - Reached bounds return the partial set with truncated True; they never raise.
    Side effects:
    - Pure traversal over the supplied adjacency; mutates only local state.
    """
    seeds = sorted(set(starts))
    seen = set(seeds)
    queue = deque((node_id, 0) for node_id in seeds)
    found: set[str] = set()
    truncated = False
    while queue:
        node_id, hop = queue.popleft()
        if hop >= depth:
            truncated |= bool(adjacency.get(node_id, set()) - seen)
            continue
        for neighbor in sorted(adjacency.get(node_id, set())):
            if neighbor in seen:
                continue
            if len(seen) >= max_visited or len(found) >= limit:
                return found, True
            seen.add(neighbor)
            found.add(neighbor)
            queue.append((neighbor, hop + 1))
    return found, truncated


def trace_static_calls_many(
    graph: dict[str, Any], *, root: str, targets: list[tuple[str, str]], depth: int = 3, limit: int = 100,
) -> list[dict[str, Any]]:
    """Business purpose: Prioritize pinned callers and callees for bounded repository investigation.

    Business rules:
    - Every trace starts at one uniquely resolved source coordinate.
    - Only call relations participate. Truncation and missing symbols cannot establish runtime absence.
    Execution flow:
    1. Validate the ordered coordinates and index matching symbols in one pass.
    2. Build incoming and outgoing adjacency once from the pinned graph.
    3. Return an independently bounded result for each input in order.
    Failure cases:
    - Invalid coordinates, bounds or graph shape raise ValueError. Ambiguity or no match stays local to its target.
    Side effects:
    - Pure graph projection. No source reads, model calls, or evidence acceptance.
    """
    if not 1 <= len(targets) <= MAX_TRACE_TARGETS or not 1 <= depth <= 6 or not 1 <= limit <= 100:
        raise ValueError("Invalid trace coordinates or bounds")
    coordinates = [(_source_path(path, root), _symbol(symbol)) for path, symbol in targets]
    if any(not path or not name for path, name in coordinates):
        raise ValueError("Invalid trace coordinate")
    sought = set(coordinates)
    nodes, links = graph.get("nodes"), graph.get("links", graph.get("edges"))
    if not isinstance(nodes, list) or not isinstance(links, list):
        raise ValueError("Invalid Graphify export")
    labels: dict[str, str] = {}
    matches: dict[tuple[str | None, str], list[str]] = defaultdict(list)
    for node in nodes:
        if not isinstance(node, dict) or not isinstance(node.get("id"), str):
            continue
        node_id = node["id"]
        label = _symbol(node.get("label"))
        file = _source_path(node.get("source_file"), root)
        if not file or not label:
            continue
        qualified = f"{file}:{label}"
        if len(qualified) > MAX_LABEL_CHARS or any(ord(c) < 32 for c in qualified):
            continue
        labels[node_id] = qualified
        # Exact qualified names and unqualified suffix searches retain the
        # single-trace ambiguity rules without walking the full graph per target.
        exact = (file, label)
        short = (file, label.rsplit(".", 1)[-1])
        if exact in sought:
            matches[exact].append(node_id)
        if short != exact and short in sought:
            matches[short].append(node_id)
    incoming: dict[str, set[str]] = defaultdict(set)
    outgoing: dict[str, set[str]] = defaultdict(set)
    incomplete = False
    for edge in links:
        if not isinstance(edge, dict) or edge.get("relation") not in CALL_RELATIONS:
            continue
        # Graphify may canonicalize endpoints; _src/_tgt retain original call direction.
        src = edge.get("_src") or edge.get("source")
        tgt = edge.get("_tgt") or edge.get("target")
        if not isinstance(src, str) or not isinstance(tgt, str) or src not in labels or tgt not in labels:
            incomplete = True
            continue
        outgoing[src].add(tgt)
        incoming[tgt].add(src)

    def walk(start: str, adjacency: dict[str, set[str]]) -> tuple[list[str], bool]:
        """Business purpose: Collect bounded static call candidates from one direction.

        Business rules:
        - Depth, visited-node and result limits constrain traversal; candidates are not accepted evidence.
        Execution flow:
        1. Traverse unseen neighbors from the resolved symbol with the shared bounded walk.
        2. Collect qualified labels and report whether coverage was truncated.
        Failure cases:
        - Reached traversal limits return partial results with the truncation flag.
        Side effects:
        - Mutates only local traversal state.
        """
        reached, truncated = bounded_walk([start], adjacency, depth=depth, limit=limit)
        return sorted({labels[node_id] for node_id in reached}), truncated

    results = []
    for coordinate in coordinates:
        matched = matches.get(coordinate, [])
        if len(matched) != 1:
            results.append({
                "status": "AMBIGUOUS" if matched else "NO_MATCH", "callers": [], "callees": [], "truncated": False,
            })
            continue
        callers, callers_truncated = walk(matched[0], incoming)
        callees, callees_truncated = walk(matched[0], outgoing)
        results.append({
            "status": "CANDIDATES", "callers": callers, "callees": callees,
            "truncated": incomplete or callers_truncated or callees_truncated,
        })
    return results


def trace_static_calls(
    graph: dict[str, Any], *, root: str, source_path: str, symbol: str, depth: int = 3, limit: int = 100,
) -> dict[str, Any]:
    """Business purpose: Project one protected Root or researcher trace.

    Business rules:
    - Single-coordinate calls use the same validation and candidate rules as Discovery.
    Execution flow:
    1. Project one pinned coordinate and return its only result.
    Failure cases:
    - Invalid graph or trace input propagates the shared validation failure.
    Side effects:
    - Pure projection of existing graph data.
    """
    return trace_static_calls_many(graph, root=root, targets=[(source_path, symbol)], depth=depth, limit=limit)[0]


if __name__ == "__main__":
    # The caller holds the cache read lock and supplied the checksummed graph
    # path. The projection opens that file once and never opens source paths.
    graph_path, root, target, value, depth, limit = sys.argv[1:]
    with open(graph_path, encoding="utf-8") as stream:
        raw = json.load(stream)
    if target == "--batch":
        # Large batches arrive as literal JSON on stdin to avoid OS argument limits.
        targets = json.load(sys.stdin) if value == "-" else json.loads(value)
        result = trace_static_calls_many(raw, root=root, targets=targets, depth=int(depth), limit=int(limit))
    else:
        result = trace_static_calls(raw, root=root, source_path=target, symbol=value, depth=int(depth), limit=int(limit))
    print(json.dumps(result, ensure_ascii=target != "--batch"))
