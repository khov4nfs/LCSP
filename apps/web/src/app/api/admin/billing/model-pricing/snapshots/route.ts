import "server-only";
import type { NextRequest } from "next/server";
import {
  createModelTariffSnapshotSchema,
  createModelTariffSnapshotResponseSchema,
} from "@lcsp/contracts/billing";
import { adminAiUpstream } from "@/lib/server/admin-ai-upstream";
// Pricing creation reuses the existing immutable snapshot/assignment command, not a second pricing engine.
/**
 * Business purpose: Create a new effective model price through Billing.
 * Business rules:
 * - Existing snapshots remain immutable; Admin authorization is checked by NestJS.
 * Execution flow:
 * 1. Validate request, forward command and validate response.
 * Failure cases:
 * - Invalid rates or overlapping effective intervals fail without changing prices.
 * Side effects:
 * - One snapshot and assignment command; no wallet debit.
 */
export function POST(request: NextRequest) {
  return adminAiUpstream(
    request,
    "/admin/billing/model-pricing/snapshots",
    createModelTariffSnapshotResponseSchema,
    createModelTariffSnapshotSchema,
  );
}
