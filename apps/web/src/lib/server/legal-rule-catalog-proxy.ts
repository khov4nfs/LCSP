// Enforce server-only execution: proxy legal rule catalog requests to backend
import "server-only";

import type { NextRequest } from "next/server";
import { z } from "zod";
import * as C from "@lcsp/contracts/legal-rule-catalog";
import { requireSessionToken } from "./session-token";
import { upstreamRequest, validatedUpstreamJson } from "./upstream-request";
import { problemJson } from "./problem-json";

const exportStructureResponseSchema =
  C.legalRuleCatalogExportStructureSchema ??
  z.strictObject({
    schemaVersion: z.string(),
    exportedAt: z.string(),
    catalogVersionId: z.string(),
    catalogVersion: z.string(),
    expectedCatalogRevision: z.number().int().positive(),
    legalSourceVersionId: z.string(),
    allowedMainGroups: z.array(z.string()),
    documents: z.array(z.unknown()),
    catalogRules: z.array(z.unknown()),
    importTemplate: z.record(z.string(), z.unknown()),
  });

const routes = [
  { method: "GET", pattern: /^$/, response: C.legalRuleCatalogListSchema },
  { method: "GET", pattern: /^[^/]+\/rules$/, response: C.legalRulePageSchema },
  {
    // Read-only export of full source chunks, catalog rules, and import template JSON.
    method: "GET",
    pattern: /^[^/]+\/export-structure$/,
    response: exportStructureResponseSchema,
  },
  {
    method: "GET",
    pattern: /^preparations\/[^/]+$/,
    response: C.preparationRuleBatchSchema,
  },
  {
    method: "GET",
    pattern: /^rules\/[^/]+\/results$/,
    response: C.preparationRuleHistorySchema,
  },
  {
    method: "GET",
    pattern: /^source-provisions$/,
    response: C.legalRuleSourceProvisionPageSchema,
  },
  {
    method: "GET",
    pattern: /^source-provisions\/identities$/,
    response: C.legalRuleSourceProvisionIdentityListSchema,
  },
  {
    method: "POST",
    pattern: /^[^/]+\/source-provisions\/import-batch$/,
    request: C.legalRuleSourceProvisionBatchImportSchema,
    response: C.legalRuleSourceProvisionBatchImportResultSchema,
  },
  {
    method: "POST",
    pattern: /^$/,
    request: C.legalRuleCatalogWriteSchema,
    response: C.legalRuleCatalogSchema,
  },
  {
    method: "POST",
    pattern: /^[^/]+\/rules$/,
    request: C.legalRuleWriteSchema,
    response: C.legalRuleSavedSchema,
  },
  {
    method: "POST",
    pattern: /^[^/]+\/source-provisions\/import$/,
    request: C.legalRuleSourceProvisionImportSchema,
    response: C.legalRuleSavedSchema,
  },
  {
    method: "POST",
    pattern: /^[^/]+\/assessment-rules\/activate$/,
    request: C.legalRuleActivationRequestSchema,
    response: C.legalRuleActivationResultSchema,
  },
  {
    // Read-only: lists which ACTIVE results can seed a new selection; changes nothing.
    method: "GET",
    pattern: /^[^/]+\/assessment-rules\/active-baseline$/,
    response: C.activeBaselineSchema,
  },
  {
    // Read-only: reuses the activation body to preview the diff against ACTIVE but never publishes.
    method: "POST",
    pattern: /^[^/]+\/assessment-rules\/activation-preview$/,
    request: C.legalRuleActivationRequestSchema,
    response: C.legalRuleActivationPreviewSchema,
  },
  {
    // Externally authored Assessment Rules are recorded as prepared results; activation stays a separate call.
    method: "POST",
    pattern: /^[^/]+\/assessment-rules\/import$/,
    request: C.assessmentRuleImportRequestSchema,
    response: C.assessmentRuleImportResultSchema,
  },
  {
    // Brings unchanged prepared results of an earlier catalog onto a draft catalog; changed rules are only reported.
    method: "POST",
    pattern: /^[^/]+\/carry-forward$/,
    request: C.carryForwardRequestSchema,
    response: C.carryForwardReportSchema,
  },
  {
    method: "POST",
    pattern: /^selections$/,
    request: C.legalRuleSelectionSchema,
    response: C.legalRuleSelectionResultSchema,
  },
  {
    method: "POST",
    pattern: /^preparations$/,
    request: C.legalRuleBulkSchema,
    response: C.preparationRuleBatchSchema,
  },
  {
    method: "POST",
    pattern: /^preparations\/[^/]+\/retries$/,
    request: C.legalRuleRetrySchema,
    response: C.preparationRuleBatchSchema,
  },
  {
    method: "POST",
    pattern: /^rules\/[^/]+\/regenerate$/,
    request: C.legalRuleRegenerateSchema,
    response: C.preparationRuleBatchSchema,
  },
  {
    method: "POST",
    pattern: /^runs\/[^/]+\/cancel$/,
    request: z.strictObject({}),
    response: C.preparationRuleClaimSchema,
  },
  {
    method: "GET",
    pattern: /^[^/]+\/scope-authorizations\/[^/]+$/,
    response: C.selectedScopeAuthorizationDetailSchema,
  },
  {
    method: "POST",
    pattern: /^[^/]+\/scope-authorizations\/submit$/,
    request: C.selectedScopeAuthorizationSubmitSchema,
    response: C.selectedScopeAuthorizationSummarySchema,
  },
  {
    method: "POST",
    pattern: /^[^/]+\/scope-authorizations\/approve$/,
    request: C.selectedScopeAuthorizationApproveSchema,
    response: C.selectedScopeAuthorizationSummarySchema,
  },
  {
    method: "GET",
    pattern: /^[^/]+\/rules\/[^/]+\/scope-authorizations$/,
    response: C.selectedScopeAuthorizationListSchema,
  },
  {
    method: "POST",
    pattern: /^[^/]+\/scope-authorizations\/revoke$/,
    request: C.selectedScopeAuthorizationRevokeSchema,
    response: C.selectedScopeAuthorizationSummarySchema,
  },
  {
    method: "DELETE",
    pattern: /^[^/]+$/,
    response: C.legalRuleCatalogDeleteResponseSchema,
  },
];

