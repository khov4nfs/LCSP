import { resolvePublicOrigin } from "@/lib/http/request-origin";
import { isMockModeEnabled } from "@/lib/server/fixtures/response";
import { successJson } from "@/lib/server/problem-json";
import { upstreamJson, upstreamRequest } from "@/lib/server/upstream-request";

/**
 * Business purpose: Proxy verification email resend requests through the web BFF with public origin context.
 * Business rules:
 * - Forward `x-app-origin` so verification links returned in email target the user's current web origin.
 * - Relay backend enumeration-safe responses unchanged (`ok: true` whether email exists or is already verified).
 * Execution flow:
 * 1. Short-circuit cleanly in mock mode with `{ requested: true }`.
 * 2. Read the request body and resolve `x-app-origin`.
 * 3. Forward `POST /auth/verify-email/resend` and return `upstreamJson(upstream)`.
 * Failure cases:
 * - Validation failures (malformed email) return HTTP 400 problem envelopes; transient upstream failures relay backend problem status.
 * Side effects:
 * - Triggers backend verification token rotation and outbound verification email for unverified active accounts.
 */
export async function POST(request: Request) {
  if (isMockModeEnabled()) {
    return successJson({ requested: true });
  }

  const body = await request.text();
  const origin = resolvePublicOrigin(request);
  const upstream = await upstreamRequest("/auth/verify-email/resend", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-app-origin": origin,
    },
    body,
  });

  return upstreamJson(upstream);
}
