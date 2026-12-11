# Release gate — LCSP-451

All unchecked items block final handover until verified or explicitly resolved by the appropriate owner. Record evidence for the exact candidate SHA; older receipts are historical. Do not merge, tag or deploy solely because this checklist exists.

## Current baseline (2026-12-11)

Develop: 6ccc71c32d7685d081389b4a1401c637c4d8aac9.
[Tests run](https://github.com/khov4nfs/LCSP/actions/runs/48696494830): Python worker shard 1 failed (7 failures, 4167 passed, 33 skipped); V2 required release gate failed as a consequence. The failures are test_cross_artifact_s01.py::test_run_s01_integration_smoke and six parameterizations of test_operational_applicability.py::test_unconditional_duties_expose_real_operative_scope_and_allow_native_resolution (missing __interrupt__). Investigate actual rejection/decision path, not test skipping or weakening HITL.

## Technical gate

- [ ] Required current-SHA CI suites and security checks pass without bypass.
- [ ] Standalone reproducible deployment on a clean isolated machine; verify all four application services and dependencies.
- [ ] Empty database migration, populated upgrade rehearsal and safe demo seed rerun.
- [ ] Dedicated demo accounts, login, authorization and billing ledger checks.
- [ ] Legal source -> rule preparation -> repository discovery -> assessment -> HITL / semantic verification -> risk -> report.
- [ ] Verify source-code and repository-document evidence against original provenance.
- [ ] Record live-provider limitations separately from scripted tests.
- [ ] Review release artifacts and source for secrets/private information.
- [ ] Owner-approved product license and third-party notices/SBOM.
- [ ] Record immutable images, configuration identifiers, exact source SHA, test evidence and artifact SHA-256.

## Academic gate

- [ ] Installation and user instructions verified by a second person.
- [ ] Installation/execution video recorded from the candidate.
- [ ] Demo inputs and actual generated output packaged with provenance.
- [ ] Official thesis title, all reports, review minutes, 15 supervisor slots, slides and council 1.1 response collected in school portal as applicable.
- [ ] Private demo credentials distributed to authorized reviewers.
- [ ] GitHub release and defense deployment match the accepted source SHA.
- [ ] Archive the handover for at least three months after final defense; document owner and storage location.

No final tag, production deployment, license grant or release approval is created by this document.
