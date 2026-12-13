import type { NextRequest } from "next/server";
import { assessmentComparisonSchema } from "@lcsp/contracts/assessment-domain";
import { proxyAssessmentJson } from "@/lib/server/assessment-domain-proxy";

/**
 * Business purpose: Fetch the customer's comparison through the same-origin BFF.
 * Business rules:
 * - Forward the authenticated request and validate the comparison contract.
 * Execution flow:
 * 1. Read both route IDs.
 * 2. Encode the target segment and call the shared proxy.
 * Failure cases:
 * - API problems pass through. A malformed success payload is rejected.
 * Side effects:
 * - One authenticated upstream request.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; targetId: string }> },
) {
  const { id, targetId } = await params;
  return proxyAssessmentJson(
    request,
    id,
    "/comparison/" + encodeURIComponent(targetId),
    {
      responseSchema: assessmentComparisonSchema,
    },
  );
}
