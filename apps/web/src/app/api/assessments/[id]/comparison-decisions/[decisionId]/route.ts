import type { NextRequest } from "next/server";
import { comparisonDecisionDetailSchema } from "@lcsp/contracts/assessment-domain";
import { proxyAssessmentJson } from "@/lib/server/assessment-domain-proxy";

/**
 * Business purpose: Read a provisional decision detail through the customer's session.
 * Business rules:
 * - Reuse the same-origin authenticated proxy and validate the display projection.
 * Execution flow:
 * 1. Encode the selected decision pin.
 * 2. Forward the read and validate the response.
 * Failure cases:
 * - API problems propagate and malformed successful responses are rejected.
 * Side effects:
 * - One authenticated read.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; decisionId: string }> },
) {
  const { id, decisionId } = await params;
  return proxyAssessmentJson(
    request,
    id,
    "/comparison-decisions/" + encodeURIComponent(decisionId),
    { responseSchema: comparisonDecisionDetailSchema },
  );
}
