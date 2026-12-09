import type { NextRequest } from "next/server";
import {
  candidateListSchema,
  candidateListQuerySchema,
} from "@lcsp/contracts/legal-discovery";

import { proxyLegalSourceJson } from "@/lib/server/legal-source-proxy";

/**
 * Business purpose: Let the admin page read the discovered candidates through the session-bound BFF.
 *
 * Business rules:
 * - The session is required; the API remains authoritative for Admin authorization, filtering and paging.
 * - Query parameters are validated before forwarding, and the success payload is validated against the shared contract.
 *
 * Execution flow:
 *   1. Forward the validated query to the API.
 *   2. Validate and return the response.
 *
 * Failure cases:
 * - An invalid query returns the shared 422 problem; session, upstream and response-schema failures follow the shared proxy policy.
 *
 * Side effects:
 * - One upstream read request; no local persistence.
 */
export function GET(request: NextRequest) {
  return proxyLegalSourceJson(
    request,
    "/admin/legal-discovery/candidates",
    {
      responseSchema: candidateListSchema,
      querySchema: candidateListQuerySchema,
    },
  );
}
