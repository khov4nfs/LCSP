"""Where a repository search pointed, read from the search tool's own output."""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any

# Mirrors ASSESSMENT_DOMAIN_LIMITS.MAX_COVERAGE_MATCHES_PER_QUERY in packages/contracts.
MAX_MATCHES_PER_SEARCH = 10
# Hits this close belong to one excerpt; a span longer than this is cut to its first line.
_MERGE_GAP = 3
_MAX_HIT_SPAN = 20
_GRAPH_SEARCH_TOOLS = {"search_code_text", "search_code_graph"}
_TABLE_HEADER = re.compile(r"^\w+: \d+\s+\(cols: ([^)]+)\)\s*$")
_CELL = re.compile(r'"(?:\\.|[^"\\])*"|\S+')
_CONTENT_HIT = re.compile(r"^\s+(\d+): ")
_COUNT_LINE = re.compile(r"^(/.+): \d+$")
_RANGE = re.compile(r"^(\d+)(?:-(\d+))?$")


def _grep_locations(mode: str, lines: list[str]) -> list[dict[str, Any]]:
    """Business purpose: Turn grep output into the files and lines it matched.

    Business rules:
    - Only the content mode names line numbers; the other modes name files.
    - Hits a few lines apart become one range so one excerpt shows them together.

    Execution flow:
    1. For file and count modes keep each virtual path.
    2. For content mode follow the file headers and group their numbered lines.

    Failure cases:
    - Lines in another shape, such as notes or "No matches found", are skipped.

    Side effects:
    - Pure parsing of the tool's in-memory text.
    """
    if mode != "content":
        found = []
        for line in lines:
            counted = _COUNT_LINE.match(line)
            if mode == "count" and counted:
                found.append({"path": counted.group(1)})
            elif mode == "files_with_matches" and line.startswith("/"):
                found.append({"path": line})
        return found
    found, path = [], None
    for line in lines:
        if line.startswith("/") and line.endswith(":"):
            path = line[:-1]
            continue
        hit = _CONTENT_HIT.match(line)
        if not hit or path is None:
            continue
        number = int(hit.group(1))
        last = found[-1] if found else None
        if last and last["path"] == path and number - last["endLine"] <= _MERGE_GAP \
                and number - last["startLine"] < _MAX_HIT_SPAN:
            last["endLine"] = number
        else:
            found.append({"path": path, "startLine": number, "endLine": number})
    return found


def _table_locations(lines: list[str]) -> list[dict[str, Any]]:
    """Business purpose: Turn a code-graph search table into the files and lines it matched.

    Business rules:
    - Column positions come from each table's own header; only tables naming a file give locations.
    - Matched line numbers are preferred over the surrounding symbol span.

    Execution flow:
    1. Read the column names from a table header.
    2. Read each indented row, including quoted names with spaces.

    Failure cases:
    - Rows without a file or a line range are skipped.

    Side effects:
    - Pure parsing of the tool's in-memory text.
    """
    found: list[dict[str, Any]] = []
    columns: list[str] = []
    for line in lines:
        header = _TABLE_HEADER.match(line)
        if header:
            columns = header.group(1).split()
            continue
        if not columns or not line.startswith("  "):
            columns = []
            continue
        cells = dict(zip(columns, (cell.strip('"') for cell in _CELL.findall(line))))
        path = cells.get("file")
        if not path:
            continue
        # Text search reports the matched line numbers; graph search only the symbol's span.
        hits = [int(value) for value in cells.get("matches", "").split(";") if value.isdigit()]
        span = _RANGE.match(cells.get("lines", ""))
        if hits:
            start, end = min(hits), max(hits)
            if end - start >= _MAX_HIT_SPAN:
                end = start
        elif span:
            start, end = int(span.group(1)), int(span.group(2) or span.group(1))
        else:
            continue
        if start >= 1 and end >= start:
            found.append({"path": path, "startLine": start, "endLine": end})
    return found



def _graphify_locations(lines: list[str]) -> list[dict[str, Any]]:
    """Business purpose: Present Graphify search locations as navigation leads.

    Business rules:
    - Accept only the pinned source layout; reject runtime metadata and unsafe paths.
    - Only a complete NODE line with an explicit positive source line yields a location.
    Execution flow:
    1. Parse Graphify's source and location fields.
    2. Normalize sandbox source roots to repository-relative paths and return bounded spans.
    Failure cases:
    - Unrecognized or unsafe coordinates are omitted, not invented.
    Side effects:
    - Parses candidate metadata only; does not mint accepted evidence.
    """
    found = []
    for line in lines:
        match = re.fullmatch(r"NODE .+? \[src=(.*?) loc=L?(\d+)(?:-L?(\d+))? community=.*\]", line)
        if not match:
            continue
        path, start, end = match.groups()
        for prefix in ("/workspace/repository/", "/workspace/repositories/"):
            if path.startswith(prefix):
                path = path[len(prefix):]
                break
        if (not path or path.startswith("/") or "\\" in path
                or any(part in {"", ".", "..", ".lcsp", ".git"} for part in path.split("/"))
                or any(ord(c) < 32 for c in path)):
            continue
        first, last = int(start), int(end or start)
        if 0 < first <= last:
            found.append({"path": path, "startLine": first, "endLine": last})
    return found


def match_locations(tool: str, args: Mapping[str, Any], output: str) -> list[dict[str, Any]]:
    """Business purpose: Remember which files and lines a search pointed at, so a customer can later read the code behind it.

    Business rules:
    - Only text and symbol searches name places in code; listings, traces and architecture summaries record none.
    - Locations come from the tool's own output, never from what the model says it found.
    - Only the path and line numbers are kept, never the source text.

    Execution flow:
    1. Parse the grep or code-graph output format into locations.
    2. Drop repeats and keep the first bounded number in the order the tool returned them.

    Failure cases:
    - Errors, empty results and unrecognized output record no location.

    Side effects:
    - Pure parsing of in-memory text.
    """
    lines = output.splitlines()
    if tool == "grep":
        found = _grep_locations(str(args.get("output_mode") or "files_with_matches"), lines)
    elif tool == "search_code_graph" and "Graphify status: CANDIDATES" in lines:
        found = _graphify_locations(lines)
    elif tool in _GRAPH_SEARCH_TOOLS:
        found = _table_locations(lines)
    else:
        return []
    unique = {(item["path"], item.get("startLine"), item.get("endLine")): item for item in found}
    return list(unique.values())[:MAX_MATCHES_PER_SEARCH]
