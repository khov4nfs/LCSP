import {
  invalidLegalSourceRouteId,
  parseLegalSourceRouteId,
  proxyLegalSourceOriginal,
} from "@/lib/server/legal-source-proxy";
import type { NextRequest } from "next/server";

type RouteContext = { params: Promise<{ id: string; documentRowId: string }> };

/**
 * Business purpose:
 * Stream the original pinned legal document file for an authorized assessment, including historical versions after v2 activation.
 *
 * Business rules:
 * - Validates `id` and `documentRowId` and delegates owner/version verification to the backend assessment legal-source endpoint.
 * - Preserves inline disposition, private cache headers, and nosniff via `proxyLegalSourceOriginal`.
 *
 * Execution flow:
 * 1. Validate `documentRowId` and `assessmentId`.
 * 2. Proxy inline binary stream from `/assessments/:id/legal-sources/:documentRowId/original`.
 *
 * Failure cases:
 * - Invalid UUIDs return 422; non-owner or missing version document returns 404.
 *
 * Side effects:
 * - Read-only upstream binary stream.
 */
export async function GET(request: NextRequest, context: RouteContext) {
  const { id, documentRowId } = await context.params;
  const document = parseLegalSourceRouteId(documentRowId);
  const assessment = parseLegalSourceRouteId(id);
  if (!document || !assessment) return invalidLegalSourceRouteId();
  return proxyLegalSourceOriginal(
    request,
    `/assessments/${assessment}/legal-sources/${document}/original`,
    true,
  );
}
