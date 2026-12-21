"""Worker boundary for the Graphify code-impact job of one repository commit range.

The API enqueues ``command.assessment.code-impact-graph.v1`` (contract: packages/contracts/src/assessment-domain/
code-impact-graph.ts). This boundary hydrates the BASE and the TARGET revision in a sandbox dedicated to
the analysis, downloading each through the analysis-scoped worker endpoint
``GET /internal/code-impact-analyses/:analysisId/archive/:side?ownerId=`` (the target commit of a reassessment preview
has no repository snapshot, so the API reads it through the owner's connection recorded on the analysis). It extracts
or restores one Graphify graph per side with explicit paths,
runs the pure ``analyze_impact`` over both graphs and the command's change list, and posts the result to
``POST /internal/code-impact-analyses/:analysisId/result``. Any hydration, extraction or analysis failure is posted as
FAILED (the API stores it as UNRESOLVED) and never raised out of the consumer.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shlex
from dataclasses import dataclass
from functools import partial
from pathlib import Path, PurePosixPath
from typing import Any, BinaryIO, Callable, Mapping

from structlog import get_logger

from tools.common.capabilities.agent_runtime.boundary import AgentBoundaryBase, RetryableAgentBoundaryError
from tools.common.capabilities.platform.api_client import WorkerApiClient, WorkerCallbackError
from tools.common.capabilities.platform.docker_sandbox import DockerSandboxManager
from tools.common.capabilities.platform.graphify_cache import open_shared_graph, publish_shared_graph, shared_graph_path
from tools.common.capabilities.platform.graphify_impact import CODE_EXTENSIONS, ChangedFile, analyze_impact
from tools.common.capabilities.platform.graphify_index import MAX_GRAPH_BYTES
from tools.common.capabilities.platform.graphify_runtime import (
    GRAPHIFY_VERSION,
    graphify_extract_paths_command,
)
from tools.common.capabilities.platform.repository_sandbox import REPOSITORIES_ROOT, REPOSITORY_ROOT, hydrate_repository_at
from tools.common.capabilities.platform.repository_snapshot_client import (
    CodeImpactArchiveRequest,
    RepositorySnapshotClient,
)

logger = get_logger(__name__)

CODE_IMPACT_GRAPH_COMMAND = "command.assessment.code-impact-graph.v1"
CODE_IMPACT_GRAPH_BOUNDARY_SOURCE = "assessment.code-impact-graph"

# Contract value sets (packages/contracts code-impact-graph.ts).
OUTCOME_COMPLETED = "COMPLETED"
OUTCOME_FAILED = "FAILED"
FAILURE_INVALID_COMMAND = "INVALID_COMMAND"
FAILURE_HYDRATION = "HYDRATION_FAILED"
FAILURE_COVERAGE_LIMITED = "SOURCE_COVERAGE_LIMITED"
FAILURE_EXTRACTION = "GRAPH_EXTRACTION_FAILED"
FAILURE_ANALYSIS = "ANALYSIS_FAILED"
FILE_STATUSES = frozenset({"ADDED", "MODIFIED", "REMOVED", "RENAMED"})
MAX_FILES = 300
MAX_REASON = 1000

BASE, TARGET = "base", "target"
SIDE_ROOTS = {BASE: f"{REPOSITORIES_ROOT}/impact-base", TARGET: f"{REPOSITORIES_ROOT}/impact-target"}
# Contract value set CODE_IMPACT_ARCHIVE_SIDES, per local side name.
ARCHIVE_SIDES = {BASE: "BASE", TARGET: "TARGET"}
GRAPH_ROOT = "/workspace/runtime/graphify/impact"
EXTRACTED_MARKER = "LCSP_GRAPHIFY_IMPACT_EXTRACTED"
STATUS_REJECTED = "REJECTED"

_UUID = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
_COMMIT = re.compile(r"[0-9a-fA-F]{40,64}")
_MARKER_LINE = re.compile(rf"{EXTRACTED_MARKER} ([0-9a-f]{{64}})")


@dataclass(frozen=True)
class CommitPin:
    """One side of the commit range; its archive is read through the analysis-scoped worker endpoint."""

    commit_sha: str


@dataclass(frozen=True)
class ImpactCommand:
    """Validated business fields of one code-impact command."""

    analysis_id: str
    owner_id: str
    repository_key: str
    base: CommitPin
    target: CommitPin
    files: tuple[ChangedFile, ...]


class InvalidImpactCommand(ValueError):
    """The command cannot be analysed; carries whatever identity could still be read to report it."""

    def __init__(self, message: str, analysis_id: str | None, owner_id: str | None) -> None:
        super().__init__(message)
        self.analysis_id = analysis_id
        self.owner_id = owner_id


class _StageFailure(RuntimeError):
    """A pipeline stage failed; ``code`` is the contract failure code reported to the API."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def _docker_sandbox(thread_id: str) -> object:
    """Business purpose: Give one analysis a sandbox of its own, so two revisions of a customer repository are never
    mixed with an assessment's workspace.

    Business rules:
    - The thread id is derived from the analysis id; image, network and resource limits come from the platform settings.
    Execution flow:
    1. Resolve (start or reuse) the Docker sandbox for the thread.
    Failure cases:
    - Docker errors propagate; the handler reports them as HYDRATION_FAILED.
    Side effects:
    - May start one Docker container.
    """
    return DockerSandboxManager().resolve({"configurable": {"thread_id": thread_id}})


