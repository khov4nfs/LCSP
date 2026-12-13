import type { NextRequest } from "next/server";
import { reassessmentOptionsSchema } from "@lcsp/contracts/assessment-domain";
import { proxyAssessmentJson } from "@/lib/server/assessment-domain-proxy";

/**
 * Business purpose: Give the create-reassessment screen the repositories, legal bases and rules it may offer.
 * Business rules:
 * - Ownership and eligibility are enforced upstream; only admitted choices come back.
 * Execution flow:
 * 1. Resolve the base assessment id. 2. Proxy and validate the options view.
 * Failure cases:
 * - Upstream problems (not found, base not finished) pass through; an invalid projection becomes a 502 problem.
 * Side effects:
 * - Read-only upstream request.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return proxyAssessmentJson(request, (await params).id, "/reassessment-options", {
    responseSchema: reassessmentOptionsSchema,
  });
}
