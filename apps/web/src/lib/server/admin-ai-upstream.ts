import "server-only";
import type { NextRequest } from "next/server";
import type { ZodType } from "zod";
import { SHARED_ERROR_CODES } from "@lcsp/contracts/shared";
import { requireSessionToken } from "./session-token";
import { upstreamRequest, validatedUpstreamJson } from "./upstream-request";
import { problemJson } from "./problem-json";
import { isMockModeEnabled } from "./fixtures/response";
/**
 * Business purpose: Forward Admin AI settings and price mutations through the authenticated BFF.
 * Business rules:
 * - No internal secret endpoint is exposed; mock sessions cannot mutate a live service.
 * Execution flow: 1. Require session. 2. Validate request. 3. Forward auth/correlation. 4. Validate safe response.
 * Failure cases:
 * - Invalid JSON/input returns 400; upstream errors keep their problem status; malformed success fails closed.
 * Side effects:
 * - One upstream request; never logs request bodies or provider keys.
 */
export async function adminAiUpstream<TInput, TOutput>(
  request: NextRequest,
  path: string,
  output: ZodType<TOutput>,
  input?: ZodType<TInput>,
) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;
  const correlationId =
    request.headers.get("x-correlation-id")?.trim() || crypto.randomUUID();
  let body: string | undefined;
  if (input) {
    // Reject fixture mutations before a secret-bearing write could escape to the real API.
    if (isMockModeEnabled())
      return problemJson(SHARED_ERROR_CODES.forbidden, {
        status: 403,
        correlationId,
      });
    const parsed = input.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      return problemJson(SHARED_ERROR_CODES.validationFailed, {
        status: 400,
        correlationId,
      });
    body = JSON.stringify(parsed.data);
  }
  const upstream = await upstreamRequest(path, {
    method: request.method,
    bearerToken: session.token,
    headers: {
      "content-type": "application/json",
      "x-correlation-id": correlationId,
    },
    body,
    cache: "no-store",
  });
  return validatedUpstreamJson(upstream, (value) => {
    const parsed = output.safeParse(value);
    return parsed.success ? parsed.data : null;
  });
}
