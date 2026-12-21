"""Bounded, candidate-only retrieval from the prepared Graphify snapshot."""
from __future__ import annotations

import json
import shlex
from subprocess import TimeoutExpired
from dataclasses import dataclass
from typing import Literal

from .graphify_index import MAX_GRAPH_BYTES, GraphifyIndexReceipt
from .graphify_runtime import graphify_query_command
from .graphify_trace import MAX_TRACE_TARGETS, _source_path, _symbol

_MAX_RESULT_CHARS = 12_000
_GRAPH_READ_SECONDS = 30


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
    - A missing backend or deadline returns no result; a busy or invalid cache returns a nonzero exit code.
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
    # and ambiguity statuses. A nonblocking shared lock lets investigators
    # use native source search while the writer builds the pinned graph.
    guarded = f'''set -euo pipefail
base={shlex.quote(base)}
directory={shlex.quote(directory)}
graph={shlex.quote(identity.graph_path)}
receipt="$directory/lcsp-graph.sha256"
[ -d "$base" ] && [ ! -L "$base" ] && [ ! -L "$base/.index.lock" ] || exit 70
exec 9<"$base/.index.lock"
flock -sn 9 || exit 70
[ ! -L "$directory" ] && [ ! -L "$directory/graphify-out" ] &&
[ -f "$graph" ] && [ ! -L "$graph" ] && [ -s "$graph" ] &&
[ "$(stat -c %s -- "$graph")" -le {MAX_GRAPH_BYTES} ] &&
[ -f "$receipt" ] && [ ! -L "$receipt" ] &&
[ "$(sha256sum -- "$graph")" = "$(cat -- "$receipt")" ] || exit 70
{command}
'''
    # Stop the container command before the Docker client deadline so a slow read releases its shared lock.
    command = f"timeout -k 2s {_GRAPH_READ_SECONDS}s bash -c {shlex.quote(guarded)}"
    try:
        return execute(command, timeout=_GRAPH_READ_SECONDS + 5)
    except (TimeoutError, TimeoutExpired):
        return None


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
        "env", "-i", "PATH=/usr/local/bin:/usr/bin:/bin",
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
    return _validated_trace(data, limit)


def _validated_trace(data: object, limit: int) -> dict | None:
    """Business purpose: Accept only bounded static caller and callee candidates.

    Business rules:
    - Each result has a known status, bounded coordinates and an explicit truncation flag.
    Execution flow:
    1. Check the projected status and candidate fields before returning the result.
    Failure cases:
    - Unrecognized or malformed projections stay unavailable.
    Side effects:
    - Pure shape validation. No result is promoted to evidence.
    """
    # Discovery and the public trace tool use the same candidate validation.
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


def trace_graphify_batch(
    backend: object, receipt: GraphifyIndexReceipt, targets: list[tuple[str, str]], *, depth: int, limit: int,
) -> list[dict | None]:
    """Business purpose: Resolve Discovery's bounded symbol traces with one pinned graph read.

    Business rules:
    - The receipt fixes the graph. Every input is a repository-relative, source-qualified symbol.
    - Results stay in input order and carry individual coverage limits.
    Execution flow:
    1. Validate coordinates and encode them as data for the trusted graph projection.
    2. Read the verified graph under the existing shared lock and validate each returned result.
    Failure cases:
    - Invalid bounds raise ValueError. Invalid coordinates stay unresolved individually.
    - Execution failure or an incomplete response leaves all requested coordinates unresolved.
    Side effects:
    - Reads the pinned graph only. Does not execute source, call a model or accept evidence.
    """
    if not targets:
        return []
    identity = receipt.identity
    root = "/workspace/repositories" if identity.multi else "/workspace/repository"
    if (len(targets) > MAX_TRACE_TARGETS or type(depth) is not int or not 1 <= depth <= 6
            or type(limit) is not int or not 1 <= limit <= 100):
        raise ValueError("Invalid Graphify trace batch")
    # Reserve the original positions so an invalid source coordinate cannot
    # suppress candidates from the other files in this Discovery run.
    accepted = [
        (index, (path, symbol))
        for index, (path, symbol) in enumerate(targets)
        if path and len(path) <= 1000 and _source_path(path, root) == path
        and _symbol(symbol) and len(symbol) <= 500 and all(ord(c) >= 32 for c in path + symbol)
    ]
    traces: list[dict | None] = [None] * len(targets)
    if not accepted:
        return traces
    # JSON escapes embedded line breaks. A quoted heredoc passes it as
    # literal input and keeps even large batches outside argv limits.
    command = shlex.join([
        "env", "-i", "PATH=/usr/local/bin:/usr/bin:/bin",
        "python3", "-I", "/app/deepagents/tools/common/capabilities/platform/graphify_trace.py",
        identity.graph_path, root, "--batch", "-", str(depth), str(limit),
    ])
    payload = json.dumps([coordinate for _, coordinate in accepted])
    command += f" <<'LCSP_GRAPHIFY_TRACE_TARGETS'\n{payload}\nLCSP_GRAPHIFY_TRACE_TARGETS\n"
    result = _execute_guarded(backend, receipt, command)
    output = str(getattr(result, "output", "") or "")
    if getattr(result, "exit_code", 1) != 0 or len(output) > len(accepted) * 120_000:
        return traces
    try:
        data = json.loads(output)
    except ValueError:
        return traces
    if not isinstance(data, list) or len(data) != len(accepted):
        return traces
    for (index, _), row in zip(accepted, data, strict=True):
        traces[index] = _validated_trace(row, limit)
    return traces
