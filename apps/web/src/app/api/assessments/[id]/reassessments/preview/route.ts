import type { NextRequest } from "next/server";
import {
  reassessmentPreviewRequestSchema,
  reassessmentPreviewResponseSchema,
} from "@lcsp/contracts/assessment-domain";
import { proxyAssessmentJson } from "@/lib/server/assessment-domain-proxy";

/**
 * Business purpose: Let the customer preview the exact commits, Rule Set and rules a reassessment would use.
 * Business rules:
 * - Validate the version selection here; the owner API resolves it to concrete ids and enforces ownership.
 * Execution flow:
 * 1. Resolve the base assessment id. 2. Proxy the validated selection and validate the plan response.
 * Failure cases:
 * - Invalid payload, session or upstream rejection becomes a shared problem response.
 * Side effects:
 * - Forwards one request; the API stores the resolved plan and creates nothing else.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return proxyAssessmentJson(request, (await params).id, "/reassessments/preview", {
    method: "POST",
    bodySchema: reassessmentPreviewRequestSchema,
    responseSchema: reassessmentPreviewResponseSchema,
  });
}
