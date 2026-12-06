import {
  billingPaymentDecisionDetailSchema,
  billingPaymentDecisionResultSchema,
  billingPaymentPreviewSchema,
  BILLING_ERROR_CODES,
} from "@lcsp/contracts/billing";
import { apiRequest } from "./api-request";
import type { z } from "zod";

/**
 * Business purpose: Load safe payment facts or submit an explicit Admin decision.
 * Business rules:
 * - Shared apiRequest owns authentication/envelopes; responses must match the decision contract.
 * Execution flow:
 * 1. Send detail or selected decision request. 2. Validate server evidence before exposing it to the UI.
 * Failure cases:
 * - Problems and invalid payloads throw codes for localized feedback, never fabricate a successful credit/refund.
 * Side effects:
 * - Reads or confirmed payment writes through the BFF; no provider/bank calls.
 */
export async function requestPaymentDecision<T>(
  paymentId: string,
  schema: z.ZodType<T>,
  operation?: string,
  body?: unknown,
): Promise<T> {
  const response = await apiRequest(
    `/api/admin/billing/reconciliation/${encodeURIComponent(paymentId)}${operation ? `/${operation}` : ""}`,
    operation
      ? {
          method: "POST",
          body: JSON.stringify(body),
          headers: { "content-type": "application/json" },
        }
      : undefined,
  );
  if (!response.ok)
    throw new Error(
      response.problemCode ?? BILLING_ERROR_CODES.validationFailed,
    );
  return schema.parse(response.payload);
}
// Keep route selection out of components; the server still validates every body and state transition.
export const paymentDecisionSchemas = {
  detail: billingPaymentDecisionDetailSchema,
  preview: billingPaymentPreviewSchema,
  result: billingPaymentDecisionResultSchema,
};
