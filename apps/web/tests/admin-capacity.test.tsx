import assert from "node:assert/strict";
import test from "node:test";
import { FormProvider, useForm } from "react-hook-form";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ROOT_CAPACITY_ERROR_CODES,
  rootCapacityStatusSchema,
} from "@lcsp/contracts/assessment-domain";
import { AUTH_ERROR_CODES } from "@lcsp/contracts/auth";
import { formatAppMessage, resolveAppMessage } from "../src/lib/i18n.ts";
import { CAPACITY_CHANGE_OUTCOMES } from "../src/features/admin/config/admin-capacity.config.ts";
import { createCapacityFormSchema } from "../src/features/admin/schemas/admin-capacity.schema.ts";
import {
  buildCapacityControlInput,
  classifyCapacityProblem,
  projectCapacityImpact,
  resolveReservationStatus,
} from "../src/features/admin/utils/admin-capacity.ts";
import { CapacityChangeConfirm } from "../src/features/admin/components/molecules/capacity-change-confirm.tsx";
import { CapacityConfigForm } from "../src/features/admin/components/molecules/capacity-config-form.tsx";
import { CapacityHistory } from "../src/features/admin/components/molecules/capacity-history.tsx";
import { ReservationTable } from "../src/features/admin/components/molecules/reservation-table.tsx";
import { CapacitySummary } from "../src/features/admin/components/molecules/capacity-summary.tsx";
import mock from "../src/public/assets/mocks/admin-capacity.json" with { type: "json" };

const status = rootCapacityStatusSchema.parse(mock);
const bounds = { minimum: 1, maximum: 16 };

test("status mock satisfies the backend capacity contract and reconciles counts", () => {
  assert.equal(status.active + status.available, status.effective);
  assert.equal(status.drainingSlots, 0);
  assert.equal(status.reservations.length, status.active);
  assert.equal(status.reservationsTruncated, false);
});

test("capacity schema enforces whole numbers within policy bounds and rejects unchanged values", () => {
  const schema = createCapacityFormSchema(bounds, 8);
  const ok = { capacity: "10", reason: "planned assessment workload" };
  assert.deepEqual(schema.parse(ok), { capacity: 10, reason: ok.reason });
  for (const capacity of ["0", "17", "1.5", "-2", "abc", "", "8"]) {
    assert.equal(
      schema.safeParse({ ...ok, capacity }).success,
      false,
      capacity,
    );
  }
  assert.equal(schema.safeParse({ ...ok, reason: "short" }).success, false);
  assert.equal(
    schema.safeParse({ ...ok, reason: "x".repeat(501) }).success,
    false,
  );
});

test("control input binds the reviewed version and changes only the manual override", () => {
  const input = buildCapacityControlInput(status, 10, "  planned workload  ");
  assert.equal(input.expectedVersion, status.version);
  assert.equal(input.reason, "planned workload");
  assert.deepEqual(input.policy, { ...status.policy, manualOverride: 10 });
});

test("impact never cancels reservations and reports only the draining overflow", () => {
  assert.deepEqual(projectCapacityImpact({ active: 5 }, 10), {
    active: 5,
    draining: 0,
  });
  assert.deepEqual(projectCapacityImpact({ active: 5 }, 3), {
    active: 5,
    draining: 2,
  });
});

test("problem codes map to conflict, unauthorized, invalid or generic failure", () => {
  assert.equal(
    classifyCapacityProblem(ROOT_CAPACITY_ERROR_CODES.conflict),
    CAPACITY_CHANGE_OUTCOMES.conflict,
  );
  assert.equal(
    classifyCapacityProblem(AUTH_ERROR_CODES.rbacDenied),
    CAPACITY_CHANGE_OUTCOMES.unauthorized,
  );
  assert.equal(
    classifyCapacityProblem(ROOT_CAPACITY_ERROR_CODES.invalid),
    CAPACITY_CHANGE_OUTCOMES.invalid,
  );
  assert.equal(
    classifyCapacityProblem(undefined),
    CAPACITY_CHANGE_OUTCOMES.failed,
  );
});

test("summary renders live counts and limits, and flags stale controller", () => {
  const html = renderToStaticMarkup(
    <CapacitySummary
      capacity={8}
      active={5}
      available={3}
      draining={0}
      minimum={1}
      maximum={16}
      controllerHealthy={false}
    />,
  );
  assert.ok(
    html.includes(
      formatAppMessage("pages.admin.capacity.summary.unit", { count: 8 }),
    ),
  );
  assert.ok(
    html.includes(resolveAppMessage("pages.admin.capacity.summary.active")),
  );
  assert.ok(
    html.includes(
      formatAppMessage("pages.admin.capacity.summary.limits", {
        minimum: 1,
        maximum: 16,
      }),
    ),
  );
  assert.ok(
    html.includes(
      resolveAppMessage("pages.admin.capacity.summary.controllerStale"),
    ),
  );
});

