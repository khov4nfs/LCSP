import type { NextRequest } from "next/server";
import { proxyAdminPaymentDecision } from "@/lib/server/admin-payment-decisions";
/**
 * Business purpose: Forward an explicit Admin payment preview or decision.
 * Business rules:
 * - Shared validation allowlists operations and bodies; backend version and role guards remain authoritative.
 * Execution flow:
 * 1. Read payment and operation selectors and delegate the scoped shared proxy.
 * Failure cases:
 * - Invalid operations or evidence fail before forwarding; upstream conflicts retain their HTTP status.
 * Side effects:
 * - Preview is read-only; confirmed decisions may update payment state or credit an order once.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ paymentId: string; operation: string }> }) {
  const { paymentId, operation } = await params;
  return proxyAdminPaymentDecision(request, paymentId, operation);
}
