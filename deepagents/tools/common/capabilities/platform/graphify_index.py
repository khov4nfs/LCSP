"""Snapshot-scoped Graphify cache lifecycle in the repository sandbox."""
from __future__ import annotations

import hashlib
import json
import logging
import re
from concurrent.futures import Future
from contextlib import contextmanager
from contextvars import ContextVar
from threading import Lock
import shlex
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

from .graphify_cache import MAX_GRAPH_BYTES, open_shared_graph, publish_shared_graph, shared_graph_path

_LOGGER = logging.getLogger(__name__)

from .graphify_runtime import (
    GraphifyIndexIdentity,
    graphify_extract_command,
    graphify_identity,
)

_KEY = re.compile(r"[a-z0-9][a-z0-9-]{0,39}")


class GraphifyIndexError(RuntimeError):
    """A pinned repository graph could not be prepared safely."""


@dataclass(frozen=True)
class GraphifyIndexReceipt:
    identity: GraphifyIndexIdentity
    reused: bool


def graphify_index_command(
    identity: GraphifyIndexIdentity, *, wait_for_writer: bool = True, staged_graph: str | None = None,
) -> str:
    """Business purpose: Reuse only a complete graph for the selected source identity.

    Business rules:
    - A sandbox-local lock serializes cache writers; only the selected hash directory can be rebuilt.
    - Synchronous callers can wait for the writer; optional warmups skip a busy writer.
    - A graph is reusable only with a matching checksum receipt and bounded nonempty regular file.
    - A fresh graph must satisfy the upstream JSON shape before publication; partial output is never reusable.

    Execution flow:
    1. Resolve the validated directory and take the sandbox-local lock.
    2. Check the graph and receipt; otherwise remove only this incomplete or corrupt identity directory.
    3. Recover a verified staged export or extract offline, validate it, and atomically publish its receipt.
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
    # The staged export is already validated on the worker. Check its transfer
    # checksum under the existing lock before installing it as a local receipt.
    restore = ""
    if staged_graph is not None:
        staged = shlex.quote(staged_graph)
        restore = f'''if [ -f {staged} ] && [ ! -L {staged} ] &&
    staged_checksum="$(sha256sum -- {staged} | cut -d ' ' -f 1)" &&
    [ -n "$staged_checksum" ] && [ "$staged_checksum" = "$(cat -- {staged}.sha256)" ]; then
    mkdir -p -- "$directory/graphify-out"
    mv -- {staged} "$graph"
    valid_file
    printf '%s  %s\\n' "$staged_checksum" "$graph" > "$receipt.tmp"
    mv -- "$receipt.tmp" "$receipt"
    trap - EXIT
    printf '%s\\n' LCSP_GRAPHIFY_REUSED
    exit 0
fi
'''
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
{restore}
( {graphify_extract_command(identity)} ) > "$directory/extract.log" 2>&1
rm -f -- "$directory/extract.log"
valid_file
python3 -c {shlex.quote(validator)} "$graph"
sha256sum -- "$graph" > "$receipt.tmp"
mv -- "$receipt.tmp" "$receipt"
trap - EXIT
printf '%s\\n' LCSP_GRAPHIFY_INDEXED
'''


def _hydrated_graphify_identity(
    backend: object, repository_keys: tuple[str, ...], owner_id: object = None,
) -> tuple[GraphifyIndexIdentity, Path | None]:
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
    cache_path = shared_hydrated_graph_path(owner_id, repository_keys, markers)
    return graphify_identity(tuple(markers), multi=multi), cache_path


def shared_hydrated_graph_path(owner_id: object, keys: tuple[str, ...], markers: list[str]) -> Path | None:
    """Business purpose: Resolve a reusable single-source or combined assessment graph.
    Business rules:
    - A combined export binds every ordered repository and layout and cannot serve as a single-side impact graph.
    Execution flow:
    1. Read each authorized marker and derive its source key.
    2. Return the single source key or bind all source keys to the combined layout.
    Failure cases:
    - A missing owner or retained-source receipt leaves reuse sandbox-local.
    Side effects:
    - Pure path selection. No artifact reads, writes or source operations.
    """
    if not owner_id:
        return None
    parts = []
    for key, raw in zip(keys, markers, strict=True):
        try:
            marker = json.loads(raw)
        except ValueError:
            return None
        if not isinstance(marker, dict):
            return None
        path = shared_graph_path(owner_id, marker.get("commitSha"), marker.get("sourceCoverage"))
        if path is None:
            return None
        parts.append((key, path))
    # Bind the mounted repository paths as well as their ordered source identities.
    if len(parts) == 1:
        return parts[0][1]
    layout = json.dumps(["combined", [(key, path.stem) for key, path in parts]], separators=(",", ":"))
    return parts[0][1].with_name(f"{hashlib.sha256(layout.encode()).hexdigest()}.graph")


def stage_shared_graph(backend: object, identity: GraphifyIndexIdentity, cache_path: Path | None) -> str | None:
    """Business purpose: Restore a complete shared graph into the current sandbox.
    Business rules:
    - Prefer the local receipt; shared bytes use a unique upload path outside the index directory.
    Execution flow: 1. Check for a local receipt. 2. Verify the shared entry. 3. Upload bytes and checksum.
    Failure cases:
    - Missing artifacts or transfer errors fall back to normal local indexing.
    Side effects:
    - May write a temporary upload in this sandbox only.
    """
    if cache_path is None:
        return None
    execute = getattr(backend, "execute")
    staged = f"{identity.output_dir.rsplit('/', 1)[0]}/.restore-{uuid4().hex}"
    try:
        local = shlex.quote(identity.output_dir + '/lcsp-graph.sha256')
        if execute(f"test -f {local}", timeout=10).exit_code == 0:
            return None
        with open_shared_graph(cache_path) as cached:
            if cached is None:
                return None
            stream, checksum = cached
            # Publish the stage receipt only after the graph upload completes.
            backend.transfer_graph_file(staged, stream, to_sandbox=True)
            responses = backend.upload_files([(staged + ".sha256", checksum.encode("ascii"))])
            if responses and not getattr(responses[0], "error", None):
                return staged
    except Exception as exc:
        _LOGGER.warning("Shared Graphify restore failed for %s; falling back to local index: %s", cache_path, exc)
    try:
        execute(f"rm -f -- {shlex.quote(staged)} {shlex.quote(staged + '.sha256')}", timeout=10)
    except Exception:
        pass
    return None


def ensure_graphify_index(
    backend: object, repository_keys: tuple[str, ...], *, owner_id: object = None,
) -> GraphifyIndexReceipt:
    """Business purpose: Prepare a graph for a caller that explicitly requires a complete index.

    Business rules:
    - A completion receipt requires the current hydrated snapshot and successful checksum publication.
    Execution flow:
    1. Resolve the pinned identity.
    2. Restore a matching shared graph when needed, otherwise prepare the index synchronously.
    3. Validate the lifecycle result.
    Failure cases:
    - Invalid hydration or unsuccessful index preparation raises GraphifyIndexError.
    Side effects:
    - Builds or reuses sandbox-local graph data and may publish a worker artifact without modifying pinned source.
    """
    identity, cache_path = _hydrated_graphify_identity(backend, repository_keys, owner_id)
    execute = getattr(backend, "execute")
    staged = stage_shared_graph(backend, identity, cache_path)
    # 0 disables the exec limit: indexing time grows with the repository.
    try:
        result = execute(graphify_index_command(identity, staged_graph=staged), timeout=0)
    finally:
        if staged is not None:
            try:
                execute(f"rm -f -- {shlex.quote(staged)} {shlex.quote(staged + '.sha256')}", timeout=10)
            except Exception:
                pass  # This temporary upload disappears with its sandbox.
    lines = str(getattr(result, "output", "") or "").splitlines()
    # Docker may concatenate stderr after stdout; the command contract emits a
    # success marker only after publication. Accept a whole marker line and a
    # zero exit code, not arbitrary text containing a success substring.
    statuses = {line.strip() for line in lines} & {"LCSP_GRAPHIFY_INDEXED", "LCSP_GRAPHIFY_REUSED"}
    if getattr(result, "exit_code", 1) != 0 or len(statuses) != 1:
        raise GraphifyIndexError("Graphify cache preparation failed")
    status = statuses.pop()
    if cache_path is not None and status == "LCSP_GRAPHIFY_INDEXED":
        try:
            # The local writer has already validated the shape. Compare the
            # streamed bytes with its receipt before publishing to others.
            local = execute(f"cat -- {shlex.quote(identity.output_dir + '/lcsp-graph.sha256')}", timeout=10)
            if local.exit_code == 0:
                publish_shared_graph(
                    cache_path,
                    lambda stream: backend.transfer_graph_file(identity.graph_path, stream, to_sandbox=False),
                    str(local.output).split()[0],
                )
        except Exception as exc:
            _LOGGER.warning("Shared Graphify publish failed for %s: %s", cache_path, exc)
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
    identity, _ = _hydrated_graphify_identity(backend, repository_keys)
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
