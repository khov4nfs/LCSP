import type { NextRequest } from "next/server";
import { z } from "zod";
import {
  COMPLIANCE_RULE_SET_ERROR_CODES,
  ruleSetDiffSchema,
} from "@lcsp/contracts/compliance-rule-set";
import { requireSessionToken } from "@/lib/server/session-token";
import { problemJson } from "@/lib/server/problem-json";
import {
  upstreamRequest,
  validatedUpstreamJson,
} from "@/lib/server/upstream-request";

/**
 * Business purpose: Forward an Admin's Rule Set comparison read through the authenticated BFF
 *   boundary.
 *
 * Business rules:
 * - An Admin session is required; only UUID identifiers are forwarded and the backend owns
 *   comparability (which version a Rule Set is compared with, and whether a pair is allowed).
 * - `against` is optional; omitting it lets the backend compare with the version the Rule Set
 *   replaced.
 *
 * Execution flow:
 * 1. Authenticate the session and validate the path UUID and the optional `against` UUID.
 * 2. Forward GET `/admin/compliance-rule-sets/:id/diff` and validate the response against
 *    `ruleSetDiffSchema`.
 *
 * Failure cases:
 * - A malformed path or `against` identifier returns the shared 422
 *   `COMPLIANCE_RULE_SET_SUBMIT_REQUEST_INVALID` problem (the same policy as the sibling Rule Set
 *   result route) before reaching the backend; session failures, upstream problems and
 *   response-schema failures follow the shared proxy policy.
 *
 * Side effects:
 * - One upstream read; no local state is changed.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ ruleSetVersionId: string }> },
) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;
  const { ruleSetVersionId } = await context.params;
  const id = z.uuid().safeParse(ruleSetVersionId);
  // Only a UUID is ever interpolated into the upstream path/query, so nothing else can be injected.
  const againstRaw = request.nextUrl.searchParams.get("against");
  const against = againstRaw === null ? null : z.uuid().safeParse(againstRaw);
  if (!id.success || (against && !against.success))
    return problemJson(COMPLIANCE_RULE_SET_ERROR_CODES.submitRequestInvalid, {
      status: 422,
    });
  const search = against?.success ? `?against=${against.data}` : "";
  return validatedUpstreamJson(
    await upstreamRequest(`/admin/compliance-rule-sets/${id.data}/diff${search}`, {
      bearerToken: session.token,
    }),
    (data) => {
      const parsed = ruleSetDiffSchema.safeParse(data);
      return parsed.success ? parsed.data : null;
    },
  );
}
