"""Offline Graphify command boundary for pinned LCSP repository snapshots."""
from __future__ import annotations

import hashlib
import json
import re
import shlex
from dataclasses import dataclass

GRAPHIFY_VERSION = "0.9.129"
GRAPHIFY_UPSTREAM = "10e7522ede1b4ddd1421bdc6c710988dfe9bc35a"
GRAPHIFY_BINARY = "/opt/lcsp-graphify/bin/graphify"
RUNTIME_ROOT = "/workspace/runtime/graphify"
MAX_QUERY_CHARS = 2000
# Raw AST and clustered indexes publish different graph formats. Separate their
# receipts so Discovery only reuses results from the configured index format.
_GRAPHIFY_INDEX_FORMAT = "ast-raw-v1"


@dataclass(frozen=True)
class GraphifyIndexIdentity:
    stamp: str
    multi: bool

    @property
    def output_dir(self) -> str:
        """Business purpose: Derive a safe snapshot-specific output directory.

        Business rules:
        - Only a canonical hexadecimal snapshot digest selects a directory.
        Execution flow:
        1. Validate the stamp.
        2. Join it to the fixed runtime root.
        Failure cases:
        - An invalid stamp raises ValueError.
        Side effects:
        - Pure path computation.
        """
        if not re.fullmatch(r"[0-9a-f]{64}", self.stamp):
            raise ValueError("Invalid Graphify stamp")
        return f"{RUNTIME_ROOT}/{self.stamp}"

    @property
    def graph_path(self) -> str:
        """Business purpose: Locate the Graphify export within its snapshot directory.

        Business rules:
        - The export path is fixed by the upstream output contract.
        Execution flow:
        1. Resolve the validated output directory.
        2. Append graphify-out/graph.json.
        Failure cases:
        - Invalid identity propagates ValueError.
        Side effects:
        - Pure path computation.
        """
        return f"{self.output_dir}/graphify-out/graph.json"


def graphify_identity(markers: tuple[str, ...], *, multi: bool) -> GraphifyIndexIdentity:
    """Business purpose: Identify the graph of exactly the hydrated repository pins.

    Business rules:
    - Use ordered, runtime-owned hydration markers, the layout, the upstream revision and the graph format; no customer query selects an index.
    Execution flow:
    1. Validate marker count and presence.
    2. Hash a canonical JSON payload so different layouts, revisions or pins never reuse an identity.
    Failure cases:
    - Missing or mismatched markers raise ValueError; callers must stop indexing.
    Side effects:
    - None; pure identity computation.
    """
    if not markers or any(not isinstance(m, str) or not m.strip() for m in markers):
        raise ValueError("Missing hydration marker")
    if multi != (len(markers) > 1):
        raise ValueError("Hydration layout does not match markers")
    payload = json.dumps([GRAPHIFY_UPSTREAM, _GRAPHIFY_INDEX_FORMAT, multi, markers], ensure_ascii=False, separators=(",", ":"))
    return GraphifyIndexIdentity(hashlib.sha256(payload.encode("utf-8")).hexdigest(), multi)


def _offline_command(arguments: list[str]) -> str:
    """Business purpose: Construct the offline Graphify process boundary.

    Business rules:
    - Use a clean environment, fixed executable and quoted argument vector; do not forward provider credentials.
    Execution flow:
    1. Compose the isolated environment; no time limit, since graph work grows with the repository.
    2. Quote the complete argument vector for sandbox execution.
    Failure cases:
    - Execution failures are handled by the caller; this helper only constructs a command.
    Side effects:
    - No process or model invocation here.
    """
    # A fresh environment is mandatory: never pass provider keys, proxy settings,
    # or inherited Graphify configuration to an unmetered upstream process.
    argv = [
        "env", "-i", "PATH=/opt/lcsp-graphify/bin:/usr/local/bin:/usr/bin:/bin",
        "HOME=/workspace/runtime/home", "XDG_CACHE_HOME=/workspace/runtime/cache",
        "GRAPHIFY_BACKEND=none", "GRAPHIFY_QUERY_LOG_DISABLE=1",
        GRAPHIFY_BINARY, *arguments,
    ]
    return "cd /workspace/runtime && " + shlex.join(argv)


