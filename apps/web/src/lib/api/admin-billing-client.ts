import type {
  BillingAdminDashboard,
  BillingAdminExportQuery,
  BillingAdminExportReport,
  BillingAdminGateway,
  BillingAdminPeriod,
  BillingAdminPaymentFilter,
} from "@lcsp/contracts/billing";
import {
  BILLING_ERROR_CODES,
  billingAdminDashboardQuerySchema,
  billingAdminDashboardSchema,
  billingAdminExportQuerySchema,
  billingAdminExportReportSchema,
} from "@lcsp/contracts/billing";
import { apiRequest } from "./api-request";

export type AdminBillingQuery = {
  search?: string;
  period: BillingAdminPeriod;
  status: BillingAdminPaymentFilter;
  gateway: BillingAdminGateway;
  page: number;
  pageSize: number;
};

/**
 * Business purpose: Load the authorized Admin payment report for the complete validated filter selection.
 * Business rules:
 * - Search is bounded and forwarded to the server; envelope parsing remains in apiRequest.
 * Execution flow:
 * 1. Validate the query, serialize filters and search, then validate the returned report projection.
 * Failure cases:
 * - Rejected queries, upstream problems or invalid responses fail without fabricating report data.
 * Side effects:
 * - Read-only API request; no wallet or payment mutations.
 */
export async function fetchAdminBilling(
  query: AdminBillingQuery,
): Promise<BillingAdminDashboard> {
  const queryResult = billingAdminDashboardQuerySchema.safeParse(query);
  if (!queryResult.success) {
    throw new Error(BILLING_ERROR_CODES.validationFailed);
  }
  const validatedQuery = queryResult.data;
  const params = new URLSearchParams({
    period: validatedQuery.period,
    status: validatedQuery.status,
    gateway: validatedQuery.gateway,
    page: String(validatedQuery.page),
    pageSize: String(validatedQuery.pageSize),
  });
  // Include search in both the page request and full export scope.
  if (validatedQuery.search) params.set("search", validatedQuery.search);
  const response = await apiRequest(`/api/admin/billing?${params}`);
  if (!response.ok) {
    throw new Error(response.problemCode ?? "ADMIN_BILLING_FAILED");
  }
  const payload = billingAdminDashboardSchema.safeParse(response.payload);
  if (!payload.success) {
    throw new Error(BILLING_ERROR_CODES.validationFailed);
  }
  return payload.data;
}

/**
 * Business purpose: Load the authorized Admin payment report for the complete validated filter selection.
 * Business rules:
 * - Search is bounded and forwarded to the server; envelope parsing remains in apiRequest.
 * Execution flow:
 * 1. Validate the query, serialize filters and search, then validate the returned report projection.
 * Failure cases:
 * - Rejected queries, upstream problems or invalid responses fail without fabricating report data.
 * Side effects:
 * - Read-only API request; no wallet or payment mutations.
 */
export async function fetchAdminBillingExport(
  query: BillingAdminExportQuery,
): Promise<BillingAdminExportReport> {
  const queryResult = billingAdminExportQuerySchema.safeParse(query);
  if (!queryResult.success) {
    throw new Error(BILLING_ERROR_CODES.validationFailed);
  }
  const validatedQuery = queryResult.data;
  const params = new URLSearchParams({
    period: validatedQuery.period,
    status: validatedQuery.status,
    gateway: validatedQuery.gateway,
  });
  // Include search in both the page request and full export scope.
  if (validatedQuery.search) params.set("search", validatedQuery.search);
  const response = await apiRequest(`/api/admin/billing/export?${params}`);
  if (!response.ok) {
    throw new Error(response.problemCode ?? "ADMIN_BILLING_FAILED");
  }
  const payload = billingAdminExportReportSchema.safeParse(response.payload);
  if (!payload.success) {
    throw new Error(BILLING_ERROR_CODES.validationFailed);
  }
  return payload.data;
}
