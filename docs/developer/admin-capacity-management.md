# Admin assessment processing capacity (SRS 3.16.1, follow-up to LCSP-393)

## Frame → route

| Figma frame | Node | Route / state |
| --- | --- | --- |
| SRS state / 117 · Capacity change confirmation | 1970:18926 | `/admin/tracking/capacity`, step `CONFIRM` |
| SRS state / 117 · Capacity updated | 1970:19180 | `/admin/tracking/capacity`, step `RECORDED` |
| Data-first / SRS 117 (configuration) | 1970:19134 | `/admin/tracking/capacity`, step `EDIT` |

Entry point: "Manage capacity" button on `/admin/tracking` (Operations). The Operations sidebar item stays active on the sub-route.

## Component mapping

| Logical name | Code |
| --- | --- |
| CapacitySummary | `features/admin/components/molecules/capacity-summary.tsx` |
| CapacityConfigForm | `.../molecules/capacity-config-form.tsx` (react-hook-form context, schema in `schemas/admin-capacity.schema.ts`) |
| CapacityChangeConfirmDialog | `.../molecules/capacity-change-confirm.tsx` (inline step, as drawn in Figma, not a modal) + `capacity-change-recorded.tsx` |
| CapacityHistory | `.../molecules/capacity-history.tsx` |
| ReservationTable | `.../molecules/reservation-table.tsx` (read-only; no release/cancel controls) |
| Container | `.../organisms/admin-capacity-page.tsx` |

API change: `status()` now also returns `reservations` (open slots: runId, assessmentId, requestedAt, admittedAt, startedAt) and `reservationsTruncated`, read in the same transaction as `active` so they always reconcile. No new route; the allowlist is unchanged.

BFF: `app/api/admin/assessment-root-capacity/route.ts` (GET status, POST change) → NestJS `GET|POST /admin/assessment-root-capacity`.

## Semantics (real units from the backend)

- Unit: concurrent assessment (Root) executions. "Current capacity" = `desired` ceiling; the editable value is the policy `manualOverride`, bounded by `policy.minimum..policy.maximum`.
- Active reservations = open `AssessmentRootExecutionSlot` rows; available = `max(0, effective - active)`; draining = `max(0, active - effective)`.
- A change is bound to `expectedVersion` (optimistic lock); `409 ASSESSMENT_ROOT_CAPACITY_VERSION_CONFLICT` blocks confirmation until the latest values are loaded.
- Changing capacity never cancels or releases reservations. Backend side effect shown to the operator: `effective` resets to 0 and new admissions pause until the controller's next fresh evaluation.
- History = append-only `AssessmentRootCapacityDecision` receipts (previous, desired, actor id, operator reason, time).
- Mock mode is read-only: the POST returns 403, so no success is fabricated.

## Backend gaps (logged, not invented)

1. Reservation rows are bounded to `ROOT_CAPACITY_RESERVATION_LIST_LIMIT` (100, oldest first); beyond that the exact total and a truncation notice are shown. There is no pagination, and rows carry no per-run progress beyond reserved vs running.
2. History `actorId` is a user id; there is no display-name lookup, so the id is shown.
3. History `previous` is the prior *effective* value (may be 0 right after another change), not the prior configured value.
4. The edit form only changes `manualOverride`; clearing it back to adaptive scaling, or editing `maximum`, is possible in the API but not exposed in the Figma frames.
5. `ADMIN` role gating is enforced only by the API (`RbacGuard`); the UI surfaces a 403 as an "unauthorized" alert.

## Verification

- `apps/web/tests/admin-capacity.test.tsx` – schema bounds, command building, impact, problem mapping, molecule rendering.
- `apps/web/tests/admin-capacity-bff.test.ts` – 401 without session, 403 for mock sessions, 422 for invalid/over-broad bodies, bearer + correlation forwarding, 409/403 preserved, 502 on malformed acknowledgement, internal host/metric fields stripped from status.
- `apps/api/test/assessment-root-capacity.integration.spec.ts` ("lists open reservations…") – oldest-first order, count reconciliation, only operational fields exposed, release removes the row.
- `apps/api/test/assessment-root-capacity-admin-contract.integration.spec.ts` – real `status()`/`control()` against Postgres, JSON-serialized, must satisfy the shared web schemas; a stale `expectedVersion` yields the conflict code. Needs `LCSP_TEST_CAPACITY_DATABASE_URL` pointing at a disposable local `lcsp364_capacity` database (skipped otherwise).
- `tests/e2e/admin/admin-capacity.spec.ts` – edit → confirm → recorded, invalid/unchanged blocked, version conflict, stale controller, load error, VI locale, no horizontal overflow at 390px (browser-level request interception). Run with `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` if the bundled browser is missing; set `CAPACITY_SHOT_DIR` to save screenshots.
- Not done: full browser → BFF → live API session with worker metrics, and a screen-reader pass beyond focus-on-step-heading.
