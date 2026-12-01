# Prompt 10 — Assessment integration QA handoff (30/11/2026)

**Technical verdict: PASS for executed scoped suites; overall handoff: CONCERNS.** The dedicated canonical-read suite now passes. One A3 retention acceptance test remains deliberately skipped because its verdict writer is outside the approved scope. G-01..G-07 still require separate operational evidence. This report does not authorize production debit or automated reconciliation release.

## Scope and source state

- Reviewed the current Assessment work packages 1–9 and the Prompt 10 patch before submission. Prompt 9 is committed as `3146f1e97` on `refactor/LCSP-999-assessment-report-only`; this report records the Prompt 10 verification state before its PR lifecycle.
- This handoff records test evidence and review limits. It does not change the audit report or declare operational gates G-01..G-07 GREEN.
- Work-package source map: Prompt 1 ownership/rename (`assessment` commands and persistence); Prompt 2 Admin metadata (`assessment` controllers/loaders and contracts); Prompt 3 final report (`submit-assessment-final-report`, report loader/storage); Prompt 4 RBAC/audit (`platform/rbac`, assessment event appender); Prompt 5 worker correlation (`deepagents` runtime client); Prompt 6 export idempotency (`assessment-rule-audit`); Prompt 7 legal search (`search-pinned-legal-source`); Prompt 8 shared wallet/admission/recovery (`billing`, `deepagents`, contracts and migrations); Prompt 9 report-only refactor (see `assessment-prompt-9-refactor-progress.md`). This is a navigation map, not a claim that every historical file was modified in this run.

## Review findings and resolutions

| Finding | Root cause | Fix or disposition | Evidence |
| --- | --- | --- | --- |
| Owner guard hydrated foreign runtime before checking owner | `AssessmentHumanRequestSupport.requireOwner()` queried `Assessment` by ID, included runtime, then compared `ownerId` in process. | Query now includes both `id` and authenticated `ownerId`; existing masked 404 behavior remains. A focused query-shape test was RED (expected `findFirst`, zero calls) then GREEN. | `assessment-human-request-support.service.spec.ts`, focused Jest exit 1 → exit 0; combined Assessment/Billing/RBAC suite 968/968. |
| Old ASM-RBAC-02 label was misleading | An additional worker-preflight fail-closed test still carried `[RED][ASM-RBAC-02]`, although that contract was superseded by DENY-preservation. | Renamed the test to its actual worker preflight invariant; retained its expectation. The adjacent ASM-RBAC-02 DENY-preservation test remains. | RBAC preflight + owner-guard suites 15/15. |
| Three Phase D E2E fixtures received 402 instead of platform admission | They seeded `requestedBy: "SYSTEM"`, while production recognizes the canonical `RULE_SET_PREPARATION_SYSTEM_ACTOR`; the legacy alias was treated as an unfunded customer. | Replaced only those three fixture values with the shared contract constant; production admission logic was unchanged. | Six Billing E2E suites initially 3 failures; Phase D alone 25/25 and the six suites together 117 passed, one pre-existing skip. |
| Isolated canonical-read suite was rejected before running tests | Its hard-coded database name lacked the `_test` or `_e2e` suffix required by the dedicated-test-DB safety guard. | Changed the test target to `lcsp_canonical_read_isolation_e2e` and renamed only the disposable test database. The guard remains enabled. | Initial suite exit 1 at DB preflight; same suite then passed 3/3 on the exact isolated target. |

Independent security, code and edge-case review found no remaining demonstrated P0/P1 in the examined Assessment/RBAC/Prompt 9 seams. Prompt 9's PDF helper extraction and runtime-control DI binding passed review; the project still has broader application-layer Prisma coupling outside that narrow refactor.

## Contract and policy checks

- ASM-RBAC-01 uses durable audit fallback for ordinary read ALLOW; ASM-RBAC-02 retains DENY when audit fails. Worker preflight's separate fail-closed ALLOW rule remains intact.
- ASM-REPORT-01A/B/C/D are present as two-phase publish/replay and ACTIVE-only read tests. ASM-WORKER-01 remains withdrawn; the worker guard continues to use one configured API key. No new PBAC or organization authorization was found in Assessment production paths.
- The local `.env` currently has `MODEL_USAGE_DEBIT=SHADOW` and `PROVIDER_RECONCILIATION_AUTOMATED_RELEASE=ON`. This report did not change those settings or enable live debit. Operational authority and G-01..G-07 require their separate evidence; source/test GREEN here is not production enablement.

