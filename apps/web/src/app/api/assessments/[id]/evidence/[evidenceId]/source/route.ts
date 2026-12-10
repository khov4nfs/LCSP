import { proxyAssessmentJson } from "@/lib/server/assessment-domain-proxy";
import { problemJson } from "@/lib/server/problem-json";
import {
  ASSESSMENT_DOMAIN_ERROR_CODES,
  assessmentSourceExcerptSchema,
} from "@lcsp/contracts/assessment-domain";
import type { NextRequest } from "next/server";
import { z } from "zod";

type RouteContext = { params: Promise<{ id: string; evidenceId: string }> };

/**
 * Business purpose:
 * Proxy the customer's request for the code behind one evidence location.
 *
 * Business rules:
 * - Only identifiers and positions are forwarded; the file path is decided by the backend from the stored evidence.
 * - Ownership, pinned commit and source scope are enforced by the backend.
 * - The returned excerpt is never cacheable.
 *
 * Execution flow:
 * 1. Validate the evidence identifier.
 * 2. Forward `query` and `match` positions to the backend source endpoint.
 * 3. Validate the response with `assessmentSourceExcerptSchema`.
 *
 * Failure cases:
 * - An invalid identifier returns 422; not-found and unavailable results propagate from upstream.
 *
 * Side effects:
 * - Read-only upstream GET request; the code is not cached here.
 */
export async function GET(request: NextRequest, context: RouteContext) {
  const { id, evidenceId } = await context.params;
  if (!z.uuid().safeParse(evidenceId).success)
    return problemJson(ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID, {
      status: 422,
    });
  const query = new URLSearchParams();
  for (const key of ["query", "match"]) {
    const value = request.nextUrl.searchParams.get(key);
    if (value !== null) query.set(key, value);
  }
  const response = await proxyAssessmentJson(
    request,
    id,
    `/evidence/${evidenceId}/source${query.size ? `?${query.toString()}` : ""}`,
    { responseSchema: assessmentSourceExcerptSchema },
  );
  // The proxy does not carry upstream headers, and this body is customer code.
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
