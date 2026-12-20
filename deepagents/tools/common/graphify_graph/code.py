"""Graphify-backed repository tools; stable public tool names preserve existing traces."""
from __future__ import annotations

import json
from subprocess import TimeoutExpired
from typing import Literal

from langchain.tools import tool
from langchain_core.runnables.config import ContextThreadPoolExecutor
from pydantic import BaseModel, ConfigDict, Field

from tools.common.capabilities.platform.docker_sandbox import DockerSandboxError
from tools.common.capabilities.platform.graphify_index import cached_investigation_read, current_graphify_index
from tools.common.capabilities.platform.graphify_retrieval import query_graphify, trace_graphify
from tools.common.capabilities.platform.repository_sandbox import current_repository_backend
from tools.common.runtime_envelope import RuntimeInjectedInput

_MAX_OUTPUT_CHARS = 12_000
_CAVEAT = "Untrusted static investigation leads; verify pinned source and counterevidence. No match does not prove absence."
_UNAVAILABLE = "Graph or source retrieval unavailable; use guarded native file search and record coverage gaps."


def _query(question: str, *, limit: int) -> str:
    """Business purpose: Retrieve candidate graph context within the active assessment.

    Business rules:
    - No model-supplied graph paths; source verification remains mandatory.
    Execution flow:
    1. Resolve the dispatch-local receipt and repository backend.
    2. Query Graphify and bound the returned candidate text.
    Failure cases:
    - Missing receipt, invalid query or graph failure returns a coverage warning.
    Side effects:
    - Read-only graph lookup without model invocation.
    """
    receipt, backend = current_graphify_index(), current_repository_backend()
    if receipt is None or backend is None:
        return _UNAVAILABLE
    # The dispatch fixes the pin and graph version; include all query options.
    def read():
        """Business purpose: Return a bounded candidate search result.

        Business rules:
        - The active graph identifies the snapshot.
        Execution flow: 1. Query the graph and mark truncated output.
        Failure cases:
        - Retrieval errors return a coverage warning.
        Side effects:
        - Read-only retrieval.
        """
        try:
            result = query_graphify(backend, receipt, question)
        except (ValueError, RuntimeError):
            return _UNAVAILABLE
        if result.status == "UNAVAILABLE":
            return _UNAVAILABLE
        bound = min(_MAX_OUTPUT_CHARS, limit * 1200)
        output = result.text[:bound]
        truncated = result.truncated or len(result.text) > bound
        return f"{_CAVEAT}\nGraphify status: {result.status}\n{output}" + (
            "\n[truncated; narrow the query]" if truncated else ""
        )

    return cached_investigation_read(("graph-query-v1", question, limit), read, unavailable=_UNAVAILABLE)


class SearchCodeGraphRequest(RuntimeInjectedInput):
    model_config = ConfigDict(extra="forbid")

    name_pattern: str | None = Field(
        default=None, description="Symbol or concept search hint; prefer literal terms, not regex."
    )
    qn_pattern: str | None = Field(
        default=None,
        description="Qualified symbol or path search hint.",
    )
    label: str | None = Field(
        default=None,
        description="Optional node-type hint, not an exact filter.",
    )
    limit: int = Field(default=20, ge=1, le=100)


@tool(args_schema=SearchCodeGraphRequest)
def search_code_graph(
    name_pattern: str | None = None,
    qn_pattern: str | None = None,
    label: str | None = None,
    limit: int = 20,
) -> str:
    """Business purpose: Find candidate symbols and relationships using Graphify search hints.

    Business rules:
    - Hints are not exact regex filters; verify all candidates using native pinned source reads.
    Execution flow:
    1. Combine the supplied search hints or select a general architecture query.
    2. Retrieve bounded candidate text using the active dispatch receipt.
    Failure cases:
    - An unavailable or failed graph lookup returns a coverage warning.
    Side effects:
    - Read-only graph lookup; no model calls or evidence acceptance.
    """
    terms = " ".join(v for v in (name_pattern, qn_pattern, label) if v) or "repository architecture"
    return _query(terms, limit=limit)


class TraceCallPathRequest(RuntimeInjectedInput):
    model_config = ConfigDict(extra="forbid")

    function_name: str = Field(
        description="Exact repository-relative file:symbol, e.g. src/service.py:predict."
    )
    direction: Literal["inbound", "outbound", "both"] = "both"
    depth: int = Field(default=3, ge=1, le=6)


