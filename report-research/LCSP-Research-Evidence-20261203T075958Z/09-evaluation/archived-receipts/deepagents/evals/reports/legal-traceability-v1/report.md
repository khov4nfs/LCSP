# P06 Legal Requirements Traceability Report

- **Execution:** `OFFLINE_DIAGNOSTIC` (`mode=OFFLINE_DIAGNOSTIC`, `isSimulated=False`, `modelRoute=offline-diagnostic`, `promptEvidenceKind=PLANNED_PROMPT_FINGERPRINT`)
- **Corpus:** `vn-cong-bao-v1` (`2026-11-28.vn-cong-bao-v1`, `manifestSha256=a98227492c327f3e3c34a931d39756a0e44affc9afccc95b52d3dcc583dd37b6`)
- **Gates:** `acceptanceStatus=BLOCKED_OFFLINE_DIAGNOSTIC_ONLY` | `goldReviewPassed=False` | `simulatedGate=False` | `semanticAcceptancePassed=False` | `promotionAllowed=False`
- **Scope Note:** Controlled reduced-guidance ablation (planned prompt fingerprints in offline mode); actual production-baseline vs candidate LIVE comparison remains deferred.
- **Approval Limitation:** Caller-supplied --trusted-approved-dataset-sha256 verifies digest match only; independent human legal reviewer authentication remains out-of-band.
- **Pairs:** 36 total (18 DEV / 18 HOLDOUT)

| Strategy                 | Split     | Macro-F1 | Accuracy | Citation Validity | Confirmed Hard Neg | Tech Leakage | Ambig Confirmed | AC3 Passed |
| ------------------------ | --------- | -------- | -------- | ----------------- | ------------------ | ------------ | --------------- | ---------- |
| `SIMPLE_LEXICAL_MATCHER` | `DEV`     | 0.3152   | 0.4444   | 1.0000            | 4                  | 2            | 4               | `False`    |
| `SIMPLE_LEXICAL_MATCHER` | `HOLDOUT` | 0.1667   | 0.3333   | 1.0000            | 4                  | 4            | 4               | `False`    |
| `PROMPT_BASELINE_V1`     | `DEV`     | 0.3806   | 0.5000   | 1.0000            | 2                  | 2            | 4               | `False`    |
| `PROMPT_BASELINE_V1`     | `HOLDOUT` | 0.1876   | 0.2778   | 1.0000            | 4                  | 3            | 4               | `False`    |
| `PROMPT_TRACEABILITY_V2` | `DEV`     | 0.4583   | 0.6111   | 1.0000            | 2                  | 0            | 3               | `False`    |
| `PROMPT_TRACEABILITY_V2` | `HOLDOUT` | 0.3791   | 0.5000   | 1.0000            | 3                  | 0            | 4               | `False`    |
