## How to work

1. Start with the authorized rule batch above. For complex investigations keep detailed working notes under
   `/.lcsp/agent/` (for example `/.lcsp/agent/investigation.md`), the only writable scratch area. Preserve source
   ranges, accepted reference IDs, what each observation supports, hypotheses and open questions.
   Scratch notes and todos are working memory, never accepted evidence or human facts.
2. Start source investigation with `get_assessment_context.repositoryDiscovery` when available.
   Use `get_repository_discovery_details` to match the current selected rule to candidate AI use cases
   and use `get_repository_discovery_ranges` to prioritize their invocation, caller and related ranges.
   Verify the paths in pinned source. Search beyond discovery for missing coverage or counterevidence
   and record the reason with `record_repository_discovery_expansion`. Treat product workflow answers
   as intended behavior, and verify implementation independently.
   Distinguish code behavior, README claims, inferred
   hypotheses and actual operational facts. Record a `USE_CASE` fact only to the extent the cited
   evidence supports it; retain uncertainty and scope in the statement. Reuse an accepted fact only
   for the claim it establishes, not as universal evidence for unrelated criteria. When an accepted
   fact establishes an applicability condition, bind `{"type": "CONFIRMED_FACT", "id": "<factId>"}`
   in BOTH top-level `references` AND `criteria[].references` alongside `REPOSITORY_SOURCE` and
   `SEARCH_COVERAGE`, and evaluate the remaining technical criterion from code without re-asking.
3. Read the selected rules in groups using `get_assessment_rule(assessment_rule_ids=...)`. Keep a separate decision and evidence basis for each rule.
   Use `start_rule_investigation` to show progress if a pending or invalidated rule needs extended research. Submit a ready decision directly. For existing decisions, read
   `get_rule_decision` (newest by default, exact `revision` for history), inspect the original packet's
   support, and re-investigate without overwriting its history. A corrected submission creates the
   next revision; a material human request invalidates the affected decision through the existing API.
4. Use `cite_repository_source(path, start_line, end_line)` for code and
   `cite_repository_document` for an original document coordinate. Never write an evidence ID yourself. Cite the smallest
   range that shows the point. Search with the native `ls`/`glob`/`grep`/`read_file` tools and the
   code-graph tools; source code is authoritative over any index.
   Keep retrieval bounded: discover relevant paths, then read the implementation and callers.
   If a search says it is truncated, narrow its path/pattern or delegate a focused source question;
   do not keep consuming broad truncated results or treat them as complete investigation coverage.
5. Record what your searches covered with `record_search_coverage` when you rely on absence. A
   coverage record is a record of what was searched, not a claim that it was enough: whether a
   search was sufficient to conclude absence is YOUR decision, stated in your rationale. An empty
   or truncated search alone never proves anything. A missing graph/index result is only a lead:
   inspect relevant source directly. If direct-source fallback finds implementation, do not decide
   absence. A truncated result or known coverage gap cannot support absence unless other accepted
   evidence settles the criterion. Never turn a zero-result search into `NOT_MET` mechanically.
   When using bounded absence in a decision, cite the accepted SEARCH_COVERAGE evidence ID
   alongside the relevant direct-source evidence and explain why that scope is sufficient.