def graphify_extract_command(identity: GraphifyIndexIdentity) -> str:
    """Business purpose: Construct an offline graph extraction for pinned source.

    Business rules:
    - Graphify indexes only the selected hydration layout, with output outside subject source and no semantic LLM extraction.
    - Queries and static call tracing read node and edge data directly. Community analysis is outside the runtime index contract.
    - The caller must provide a fresh output directory or verify a matching cache receipt before invoking extraction.
    - Extraction has no time limit: how long it takes grows with the repository.
    Execution flow:
    1. Derive the source root from the trusted layout and the output path from its validated stamp.
    2. Construct the pinned CLI invocation for the raw code graph with two workers.
    Failure cases:
    - Invalid identity raises ValueError. Execution and cache validation belong to the calling lifecycle.
    Side effects:
    - None here; running the returned command creates graph artifacts in sandbox runtime storage.
    """
    root = "/workspace/repositories" if identity.multi else "/workspace/repository"
    return graphify_extract_paths_command(root, identity.output_dir)


_SANDBOX_PATH = re.compile(r"/workspace/(?:repository|repositories|runtime)(?:/[A-Za-z0-9._-]+)*")


def graphify_extract_paths_command(source_root: str, output_dir: str) -> str:
    """Business purpose: Construct an offline graph extraction for a source tree and output directory named explicitly
    by the caller, for jobs (such as the old/new impact analysis) that extract more than one graph in one sandbox and so
    cannot use the single hydrated-layout identity.

    Business rules:
    - Both paths must be absolute sandbox paths under the repository or runtime roots, with plain components only; no
      traversal, no shell metacharacters, and the output never inside the source tree.
    - The same offline flags as the layout-bound extraction apply: code only, raw nodes and edges, no clustering, no
      semantic LLM extraction, two workers, no time limit.
    Execution flow:
    1. Validate both paths.
    2. Construct the pinned CLI invocation inside the clean offline environment.
    Failure cases:
    - An invalid or overlapping path raises ValueError without building a command.
    Side effects:
    - None here; running the returned command writes graph artifacts under ``output_dir``.
    """
    for value in (source_root, output_dir):
        if not isinstance(value, str) or not _SANDBOX_PATH.fullmatch(value) or "/../" in f"{value}/" or "/./" in f"{value}/":
            raise ValueError("Invalid Graphify path")
    if output_dir == source_root or output_dir.startswith(f"{source_root}/"):
        raise ValueError("Graphify output must lie outside the source tree")
    # Publish the raw node and edge extract without waiting for community analysis.
    # Keep exact source locations. Extracted edges remain investigation candidates.
    return _offline_command([
        "extract", source_root, "--out", output_dir, "--code-only", "--no-dedup", "--no-cluster",
        "--max-workers", "2",
    ])


def graphify_query_command(identity: GraphifyIndexIdentity, question: str, *, depth: int = 2) -> str:
    """Business purpose: Query only the pinned graph for bounded investigation leads.

    Business rules:
    - Questions are literal text, not CLI flags; graph selection is server-owned and traversal depth is bounded.
    - Query results are untrusted leads and must be verified against original repository spans.
    Execution flow:
    1. Reject empty, oversized, control-character or option-like input and invalid depth.
    2. Quote the question and use an explicit graph path and token budget.
    Failure cases:
    - Invalid input raises ValueError without executing a command.
    Side effects:
    - None here; the resulting command reads the graph with query logging disabled.
    """
    if not isinstance(question, str):
        raise ValueError("Invalid graph question")
    question = question.strip()
    if not question or len(question) > MAX_QUERY_CHARS or question.startswith("-") or any(ord(c) < 32 for c in question):
        raise ValueError("Invalid graph question")
    if type(depth) is not int or not 1 <= depth <= 6:
        raise ValueError("Invalid graph depth")
    # The upstream CLI consumes the question as argv[2]; shlex.join keeps shell
    # metacharacters in that argument instead of interpreting them as commands.
    return _offline_command([
        "query", question, "--graph", identity.graph_path, "--budget", "2000", "--depth", str(depth),
    ])
