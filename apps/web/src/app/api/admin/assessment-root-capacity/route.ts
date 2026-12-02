import { z } from "zod";
import { rootCapacityStatusSchema } from "@lcsp/contracts/assessment-domain";
import { mutateAdminCapacity } from "@/lib/server/admin-capacity-proxy";
import { proxyTrackingJson } from "@/lib/server/tracking-proxy";
import type { NextRequest } from "next/server";

/**
 * Business purpose: Return the Admin capacity status (configured ceiling, live reservations, history) through the authenticated BFF.
 * Business rules:
 * - Only a valid session may read it; upstream Admin authorization remains authoritative; internal host and metric snapshots are stripped by the response schema.
 * Execution flow:
 * 1. Validate the empty query. 2. Proxy to the Admin capacity status endpoint and validate the projection.
 * Failure cases:
 * - Missing sessions, upstream denial or malformed data return shared problem responses.
 * Side effects:
 * - One read-only upstream request; no reservation or capacity state changes.
 */
export function GET(request: NextRequest) {
  return proxyTrackingJson(
    request,
    "/admin/assessment-root-capacity",
    z.strictObject({}),
    rootCapacityStatusSchema,
  );
}

/**
 * Business purpose: Submit one audited Admin capacity change through the authenticated BFF.
 * Business rules:
 * - Delegates validation, mock-mode refusal and forwarding to the shared capacity proxy.
 * Execution flow:
 * 1. Hand the request to mutateAdminCapacity.
 * Failure cases:
 * - See mutateAdminCapacity.
 * Side effects:
 * - One protected upstream mutation; never releases or cancels active reservations.
 */
export function POST(request: NextRequest) {
  return mutateAdminCapacity(request);
}
