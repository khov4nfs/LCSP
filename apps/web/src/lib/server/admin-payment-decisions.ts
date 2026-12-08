import "server-only";
import type { NextRequest } from "next/server";
import {
  BILLING_ERROR_CODES,
  billingResourceIdSchema,
  billingPaymentPreviewRequestSchema,
  billingAdminResolveSchema,
  billingAdminRejectSchema,
} from "@lcsp/contracts/billing";
import { requireSessionToken } from "./session-token";
import { upstreamJson, upstreamRequest } from "./upstream-request";
import { problemJson } from "./problem-json";

// An allowlist keeps dynamic BFF paths from becoming arbitrary upstream writes.
const operations = {
  preview: { method: "POST", schema: billingPaymentPreviewRequestSchema },
  resolve: { method: "PATCH", schema: billingAdminResolveSchema },
  reject: { method: "PATCH", schema: billingAdminRejectSchema },
} as const;

/**
 * Business purpose: Forward validated Admin payment investigations and decisions through the authenticated BFF.
 * Business rules:
 * - Require a session and a valid payment ID; only preview, resolve and reject are forwarded.
 * - Backend Admin authorization and optimistic version checks remain authoritative.
 * Execution flow:
 * 1. Validate path/body and session. 2. Forward the scoped request and correlation ID through shared upstream handling.
 * Failure cases:
 * - Invalid input returns a canonical 400 problem; upstream failures retain their status.
 * Side effects:
 * - Detail/preview are read-only; confirmed decisions may change payment state and credit an order once.
 */
export async function proxyAdminPaymentDecision(
  request: NextRequest,
  paymentId: string,
  operation?: string,
) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;
  if (!billingResourceIdSchema.safeParse(paymentId).success)
    return problemJson(BILLING_ERROR_CODES.validationFailed, { status: 400 });
  const path = `/admin/billing/reconciliation/${encodeURIComponent(paymentId)}`;
  const headers: Record<string, string> = {};
  const correlation = request.headers.get("x-correlation-id");
  if (correlation) headers["x-correlation-id"] = correlation;
  if (!operation)
    return upstreamJson(
      await upstreamRequest(path, { bearerToken: session.token, headers }),
    );
  const config = Object.hasOwn(operations, operation)
    ? operations[operation as keyof typeof operations]
    : undefined;
  if (!config)
    return problemJson(BILLING_ERROR_CODES.validationFailed, { status: 400 });
  const parsed = config.schema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success)
    return problemJson(BILLING_ERROR_CODES.validationFailed, { status: 400 });
  // Only validated fields cross the boundary; account/credit authority cannot be supplied by the browser.
  return upstreamJson(
    await upstreamRequest(`${path}/${operation}`, {
      method: config.method,
      bearerToken: session.token,
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(parsed.data),
    }),
  );
}
