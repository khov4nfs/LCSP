# LCSP-400 / LCSP-402 · Official Vietnamese Công báo XTRAREG Benchmark Report

- **Corpus:** `lcsp-402-vn-cong-bao-v1` (`manifest.json` SHA-256 `a98227492c327f3e3c34a931d39756a0e44affc9afccc95b52d3dcc583dd37b6`)
- **Jurisdiction / Scope:** `VN` / `UNIFIED_SYSTEM_RELEVANT` (aligned with LCSP-424 unified system-relevant obligations across development, deployment, and operation)
- **As-of Date:** `2026-11-28`
- **Source Fixture:** `deepagents/evals/fixtures/xtrareg_vn_cong_bao_v1_source.json` (30 verified nodes across `91-2025-QH15`, `134-2025-QH15`, `142-2026-ND-CP`, `05-2026-TT-BKHCN`)
- **Gold Fixture:** `deepagents/evals/fixtures/xtrareg_vn_cong_bao_v1_gold.json` (30 atomic obligations: 14 `DEV`, 16 `HOLDOUT`, including 3 `EXCLUDED` regulatory-authority duties; `adjudicationStatus: UNREVIEWED`, `reviewers: []`)
- **Independent Review Status:** `SEEDED_UNREVIEWED` (`reviewedEvidenceGate.status = BLOCKED`)
- **Live Paired Preparation vs Direct Draft:** `DEFERRED / NOT_EXECUTED` (consolidated into final research validation phase; no paid model calls without explicit authorization)

## Verification Summary

- `validate_xtrareg_source_admission(...)` passed with 0 errors.
- `validate_xtrareg_gold_dataset(...)` passed all structural, citation, split-isolation, and `DEVELOPMENT_ONLY` exclusion checks, returning only `["XTRAREG_GOLD_NOT_INDEPENDENTLY_REVIEWED"]` until independent legal expert review is completed.
- Historical GDPR diagnostic (`deepagents/evals/reports/xtrareg-gdpr-v1/report.md`) is preserved immutably as `SUPERSEDED_NON_ACCEPTANCE` and excluded from active legal scoring.

## Snapshot Boundary & Cross-Task Compatibility

- **Fixed Snapshot Boundary (`asOfDate = 2026-11-28`)**: Corpus admission pins documents against `2026-11-28` (`OFFICIAL_DOCUMENT_PROVENANCE` effective dates `<= 2026-11-28`). P14 benchmark cases do not yet enforce per-case temporal/transition applicability; provision-specific temporal review and material cross-references are carried into the consolidated final research validation phase.
- **P13 Compatibility (`cross_file_cases.json`)**: Code-only retrieval cases (`direct`..`hard_negative`) remain pure repository diagnostics without invented legal rules; the 8 `pilotCaseId`-linked controls (`CASE-21`..`CASE-28`) resolve to the rebound official Vietnamese P14 cases in `evals/fixtures/benchmark/cases.json` without duplicating the harness.