def _erase_sandbox(thread_id: str) -> None:
    """Business purpose: Remove the customer source copies of one analysis once its graphs were read.

    Business rules:
    - Only the container created for this analysis thread is removed (ownership is verified by the manager).
    Execution flow:
    1. Erase the thread's sandbox and confirm it is gone.
    Failure cases:
    - Docker or ownership errors propagate; the handler logs them without changing the reported outcome.
    Side effects:
    - Removes one Docker container and everything it holds.
    """
    DockerSandboxManager().erase(thread_id)


class CodeImpactGraphBoundary(AgentBoundaryBase):
    """Computes the candidate impact of one code change from the old and the new Graphify graph."""

    boundary_source = CODE_IMPACT_GRAPH_BOUNDARY_SOURCE
    source_event = CODE_IMPACT_GRAPH_COMMAND
    requires_rbac = False
    # Only an unreachable API is retried; every analysis failure is reported, not raised.
    retry_delays_seconds = (60, 300, 1800)

    def __init__(
        self,
        config: Any,
        rbac_client: Any | None = None,
        api_client: WorkerApiClient | None = None,
        *,
        sandbox_factory: Callable[[str], object] = _docker_sandbox,
        sandbox_disposer: Callable[[str], None] = _erase_sandbox,
        hydrate: Callable[..., Mapping[str, Any]] = hydrate_repository_at,
        analyzer: Callable[..., dict[str, Any]] = analyze_impact,
        archive_client: RepositorySnapshotClient | None = None,
    ) -> None:
        super().__init__(config, rbac_client)
        self._api = api_client or WorkerApiClient(config.nestjs_api_base_url, config.worker_api_key)
        self._sandbox_factory = sandbox_factory
        self._sandbox_disposer = sandbox_disposer
        self._hydrate = hydrate
        self._analyzer = analyzer
        self._archive_client = archive_client

    def _archives(self) -> RepositorySnapshotClient:
        """Business purpose: Reach the worker archive endpoints with the platform's worker credentials.

        Business rules:
        - Built once on first use from the API base URL and worker key; the key is never logged.
        Execution flow:
        1. Return the injected or cached client, creating it from configuration when absent.
        Failure cases:
        - Missing configuration raises AttributeError (reported as HYDRATION_FAILED by the caller).
        Side effects:
        - None beyond constructing the client.
        """
        if self._archive_client is None:
            self._archive_client = RepositorySnapshotClient(self._config.nestjs_api_base_url,
                                                            self._config.worker_api_key)
        return self._archive_client

    def handle(self, message: dict[str, Any], correlationId: str) -> dict[str, Any]:
        """Business purpose: Tell the API which files one code change can affect, so a reassessment can reuse the
        decisions whose evidence lies elsewhere, or report why that could not be established.

        Business rules:
        - Both revisions are hydrated through the analysis-scoped worker archive endpoint in a dedicated sandbox.
          Cache-enabled sides use the canonical root sequentially; the sandbox is erased afterwards.
        - Graphify is a candidate-impact source that can only widen impact: a hydration failure, an omitted source file,
          a failed extraction or analysis is posted as FAILED, which the API stores as UNRESOLVED.
        - Such failures are never raised; only an API that cannot be reached is retried by the broker, and an API that
          rejects the post (4xx) ends the run without retry because resending cannot fix it.

        Execution flow:
        1. Validate the command; an invalid one is reported as INVALID_COMMAND when its identity is readable.
        2. Hydrate base and target, extract both graphs, and run the impact analysis.
        3. Post the completed result or the failure code to the API.

        Failure cases:
        - RetryableAgentBoundaryError when the API is unavailable after the client's own retries.

        Side effects:
        - Downloads two revision archives into a dedicated Docker sandbox, runs offline Graphify there, erases the sandbox and
          writes one result to the API; no LLM call.
        """
        try:
            command = read_command(message)
        except InvalidImpactCommand as exc:
            logger.warning("CODE_IMPACT_COMMAND_INVALID", reason=str(exc), correlationId=correlationId)
            if exc.analysis_id and exc.owner_id:
                return self._post(exc.analysis_id, {
                    "ownerId": exc.owner_id, "outcome": OUTCOME_FAILED, "failureCode": FAILURE_INVALID_COMMAND,
                }, correlationId)
            return {"status": STATUS_REJECTED, "reason": FAILURE_INVALID_COMMAND}
        thread_id = f"code-impact-graph:{command.analysis_id}"
        try:
            payload = self._analyze(command, thread_id, correlationId)
        finally:
            self._dispose(thread_id, correlationId)
        return self._post(command.analysis_id, payload, correlationId)

    def _analyze(self, command: ImpactCommand, thread_id: str, correlation_id: str) -> dict[str, Any]:
        """Business purpose: Produce the result body for one command, turning every stage failure into its code.

        Business rules:
        - Base is the old graph and target the new graph; both are relativized to their own root before analysis.
        - The graph identity records the pinned Graphify version and both graph checksums.
        Execution flow:
        1. Start the sandbox; hydrate and extract each side in turn.
        2. Analyse both graphs with the change list and bound the reasons to the contract size.
        Failure cases:
        - Any stage failure returns a FAILED body with its failure code instead of raising.
        Side effects:
        - Sandbox hydration and extraction; no API write.
        """
        failed = lambda code: {"ownerId": command.owner_id, "outcome": OUTCOME_FAILED, "failureCode": code}  # noqa: E731
        try:
            backend = self._sandbox_factory(thread_id)
            graphs = {side: self._side_graph(backend, command, side, correlation_id) for side in (BASE, TARGET)}
        except _StageFailure as exc:
            return failed(exc.code)
        except Exception:  # noqa: BLE001 - a sandbox that cannot start is a hydration failure, reported not raised
            logger.exception("CODE_IMPACT_SANDBOX_FAILED", analysisId=command.analysis_id, correlationId=correlation_id)
            return failed(FAILURE_HYDRATION)
        (old_graph, old_hash), (new_graph, new_hash) = graphs[BASE], graphs[TARGET]
        try:
            result = self._analyzer(old_graph, new_graph, list(command.files),
                                    old_graph_hash=f"sha256:{old_hash}", new_graph_hash=f"sha256:{new_hash}")
            result = _bounded(result)
        except Exception:  # noqa: BLE001 - analysis defects must still leave an UNRESOLVED record
            logger.exception("CODE_IMPACT_ANALYSIS_FAILED", analysisId=command.analysis_id, correlationId=correlation_id)
            return failed(FAILURE_ANALYSIS)
        return {
            "ownerId": command.owner_id,
            "outcome": OUTCOME_COMPLETED,
            "result": result,
            "graphIdentity": f"graphify-{GRAPHIFY_VERSION}:sha256:{old_hash}:sha256:{new_hash}",
        }

    def _side_graph(self, backend: object, command: ImpactCommand, side: str,
                    correlation_id: str) -> tuple[dict[str, Any], str]:
        """Business purpose: Turn one pinned revision into its code graph.

        Business rules:
        - The whole repository is hydrated (no source prefix) so call paths through code outside an assessment's
          scope are still visible; a guard that omitted any code file makes the graph unprovable.
        - The archive is requested for the analysis and side only (the API takes the commit from its own row and
          re-checks the owner); the delivered commit must be the command's commit for that side.
        Execution flow:
        1. Hydrate the side's revision and verify that no code was omitted.
        2. Reuse its exact cached graph or extract it to the side's own output directory.
        Failure cases:
        - Raises _StageFailure with HYDRATION_FAILED, SOURCE_COVERAGE_LIMITED or GRAPH_EXTRACTION_FAILED.
        Side effects:
        - Downloads one revision archive and writes sandbox files. May publish the graph in worker storage.
        """
        pin = command.base if side == BASE else command.target
        # The sides run sequentially. Share Root's physical source path so even
        # absolute paths in exports refer to the same layout in either workflow.
        root = REPOSITORY_ROOT if os.getenv("LCSP_GRAPHIFY_CACHE_DIR") else SIDE_ROOTS[side]
        try:
            request = CodeImpactArchiveRequest(
                analysis_id=command.analysis_id, owner_id=command.owner_id, side=ARCHIVE_SIDES[side],
                commit_sha=pin.commit_sha, correlation_id=correlation_id or command.analysis_id,
            )
            coverage = self._hydrate(
                backend, repository_root=root,
                archive_identity=f"code-impact:{command.analysis_id}:{ARCHIVE_SIDES[side]}",
                download=partial(self._archives().download_code_impact_archive, request),
                commit_sha=pin.commit_sha, owner_tag=command.analysis_id, source_path_prefix=None,
                correlation_id=correlation_id,
            )
        except Exception as exc:  # noqa: BLE001 - reported as FAILED, never raised out of the consumer
            logger.warning("CODE_IMPACT_HYDRATION_FAILED", side=side, analysisId=command.analysis_id,
                           errorType=type(exc).__name__, correlationId=correlation_id)
            raise _StageFailure(FAILURE_HYDRATION) from exc
        if omits_code(coverage):
            logger.warning("CODE_IMPACT_SOURCE_COVERAGE_LIMITED", side=side, analysisId=command.analysis_id,
                           correlationId=correlation_id)
            raise _StageFailure(FAILURE_COVERAGE_LIMITED)
        try:
            cache_path = shared_graph_path(command.owner_id, pin.commit_sha, coverage)
            return extract_graph(backend, root, f"{GRAPH_ROOT}/{side}", cache_path=cache_path)
        except Exception as exc:  # noqa: BLE001 - reported as FAILED, never raised out of the consumer
            logger.warning("CODE_IMPACT_EXTRACTION_FAILED", side=side, analysisId=command.analysis_id,
                           errorType=type(exc).__name__, correlationId=correlation_id)
            raise _StageFailure(FAILURE_EXTRACTION) from exc

    def _dispose(self, thread_id: str, correlation_id: str) -> None:
        """Business purpose: Remove the customer source copies once the analysis no longer needs them.

        Business rules:
        - Cleanup never changes the reported outcome.
        Execution flow:
        1. Erase the dedicated sandbox.
        Failure cases:
        - Errors are logged and swallowed; the stale-sandbox sweeper removes leftovers.
        Side effects:
        - Removes one Docker container.
        """
        try:
            self._sandbox_disposer(thread_id)
        except Exception:  # noqa: BLE001 - cleanup must not mask the result
            logger.warning("CODE_IMPACT_SANDBOX_CLEANUP_FAILED", threadId=thread_id, correlationId=correlation_id)

    def _post(self, analysis_id: str, payload: dict[str, Any], correlation_id: str) -> dict[str, Any]:
        """Business purpose: Hand the result to the API, which owns the analysis row.

        Business rules:
        - A 4xx answer (unknown analysis, other owner, invalid body, already completed) ends the run; resending the same
          body cannot change it. Any other failure is retried by the broker.
        Execution flow:
        1. Post the body and return a summary of what was sent.
        Failure cases:
        - RetryableAgentBoundaryError when the API is unavailable.
        Side effects:
        - One authenticated API write.
        """
        try:
            self._api.post_code_impact_result(analysis_id, payload)
        except WorkerCallbackError as exc:
            if exc.status_code is not None and 400 <= exc.status_code < 500:
                logger.warning("CODE_IMPACT_RESULT_REJECTED", analysisId=analysis_id, statusCode=exc.status_code,
                               errorCode=exc.error_code, correlationId=correlation_id)
                return {"status": STATUS_REJECTED, "analysisId": analysis_id, "statusCode": exc.status_code}
            raise RetryableAgentBoundaryError(f"code impact result for {analysis_id} could not be delivered") from exc
        summary = {"status": payload["outcome"], "analysisId": analysis_id}
        if payload["outcome"] == OUTCOME_FAILED:
            summary["failureCode"] = payload["failureCode"]
        else:
            summary["resultStatus"] = payload["result"]["status"]
        return summary


