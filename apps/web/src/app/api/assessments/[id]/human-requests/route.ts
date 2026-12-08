import type { NextRequest } from "next/server";
import { assessmentHumanRequestsResultSchema } from "@lcsp/contracts/assessment-domain";
import { proxyAssessmentJson } from "@/lib/server/assessment-domain-proxy";

/**
 * Business purpose: Show the owner's persisted assessment questions.
 * Business rules:
 * - The shared proxy forwards the request for upstream ownership enforcement.
 * Execution flow:
 * 1. Forward the human-request read through the validated proxy.
 * Failure cases:
 * - Authorization, integrity and upstream failures propagate as problems.
 * Side effects:
 * - Reads questions without modifying answers or canonical content.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return proxyAssessmentJson(request, (await params).id, "/human-requests", {
    responseSchema: assessmentHumanRequestsResultSchema,
  });
}
