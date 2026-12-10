"""Bounded, candidate-only retrieval from the prepared Graphify snapshot."""
from __future__ import annotations

import json
import shlex
from dataclasses import dataclass
from typing import Literal

from .graphify_index import MAX_GRAPH_BYTES, GraphifyIndexReceipt
from .graphify_runtime import graphify_query_command
from .graphify_trace import _source_path

_MAX_RESULT_CHARS = 12_000
_QUERY_TIMEOUT = 55


@dataclass(frozen=True)
class GraphifyQueryResult:
    """A graph result is an investigation lead, never accepted source evidence."""

    status: Literal["CANDIDATES", "AMBIGUOUS", "NO_MATCH", "UNAVAILABLE"]
    text: str = ""
    truncated: bool = False


def _execute_guarded(backend: object, receipt: GraphifyIndexReceipt, command: str):
    """Business purpose: Run a trusted read operation only against a complete pinned graph.

    Business rules:
    - A shared lock excludes cache rebuilding and a checksum validates the exact graph bytes.
    Execution flow:
    1. Resolve the receipt paths and execution capability.
    2. Validate cache integrity while holding the lock, then execute the trusted command.
    Failure cases:
    - A missing backend returns None; cache verification failures return a nonzero exit code.
    Side effects:
    - Reads runtime graph storage without changing the graph.
    """
    identity = receipt.identity
    execute = getattr(backend, "execute", None)
    if not callable(execute):
        return None
    directory = identity.output_dir
    base = directory.rsplit("/", 1)[0]
    # Distinguish failed cache verification (exit 70) from upstream's no-match
    # and ambiguity statuses. A shared lock prevents reads during a rebuild.
    guarded = f'''set -euo pipefail
base={shlex.quote(base)}
directory={shlex.quote(directory)}
graph={shlex.quote(identity.graph_path)}
receipt="$directory/lcsp-graph.sha256"
[ -d "$base" ] && [ ! -L "$base" ] && [ ! -L "$base/.index.lock" ] || exit 70
exec 9<"$base/.index.lock"
flock -s -w 15 9 || exit 70
[ ! -L "$directory" ] && [ ! -L "$directory/graphify-out" ] &&
[ -f "$graph" ] && [ ! -L "$graph" ] && [ -s "$graph" ] &&
[ "$(stat -c %s -- "$graph")" -le {MAX_GRAPH_BYTES} ] &&
[ -f "$receipt" ] && [ ! -L "$receipt" ] &&
[ "$(sha256sum -- "$graph")" = "$(cat -- "$receipt")" ] || exit 70
{command}
'''
    return execute(guarded, timeout=_QUERY_TIMEOUT)


def query_graphify(
    backend: object, receipt: GraphifyIndexReceipt, question: str, *, depth: int = 2,
) -> GraphifyQueryResult:
    """Business purpose: Retrieve candidate evidence from the assessment's prepared graph.

    Business rules:
    - A trusted runtime receipt selects the graph; model input cannot select a file or snapshot.
    - Recheck the bounded graph and its checksum under a shared index lock before querying.
    - Every graph result is untrusted investigation data and needs original-source verification.

    Execution flow:
    1. Validate the question and derive the offline upstream command.
    2. Acquire a shared lock, verify the graph receipt, and execute the bounded query.
    3. Distinguish ambiguous, missing and unavailable results; cap candidate text.

    Failure cases:
    - Invalid questions raise ValueError before execution; missing backend, invalid cache or CLI errors produce UNAVAILABLE.

    Side effects:
    - Reads a sandbox-local graph; upstream may update local query metadata but no model invocation is authorized.
    """
    command = graphify_query_command(receipt.identity, question, depth=depth)
    result = _execute_guarded(backend, receipt, command)
    exit_code = getattr(result, "exit_code", 1)
    if exit_code not in (0, 3, 4):
        # Do not place arbitrary engine diagnostics or source content in a
        # model-facing error message.
        return GraphifyQueryResult("UNAVAILABLE")
    output = str(getattr(result, "output", "") or "").strip()
    if exit_code == 4 or (exit_code == 0 and not output):
        return GraphifyQueryResult("NO_MATCH")
    truncated = len(output) > _MAX_RESULT_CHARS
    return GraphifyQueryResult(
        "AMBIGUOUS" if exit_code == 3 else "CANDIDATES",
        output[:_MAX_RESULT_CHARS], truncated,
    )


def trace_graphify(
    backend: object, receipt: GraphifyIndexReceipt, source_path: str, symbol: str,
    *, depth: int = 3, limit: int = 100,
) -> dict | None:
    """Business purpose: Return structured static call candidates for a pinned source symbol.

    Business rules:
    - Only the server-selected graph and a relative source coordinate are queried.
    - Results cannot establish actual invocation or runtime reachability.
    Execution flow:
    1. Validate the source coordinate, symbol and traversal bounds.
    2. Invoke the trusted projection under the same cache integrity guard as graph queries.
    3. Accept only bounded, structured candidate lists or explicit ambiguity/no-match states.
    Failure cases:
    - Invalid inputs raise ValueError; failed execution or malformed output returns None.
    Side effects:
    - Read-only graph access; no source execution or model call.
    """
    identity = receipt.identity
    root = "/workspace/repositories" if identity.multi else "/workspace/repository"
    if (_source_path(source_path, root) != source_path or not source_path or not symbol.strip()
            or len(symbol) > 500 or len(source_path) > 1000
            or any(ord(c) < 32 for c in source_path + symbol)
            or type(depth) is not int or not 1 <= depth <= 6
            or type(limit) is not int or not 1 <= limit <= 100):
        raise ValueError("Invalid Graphify trace request")
    command = shlex.join([
        "env", "-i", "PATH=/usr/local/bin:/usr/bin:/bin", "timeout", "--kill-after=5s", "30s",
        "python3", "-I", "/app/deepagents/tools/common/capabilities/platform/graphify_trace.py",
        identity.graph_path, root, source_path, symbol, str(depth), str(limit),
    ])
    result = _execute_guarded(backend, receipt, command)
    if getattr(result, "exit_code", 1) != 0:
        return None
    output = str(getattr(result, "output", "") or "")
    if len(output) > 120_000:
        return None
    try:
        data = json.loads(output)
    except ValueError:
        return None
    if (not isinstance(data, dict) or data.get("status") not in {"CANDIDATES", "AMBIGUOUS", "NO_MATCH"}
            or type(data.get("truncated")) is not bool):
        return None
    for field in ("callers", "callees"):
        rows = data.get(field)
        if not isinstance(rows, list) or len(rows) > limit or any(
            not isinstance(row, str) or not row or len(row) > 500 or any(ord(c) < 32 for c in row)
            for row in rows
        ):
            return None
        if data["status"] != "CANDIDATES" and rows:
            return None
    return data