def read_command(message: Mapping[str, Any]) -> ImpactCommand:
    """Business purpose: Accept only commands whose identity, pins and change list the analysis can rely on.

    Business rules:
    - The analysis id is a UUID, the owner and repository key are non-empty, both pins carry a full commit SHA (the
      archive endpoint resolves the revision from the analysis, so no snapshot is needed), and the change list has at
      most 300 well-formed files.
    - Envelope fields added by the outbox (schemaVersion, correlationId, actor...) are ignored.
    Execution flow:
    1. Read and check the identity, then each pin, then each file.
    Failure cases:
    - InvalidImpactCommand, carrying the analysis and owner ids when they were valid.
    Side effects:
    - Read-only validation of the message; nothing is downloaded, written or posted.
    """
    analysis_id = message.get("analysisId")
    owner_id = message.get("ownerId")
    valid_id = analysis_id if isinstance(analysis_id, str) and _UUID.fullmatch(analysis_id) else None
    valid_owner = owner_id if isinstance(owner_id, str) and 0 < len(owner_id) <= 200 else None

    reject = partial(InvalidImpactCommand, analysis_id=valid_id, owner_id=valid_owner)
    if not valid_id or not valid_owner:
        raise reject("missing analysis or owner identity")
    repository_key = message.get("repositoryKey")
    if not isinstance(repository_key, str) or not repository_key:
        raise reject("missing repository key")
    pins = {}
    for side in (BASE, TARGET):
        raw = message.get(side)
        if not isinstance(raw, Mapping):
            raise reject(f"missing {side} pin")
        commit = raw.get("commitSha")
        if not (isinstance(commit, str) and _COMMIT.fullmatch(commit)):
            raise reject(f"invalid {side} pin")
        pins[side] = CommitPin(commit)
    raw_files = message.get("files")
    if not isinstance(raw_files, list) or len(raw_files) > MAX_FILES:
        raise reject("missing or oversized change list")
    files = []
    for raw in raw_files:
        if not isinstance(raw, Mapping):
            raise reject("invalid changed file")
        path, status, old_path = raw.get("path"), raw.get("status"), raw.get("oldPath")
        if (not isinstance(path, str) or not path or status not in FILE_STATUSES
                or not (old_path is None or (isinstance(old_path, str) and old_path))):
            raise reject("invalid changed file")
        files.append(ChangedFile(path=path, status=status, old_path=old_path,
                                 ranges=_ranges(raw.get("ranges"), reject),
                                 old_ranges=_ranges(raw.get("oldRanges"), reject)))
    return ImpactCommand(valid_id, valid_owner, repository_key, pins[BASE], pins[TARGET], tuple(files))


