"""Private worker storage for complete graphs of authorized, pinned source trees."""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import tempfile
from contextlib import contextmanager
from pathlib import Path
from threading import Lock
from typing import BinaryIO, Callable, Iterator

from .graphify_runtime import GRAPHIFY_UPSTREAM, GRAPHIFY_INDEX_FORMAT

_LOGGER = logging.getLogger(__name__)
_DEEPAGENTS_ROOT = Path(__file__).resolve().parents[4]

MAX_GRAPH_BYTES = 1000 * 1024 * 1024
_CACHE_BUDGET = 4 * 1024**3
_PUBLISH_LOCK = Lock()


def shared_graph_path(owner: object, commit: object, coverage: object) -> Path | None:
    """Business purpose: Share a graph across authorized materializations of one source tree.
    Business rules:
    - Bind the owner, source scope, retained tree digest, and extractor format; allow reuse across different commits whose retained tree is identical.
    Execution flow: 1. Validate the trusted hydration metadata. 2. Derive a private worker path.
    Failure cases:
    - Missing configuration or old metadata results in a cache miss.
    Side effects:
    - Pure computation. No persistence or external calls.
    """
    directory = os.getenv("LCSP_GRAPHIFY_CACHE_DIR")
    if not directory or not isinstance(owner, str) or not owner or not isinstance(coverage, dict):
        return None
    tree = coverage.get("retainedTreeDigest")
    if not isinstance(tree, str) or not re.fullmatch(r"[a-f0-9]{64}", tree):
        return None
    if not isinstance(commit, str) or not re.fullmatch(r"[a-fA-F0-9]{40,64}", commit):
        return None
    # The digest covers authorized file names, modes and contents. Commit SHA, snapshot ID,
    # and job ID can change across branches/rebases even when every retained file is identical.
    identity = [GRAPHIFY_UPSTREAM, GRAPHIFY_INDEX_FORMAT, owner,
                coverage.get("sourcePathPrefix"), tree]
    key = hashlib.sha256(json.dumps(identity, separators=(",", ":")).encode()).hexdigest()
    # Why: Anchor relative LCSP_GRAPHIFY_CACHE_DIR paths to the deepagents package root so
    # different worker entrypoints (local_server vs rabbitmq_consumer) never split caches by cwd.
    cache_dir = Path(directory)
    if not cache_dir.is_absolute():
        cache_dir = _DEEPAGENTS_ROOT / cache_dir
    return cache_dir / f"{key}.graph"


@contextmanager
def open_shared_graph(path: Path | None) -> Iterator[tuple[BinaryIO, str] | None]:
    """Business purpose: Retrieve a complete graph from private worker storage.
    Business rules:
    - The stored digest must match the bounded payload before reuse.
    Execution flow: 1. Read the published entry. 2. Verify its bytes and return its receipt.
    Failure cases:
    - Missing, expired-by-eviction or corrupt entries are cache misses.
    Side effects:
    - Reads only; eviction is handled by publishers.
    """
    entry = None
    verified = None
    try:
        if path is not None:
            entry = path.open("rb", buffering=0)
            checksum = entry.read(64).decode("ascii")
            # Hash from the start of the payload, then rewind on the same open
            # file descriptor so concurrent eviction cannot change the graph read.
            size = os.fstat(entry.fileno()).st_size - 64
            if 0 < size <= MAX_GRAPH_BYTES and hashlib.file_digest(entry, "sha256").hexdigest() == checksum:
                entry.seek(64)
                verified = (entry, checksum)
    except (OSError, UnicodeError):
        pass
    try:
        yield verified
    finally:
        if entry is not None:
            entry.close()


def publish_shared_graph(path: Path | None, write_graph: Callable[[BinaryIO], object], checksum: str) -> None:
    """Business purpose: Retain a completed graph independently of sandbox cleanup.
    Business rules:
    - Only checked bytes are published; the oldest entries yield space to new ones.
    Execution flow: 1. Check the artifact. 2. Evict old entries. 3. Atomically replace the cache file.
    Failure cases:
    - Storage failures leave the sandbox's own successful graph usable.
    Side effects:
    - Writes to the private worker directory, with a 4 GiB eviction target per directory.
    """
    if path is None or not re.fullmatch(r"[a-f0-9]{64}", checksum):
        return
    temporary = None
    try:
        with _PUBLISH_LOCK:
            path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            # The atomic entry consists of a fixed-length checksum followed by
            # the JSON bytes. Stream the artifact and check it before eviction.
            with tempfile.NamedTemporaryFile(dir=path.parent, buffering=0, delete=False) as entry:
                temporary = Path(entry.name)
                entry.write(checksum.encode("ascii"))
                write_graph(entry)
                size = os.fstat(entry.fileno()).st_size
                entry.seek(64)
                if not 0 < size - 64 <= MAX_GRAPH_BYTES or hashlib.file_digest(entry, "sha256").hexdigest() != checksum:
                    return
            entries = [(entry.stat(), entry) for entry in path.parent.glob("*.graph") if entry != path]
            usage = sum(stat.st_size for stat, _ in entries)
            for stat, entry in sorted(entries, key=lambda item: item[0].st_mtime):
                if usage + size <= _CACHE_BUDGET:
                    break
                entry.unlink(missing_ok=True)
                usage -= stat.st_size
            temporary.replace(path)
            temporary = None
    except OSError as exc:
        _LOGGER.warning("Failed to publish shared Graphify cache %s: %s", path, exc)
    finally:
        if temporary is not None:
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass
