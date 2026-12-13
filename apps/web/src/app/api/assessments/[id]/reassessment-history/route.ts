import type { NextRequest } from "next/server";
import { assessmentHistorySchema } from "@lcsp/contracts/assessment-domain";
import { proxyAssessmentJson } from "@/lib/server/assessment-domain-proxy";

/**
 * Business purpose: Fetch the connected history of an owner's assessment through the BFF.
 * Business rules:
 * - Server-side ownership checks govern the same-origin read.
 * Execution flow:
 * 1. Resolve the route ID.
 * 2. Forward and validate the history projection.
 * Failure cases:
 * - Upstream problems pass through. Invalid history returns a gateway problem.
 * Side effects:
 * - One authenticated read.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return proxyAssessmentJson(
    request,
    (await params).id,
    "/reassessment-history",
    { responseSchema: assessmentHistorySchema },
  );
}
