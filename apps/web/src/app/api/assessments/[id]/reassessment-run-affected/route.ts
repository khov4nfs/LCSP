import type { NextRequest } from "next/server";
import { reassessmentOutcomeSchema } from "@lcsp/contracts/assessment-domain";

import { proxyAssessmentJson } from "@/lib/server/assessment-domain-proxy";

/**
 * Business purpose: Trigger the audit for pending/affected rules on a deferred reassessment.
 * Business rules:
 * - Only the assessment owner may start the deferred audit; authorization and billing checks are enforced upstream.
 * Execution flow:
 * 1. Forward a POST request to `/reassessment-run-affected` and validate the outcome envelope.
 * Failure cases:
 * - Upstream 402/404/409/422 problems are forwarded verbatim inside the problem envelope.
 * Side effects:
 * - Enqueues Root for pending rules upstream.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return proxyAssessmentJson(request, (await params).id, "/reassessment-run-affected", {
    method: "POST",
    responseSchema: reassessmentOutcomeSchema,
  });
}