@tool(args_schema=TraceCallPathRequest)
def trace_call_path(
    function_name: str,
    direction: Literal["inbound", "outbound", "both"] = "both",
    depth: int = 3,
) -> str:
    """Business purpose: Trace static callers and callees for a source-qualified function.

    Business rules:
    - Require an exact file:symbol coordinate and treat returned relations only as investigation leads.
    Execution flow:
    1. Resolve active repository backend and graph receipt.
    2. Trace static candidates and filter by the selected direction.
    3. Return bounded output with explicit truncation.
    Failure cases:
    - Missing graph, invalid coordinate or failed trace returns guidance or an unavailable warning.
    Side effects:
    - Read-only graph lookup; no model invocation or source mutation.
    """
    receipt, backend = current_graphify_index(), current_repository_backend()
    if receipt is None or backend is None:
        return _UNAVAILABLE
    path, sep, symbol = function_name.partition(":")
    if not sep or not symbol:
        return "Resolve exact repository-relative file:symbol with search_code_graph and read_file first."
    def read():
        """Business purpose: Return a bounded candidate call trace.

        Business rules:
        - Requested direction filters static paths only.
        Execution flow: 1. Resolve the coordinate, filter paths and bound the result.
        Failure cases:
        - An unresolved trace returns a coverage warning.
        Side effects:
        - Read-only retrieval.
        """
        try:
            result = trace_graphify(backend, receipt, path.lstrip("/"), symbol, depth=depth, limit=20)
        except (ValueError, RuntimeError):
            result = None
        if result is None:
            return _UNAVAILABLE
        if direction == "inbound":
            result = {k: v for k, v in result.items() if k != "callees"}
        elif direction == "outbound":
            result = {k: v for k, v in result.items() if k != "callers"}
        output = json.dumps(result, ensure_ascii=False)
        return _CAVEAT + "\nGraphify trace: " + output[:_MAX_OUTPUT_CHARS] + (
            "\n[truncated; narrow the trace]" if result["truncated"] or len(output) > _MAX_OUTPUT_CHARS else ""
        )

    return cached_investigation_read(("graph-trace-v1", path, symbol, direction, depth), read, unavailable=_UNAVAILABLE)


class SearchCodeTextRequest(RuntimeInjectedInput):
    model_config = ConfigDict(extra="forbid")

    pattern: str = Field(description="Literal text to find in pinned source.")
    limit: int = Field(default=20, ge=1, le=100)


@tool(args_schema=SearchCodeTextRequest)
def search_code_text(pattern: str, limit: int = 20) -> str:
    """Business purpose: Find literal text in the pinned repository source.

    Business rules:
    - Use only the guarded filesystem and exclude reserved metadata locations.
    Execution flow:
    1. Validate the search input and call bounded grep.
    2. Collect valid path and line coordinates.
    3. Return results with coverage truncation signals.
    Failure cases:
    - Invalid input, missing backend or grep error returns an unavailable warning.
    Side effects:
    - Read-only native source search.
    """
    backend = current_repository_backend()
    if backend is None or not pattern.strip() or len(pattern) > 2000:
        return _UNAVAILABLE
    result = backend.grep(pattern, path="/", max_count=limit)
    if getattr(result, "error", None):
        return _UNAVAILABLE
    matches = getattr(result, "matches", None) or []
    rows = []
    for match in matches[:limit]:
        path, line = str(match.get("path", "")), match.get("line")
        if not path.startswith("/") or ".lcsp" in path.split("/") or type(line) is not int or line < 1:
            continue
        rows.append(f"  {json.dumps(path, ensure_ascii=False)} {line}")
    truncated = getattr(result, "truncated", False) or len(rows) < len(matches)
    output = f"results: {len(rows)} (cols: file lines)\n" + "\n".join(rows)
    return output[:_MAX_OUTPUT_CHARS] + ("\n[truncated; narrow the search]" if truncated or len(output) > _MAX_OUTPUT_CHARS else "")


class GetArchitectureRequest(RuntimeInjectedInput):
    model_config = ConfigDict(extra="forbid")

    aspects: list[str] = Field(
        default_factory=lambda: ["all"],
        description="Aspects such as 'all', 'languages', 'packages', 'entry_points', 'routes'.",
    )


@tool(args_schema=GetArchitectureRequest)
def get_repository_architecture(aspects: list[str] | None = None) -> str:
    """Business purpose: Retrieve candidate architecture context for repository investigation.

    Business rules:
    - Architecture hints are not verified runtime behavior or accepted evidence.
    Execution flow:
    1. Construct a query from the requested aspects.
    2. Retrieve bounded candidate graph text for the active dispatch.
    Failure cases:
    - An unavailable or failed graph lookup returns a coverage warning.
    Side effects:
    - Read-only graph lookup; no model invocation.
    """
    return _query("repository architecture " + " ".join(aspects or ["entry points packages modules routes"]), limit=20)


class SourceRange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: str = Field(min_length=1, max_length=1000)
    start_line: int = Field(ge=1)
    end_line: int = Field(ge=1)


