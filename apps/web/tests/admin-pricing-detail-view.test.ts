import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { adminModelPricingOverviewResponseSchema } from "@lcsp/contracts/billing";
import { pricingDetailView } from "../src/features/admin/utils/admin-pricing-detail-view.ts";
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

test("pricing details keep UTC labels honest regardless of machine time zone", () => {
  const item = overview.coverage[0]!;
  const view = pricingDetailView(
    { kind: PRICING_DETAIL_KINDS.coverage, item },
    "en",
  );
  const expected = new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(item.effectiveFrom!));
  assert.equal(
    view.summary.find((row) => row.field === "effectiveFrom")?.value,
    expected,
  );
});

test("assignment details never borrow current rates when their pinned snapshot is missing", () => {
  const view = pricingDetailView(
    {
      kind: PRICING_DETAIL_KINDS.assignment,
      item: overview.assignments[0]!,
      snapshot: null,
    },
    "en",
  );
  assert.equal(view.rates, null);
  assert.equal(view.model, "—");
  assert.ok(
    view.technical.some(
      (row) =>
        row.field === "snapshotId" &&
        row.value === overview.assignments[0]!.tariffSnapshotId,
    ),
  );
});