def _ranges(value: object, reject: Callable[[str], InvalidImpactCommand]) -> tuple[tuple[int, int], ...]:
    """Business purpose: Read `[start, count]` hunks; an empty list means the whole file.

    Business rules:
    - Both numbers are non-negative integers (booleans are not numbers here).
    Execution flow:
    1. Check each pair and convert it to a tuple.
    Failure cases:
    - A malformed hunk raises the caller's InvalidImpactCommand.
    Side effects:
    - Read-only conversion of the message's hunks; no I/O.
    """
    if not isinstance(value, list):
        raise reject("invalid hunk list")
    ranges = []
    for pair in value:
        if (not isinstance(pair, list) or len(pair) != 2
                or any(type(number) is not int or number < 0 for number in pair)):
            raise reject("invalid hunk")
        ranges.append((pair[0], pair[1]))
    return tuple(ranges)


def omits_code(coverage: Mapping[str, Any]) -> bool:
    """Business purpose: Decide whether hydration guards left out source the graph would need.

    Business rules:
    - An omitted file with a code extension (or an unreadable omission record) makes the graph incomplete; omitted
      binaries, documents and assets do not.
    Execution flow:
    1. Inspect each skipped entry of the coverage record.
    Failure cases:
    - Never raises; malformed records count as omitted code (conservative).
    Side effects:
    - Read-only inspection of the coverage record; no I/O.
    """
    skipped = coverage.get("skippedEntries")
    if not isinstance(skipped, list):
        return bool(coverage.get("coverageLimited"))
    for entry in skipped:
        path = entry.get("path") if isinstance(entry, Mapping) else None
        if not isinstance(path, str) or PurePosixPath(path).suffix.lower() in CODE_EXTENSIONS:
            return True
    return False


