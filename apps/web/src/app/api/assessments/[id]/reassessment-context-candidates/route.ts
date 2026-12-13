import type { NextRequest } from "next/server";
import { z } from "zod";
import { reassessmentContextCandidateViewSchema } from "@lcsp/contracts/assessment-domain";
import { proxyAssessmentJson } from "@/lib/server/assessment-domain-proxy";

/**
 * Business purpose: Show the earlier business answers a customer chose to re-confirm in a reassessment.
 * Business rules:
 * - Ownership is enforced upstream; the answers are hints and never accepted facts.
 * Execution flow:
 * 1. Resolve the assessment id. 2. Proxy and validate the hint list.
 * Failure cases:
 * - Upstream problems pass through; an invalid projection becomes a 502 problem.
 * Side effects:
 * - Read-only upstream request.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return proxyAssessmentJson(request, (await params).id, "/reassessment-context-candidates", {
    responseSchema: z.array(reassessmentContextCandidateViewSchema),
  });
}
