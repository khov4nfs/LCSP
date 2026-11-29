# LCSP P16 · LegalBench-RAG Vietnamese Legal Retrieval Report

- **Corpus:** `lcsp-402-vn-cong-bao-v1` (`2026-11-28.vn-cong-bao-v1`, manifest `a98227492c327f3e3c34a931d39756a0e44affc9afccc95b52d3dcc583dd37b6`)
- **Gold Status:** `SEEDED_UNREVIEWED` (`BLOCKED_UNREVIEWED_GOLD`)
- **Queries:** 34 (`DEV=16`, `HOLDOUT=18`)
- **Product Baseline Measured:** `PRODUCT_SEARCH_PINNED_LEGAL_SOURCE` (replaying `apps/api/src/modules/assessment/application/queries/search-pinned-legal-source/search-pinned-legal-source.handler.ts`)

## HOLDOUT Comparison (@5, Citation-Valid Grounded Metrics)

| Strategy | Role | Recall@5 | Precision@5 | Span Union@5 | Validity@5 | Mean Context Chars@5 |
|---|---|---:|---:|---:|---:|---:|
| `PRODUCT_SEARCH_PINNED_LEGAL_SOURCE` | PRODUCT_BASELINE | 0.2222 | 0.1944 | 0.1444 | 0.7222 | 455.2 |
| `BASELINE_ARTICLE_BM25` | EXPERIMENTAL_COMPARATOR | 0.5 | 0.1111 | 0.5 | 1.0 | 23953.4 |
| `CLAUSE_LEADIN_BM25_V2` | EXPERIMENTAL_CANDIDATE | 0.7222 | 0.2 | 0.6871 | 1.0 | 2020.4 |
