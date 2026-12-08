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

## Increment 2 — statutory precedence and artifact availability

The [policy candidate](./lcsp-437-risk-policy-candidate.md) records the official legal sources and proposed engineering rubric. The shared classifier is a pure reviewed-predicate calculation, not a production risk authority. New V3/V4 artifacts now persist a server-owned explicit `NOT_ASSESSED` risk snapshot; the strict schema rejects a claimed assessed level. Legacy immutable bytes and matching BUILDING hashes are preserved. Existing Web/PDF projections show the same missing-authority status. The new candidate corpus has 12 executable predicate cases and is separately digest-pinned in the Harness production inventory, with promotion explicitly disabled. Root final-report tool guidance preserves the native HITL fact boundary and prohibits speculative risk conclusions. A dedicated risk-review HITL task, catalogue-row evaluation, independently approved rubric, actual persisted risk levels and live comparative validation remain open. No release approval is implied.

## Increment 3 — agent-driven automatic risk, 2026-12-05

The owner authorized automatic application of the engineering rubric and agent reasoning without manual risk approval. Root performs a dedicated pre-finalization reasoning pass using current accepted evidence, asks native HITL only for indispensable externally supplied facts with valid existing rule anchors, and submits separate impact/exposure proposals. Server-owned computation binds the exact rule/decision and accepted evidence, applies the fixed matrix and persists the result in the immutable report. Unsupported basis remains UNKNOWN; historical report bytes are unchanged. Web/PDF render the stored/reproduced severity and rationale. This is an agent estimate with mechanically checked provenance, not independently verified semantic judgment or statutory certification.

The new candidate HITL protocol contains eight scenario expectations, including zero new questions for sufficient evidence, reuse after resume, an indispensable material external question, and unresolved risk with no valid anchor. It is registered separately from existing reviewed gold; native tool transport tests check both risk proposal and explicit null without asking for approval. No actual comparative model execution or semantic gain is claimed.

Remaining: wire statutory catalogue classification to authenticated system-specific source/evidence predicates and report persistence; independently measure the risk/HITL reasoning on actual native Root executions (including comparative Harness² probes); confirm exact-head CI and full E2E output. Pre-finalization risk reasoning is instruction-guided with existing native HITL, not a separately enforced lifecycle state. Remediation priority is still separate and unchanged. The previous increments above record the historical implementation boundary, not the current approval requirement.

## Increment 4 — mandatory durable risk phase

The independent business phase is persisted on AssessmentCase, not an additional worker-control enum. ACTIVE remains the native HITL/pause/resume execution state. For full-rule-set assessment, the first successful completion-gate call persists STARTED and returns RISK_ASSESSMENT_REQUIRED plus a snapshot-bound token. The second call must supply the exact current token, every confirmed non-compliant finding and a statutory predicate packet. Only COMPLETED can enter FINALIZING. Changed case revision or accepted decision/evidence invalidates the prior phase. Selected-only audit completion is unchanged. A migration-only marker preserves existing FINALIZING cases; new publication cannot use a missing phase. Existing immutable artifacts remain unchanged.

The server reloads the admitted official originals and effective pinned legal chunks, normalizes evidence-bound statutory predicates, calculates statutory precedence and persists classification separately from finding severity. Report publication rechecks legal authority and reproduces the persisted finding levels. JSON/Web/PDF carry the result, including UNKNOWN and NOT_APPLICABLE. This is agent-driven analysis with mechanical source binding, not an independent semantic legal certification. Classification currently uses evidence reachable through accepted decisions; evidence outside that report closure is not automatically promoted.

Regression coverage includes gate entry, stale token after case revision, explicit unresolved statutory outcome, Python transport, legacy read compatibility and report integrity. Exact-head CI and real browser/E2E output remain necessary.
