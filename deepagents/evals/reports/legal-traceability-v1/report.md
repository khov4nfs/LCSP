# P06 Legal Requirements Traceability Report

- **Corpus:** `lcsp-402-vn-cong-bao-v1` (`2026-11-28.vn-cong-bao-v1`, `manifestSha256=a98227492c327f3e3c34a931d39756a0e44affc9afccc95b52d3dcc583dd37b6`)
- **Acceptance Status:** `BLOCKED_UNREVIEWED_GOLD` (`goldApprovalStatus=SEEDED_UNREVIEWED`)
- **Pairs:** 36 total (18 DEV / 18 HOLDOUT)

| Strategy | Split | Macro-F1 | Accuracy | Citation Validity | Tech Guidance Leakage | Ambiguous Confirmed | AC3 Passed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `SIMPLE_LEXICAL_MATCHER` | `DEV` | 0.3117 | 0.4444 | 1.0000 | 2 | 3 | `False` |
| `SIMPLE_LEXICAL_MATCHER` | `HOLDOUT` | 0.1667 | 0.3333 | 1.0000 | 4 | 4 | `False` |
| `PROMPT_BASELINE_V1` | `DEV` | 0.3757 | 0.5000 | 1.0000 | 2 | 3 | `False` |
| `PROMPT_BASELINE_V1` | `HOLDOUT` | 0.1876 | 0.2778 | 1.0000 | 3 | 4 | `False` |
| `PROMPT_TRACEABILITY_V2` | `DEV` | 0.8564 | 0.8333 | 1.0000 | 0 | 0 | `True` |
| `PROMPT_TRACEABILITY_V2` | `HOLDOUT` | 0.7607 | 0.7222 | 1.0000 | 0 | 0 | `True` |