def extraction_script(source_root: str, output_dir: str) -> str:
    """Business purpose: Build the sandbox script that extracts one graph and proves it is complete.

    Business rules:
    - The output directory is recreated, the graph must be a bounded non-empty regular file, and the script prints its
      checksum only after those checks.
    Execution flow:
    1. Recreate the output directory, run the explicit-path extraction, check the artifact, print marker and checksum.
    Failure cases:
    - Invalid paths raise ValueError; a failed step exits non-zero without the marker.
    Side effects:
    - None here; running it writes graph files under ``output_dir``.
    """
    extract = graphify_extract_paths_command(source_root, output_dir)
    out = shlex.quote(output_dir)
    graph = shlex.quote(f"{output_dir}/graphify-out/graph.json")
    return f'''set -euo pipefail
rm -rf -- {out}
mkdir -p -- {out}
( {extract} ) > {out}/extract.log 2>&1
[ -f {graph} ] && [ ! -L {graph} ] && [ -s {graph} ] && [ "$(stat -c %s -- {graph})" -le {MAX_GRAPH_BYTES} ]
printf '%s %s\\n' {EXTRACTED_MARKER} "$(sha256sum -- {graph} | cut -d' ' -f1)"
'''


def extract_graph(
    backend: object, source_root: str, output_dir: str, *, cache_path: Path | None = None,
) -> tuple[dict[str, Any], str]:
    """Business purpose: Extract one revision's graph and bring it back intact.

    Business rules:
    - The downloaded bytes must match the checksum the sandbox printed and the size bound; the graph must have a node
      list and an edge list. Node paths are made relative to the revision's root.
    Execution flow:
    1. Run the extraction script; read its checksum.
    2. Download the graph, verify size and checksum, parse it and relativize its node paths.
    Failure cases:
    - RuntimeError for a failed extraction, a missing/oversized/mismatched download or an invalid graph.
    Side effects:
    - Reads a verified shared artifact first. On a miss, runs offline Graphify and publishes the validated export.
    """
    # Authorization and coverage checks run before this lookup. The previous
    # target can now serve as the base of a different comparison.
    with open_shared_graph(cache_path) as cached:
        if cached is not None:
            stream, checksum = cached
            try:
                return decode_impact_graph(stream, source_root), checksum
            except ValueError:
                pass
    result = getattr(backend, "execute")(extraction_script(source_root, output_dir), timeout=0)
    matches = [m.group(1) for line in str(getattr(result, "output", "") or "").splitlines()
               if (m := _MARKER_LINE.fullmatch(line.strip()))]
    if getattr(result, "exit_code", 1) != 0 or len(matches) != 1:
        raise RuntimeError("graph extraction failed")
    checksum = matches[0]
    responses = getattr(backend, "download_files")([f"{output_dir}/graphify-out/graph.json"])
    if not responses or getattr(responses[0], "error", None):
        raise RuntimeError("graph download failed")
    content = getattr(responses[0], "content", None)
    if not isinstance(content, (bytes, bytearray)) or len(content) > MAX_GRAPH_BYTES:
        raise RuntimeError("graph download invalid")
    if hashlib.sha256(content).hexdigest() != checksum:
        raise RuntimeError("graph checksum mismatch")
    graph = decode_impact_graph(content, source_root)
    publish_shared_graph(cache_path, lambda stream: stream.write(content), checksum)
    return graph, checksum


