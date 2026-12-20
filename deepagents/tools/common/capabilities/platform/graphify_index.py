"""Snapshot-scoped Graphify cache lifecycle in the repository sandbox."""
from __future__ import annotations

import re
from concurrent.futures import Future
from contextlib import contextmanager
from contextvars import ContextVar
from threading import Lock
import shlex
from dataclasses import dataclass

from .graphify_runtime import (
    GraphifyIndexIdentity,
    graphify_extract_command,
    graphify_identity,
)

# Why: Large monorepos like Dify produce ~244 MiB graph.json files; 128 MiB caused valid_file to fail after extraction.
# How: Raise the bounded graph artifact cap to 1000 MiB across index, retrieval, and code_impact callers.
MAX_GRAPH_BYTES = 1000 * 1024 * 1024
_KEY = re.compile(r"[a-z0-9][a-z0-9-]{0,39}")


class GraphifyIndexError(RuntimeError):
    """A pinned repository graph could not be prepared safely."""


@dataclass(frozen=True)
class GraphifyIndexReceipt:
    identity: GraphifyIndexIdentity
    reused: bool


def graphify_index_command(identity: GraphifyIndexIdentity, *, wait_for_writer: bool = True) -> str:
    """Business purpose: Reuse only a complete graph for the selected source identity.

    Business rules:
    - A sandbox-local lock serializes cache writers; only the selected hash directory can be rebuilt.
    - Synchronous callers can wait for the writer; optional warmups skip a busy writer.
    - A graph is reusable only with a matching checksum receipt and bounded nonempty regular file.
    - A fresh graph must satisfy the upstream JSON shape before publication; partial output is never reusable.

    Execution flow:
    1. Resolve the validated directory and take the sandbox-local lock.
    2. Check the graph and receipt; otherwise remove only this incomplete or corrupt identity directory.
    3. Extract offline, validate the JSON artifact, and publish its checksum receipt atomically.
    4. Emit an exact lifecycle result on success.

    Failure cases:
    - Extraction failure, corrupt artifact or publication error exits nonzero without a reusable receipt.

    Side effects:
    - Writes only the runtime Graphify directory; never edits hydrated source.
    """
    directory = identity.output_dir
    graph = identity.graph_path
    base = directory.rsplit("/", 1)[0]
    # Repeated warmups should not queue behind an already running extraction.
    lock = "flock 9" if wait_for_writer else "flock -n 9 || exit 0"
    validator = (
        "import json,sys; g=json.load(open(sys.argv[1],encoding='utf-8')); "
        "sys.exit(0 if isinstance(g,dict) and isinstance(g.get('nodes'),list) "
        "and isinstance(g.get('links',g.get('edges')),list) else 1)"
    )
    # All interpolated paths come from the validated snapshot identity, not a
    # repository file or model question. The lock remains held until exit.
    return f'''set -euo pipefail
base={shlex.quote(base)}
directory={shlex.quote(directory)}
graph={shlex.quote(graph)}
receipt="$directory/lcsp-graph.sha256"
mkdir -p -- "$base"
[ ! -L "$base" ] && [ ! -L "$directory" ] || exit 1
exec 9>"$base/.index.lock"
{lock}
[ ! -L "$directory" ] || exit 1
valid_file() {{
    [ -f "$graph" ] && [ ! -L "$directory/graphify-out" ] && [ ! -L "$graph" ] &&
    [ -s "$graph" ] && [ "$(stat -c %s -- "$graph")" -le {MAX_GRAPH_BYTES} ]
}}
if valid_file && [ -f "$receipt" ] && [ ! -L "$receipt" ] &&
   [ "$(sha256sum -- "$graph")" = "$(cat -- "$receipt")" ]; then
    printf '%s\\n' LCSP_GRAPHIFY_REUSED
    exit 0
fi
# Only this hash directory is removed, and only while the lock is held.
rm -rf -- "$directory"
mkdir -- "$directory"
trap 'rm -f -- "$receipt" "$receipt.tmp"' EXIT
( {graphify_extract_command(identity)} ) > "$directory/extract.log" 2>&1
rm -f -- "$directory/extract.log"
valid_file
python3 -c {shlex.quote(validator)} "$graph"
sha256sum -- "$graph" > "$receipt.tmp"
mv -- "$receipt.tmp" "$receipt"
trap - EXIT
printf '%s\\n' LCSP_GRAPHIFY_INDEXED
'''


