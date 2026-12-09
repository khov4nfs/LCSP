import type { NextRequest } from "next/server";
import { jobStateSchema } from "@lcsp/contracts/legal-discovery";

import { proxyLegalSourceJson } from "@/lib/server/legal-source-proxy";

/**
 * Business purpose: Start, resume or restart the one-time VBPL backfill scan at an administrator's request.
 *
 * Business rules:
 * - The session is required; the API remains authoritative for Admin authorization, the deployment switch and the run-state rules.
 * - The response is validated against the shared job-state contract.
 *
 * Execution flow:
 *   1. Forward POST start to the API.
 *   2. Validate and return the job state.
 *
 * Failure cases:
 * - Session, upstream (including the disabled and already-running refusals) and response-schema failures follow the shared proxy policy.
 *
 * Side effects:
 * - One upstream request that queues the next scan batch; the BFF writes nothing itself.
 */
export function POST(request: NextRequest) {
  return proxyLegalSourceJson(request, "/admin/legal-discovery/backfill/start", {
    method: "POST",
    responseSchema: jobStateSchema,
  });
}
