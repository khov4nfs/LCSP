import { describe, expect, it } from "@jest/globals";
import {
  PRICING_ASSIGNMENT_STATUSES,
  MODEL_PRICING_SCOPES,
} from "@lcsp/contracts/billing";
import type { ModelTariffAssignmentRecord } from "../../domain/repositories/model-pricing.port.js";
import { deriveAssignmentStatus } from "./model-pricing-view.mapper.js";
const row: ModelTariffAssignmentRecord = {
  id: "current",
  tariffSnapshotId: "price-1",
  scope: MODEL_PRICING_SCOPES.globalDefault,
  normalizedScopeKey: "GLOBAL_DEFAULT",
  version: 2,
  effectiveFrom: new Date("2026-12-01T00:00:00Z"),
  effectiveTo: new Date("2026-12-10T00:00:00Z"),
  supersededByAssignmentId: "future",
  supersededBy: "admin",
  supersededAt: new Date("2026-12-05T00:00:00Z"),
  cancelledAt: null,
  supersedeIdempotencyKey: null,
  supersedeRequestFingerprint: null,
  auditReason: "Next price scheduled",
  createdBy: "admin",
  createdAt: new Date("2026-12-01T00:00:00Z"),
};
describe("pricing status follows actual half-open intervals", () => {
  it("keeps a current interval active when a future successor has been scheduled", () => {
    expect(deriveAssignmentStatus(row, new Date("2026-12-06T00:00:00Z"))).toBe(
      PRICING_ASSIGNMENT_STATUSES.active,
    );
  });
  it("keeps a future interval scheduled even when it already has a later successor", () => {
    expect(deriveAssignmentStatus(row, new Date("2026-11-30T00:00:00Z"))).toBe(
      PRICING_ASSIGNMENT_STATUSES.scheduled,
    );
  });
  it("expires exactly at the exclusive end and preserves cancellation precedence", () => {
    expect(deriveAssignmentStatus(row, row.effectiveTo!)).toBe(
      PRICING_ASSIGNMENT_STATUSES.superseded,
    );
    expect(
      deriveAssignmentStatus(
        { ...row, cancelledAt: new Date("2026-11-29T00:00:00Z") },
        new Date("2026-11-30T00:00:00Z"),
      ),
    ).toBe(PRICING_ASSIGNMENT_STATUSES.cancelled);
  });
});
