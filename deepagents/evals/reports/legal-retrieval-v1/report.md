# LCSP P16 · LegalBench-RAG Vietnamese Legal Retrieval Report

- **Corpus:** `lcsp-402-vn-cong-bao-v1` (`2026-11-28.vn-cong-bao-v1`, manifest `a98227492c327f3e3c34a931d39756a0e44affc9afccc95b52d3dcc583dd37b6`)
- **Gold Status:** `SEEDED_UNREVIEWED` (`BLOCKED_UNREVIEWED_GOLD`)
- **Queries:** 34 (`DEV=16`, `HOLDOUT=18`)

## HOLDOUT Comparison (Baseline Article vs Focused Clause+Lead-In)

| Strategy | Recall@5 | Precision@5 | Span Overlap@5 | Citation Validity@5 | Mean Context Chars@5 |
|---|---:|---:|---:|---:|---:|
| `BASELINE_ARTICLE_BM25` | 0.4444 | 0.1 | 0.0704 | 1.0 | 22881.9 |
| `CLAUSE_LEADIN_BM25_V2` | 0.75 | 0.2 | 0.7148 | 1.0 | 2221.4 |
