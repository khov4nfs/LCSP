"""Bounded, candidate-only retrieval from the prepared Graphify snapshot."""
from __future__ import annotations

import shlex
from dataclasses import dataclass
from typing import Literal

from .graphify_index import MAX_GRAPH_BYTES, GraphifyIndexReceipt
from .graphify_runtime import graphify_query_command

_MAX_RESULT_CHARS = 12_000
_QUERY_TIMEOUT = 55


@dataclass(frozen=True)
class GraphifyQueryResult:
    """A graph result is an investigation lead, never accepted source evidence."""

    status: Literal["CANDIDATES", "AMBIGUOUS", "NO_MATCH", "UNAVAILABLE"]
    text: str = ""
    truncated: bool = False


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
    identity = receipt.identity
    command = graphify_query_command(identity, question, depth=depth)
    execute = getattr(backend, "execute", None)
    if not callable(execute):
        return GraphifyQueryResult("UNAVAILABLE")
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
    result = execute(guarded, timeout=_QUERY_TIMEOUT)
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
