import type { NextRequest } from "next/server";
import { proxyAdminPaymentDecision } from "@/lib/server/admin-payment-decisions";
/**
 * Business purpose: Load safe Admin payment evidence through the authenticated BFF.
 * Business rules:
 * - The shared proxy requires a session and delegates Admin authorization to the API.
 * Execution flow:
 * 1. Read the route ID and delegate validated upstream handling.
 * Failure cases:
 * - Missing sessions, invalid IDs and API failures retain canonical problem responses.
 * Side effects:
 * - Read-only upstream request.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ paymentId: string }> }) {
  return proxyAdminPaymentDecision(request, (await params).paymentId);
}