def _hydrated_graphify_identity(backend: object, repository_keys: tuple[str, ...]) -> GraphifyIndexIdentity:
    """Business purpose: Identify the shared graph from the hydrated assessment repository set.

    Business rules:
    - Only validated repository keys and trusted hydration markers determine the graph; no model chooses source paths.
    - A single repository may be pinned without a key, because its sandbox path does not depend on one.
    - Missing hydration must prevent graph tools from selecting any graph.

    Execution flow:
    1. Validate the ordered repository keys and select their runtime marker paths.
    2. Read every marker through the thread sandbox and derive the immutable graph identity.

    Failure cases:
    - Invalid keys, unavailable execution or missing markers raise GraphifyIndexError.

    Side effects:
    - Reads hydration metadata; invokes no LLM and writes nothing.
    """
    execute = getattr(backend, "execute", None)
    if not callable(execute):
        raise GraphifyIndexError("Repository sandbox cannot execute Graphify")
    # One repository is hydrated at a fixed path that ignores its key, and a context
    # with only the scalar pin fields (discovery) pins it without one.
    if not repository_keys or (
        repository_keys != ("",)
        and any(not _KEY.fullmatch(key) for key in repository_keys)
    ):
        raise GraphifyIndexError("Invalid repository keys")
    if len(set(repository_keys)) != len(repository_keys):
        raise GraphifyIndexError("Duplicate repository keys")
    multi = len(repository_keys) > 1
    marker_paths = (
        [f"/workspace/repositories/{key}/.lcsp/repository.json" for key in repository_keys]
        if multi else ["/workspace/repository/.lcsp/repository.json"]
    )
    markers: list[str] = []
    for path in marker_paths:
        result = execute(f"cat -- {shlex.quote(path)}", timeout=10)
        marker = str(getattr(result, "output", "") or "").strip()
        if getattr(result, "exit_code", 1) != 0 or not marker:
            raise GraphifyIndexError("Pinned repository hydration marker unavailable")
        markers.append(marker)
    return graphify_identity(tuple(markers), multi=multi)


def ensure_graphify_index(backend: object, repository_keys: tuple[str, ...]) -> GraphifyIndexReceipt:
    """Business purpose: Prepare a graph for a caller that explicitly requires a complete index.

    Business rules:
    - A completion receipt requires the current hydrated snapshot and successful checksum publication.
    Execution flow:
    1. Resolve the pinned identity.
    2. Prepare the index synchronously.
    3. Validate the lifecycle result.
    Failure cases:
    - Invalid hydration or unsuccessful index preparation raises GraphifyIndexError.
    Side effects:
    - Builds or reuses sandbox-local graph data without modifying pinned source.
    """
    identity = _hydrated_graphify_identity(backend, repository_keys)
    execute = getattr(backend, "execute")
    # 0 disables the exec limit: indexing time grows with the repository.
    result = execute(graphify_index_command(identity), timeout=0)
    lines = str(getattr(result, "output", "") or "").splitlines()
    # Docker may concatenate stderr after stdout; the command contract emits a
    # success marker only after publication. Accept a whole marker line and a
    # zero exit code, not arbitrary text containing a success substring.
    statuses = {line.strip() for line in lines} & {"LCSP_GRAPHIFY_INDEXED", "LCSP_GRAPHIFY_REUSED"}
    if getattr(result, "exit_code", 1) != 0 or len(statuses) != 1:
        raise GraphifyIndexError("Graphify cache preparation failed")
    status = statuses.pop()
    return GraphifyIndexReceipt(identity, reused=status == "LCSP_GRAPHIFY_REUSED")


