"""Graphify-backed repository tools; stable public tool names preserve existing traces."""
from __future__ import annotations

import json
from typing import Literal

from langchain.tools import tool
from pydantic import ConfigDict, Field

from tools.common.capabilities.platform.graphify_index import current_graphify_index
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


# Stable public tool names are independent of the retrieval engine.
GRAPHIFY_GRAPH_TOOLS = [
    search_code_graph,
    trace_call_path,
    search_code_text,
    get_repository_architecture,
]
GRAPHIFY_GRAPH_GUIDANCE = (
    "Use Graphify for candidate source locations and static relationships, then "
    "native grep/read_file to verify exact source and counterevidence. Missing "
    "or truncated results never establish absence or runtime reachability."
)
