import type { NextRequest } from "next/server";
import { z } from "zod";
import {
  RULE_SET_REACTIVATION_ERROR_CODES,
  complianceRuleSetReactivationRequestSchema,
  complianceRuleSetReactivationResultSchema,
} from "@lcsp/contracts/compliance-rule-set";
import { requireSessionToken } from "@/lib/server/session-token";
import { problemJson } from "@/lib/server/problem-json";
import {
  upstreamRequest,
  validatedUpstreamJson,
} from "@/lib/server/upstream-request";

/**
 * Business purpose: Forward an Admin's controlled historical Rule Set reactivation command through the authenticated BFF boundary.
 *
 * Business rules:
 * - An Admin session is required and only UUID target identifiers matching `complianceRuleSetReactivationRequestSchema` are forwarded.
 * - Precondition, authority, and active-pointer invariants stay exclusively enforced by the backend command handler.
 *
 * Execution flow:
 * 1. Authenticate the caller's session token and validate the UUID path param.
 * 2. Parse and validate the JSON request body against `complianceRuleSetReactivationRequestSchema`.
 * 3. Forward POST to `/admin/compliance-rule-sets/:ruleSetVersionId/reactivate` and validate the response contract.
 *
 * Failure cases:
 * - Invalid UUIDs or malformed JSON bodies reject with HTTP 422 `RULE_SET_REACTIVATION_REQUEST_INVALID` before reaching the backend.
 * - Upstream conflicts, authorization failures, and malformed responses propagate through the shared problem envelope.
 *
 * Side effects:
 * - Dispatches one upstream reactivation mutation; no local or browser state is mutated here.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ ruleSetVersionId: string }> },
) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;
  const { ruleSetVersionId } = await context.params;
  const id = z.uuid().safeParse(ruleSetVersionId);
  if (!id.success)
    return problemJson(RULE_SET_REACTIVATION_ERROR_CODES.REQUEST_INVALID, {
      status: 422,
    });
  const body = complianceRuleSetReactivationRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!body.success)
    return problemJson(RULE_SET_REACTIVATION_ERROR_CODES.REQUEST_INVALID, {
      status: 422,
    });
  return validatedUpstreamJson(
    await upstreamRequest(`/admin/compliance-rule-sets/${id.data}/reactivate`, {
      method: "POST",
      bearerToken: session.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body.data),
    }),
    (data) => {
      const parsed = complianceRuleSetReactivationResultSchema.safeParse(data);
      return parsed.success ? parsed.data : null;
    },
  );
}