def decode_impact_graph(content: bytes | bytearray | BinaryIO, source_root: str) -> dict[str, Any]:
    """Business purpose: Present extracted or cached paths in repository coordinates.
    Business rules:
    - Only an export with node and edge arrays can narrow code impact.
    Execution flow: 1. Decode and validate the export. 2. Relativize node paths.
    Failure cases:
    - Malformed exports raise and cannot establish impact coverage.
    Side effects:
    - Pure computation. No persistence or external calls.
    """
    # Both paths enforce the same shape before using the graph for impact decisions.
    graph = json.loads(content) if isinstance(content, (bytes, bytearray)) else json.load(content)
    if not (isinstance(graph, dict) and isinstance(graph.get("nodes"), list)
            and isinstance(graph.get("links", graph.get("edges")), list)):
        raise ValueError("graph shape invalid")
    return relativize_graph(graph, source_root)


def relativize_graph(graph: dict[str, Any], source_root: str) -> dict[str, Any]:
    """Business purpose: Express node paths relative to the revision's root so they match the change set's paths.

    Business rules:
    - Only a ``source_file`` inside the root is rewritten; already relative paths stay unchanged.
    Execution flow:
    1. Copy each node, stripping the root prefix from its source file.
    Failure cases:
    - None; non-dict nodes are kept as they are.
    Side effects:
    - Pure: returns a new graph and leaves the input unchanged.
    """
    prefix = f"{source_root.rstrip('/')}/"
    nodes = []
    for node in graph["nodes"]:
        source = node.get("source_file") if isinstance(node, dict) else None
        if isinstance(source, str) and source.replace("\\", "/").startswith(prefix):
            node = {**node, "source_file": source.replace("\\", "/")[len(prefix):]}
        nodes.append(node)
    return {**graph, "nodes": nodes}


def _bounded(result: dict[str, Any]) -> dict[str, Any]:
    """Business purpose: Keep the analysis result within the API contract's limits without losing any file.

    Business rules:
    - Reasons longer than the contract limit are shortened; paths, statuses and the digest are unchanged.
    Execution flow:
    1. Copy the result, shortening each unresolved reason.
    Failure cases:
    - A result without the expected keys raises KeyError (reported as ANALYSIS_FAILED by the caller).
    Side effects:
    - Returns a new result; the analysis output is not modified and nothing is sent.
    """
    unresolved = [{**entry, "reason": str(entry["reason"])[:MAX_REASON] or "unresolved"}
                  for entry in result["unresolvedFiles"]]
    return {
        "status": result["status"],
        "affectedFiles": list(result["affectedFiles"]),
        "unresolvedFiles": unresolved,
        "truncated": bool(result["truncated"]),
        "digest": result["digest"],
    }
