import type { NextRequest } from "next/server";
import {
  legalDocumentRelationListSchema,
  legalRelationListQuerySchema,
} from "@lcsp/contracts/legal-source";

import {
  invalidLegalSourceRouteId,
  parseLegalSourceRouteId,
  proxyLegalSourceJson,
} from "@/lib/server/legal-source-proxy";

type RouteContext = { params: Promise<{ versionId: string }> };

/**
 * Business purpose: Forward the Admin request for the legal relations (repeals, amendments, implementation,
 *   legal basis) of one Legal Source Version.
 *
 * Business rules:
 * - The session is required; the API remains authoritative for Admin authorization and relation visibility.
 * - Validate the version UUID and the optional document, node and direction filters before forwarding.
 *
 * Execution flow:
 * 1. Resolve and validate the version route parameter.
 * 2. Forward GET through the shared session proxy and validate the relation list result.
 *
 * Failure cases:
 * - Invalid identities or filters return the shared 422 problem; session, upstream and response-schema failures
 *   follow the shared proxy policy.
 *
 * Side effects:
 * - One upstream read; no local legal judgment or write.
 */
export async function GET(request: NextRequest, context: RouteContext) {
  const { versionId } = await context.params;
  const id = parseLegalSourceRouteId(versionId);
  if (!id) return invalidLegalSourceRouteId();
  return proxyLegalSourceJson(
    request,
    `/admin/legal-source-versions/${id}/relations`,
    {
      querySchema: legalRelationListQuerySchema,
      responseSchema: legalDocumentRelationListSchema,
    },
  );
}
