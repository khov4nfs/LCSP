import "server-only";
import type { NextRequest } from "next/server";
import {
  cancelModelTariffAssignmentSchema,
  cancelModelTariffAssignmentResponseSchema,
} from "@lcsp/contracts/billing";
import { adminAiUpstream } from "@/lib/server/admin-ai-upstream";
/**
 * Business purpose: Forward an Admin's future-price cancellation without exposing persistence details.
 * Business rules:
 * - Shared session, mock-mutation and validation guards apply; NestJS enforces Admin role and actual cancellation eligibility.
 * Execution flow: 1. Read and encode the period ID. 2. Validate payload. 3. Forward the authenticated command and canonical response.
 * Failure cases:
 * - Invalid inputs and upstream failures use shared problem handling.
 * Side effects:
 * - One upstream cancellation; does not access the database or provider directly.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  // Use the shared BFF helper so session and correlation handling stay identical to price creation.
  const { id } = await context.params;
  return adminAiUpstream(
    request,
    `/admin/billing/model-pricing/assignments/${encodeURIComponent(id)}/cancel`,
    cancelModelTariffAssignmentResponseSchema,
    cancelModelTariffAssignmentSchema,
  );
}
