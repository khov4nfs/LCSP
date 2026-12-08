import { NextRequest } from "next/server";
import {
  BILLING_ERROR_CODES,
  billingAdminDashboardQuerySchema,
  billingAdminDashboardSchema,
} from "@lcsp/contracts/billing";
import { problemJson } from "@/lib/server/problem-json";
import { requireSessionToken } from "@/lib/server/session-token";
import { upstreamRequest } from "@/lib/server/upstream-request";
import { validatedBillingUpstreamJson } from "@/lib/server/billing-upstream";

/**
 * Business purpose: Proxy the authorized Admin payment report with validated search and filter scope.
 * Business rules:
 * - Require the server session; query normalization never grants authorization or accepts financial authority.
 * Execution flow:
 * 1. Validate report parameters and forward the session and normalized search through the shared upstream helper.
 * Failure cases:
 * - Missing sessions and malformed filters produce canonical problems; upstream failures retain their status.
 * Side effects:
 * - Read-only upstream request and JSON projection; no payment writes.
 */
export async function GET(request: NextRequest) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;

  const params = request.nextUrl.searchParams;
  const queryResult = billingAdminDashboardQuerySchema.safeParse({
    search: params.get("search") ?? undefined,
    period: params.get("period") ?? undefined,
    status: params.get("status") ?? undefined,
    gateway: params.get("gateway") ?? undefined,
    page: params.get("page") ?? undefined,
    pageSize: params.get("pageSize") ?? undefined,
  });
  if (!queryResult.success) {
    return problemJson(BILLING_ERROR_CODES.validationFailed, { status: 400 });
  }
  const query = new URLSearchParams({
    period: queryResult.data.period,
    status: queryResult.data.status,
    gateway: queryResult.data.gateway,
    page: String(queryResult.data.page),
    pageSize: String(queryResult.data.pageSize),
  });

  // Preserve validated search for upstream filtering; never filter a single client-side page.
  if (queryResult.data.search) query.set("search", queryResult.data.search);
  return validatedBillingUpstreamJson(
    await upstreamRequest(`/admin/billing?${query.toString()}`, {
      bearerToken: session.token,
    }),
    billingAdminDashboardSchema,
  );
}
