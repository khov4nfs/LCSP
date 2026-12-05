# LCSP-437 — Risk assessment foundation (draft)

Status: partial implementation; no approved production risk rubric or statutory classification.

## Verified boundary

The legacy legal classification specification is explicitly historical. The current V3/V4 final reports contain validated compliance decisions, accepted evidence, source pins and action priorities, but not an independently reviewed risk result. Priority HIGH is not risk HIGH.

This increment implements a shared read-only risk projection and a deterministic calculator for independently reviewed impact/exposure with a version-pinned matrix. No production rubric or reviewer authority is registered. Web and PDF explicitly show missing risk assessment rather than inferring risk from compliance, including all-compliant assessments. Immutable JSON artifacts, decision fingerprints, Python authoring/localization contracts and publication pipeline remain unchanged. The synthetic test matrix is not an approved legal or engineering policy.

## Invariants

- Statutory AI classification, engineering compliance severity and remediation priority are independent.
- Confirmed applicable non-compliant decisions alone can receive finding severity.
- An authorized server must reload independently accepted review records and an approved rubric. The pure calculator is not an authorization boundary.
- Review binds exact artifact, decision fingerprint, revision, source version and rule-set digest. Each rating binds the decision, direct legal locator/hash and accepted report evidence. Membership alone does not establish semantic support.
- Missing, stale, duplicate, unrelated or incomplete review data cannot establish low risk. Limited repository scope or incomplete reviews withhold aggregate while retaining known finding severity.
- Aggregate describes the assessed findings only; never infer whole-system risk or statutory classification from a rule count.

## Remaining implementation / release blockers

1. Verify operative Vietnamese legal categories and effective dates against approved chunks; independently review the engineering severity rubric, evidence requirements and aggregation/coverage policy.
2. Implement owner-scoped, audited risk-review/HITL records, secure reload and semantic validation before report publication. Bind to selected-rule coverage and multi-repository pins.
3. Version the persisted report schema and cross-runtime contracts, protect risk authority in localization, integrate with finalization transaction and verify immutable artifact hashes. Historical reports remain unchanged.
4. Display actual per-finding/aggregate severity, rationale, legal basis, limitations and evidence consistently in Web/PDF/JSON. Replace the existing compliance-only remediation priority with an independently reviewed policy.
5. Extend V4 multi-repository, all-N/A, reviewer authorization, localization, browser/PDF and full runtime/eval coverage; attach a real report and exact-head CI/E2E evidence.

## Verification

Reader regression tests cover absent review, distinct severity using a synthetic matrix, reproducibility, stale/duplicate/unrelated or missing evidence and partial scope. PDF characterization checks historical absence. These tests require execution in the repository environment before review; no production evaluation is claimed.
