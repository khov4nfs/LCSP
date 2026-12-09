import type { NextRequest } from "next/server";
import { sourceStatusListSchema } from "@lcsp/contracts/legal-discovery";

import { proxyLegalSourceJson } from "@/lib/server/legal-source-proxy";

/**
 * Business purpose: Let the admin page show when each official source was last read and what last went wrong.
 *
 * Business rules:
 * - The session is required; the API remains authoritative for Admin authorization.
 * - The success payload is validated against the shared source-status contract.
 *
 * Execution flow:
 *   1. Forward the read to the API.
 *   2. Validate and return the job states.
 *
 * Failure cases:
 * - Session, upstream and response-schema failures follow the shared proxy policy.
 *
 * Side effects:
 * - One upstream read request; no local persistence.
 */
export function GET(request: NextRequest) {
  return proxyLegalSourceJson(request, "/admin/legal-discovery/sources/status", {
    responseSchema: sourceStatusListSchema,
  });
}