## Command receipts

| Gate | Result |
| --- | --- |
| Assessment + Billing + RBAC scoped Jest (`src/modules/assessment src/modules/billing src/platform/rbac`) | 119/119 suites, 968/968 tests passed, exit 0, after owner-scope fix. |
| Assessment E2E on disposable `127.0.0.1:55432/lcsp_api_test` | 5 suites passed, 28 tests passed; one suite with 3 tests intentionally skipped because it requires an isolated DB on port 55441. Exit 0. |
| Canonical-read E2E on isolated `127.0.0.1:55441/lcsp_canonical_read_isolation_e2e` | 1 suite, 3/3 tests passed after migration of the disposable DB; exit 0. |
| Billing/Assessment E2E on the same disposable DB | 6/6 suites passed, 117 tests passed, one existing A3 retention test skipped; exit 0. |
| Deepagents focused admission/recovery/assessment Python suites | 73 passed; exit 0. |
| Contracts Jest | 20/20 suites, 207/207 tests passed with watchman disabled; exit 0. |
| API typecheck and changed-file ESLint | Passed; exit 0. |
| `check:imports`, `check:business-logic-docs`, `test:business-logic-docs`, contract literal policy, `git diff --check` | Passed; exit 0. |
| `check:architecture` | Exit 0 with three pre-existing warnings in `compliance-rule-set`, outside Assessment. |
| Python syntax compilation for assessment, middleware, orchestration, preparation and tools | Passed; exit 0. |
| Graphify local AST update | Completed; ignored `graphify-out` remains outside the Git diff. |

The first Assessment Jest attempt failed under sandbox socket/Chromium restrictions. The same scoped tests passed with local socket/Chromium access. The first combined Billing E2E attempt exposed the three stale platform-actor fixtures; the unchanged six-suite command passed after fixture correction. Error logs from simulated transaction failures in billing tests are expected assertions, not failed suites.

## Exception register and remaining work

| ID | Status | Remaining action | Closure evidence |
| --- | --- | --- | --- |
| EX-A3-VERDICT | Deferred outside this hardening scope | Keep the verdict callback disabled and the existing test skipped. If the feature is commissioned later, agree on journal retention/delivery, add a production evaluator caller, and prove unique server-owned event-to-receipt-to-invocation causation including races. | Dedicated RED/GREEN E2E and retention decision; until then, confirmed usage remains `NOT_EVALUATED`. |
| EX-GATES | Open operational approval | Collect the G-01..G-07 evidence in the [completion plan](assessment-module-completion-plan-2026-11-28.md), including representative data, telemetry soak, deployment recovery/backup behavior, and owner sign-off. | Each gate has its required evidence and authority approval; only then consider production debit or automated release. |
| EX-ARCH | Existing warning outside this module | Resolve three `compliance-rule-set` architecture cycles in that module's own refactor. | `check:architecture` exits without those warnings. This is not an Assessment regression. |

- `assessment-canonical-read-isolation.e2e-spec.ts` remains opt-in and requires its own empty database at `127.0.0.1:55441/lcsp_canonical_read_isolation_e2e`. It passed on that isolated target, not on the shared test DB.
- `billing-admission.e2e-spec.ts` contains one pre-existing skipped A3 retention test for rule-authoring rejection journal causation. The [A3 causation specification](assessment-output-evaluation-causation-spec-2026-11-28.md) explicitly keeps the callback route and writer disabled: a worker-supplied event ID and a self-claimed verdict do not establish unique, durable evidence for a physical invocation. Retention and delivery semantics and a production evaluator caller remain unresolved. Keep `ModelOutputEvaluation` at `NOT_EVALUATED` unless a later approved implementation proves `DOMAIN_REJECTED` with a server-issued journal row, one settled receipt, and idempotent causation. Do not count the skipped test as passing coverage or open the writer as part of Prompt 10.
- G-01..G-07 and any live-debit or automated-release approval remain separate operational decisions. Migrations were applied only to the disposable canonical-read test database; no application deployment or live-wallet cutover was performed during Prompt 10.
- The Prompt 10 patch comprises the owner-scoped persistence read and regression test, the corrected RBAC test label, three Phase D fixture values, the canonical-read test target correction, and the lesson/checklist update. Git submission and merge state must be checked on the PR; this test report is not a deployment receipt.
