# LCSP P16 · LegalBench-RAG Vietnamese Legal Retrieval Report

- **Corpus:** `vn-cong-bao-v1` (`2026-11-28.vn-cong-bao-v1`, manifest `a98227492c327f3e3c34a931d39756a0e44affc9afccc95b52d3dcc583dd37b6`)
- **Gold Status:** `SEEDED_UNREVIEWED` (`BLOCKED_UNREVIEWED_GOLD`)
- **Queries:** 34 (`DEV=16`, `HOLDOUT=18`)
- **Product Proxy Measured:** `PRODUCT_SEARCH_PINNED_LEGAL_SOURCE` (offline keyword proxy of `apps/api/src/modules/assessment/application/queries/search-pinned-legal-source/search-pinned-legal-source.handler.ts`, not full Preparation/Audit retrieval)

## HOLDOUT Comparison (@5, Citation-Valid Grounded Metrics)

| Strategy                             | Role                         | Hit Recall@5 | Full-Span Recall@5 | Precision@5 | Span Union@5 | Valid/Returned@5 | No-Result@5 | Mean Chars@5 |
| ------------------------------------ | ---------------------------- | -----------: | -----------------: | ----------: | -----------: | ---------------: | ----------: | -----------: |
| `PRODUCT_SEARCH_PINNED_LEGAL_SOURCE` | OFFLINE_KEYWORD_SEARCH_PROXY |       0.2222 |                0.0 |      0.1944 |       0.1564 |              1.0 |      0.2778 |        455.2 |
| `BASELINE_ARTICLE_BM25`              | EXPERIMENTAL_COMPARATOR      |       0.6389 |             0.6389 |      0.1444 |       0.6389 |              1.0 |         0.0 |      23953.4 |
| `CLAUSE_LEADIN_BM25_V2`              | EXPERIMENTAL_CANDIDATE       |       0.7222 |             0.7222 |      0.2222 |       0.7222 |              1.0 |         0.0 |       2020.4 |
