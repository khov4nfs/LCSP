import type { NextRequest } from "next/server";
import { z } from "zod";
import {
  reassessmentConfirmRequestSchema,
  reassessmentLineageEntrySchema,
  reassessmentOutcomeSchema,
} from "@lcsp/contracts/assessment-domain";
import { proxyAssessmentJson } from "@/lib/server/assessment-domain-proxy";

/**
 * Business purpose: Create a new assessment from a confirmed plan and start its audit.
 * Business rules:
 * - Plan id, plan digest and idempotency key are validated here; the owner API enforces ownership,
 *   plan freshness, billing and idempotency.
 * Execution flow:
 * 1. Resolve the base assessment id. 2. Proxy the confirmation and validate the outcome.
 * Failure cases:
 * - Invalid payload, session or upstream problem becomes a shared problem response.
 * Side effects:
 * - Forwards one command that creates the reassessment upstream.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return proxyAssessmentJson(request, (await params).id, "/reassessments", {
    method: "POST",
    bodySchema: reassessmentConfirmRequestSchema,
    responseSchema: reassessmentOutcomeSchema,
  });
}

/**
 * Business purpose: List the reassessments started from one assessment so history branches stay visible.
 * Business rules:
 * - Ownership is enforced upstream; a foreign assessment looks missing.
 * Execution flow:
 * 1. Resolve the id. 2. Proxy and validate the lineage list.
 * Failure cases:
 * - Upstream problems pass through; an invalid projection becomes a 502 problem.
 * Side effects:
 * - Read-only upstream request.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return proxyAssessmentJson(request, (await params).id, "/reassessments", {
    responseSchema: z.array(reassessmentLineageEntrySchema),
  });
}