test("history lists previous to new value, reason, actor and marks newest current", () => {
  const html = renderToStaticMarkup(
    <CapacityHistory entries={status.history} />,
  );
  assert.ok(
    html.includes(
      formatAppMessage("pages.admin.capacity.history.entry", {
        previous: 6,
        desired: 8,
      }),
    ),
  );
  assert.match(html, /Planned assessment workload/);
  assert.match(html, /usr_admin_mock/);
  const current = resolveAppMessage("pages.admin.capacity.history.current");
  assert.equal(html.split(`>${current}<`).length - 1, 1);
  assert.ok(
    html.includes(resolveAppMessage("pages.admin.capacity.history.historical")),
  );
  assert.ok(
    renderToStaticMarkup(<CapacityHistory entries={[]} />).includes(
      resolveAppMessage("pages.admin.capacity.history.empty"),
    ),
  );
});

function FormHarness() {
  const form = useForm({ defaultValues: { capacity: "", reason: "" } });
  return (
    <FormProvider {...form}>
      <CapacityConfigForm {...bounds} onReview={() => {}} />
    </FormProvider>
  );
}

test("config form exposes labelled capacity and reason fields with range hint", () => {
  const html = renderToStaticMarkup(<FormHarness />);
  assert.match(html, /for="capacity-new-value"/);
  assert.match(html, /name="capacity"/);
  assert.match(html, /name="reason"/);
  assert.ok(
    html.includes(
      formatAppMessage("pages.admin.capacity.config.capacityHint", {
        minimum: 1,
        maximum: 16,
      }),
    ),
  );
  assert.ok(
    html.includes(resolveAppMessage("pages.admin.capacity.config.review")),
  );
});

test("confirm panel states reservation preservation and blocks confirm when superseded", () => {
  const html = renderToStaticMarkup(
    <CapacityChangeConfirm
      proposedCapacity={3}
      reason="reduce load"
      impact={{ active: 5, draining: 2 }}
      pending={false}
      blocked
      onConfirm={() => {}}
      onCancel={() => {}}
    />,
  );
  assert.ok(
    html.includes(
      formatAppMessage("pages.admin.capacity.confirm.title", { count: 3 }),
    ),
  );
  assert.ok(
    html.includes(resolveAppMessage("pages.admin.capacity.confirm.preserve")),
  );
  assert.ok(
    html.includes(
      formatAppMessage("pages.admin.capacity.confirm.drain", { count: 2 }),
    ),
  );
  const confirm = resolveAppMessage("pages.admin.capacity.confirm.confirm");
  const cancel = resolveAppMessage("pages.admin.capacity.confirm.cancel");
  assert.match(html, new RegExp(`<button[^>]*disabled=""[^>]*>${confirm}`));
  assert.doesNotMatch(
    html,
    new RegExp(`<button[^>]*disabled=""[^>]*>${cancel}`),
  );
});

test("reservation status distinguishes held slots from running executions", () => {
  assert.equal(resolveReservationStatus(null), "RESERVED");
  assert.equal(resolveReservationStatus("2026-12-02T04:05:50.000Z"), "RUNNING");
});

test("reservation table lists every open run read-only and reconciles with the active count", () => {
  const html = renderToStaticMarkup(
    <ReservationTable
      reservations={status.reservations}
      total={status.active}
      truncated={false}
    />,
  );
  for (const reservation of status.reservations) {
    assert.ok(html.includes(reservation.runId));
    assert.ok(html.includes(reservation.assessmentId));
  }
  assert.equal((html.match(/<tr/g) ?? []).length, status.active + 1);
  assert.ok(
    html.includes(
      resolveAppMessage("pages.admin.capacity.reservations.status.running"),
    ),
  );
  assert.ok(
    html.includes(
      resolveAppMessage("pages.admin.capacity.reservations.status.reserved"),
    ),
  );
  // Inspection must never offer a mutation.
  assert.doesNotMatch(html, /<button|<form|<input/);
  assert.doesNotMatch(
    html,
    new RegExp(
      resolveAppMessage("pages.admin.capacity.reservations.truncated").slice(
        0,
        8,
      ),
    ),
  );
});

test("reservation table shows the exact total when the list is truncated and an empty state when none", () => {
  const truncated = renderToStaticMarkup(
    <ReservationTable
      reservations={status.reservations}
      total={250}
      truncated
    />,
  );
  assert.ok(
    truncated.includes(
      formatAppMessage("pages.admin.capacity.reservations.truncated", {
        shown: 5,
        total: 250,
      }),
    ),
  );
  const empty = renderToStaticMarkup(
    <ReservationTable reservations={[]} total={0} truncated={false} />,
  );
  assert.ok(
    empty.includes(
      resolveAppMessage("pages.admin.capacity.reservations.empty"),
    ),
  );
  assert.doesNotMatch(empty, /<table/);
});
