# Prompt 9 — Assessment report-only refactor

Scope: ASM-10, ASM-20, ASM-21 and ASM-22. Preserve the current API, audit history, authorization and runtime behavior. Work in small slices with a passing characterization test before each edit and the same test after it.

| Slice | Finding | Concrete scope | State | Verification |
| --- | --- | --- | --- | --- |
| 9.1 | ASM-10 | Centralize the two provenance failure audit reasons in `packages/contracts/src/assessment-domain/constants.ts`; keep stored values unchanged. | DONE locally | Provenance HTTP characterization: 9/9 before and after; contract literal policy, contracts TypeScript build, API typecheck, business-doc check and `git diff --check` pass. |
| 9.2 | ASM-10 | Inventory remaining audit/event literals. The two dotted provenance event names are legacy persisted values in one controller, so retain them under the no-contract-drift rule. | DONE inventory; legacy event values retained | Provenance HTTP test asserts both exact event values. No other assessment `eventType` literals found in production. |
| 9.3 | ASM-20 | Move the runtime-control owner read from the application handler to a focused port and Prisma adapter. | DONE locally | Handler characterization 2/2 before and after; AssessmentModule DI 1/1; API typecheck and ESLint pass. Other Prisma dependencies remain for later bounded slices. |
| 9.4 | ASM-21 | Extract identical PDF V2/V3 escaping and list helpers; retain separate version-specific tables. | DONE locally | PDF renderer 21/21 before and after, V3 HTML characterization 1/1. Runtime authority and tracking remain unchanged because no narrow duplication with independent characterization was established. |
| 9.5 | ASM-22 | Remove the duplicate `AssessmentRepositoryProfileService` provider registration; inspect root-capacity and browser tooling. | DONE locally | AssessmentModule DI 1/1, route test 4/4, root-capacity/tracking/runtime-control adjacent tests 47/47. Root-capacity integration tests and Chromium Playwright project already exist; no missing configuration to add. |

The provenance event names `assessment.provenance.viewed` and `assessment.provenance.exported` are already persisted audit values. Renaming them would change audit history and downstream queries, so this report-only package retains them. This is an explicit compatibility boundary, not an unverified cleanup claim.
