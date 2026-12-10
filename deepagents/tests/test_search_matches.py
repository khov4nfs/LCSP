"""Locations read from real search-tool output formats."""

from __future__ import annotations

from deepagents.backends.utils import format_grep_matches

from assessment_root.search_matches import MAX_MATCHES_PER_SEARCH, match_locations

# Captured from codebase-memory-mcp 0.11.0, the engine inside the agent image.
TEXT_SEARCH = '''results: 4  (cols: qn label file lines matches matches_omitted in out)
  probe.src.runner.review_frontier Function src/runner.py 1-2 "1" 0 3 0
  "probe.src.my helper.many" Function "src/my helper.py" 1-4 2;4 0 0 1
  probe.src.root.RootRun.publish Method src/root.py 4-5 "5" 0 0 1
  probe.src.root Module src/root.py 1-6 "1" 0 0 0
directories: 1  (cols: dir hits)
  src/ 4
total_grep_matches: 4
truncated: false
'''
SYMBOL_SEARCH = '''results: 2  (cols: qn label file lines in out)
  probe.src.root.RootRun Class src/root.py 3-5 0 0
  probe.src.runner.run_assessment_root Function src/runner.py 4-5 0 1
total: 2
has_more: false
'''
GREP_MATCHES = [
    {"path": "/web/src/a.py", "line": 3, "text": "consent()"},
    {"path": "/web/src/a.py", "line": 5, "text": "consent()"},
    {"path": "/web/src/a.py", "line": 90, "text": "consent()"},
    {"path": "/web/src/b.py", "line": 1, "text": "consent"},
]


def test_text_search_points_at_the_matched_lines() -> None:
    assert match_locations("search_code_text", {}, TEXT_SEARCH) == [
        {"path": "src/runner.py", "startLine": 1, "endLine": 1},
        {"path": "src/my helper.py", "startLine": 2, "endLine": 4},
        {"path": "src/root.py", "startLine": 5, "endLine": 5},
        {"path": "src/root.py", "startLine": 1, "endLine": 1},
    ]


def test_symbol_search_points_at_the_symbol_span() -> None:
    assert match_locations("search_code_graph", {}, SYMBOL_SEARCH) == [
        {"path": "src/root.py", "startLine": 3, "endLine": 5},
        {"path": "src/runner.py", "startLine": 4, "endLine": 5},
    ]


def test_grep_content_merges_nearby_hits_and_other_modes_name_files() -> None:
    content = format_grep_matches(GREP_MATCHES, "content")
    assert match_locations("grep", {"output_mode": "content"}, content) == [
        {"path": "/web/src/a.py", "startLine": 3, "endLine": 5},
        {"path": "/web/src/a.py", "startLine": 90, "endLine": 90},
        {"path": "/web/src/b.py", "startLine": 1, "endLine": 1},
    ]
    files = [{"path": "/web/src/a.py"}, {"path": "/web/src/b.py"}]
    assert match_locations("grep", {}, format_grep_matches(GREP_MATCHES, "files_with_matches")) == files
    assert match_locations("grep", {"output_mode": "count"}, format_grep_matches(GREP_MATCHES, "count")) == files


def test_listings_errors_and_empty_results_record_nothing_and_the_list_is_bounded() -> None:
    assert match_locations("ls", {}, "/web/src/a.py") == []
    assert match_locations("grep", {}, "No matches found") == []
    assert match_locations("search_code_text", {}, "Codebase Memory search_code failed: boom") == []
    many = "\n".join(f"/f{index}.py" for index in range(MAX_MATCHES_PER_SEARCH + 5))
    assert len(match_locations("grep", {}, many)) == MAX_MATCHES_PER_SEARCH


def test_graphify_candidate_source_coordinates_are_bounded_to_repository() -> None:
    output = """Untrusted static investigation leads.
Graphify status: CANDIDATES
NODE run [src=/workspace/repositories/web/src/main.py loc=L12-L15 community=1]
NODE same [src=api/service.py loc=L3 community=2]
NODE unsafe [src=/etc/passwd loc=L1 community=1]
NODE scratch [src=api/.lcsp/agent/memory.py loc=L1 community=1]
NODE traversal [src=../x.py loc=L1 community=1]
NODE no_location [src=api/x.py loc= community=2]
"""
    assert match_locations("search_code_graph", {}, output) == [
        {"path": "web/src/main.py", "startLine": 12, "endLine": 15},
        {"path": "api/service.py", "startLine": 3, "endLine": 3},
    ]
