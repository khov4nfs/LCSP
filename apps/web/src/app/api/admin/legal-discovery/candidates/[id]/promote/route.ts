import type { NextRequest } from "next/server";
import { candidateViewSchema } from "@lcsp/contracts/legal-discovery";

import {
  invalidLegalSourceRouteId,
  parseLegalSourceRouteId,
  proxyLegalSourceJson,
} from "@/lib/server/legal-source-proxy";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * Business purpose: Send the administrator's decision to send a filtered-out candidate to review.
 *
 * Business rules:
 * - The session is required; the API remains authoritative for Admin authorization, the state rules and the audit trail.
 * - The identity must be a UUID; the response is validated against the shared view contract.
 *
 * Execution flow:
 *   1. Validate the identity.
 *   2. Forward POST promote and validate the returned view.
 *
 * Failure cases:
 * - An invalid identity returns the shared 422 problem; session, upstream and response-schema failures follow the shared proxy policy.
 *
 * Side effects:
 * - One upstream request that moves the candidate into the review queue; the BFF writes nothing itself.
 */
export async function POST(request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const identity = parseLegalSourceRouteId(id);
  if (!identity) return invalidLegalSourceRouteId();
  return proxyLegalSourceJson(
    request,
    `/admin/legal-discovery/candidates/${identity}/promote`,
    { method: "POST", responseSchema: candidateViewSchema },
  );
}