/**
 * Business purpose: Proxy the Admin selected-rule workflow through the shared session and upstream envelope boundary.
 * Business rules:
 * - Only known methods/paths and validated payloads are forwarded; API Admin authorization remains authoritative.
 * Execution flow:
 * 1. Require session and match route
 * 2. Validate input
 * 3. Forward once and validate the response.
 * Failure cases:
 * - Unrecognized routes and invalid bodies return a typed problem; upstream authorization and stale-revision failures are preserved.
 * Side effects:
 * - One upstream read or explicit mutation; no domain or model work is executed in the BFF.
 */
export async function proxyLegalRuleCatalog(
  request: NextRequest,
  context: { params: Promise<{ segments?: string[] }> },
) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;
  const segments = (await context.params).segments ?? [];
  const path = segments.join("/");
  const route = routes.find(
    (item) => item.method === request.method && item.pattern.test(path),
  );
  if (!route)
    return problemJson(C.LEGAL_RULE_CATALOG_ERRORS.NOT_FOUND, { status: 404 });
  let body: string | undefined;
  if ("request" in route && route.request) {
    const parsed = route.request.safeParse(
      await request.json().catch(() => null),
    );
    if (!parsed.success)
      return problemJson(C.LEGAL_RULE_CATALOG_ERRORS.INVALID, { status: 422 });
    body = JSON.stringify(parsed.data);
  }
  return validatedUpstreamJson(
    await upstreamRequest(
      `/admin/legal-rule-catalog${path ? `/${segments.map(encodeURIComponent).join("/")}` : ""}${request.nextUrl.search}`,
      {
        bearerToken: session.token,
        method: request.method,
        ...(body
          ? { body, headers: { "content-type": "application/json" } }
          : {}),
      },
    ),
    (data) => {
      const parsed = route.response.safeParse(data);
      return parsed.success ? parsed.data : null;
    },
  );
}
