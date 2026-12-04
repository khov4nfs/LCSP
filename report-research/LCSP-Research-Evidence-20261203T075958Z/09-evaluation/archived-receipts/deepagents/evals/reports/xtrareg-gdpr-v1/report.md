# [SUPERSEDED · ARCHIVED DIAGNOSTIC] XTRAREG GDPR diagnostic evaluation

> **Status:** `SUPERSEDED_NON_ACCEPTANCE` (Archived scorer diagnostic only; NOT valid LCSP legal evidence).
> Per the 2026-11-28 LCSP normative authority decision, GDPR/foreign legislation is excluded from active legal benchmarks and acceptance. Active P05/LCSP-400/LCSP-402 legal evaluation uses `deepagents/evals/fixtures/xtrareg_vn_cong_bao_v1_source.json` and `xtrareg_vn_cong_bao_v1_gold.json` backed by `lcsp-402-vn-cong-bao-v1`.

The pinned synthetic fixture contains 25 source nodes and 30 annotations (14 DEV and 16 HOLDOUT). Its approval status is `SYNTHETIC_NOT_REVIEWED`. Reviewer IDs and adjudication fields are fixture values. The fixture exercises scorer behavior offline.

The scorer reports obligation coverage, citation checks, duplicates, and structural Claim → LegalRequirement → AssessmentRule checks. It uses token similarity for candidate alignment and exact comparisons for diagnostic scoring. Differences in action, applicability, exceptions, or citations require review. A diagnostic score does not establish legal equivalence.

`matchedAssessableToRulesRate` divides complete structural chains by matched assessable gold obligations. `endToEndAssessableRuleCoverage` uses all assessable gold obligations, including extraction misses. `citationIntegrityRate` measures valid citations among scoped predictions. `semanticGroundingRate` is `null` pending independent review. `groundingReviewRequiredCount` counts predictions with valid citations that still need that review.

For V1 readers, `requirementsToRulesRate` and `expectedAssessableRules` retain the matched basis. `groundingRate` and `groundingRateDelta` retain their citation-integrity basis. The explicit metrics return `null` when their denominator is empty.

Run the diagnostic from `deepagents/` with `python -m rule_set_preparation.eval_cli --xtrareg-gold GOLD.json --xtrareg-source SOURCE.json --xtrareg-candidate PREPARATION.json --xtrareg-direct-draft DIRECT_DRAFT.json`. The report records SHA-256 digests of the bytes scored. Exit code 2 and `reviewedEvidenceGate.status=BLOCKED` indicate that release acceptance is unavailable.

Semantic quality and gain remain unevaluated. The [Vietnamese Công báo corpus](../../corpora/lcsp-402-vn-cong-bao-v1/README.md) records the pinned source PDFs and offline parser verification for LCSP-402. Research acceptance requires independently reviewed gold and frozen outputs and paired execution manifests from both workflows on the same holdout.
