import { HttpStatus } from "@nestjs/common";
import { AUTH_ERROR_CODES, AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { BILLING_ACTIONS } from "@lcsp/contracts/billing";
import type { RbacRequestContext } from "../../../../platform/rbac/interfaces/rbac-request.interface.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";

// Constructed only by the authenticated Admin command; worker JSON schemas never accept this authority.
export type AdminReconciliationSettlementContext = {
  caseId: string;
  rbacContext: RbacRequestContext;
  preview: boolean;
  previewToken?: string;
  auditRationale: string;
};
/**
 * Business purpose: Restrict manual usage settlement to an authenticated Admin with financial decision permission.
 * Business rules:
 * - Actor and permissions come from the server session, never request fields.
 * Execution flow: 1. Check actor identity and role. 2. Require reconciliation decision permission.
 * Failure cases:
 * - Return a masked 403 before reading or mutating a customer case.
 * Side effects:
 * - Pure authorization check; no wallet or provider access.
 */
export function assertAdminSettlement(
  context: RbacRequestContext,
  correlationId: string,
): void {
  // Both the public Admin use case and shared financial transaction enforce the same trusted authority.
  if (
    !context?.userId ||
    context.role !== AUTH_USER_ROLES.admin ||
    !context.permissions?.includes(BILLING_ACTIONS.reconciliationDecision)
  )
    throw problemException(AUTH_ERROR_CODES.rbacDenied, correlationId, {
      status: HttpStatus.FORBIDDEN,
    });
}
