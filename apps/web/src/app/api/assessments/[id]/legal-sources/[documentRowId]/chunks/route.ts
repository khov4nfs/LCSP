import { proxyAssessmentJson } from "@/lib/server/assessment-domain-proxy";
import {
  invalidLegalSourceRouteId,
  parseLegalSourceRouteId,
} from "@/lib/server/legal-source-proxy";
import { assessmentPinnedLegalSourceChunksResponseSchema } from "@lcsp/contracts/assessment-domain";
import type { NextRequest } from "next/server";

type RouteContext = { params: Promise<{ id: string; documentRowId: string }> };

/**
 * Business purpose:
 * Proxy the authenticated customer's pinned legal source chunk page (with optional locator jump) for an assessment.
 *
 * Business rules:
 * - Validates both assessment and documentRowId UUIDs and delegates ownership/version enforcement to the backend.
 * - Preserves `page`, `pageSize`, `locator`, and `search` query parameters.
 *
 * Execution flow:
 * 1. Validate `documentRowId`.
 * 2. Forward bounded query parameters to `/assessments/:id/legal-sources/:documentRowId/chunks`.
 * 3. Validate the response with `assessmentPinnedLegalSourceChunksResponseSchema`.
 *
 * Failure cases:
 * - Invalid UUIDs return 422; ownership or missing document errors propagate from upstream.
 *
 * Side effects:
 * - Read-only upstream GET request.
 */
export async function GET(request: NextRequest, context: RouteContext) {
  const { id, documentRowId } = await context.params;
  const document = parseLegalSourceRouteId(documentRowId);
  if (!document) return invalidLegalSourceRouteId();
  const query = new URLSearchParams();
  for (const key of ["page", "pageSize", "locator", "search"]) {
    const value = request.nextUrl.searchParams.get(key);
    if (value !== null) query.set(key, value);
  }
  const suffix = query.size
    ? `/legal-sources/${document}/chunks?${query.toString()}`
    : `/legal-sources/${document}/chunks`;
  return proxyAssessmentJson(request, id, suffix, {
    responseSchema: assessmentPinnedLegalSourceChunksResponseSchema,
  });
}