def warm_graphify_index(backend: object, repository_keys: tuple[str, ...]) -> GraphifyIndexReceipt:
    """Business purpose: Let Root and researchers start while their pinned graph is prepared.

    Business rules:
    - The optional warmup is confined to the hydrated sandbox and shares its writer lock.
    Execution flow:
    1. Resolve the pinned identity.
    2. Start bounded detached indexing.
    3. Return the query target.
    Failure cases:
    - Invalid hydration or failed launch raises GraphifyIndexError. Pending or failed builds are unavailable to readers.
    Side effects:
    - May write the sandbox-local graph cache. Makes no model calls or decision writes and leaves pinned source read-only.
    """
    identity = _hydrated_graphify_identity(backend, repository_keys)
    command = graphify_index_command(identity, wait_for_writer=False)
    # Keep the detached process inside the existing container and close all
    # inherited streams so Docker can return ahead of extraction. Retrieval
    # independently checks the lock, completed artifact and on-disk checksum.
    result = getattr(backend, "execute")(
        f"nohup timeout -k 10s 600s bash -c {shlex.quote(command)} </dev/null >/dev/null 2>&1 &",
        timeout=10,
    )
    if getattr(result, "exit_code", 1) != 0:
        raise GraphifyIndexError("Graphify cache warmup could not start")
    return GraphifyIndexReceipt(identity, reused=False)


_ACTIVE_GRAPHIFY: ContextVar[GraphifyIndexReceipt | None] = ContextVar("lcsp_graphify_receipt", default=None)


_INVESTIGATION_CACHE: ContextVar[tuple | None] = ContextVar("lcsp_investigation_cache", default=None)


def cached_investigation_read(key, read, *, unavailable: str) -> str:
    """Business purpose: Share bounded read-only candidate results across researchers of one pinned dispatch.

    Business rules:
    - A dispatch owns its snapshot and backend partition. Identical operations share one read.
    - A transient failure is never cached; no result gains evidence authority.
    Execution flow:
    1. Join a matching in-flight read or register a new one.
    2. Run new reads outside the cache lock and publish the result to matching callers.
    Failure cases:
    - Missing cache context uses the ordinary read path; reader failures propagate.
    Side effects:
    - Writes only bounded dispatch-local memory.
    """
    cache = _INVESTIGATION_CACHE.get()
    if cache is None:
        return read()
    lock, results, pending = cache
    with lock:
        if key in results:
            return results[key]
        flight = pending.get(key)
        leader = flight is None
        if leader:
            flight = pending[key] = Future()
    # Only identical requests wait on one another. Never hold the cache lock during sandbox I/O.
    if not leader:
        return flight.result()
    try:
        value = read()
    except BaseException as error:
        with lock:
            pending.pop(key)
            flight.set_exception(error)
        raise
    with lock:
        if value != unavailable:
            if len(results) >= 256:
                results.pop(next(iter(results)))
            results[key] = value
        pending.pop(key)
        flight.set_result(value)
    return value


def current_graphify_index() -> GraphifyIndexReceipt | None:
    """Business purpose: Resolve the graph receipt for this dispatch.

    Business rules:
    - Never select a global graph or another assessment's receipt.
    Execution flow:
    1. Read the dispatch context variable.
    2. Return its receipt or None.
    Failure cases:
    - An inactive dispatch returns None, so graph tools cannot query an unbound index.
    Side effects:
    - Read-only context access.
    """
    return _ACTIVE_GRAPHIFY.get()


@contextmanager
def activate_graphify_index(receipt: GraphifyIndexReceipt | None, backend: object, layout: object):
    """Business purpose: Share one pinned graph with Root and native researchers.

    Business rules:
    - Graph and repository backend are activated and restored together for one dispatch.
    - A missing graph target leaves the scoped filesystem active for source investigation.
    Execution flow:
    1. Set the receipt in the dispatch context.
    2. Activate the matching repository filesystem backend.
    3. Restore both contexts when the dispatch exits.
    Failure cases:
    - Activation or execution exceptions propagate after receipt restoration.
    Side effects:
    - Changes only dispatch-local context variables.
    """
    from .repository_sandbox import activate_repository_backend

    token = _ACTIVE_GRAPHIFY.set(receipt)
    # A new activation always starts a fresh cache, even if a different audit uses the same commit.
    cache_token = _INVESTIGATION_CACHE.set((Lock(), {}, {}))
    try:
        with activate_repository_backend(backend, layout) as active:
            yield active
    finally:
        _INVESTIGATION_CACHE.reset(cache_token)
        _ACTIVE_GRAPHIFY.reset(token)
