import { AUTH_ERROR_CODES } from "@lcsp/contracts/auth";

import { isMockModeEnabled } from "@/lib/server/fixtures/response";
import { problemJson, successJson } from "@/lib/server/problem-json";
import { upstreamJson, upstreamRequest } from "@/lib/server/upstream-request";

/**
 * Business purpose: Proxy email verification token confirmation from the browser to the backend auth API.
 * Business rules:
 * - Mock mode only accepts the synthetic `"mock-verify-token"` test fixture and rejects all other tokens with `EMAIL_VERIFICATION_INVALID`.
 * - Live requests forward the token payload verbatim without setting session cookies so sign-in still enforces MFA and workspace policies.
 * Execution flow:
 * 1. Validate against deterministic mock fixture when `isMockModeEnabled()` is active.
 * 2. Forward raw request body to `POST /auth/verify-email/confirm`.
 * 3. Relay the standardized backend `{ ok, data }` / `{ ok, problem }` envelope via `upstreamJson`.
 * Failure cases:
 * - Invalid, expired, revoked, or replayed verification tokens return HTTP 400 `EMAIL_VERIFICATION_INVALID`.
 * Side effects:
 * - Marks the target account's email verified in backend persistence when token validation succeeds.
 */
export async function POST(request: Request) {
  if (isMockModeEnabled()) {
    const body = (await request.json().catch(() => null)) as
      | { token?: unknown }
      | null;
    if (body?.token !== "mock-verify-token") {
      return problemJson(AUTH_ERROR_CODES.emailVerificationInvalid, {
        status: 400,
      });
    }
    return successJson({ verified: true });
  }

  const body = await request.text();
  const upstream = await upstreamRequest("/auth/verify-email/confirm", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });

  return upstreamJson(upstream);
}
