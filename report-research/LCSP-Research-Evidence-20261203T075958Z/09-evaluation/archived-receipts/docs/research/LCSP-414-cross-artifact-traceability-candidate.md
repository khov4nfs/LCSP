# LCSP-414 S01 — Cross-artifact traceability candidate

Use the existing native Root and P14 trace; no Evidence Graph, new production schema, or authority changes. Registered EN/VI Root and Researcher guidance now distinguishes reachable code, config override, documentation, actual deployment and contradictory evidence. Root alone cites and decides.

Three synthetic software controls reuse the official Vietnamese marking case and corpus admission: consistent documentation/config, contradictory configuration/documentation, and missing actual deployment evidence. They are TECHNICAL_CONTROL and seeded lifecycle expectations, not reviewed legal labels. The script is intentionally a mechanical linkage exercise, not a reproduction of RegCheck or proof of legal compliance.

Run from deepagents:
```sh
uv run pytest tests/test_cross_artifact_s01.py tests/test_evals_benchmark.py -v
uv run python -m evals.legal_reasoning.cross_artifact --output-dir evals/reports/s01-candidate --trials 3
```
P14 emits immutable manifests, trials and traces; the S01 report distinguishes collected versus finding-linked code/config/doc, validates source and rule pins and repository spans, reports missing/invalid links and unresolved observations. Native run and scoped tests have not yet been executed. Existing UI source-evidence-detail and finding-result-detail tests were inspected, not run. No UI/API permission changes; actual tenant and snapshot navigation E2E remain required.

AC1 partial: mechanical fixture and linkage implementation; semantic reconciliation and real HITL still require reviewed executions. AC2 partial: provenance checks reuse P14; actual API tenant authorization and UI source navigation not demonstrated. AC3 partial: report implementation, not measured before/after. P15 official review overlays are empty at the inspected base. Freeze independent gold, exact source closure, repository/model/prompt/skill versions and run paired actual trials under authorized budgets; report coverage, validity, unresolved facts, errors and costs, including negative results. No legal quality or production acceptance claim.
