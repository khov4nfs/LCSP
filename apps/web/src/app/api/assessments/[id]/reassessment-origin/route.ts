import type { NextRequest } from "next/server";
import { reassessmentLineageEntrySchema } from "@lcsp/contracts/assessment-domain";
import { proxyAssessmentJson } from "@/lib/server/assessment-domain-proxy";

/**
 * Business purpose: Tell a report reader which assessment a reassessment came from and whether it used a
 * historical legal basis.
 * Business rules:
 * - Ownership is enforced upstream; `null` means the assessment is not a reassessment.
 * Execution flow:
 * 1. Resolve the id. 2. Proxy and validate the nullable origin.
 * Failure cases:
 * - Upstream problems pass through; an invalid projection becomes a 502 problem.
 * Side effects:
 * - Read-only upstream request.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return proxyAssessmentJson(request, (await params).id, "/reassessment-origin", {
    responseSchema: reassessmentLineageEntrySchema.nullable(),
  });
}
