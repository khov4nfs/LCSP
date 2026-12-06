import type { AdminModelPricingOverviewResponse } from "@lcsp/contracts/billing";
import type { AdminPricingFilters } from "../schemas/admin-pricing.schema";
import {
  PRICING_DETAIL_KINDS,
  type PricingHistoryRow,
} from "../types/admin-pricing.types";
import { filterAdminPricingOverview } from "./admin-pricing-format";

/**
 * Business purpose: Present price amounts and their actual effective periods in one administrator history.
 * Business rules:
 * - Join intervals by pinned snapshot ID, never by current model price. Preserve repeated periods, missing snapshots and unassigned versions; status filters must not reintroduce filtered intervals as unassigned prices.
 * Execution flow: 1. Filter the overview. 2. Join each retained interval to the full snapshot inventory. 3. Append genuinely unassigned versions when no status filter is selected. 4. Sort newest effective/publication date first.
 * Failure cases:
 * - Missing pinned snapshots retain their interval with unavailable rates; missing periods never receive fabricated dates or status.
 * Side effects:
 * - Pure read-only projection; no pricing or billing changes.
 */
export function buildPricingHistory(
  data: AdminModelPricingOverviewResponse,
  filters: AdminPricingFilters,
): PricingHistoryRow[] {
  const filtered = filterAdminPricingOverview(data, filters);
  const snapshots = new Map(
    data.snapshots.map((snapshot) => [snapshot.id, snapshot]),
  );
  const assigned = new Set(
    data.assignments.map((assignment) => assignment.tariffSnapshotId),
  );
  // The complete inventory distinguishes an unassigned version from a period hidden by filters.
  const rows: PricingHistoryRow[] = filtered.assignments.map((assignment) => {
    const snapshot = snapshots.get(assignment.tariffSnapshotId) ?? null;
    return {
      id: assignment.id,
      assignment,
      snapshot,
      target: {
        kind: PRICING_DETAIL_KINDS.assignment,
        item: assignment,
        snapshot,
      },
    };
  });
  if (!filters.status) {
    for (const snapshot of filtered.snapshots) {
      if (!assigned.has(snapshot.id))
        rows.push({
          id: snapshot.id,
          snapshot,
          assignment: null,
          target: { kind: PRICING_DETAIL_KINDS.snapshot, item: snapshot },
        });
    }
  }
  return rows.sort((a, b) => {
    const aTime = a.assignment?.effectiveFrom ?? a.snapshot!.publishedAt;
    const bTime = b.assignment?.effectiveFrom ?? b.snapshot!.publishedAt;
    return bTime.localeCompare(aTime) || a.id.localeCompare(b.id);
  });
}

/**
 * Business purpose: Offer cancellation only for a period that is still upcoming in the latest server view.
 * Business rules:
 * - A cancelled or already-started period never receives the action; backend database-clock validation remains authoritative.
 * Execution flow: 1. Require an interval. 2. Exclude cancellation. 3. Compare its start to the server reference time.
 * Failure cases:
 * - Missing periods or invalid dates return false.
 * Side effects:
 * - Pure UI eligibility check; no mutation or authorization grant.
 */
export function canCancelScheduledPrice(
  row: PricingHistoryRow,
  dbUtcNow: string,
): boolean {
  return (
    !!row.assignment &&
    !row.assignment.cancelledAt &&
    new Date(row.assignment.effectiveFrom).getTime() >
      new Date(dbUtcNow).getTime()
  );
}
