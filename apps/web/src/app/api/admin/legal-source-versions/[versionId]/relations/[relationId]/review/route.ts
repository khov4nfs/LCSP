import type { NextRequest } from "next/server";
import {
  legalDocumentRelationSchema,
  reviewLegalRelationRequestSchema,
} from "@lcsp/contracts/legal-source";

import {
  invalidLegalSourceRouteId,
  parseLegalSourceRouteId,
  proxyLegalSourceJson,
} from "@/lib/server/legal-source-proxy";

type RouteContext = {
  params: Promise<{ versionId: string; relationId: string }>;
};

/** Relation ids are SHA-256 hex digests produced by the API. */
const RELATION_ID_PATTERN = /^[a-f0-9]{64}$/u;

/**
 * Business purpose: Forward an Admin's confirm or reject decision on one derived legal relation of a draft
 *   Legal Source Version.
 *
 * Business rules:
 * - The session is required; the API remains authoritative for Admin authorization, the DRAFT-only rule,
 *   reviewable kinds and the audit record.
 * - Validate the version UUID, the relation id shape and the decision body (CONFIRMED or REJECTED only).
 *
 * Execution flow:
 * 1. Resolve and validate the route parameters.
 * 2. Forward POST through the shared session proxy and validate the returned relation.
 *
 * Failure cases:
 * - Invalid identities or decisions return the shared 422 problem without upstream work; session, upstream and
 *   response-schema failures follow the shared proxy policy.
 *
 * Side effects:
 * - One upstream decision request, which the API may persist, audit and apply to chunk legal effect.
 */
export async function POST(request: NextRequest, context: RouteContext) {
  const { versionId, relationId } = await context.params;
  const id = parseLegalSourceRouteId(versionId);
  if (!id || !RELATION_ID_PATTERN.test(relationId))
    return invalidLegalSourceRouteId();
  return proxyLegalSourceJson(
    request,
    `/admin/legal-source-versions/${id}/relations/${relationId}/review`,
    {
      method: "POST",
      bodySchema: reviewLegalRelationRequestSchema,
      responseSchema: legalDocumentRelationSchema,
    },
  );
}