@tool
def read_source_ranges_batch(ranges: list[SourceRange] = Field(min_length=1)) -> str:
    """Business purpose: Read a batch of pinned source windows for an investigation.

    Business rules:
    - Only explicit repository paths and ranges of up to 100 lines qualify; scratch and binary files do not.
    Execution flow:
    1. Validate coordinates and read each bounded window through the scoped backend and shared cache.
    Failure cases:
    - Invalid or unavailable ranges are marked individually; clipped text is explicitly labeled.
    Side effects:
    - Returns candidate text only; does not accept or cite evidence.
    """
    backend = current_repository_backend()

    def read_range(item: SourceRange) -> str:
        """Business purpose: Retrieve one candidate window from the pinned repository.
        Business rules:
        - Only bounded source coordinates in the active repository are available.
        Execution flow:
        1. Validate coordinates, then reuse or read the candidate.
        Failure cases:
        - Invalid, missing or timed-out ranges return an individual warning.
        Side effects:
        - Reads source and may cache its bounded candidate text.
        """
        path = item.path.removeprefix("/")
        count = item.end_line - item.start_line + 1
        if (backend is None or not 1 <= count <= 100 or "\\" in path
                or any(part in {"", ".", "..", ".lcsp", ".git"} for part in path.split("/"))
                or any(ord(char) < 32 for char in path)):
            return f"{item.path}: {_UNAVAILABLE}"

        def read():
            """Business purpose: Read candidate text for one pinned source window.

            Business rules:
            - Only UTF-8 source text is returned.
            Execution flow: 1. Read the exact window and mark any clipping.
            Failure cases:
            - Missing or binary content returns a coverage warning.
            Side effects:
            - Read-only retrieval.
            """
            try:
                result = backend.read("/" + path, offset=item.start_line - 1, limit=count)
            except (DockerSandboxError, TimeoutError, TimeoutExpired):
                return _UNAVAILABLE
            data = result.file_data or {}
            content = data.get("content")
            if result.error or data.get("encoding", "utf-8") != "utf-8" or not isinstance(content, str):
                return _UNAVAILABLE
            return content[:2500] + ("\n[truncated; narrow the range]" if len(content) > 2500 else "")

        excerpt = cached_investigation_read(
            ("source-range-v1", path, item.start_line, item.end_line), read, unavailable=_UNAVAILABLE,
        )
        return f"{path}:{item.start_line}-{item.end_line} (requested)\n{excerpt}"

    # Queue all windows, preserving the pinned dispatch context and input order.
    with ContextThreadPoolExecutor(max_workers=4) as executor:
        return "\n\n".join(executor.map(read_range, ranges))


@tool
def search_code_graph_batch(queries: list[SearchCodeGraphRequest] = Field(min_length=1)) -> str:
    """Business purpose: Search independent candidate graph queries in one tool call.

    Business rules:
    - Every query uses the active index and keeps its individual truncation marker.
    Execution flow:
    1. Schedule the batch across concurrent workers and return results in input order.
    Failure cases:
    - Unavailable queries retain their coverage warning.
    Side effects:
    - Read-only candidate retrieval.
    """
    # LangChain batches independent reads concurrently and returns them in input order.
    results = search_code_graph.batch([item.model_dump() for item in queries], config={"max_concurrency": 4})
    return "\n\n".join(
        f"{i}. " + result[:2800] + "\n[batch window ends here; use single search for more]"
        for i, result in enumerate(results, 1)
    )


@tool
def trace_call_paths_batch(targets: list[TraceCallPathRequest] = Field(min_length=1)) -> str:
    """Business purpose: Trace a batch of source-qualified symbols in one tool call.

    Business rules:
    - Returned static paths are candidate leads and preserve input order.
    Execution flow:
    1. Schedule the targets across concurrent workers and return results in input order.
    Failure cases:
    - Unresolved targets retain their coverage warning.
    Side effects:
    - Read-only candidate retrieval.
    """
    # LangChain batches independent reads concurrently and returns them in input order.
    results = trace_call_path.batch([item.model_dump() for item in targets], config={"max_concurrency": 4})
    return "\n\n".join(
        f"{i}. " + result[:2800] + "\n[batch window ends here; use single trace for more]"
        for i, result in enumerate(results, 1)
    )


# Stable public tool names are independent of the retrieval engine.
GRAPHIFY_GRAPH_TOOLS = [
    search_code_graph,
    trace_call_path,
    search_code_text,
    get_repository_architecture,
    read_source_ranges_batch,
    search_code_graph_batch,
    trace_call_paths_batch,
]
GRAPHIFY_GRAPH_GUIDANCE = (
    "Use Graphify for candidate source locations and static relationships, then "
    "native grep/read_file to verify exact source and counterevidence. Missing "
    "or truncated results never establish absence or runtime reachability."
)
