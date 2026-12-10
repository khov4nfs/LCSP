"""Read static call candidates from Graphify's exported graph, not source text."""
from __future__ import annotations

import json
import sys
from collections import defaultdict, deque
from pathlib import PurePosixPath
from typing import Any

CALL_RELATIONS = frozenset({"calls", "indirect_call"})
MAX_VISITED = 5_000
MAX_LABEL_CHARS = 500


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


def trace_static_calls(
    graph: dict[str, Any], *, root: str, source_path: str, symbol: str, depth: int = 3, limit: int = 100,
) -> dict[str, Any]:
    """Business purpose: Prioritize pinned caller/callee source locations for legal investigation.

    Business rules:
    - Resolve an exact source file and an unambiguous symbol before traversing call relations.
    - Respect Graphify's original edge direction metadata; do not treat containment or imports as calls.
    - Bound traversal and candidate names; missing or incomplete results never prove runtime absence.

    Execution flow:
    1. Validate the selected source coordinate and normalize exported node labels.
    2. Resolve a unique symbol in that file and build adjacency from the exported call edges.
    3. Traverse inbound and outbound relationships within limits and return source-qualified candidates.

    Failure cases:
    - Invalid input or malformed graph raises ValueError; missing or ambiguous symbols return an explicit status.

    Side effects:
    - Pure graph projection; no source reads, network requests, model invocations or evidence acceptance.
    """
    path = _source_path(source_path, root)
    name = _symbol(symbol)
    if not path or not name or not 1 <= depth <= 6 or not 1 <= limit <= 100:
        raise ValueError("Invalid trace coordinate or bounds")
    nodes, links = graph.get("nodes"), graph.get("links", graph.get("edges"))
    if not isinstance(nodes, list) or not isinstance(links, list):
        raise ValueError("Invalid Graphify export")
    labels: dict[str, str] = {}
    matches: list[str] = []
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
        if file == path and (label == name or ("." not in name and label.rsplit(".", 1)[-1] == name)):
            matches.append(node_id)
    if len(matches) != 1:
        return {"status": "AMBIGUOUS" if matches else "NO_MATCH", "callers": [], "callees": [], "truncated": False}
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

    def walk(adjacency: dict[str, set[str]]) -> tuple[list[str], bool]:
        """Business purpose: Collect bounded static call candidates from one direction.

        Business rules:
        - Depth, visited-node and result limits constrain traversal; candidates are not accepted evidence.
        Execution flow:
        1. Start at the resolved symbol and traverse unseen neighbors.
        2. Collect qualified labels and report whether coverage was truncated.
        Failure cases:
        - Reached traversal limits return partial results with the truncation flag.
        Side effects:
        - Mutates only local traversal state.
        """
        start = matches[0]
        seen = {start}
        queue = deque([(start, 0)])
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
                if len(seen) >= MAX_VISITED or len(found) >= limit:
                    return sorted(found), True
                seen.add(neighbor)
                found.add(labels[neighbor])
                queue.append((neighbor, hop + 1))
        return sorted(found), truncated

    callers, callers_truncated = walk(incoming)
    callees, callees_truncated = walk(outgoing)
    return {
        "status": "CANDIDATES", "callers": callers, "callees": callees,
        "truncated": incomplete or callers_truncated or callees_truncated,
    }


if __name__ == "__main__":
    # The caller verifies the cache receipt and supplies only a runtime-owned graph
    # path. The graph itself is data: this projection never opens its source paths.
    graph_path, root, source_path, symbol, depth, limit = sys.argv[1:]
    with open(graph_path, encoding="utf-8") as stream:
        raw = json.load(stream)
    print(json.dumps(trace_static_calls(raw, root=root, source_path=source_path, symbol=symbol,
                                       depth=int(depth), limit=int(limit)), ensure_ascii=True))
