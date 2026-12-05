import test from "node:test";
import assert from "node:assert/strict";
import { PRICING_ASSIGNMENT_STATUSES } from "@lcsp/contracts/billing";
import type { AdminModelPricingOverviewResponse } from "@lcsp/contracts/billing";
import { findExpiringAssignmentsWithoutSuccessor } from "../src/features/admin/utils/admin-pricing-format";

type Assignment = AdminModelPricingOverviewResponse["assignments"][number];

function makeAssignment(overrides: Partial<Assignment>): Assignment {
  return {
    id: "assign-1",
    tariffSnapshotId: "snap-1",
    scope: "MODEL",
    normalizedScopeKey: "openai:gpt-4o",
    effectiveFrom: "2026-12-01T00:00:00.000Z",
    effectiveTo: null,
    status: PRICING_ASSIGNMENT_STATUSES.active,
    supersededByAssignmentId: null,
    cancelledAt: null,
    auditReason: null,
    createdBy: "admin-1",
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  } as Assignment;
}

test("flags ACTIVE assignment expiring within 72h without a SCHEDULED successor", () => {
  const now = new Date("2026-12-05T00:00:00.000Z");
  const assignments = [
    makeAssignment({
      id: "a1",
      normalizedScopeKey: "openai:gpt-4o",
      effectiveTo: "2026-12-06T12:00:00.000Z", // 36h left
    }),
    makeAssignment({
      id: "a2",
      normalizedScopeKey: "anthropic:claude-3-5-sonnet",
      effectiveTo: null, // indefinite
    }),
  ];

  const result = findExpiringAssignmentsWithoutSuccessor(assignments, now, 72);
  assert.equal(result.length, 1);
  assert.equal(result[0]?.id, "a1");
});

test("does not flag ACTIVE assignment if a SCHEDULED successor exists for the same scope", () => {
  const now = new Date("2026-12-05T00:00:00.000Z");
  const assignments = [
    makeAssignment({
      id: "a1",
      normalizedScopeKey: "openai:gpt-4o",
      effectiveTo: "2026-12-06T12:00:00.000Z",
    }),
    makeAssignment({
      id: "a2",
      normalizedScopeKey: "openai:gpt-4o",
      effectiveFrom: "2026-12-06T12:00:00.000Z",
      effectiveTo: null,
      status: PRICING_ASSIGNMENT_STATUSES.scheduled,
    }),
  ];

  const result = findExpiringAssignmentsWithoutSuccessor(assignments, now, 72);
  assert.equal(result.length, 0);
});
