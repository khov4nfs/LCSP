import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  adminModelPricingOverviewResponseSchema,
  PRICING_ASSIGNMENT_STATUSES,
} from "@lcsp/contracts/billing";
import {
  buildPricingHistory,
  canCancelScheduledPrice,
} from "../src/features/admin/utils/admin-pricing-history.ts";
import { DEFAULT_ADMIN_PRICING_FILTERS } from "../src/features/admin/config/admin-pricing.config.ts";
import { PRICING_DETAIL_KINDS } from "../src/features/admin/types/admin-pricing.types.ts";
const overview = adminModelPricingOverviewResponseSchema.parse(
  JSON.parse(
    readFileSync(
      new URL(
        "../src/public/assets/mocks/admin-model-pricing.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);

test("history joins pinned rates to every period and retains unassigned versions only once", () => {
  const rows = buildPricingHistory(overview, DEFAULT_ADMIN_PRICING_FILTERS);
  assert.equal(
    rows.filter((row) => row.assignment).length,
    overview.assignments.length,
  );
  for (const row of rows) {
    if (row.assignment)
      assert.equal(row.snapshot?.id, row.assignment.tariffSnapshotId);
    else {
      assert.ok(row.snapshot);
      assert.equal(row.target.kind, PRICING_DETAIL_KINDS.snapshot);
      assert.equal(
        overview.assignments.some(
          (item) => item.tariffSnapshotId === row.snapshot!.id,
        ),
        false,
      );
    }
  }
  // A version reused in another period remains a distinct interval, not a duplicated or collapsed price.
  const assignment = overview.assignments[0]!;
  const reused = buildPricingHistory(
    {
      ...overview,
      assignments: [
        ...overview.assignments,
        {
          ...assignment,
          id: "second-period",
          effectiveFrom: "2099-01-01T00:00:00.000Z",
        },
      ],
    },
    DEFAULT_ADMIN_PRICING_FILTERS,
  );
  assert.equal(reused.length, rows.length + 1);
  assert.equal(reused[0]!.assignment!.id, "second-period");
});

test("history keeps missing pinned rates unavailable and never uses current coverage as a fallback", () => {
  const assignment = overview.assignments[0]!;
  const rows = buildPricingHistory(
    {
      ...overview,
      snapshots: overview.snapshots.filter(
        (snapshot) => snapshot.id !== assignment.tariffSnapshotId,
      ),
    },
    DEFAULT_ADMIN_PRICING_FILTERS,
  );
  const missing = rows.find((row) => row.assignment?.id === assignment.id)!;
  assert.equal(missing.snapshot, null);
  assert.equal(missing.target.kind, PRICING_DETAIL_KINDS.assignment);
});

test("status filters do not reintroduce hidden assignments as unassigned versions", () => {
  const rows = buildPricingHistory(overview, {
    ...DEFAULT_ADMIN_PRICING_FILTERS,
    status: PRICING_ASSIGNMENT_STATUSES.active,
  });
  assert.ok(rows.length > 0);
  assert.ok(
    rows.every(
      (row) => row.assignment?.status === PRICING_ASSIGNMENT_STATUSES.active,
    ),
  );
  const exact = overview.snapshots.find((snapshot) => snapshot.resolvedModel)!;
  const byModel = buildPricingHistory(overview, {
    ...DEFAULT_ADMIN_PRICING_FILTERS,
    resolvedModel: exact.resolvedModel!,
  });
  assert.ok(byModel.length > 0);
  assert.ok(
    byModel.every((row) => row.snapshot?.resolvedModel === exact.resolvedModel),
  );
});

// Eligibility mirrors the server snapshot only; the command must still revalidate time/version.
test("cancellation is offered only for future non-cancelled periods", () => {
  const rows = buildPricingHistory(overview, DEFAULT_ADMIN_PRICING_FILTERS);
  const future = rows.find(
    (row) => row.assignment?.status === PRICING_ASSIGNMENT_STATUSES.scheduled,
  )!;
  assert.equal(canCancelScheduledPrice(future, overview.dbUtcNow), true);
  assert.equal(
    canCancelScheduledPrice(future, future.assignment!.effectiveFrom),
    false,
  );
  assert.equal(
    canCancelScheduledPrice(
      {
        ...future,
        assignment: {
          ...future.assignment!,
          cancelledAt: overview.dbUtcNow,
          status: PRICING_ASSIGNMENT_STATUSES.cancelled,
        },
      },
      overview.dbUtcNow,
    ),
    false,
  );
  assert.equal(
    canCancelScheduledPrice({ ...future, assignment: null }, overview.dbUtcNow),
    false,
  );
});
