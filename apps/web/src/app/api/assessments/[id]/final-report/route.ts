import type { NextRequest } from "next/server";
import { generateAssessmentFinalReportResultSchema } from "@lcsp/contracts/assessment-domain";
import { proxyAssessmentJson } from "@/lib/server/assessment-domain-proxy";

export const dynamic = "force-dynamic";

/**
 * Business purpose: Proxy customer-initiated on-demand FINAL_REPORT generation or refresh.
 * Business rules:
 * - Only session-authenticated requests for valid assessment IDs are forwarded; backend enforces ownership and partial gate eligibility.
 * Execution flow:
 * 1. Validate route ID and forward POST `/assessments/:id/final-report` via shared proxy helper.
 * 2. Validate upstream payload against `generateAssessmentFinalReportResultSchema`.
 * Failure cases:
 * - Upstream 403/404/409/422 problems pass through; malformed upstream payloads fail as 502.
 * Side effects:
 * - Generates or refreshes the ACTIVE FINAL_REPORT artifact without changing unfinished assessment lifecycles.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return proxyAssessmentJson(request, (await params).id, "/final-report", {
    method: "POST",
    responseSchema: generateAssessmentFinalReportResultSchema,
  });
}
