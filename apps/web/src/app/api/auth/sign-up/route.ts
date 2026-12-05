import { AUTH_ERROR_CODES, SIGN_UP_ERROR_CODES } from "@lcsp/contracts/auth";
import { SHARED_ERROR_CODES } from "@lcsp/contracts/shared";

import { resolvePublicOrigin } from "@/lib/http/request-origin";
import { isMockModeEnabled } from "@/lib/server/fixtures/response";
import { problemJson, successJson } from "@/lib/server/problem-json";
import { upstreamRequest } from "@/lib/server/upstream-request";

type SignUpApiSuccess = {
  verification_required: true;
  expires_at?: string;
};

/**
 * Business purpose: Handle self-service registration through the web BFF while enforcing pending email verification.
 * Business rules:
 * - Forwarding registration must include the caller's public origin for constructing email verification links.
 * - Never issue or set an authenticated session cookie during registration; users must verify email first.
 * - Sanitize upstream error codes so internal API exceptions never leak across the BFF boundary.
 * Execution flow:
 * 1. Parse JSON registration body and short-circuit with mock pending-verification response when mock mode is enabled.
 * 2. Resolve the public request origin and forward credentials plus `x-app-origin` to `POST /auth/sign-up`.
 * 3. Map disallowed/unknown failures via `safeSignUpErrorCode` and validate the `verification_required` response shape.
 * 4. Return HTTP 201 with `{ verification_required: true }` without attaching any `lcsp_session` cookie.
 * Failure cases:
 * - Invalid registration fields or duplicate email return normalized HTTP 400/409 problem envelopes.
 * - Unexpected upstream shapes return HTTP 502 `UPSTREAM_RESPONSE_INVALID`.
 * Side effects:
 * - Calls backend registration API and emits verification email; does not mutate browser cookies.
 */
export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);

  if (isMockModeEnabled()) {
    return successJson({ verification_required: true }, { status: 201 });
  }

  const origin = resolvePublicOrigin(request);
  const upstream = await upstreamRequest("/auth/sign-up", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-app-origin": origin,
    },
    body: JSON.stringify(body),
  });

  if (!upstream.ok) {
    return problemJson(safeSignUpErrorCode(upstream.result), {
      status: upstream.status,
    });
  }

  if (!isSignUpApiSuccess(upstream.data)) {
    return problemJson(SHARED_ERROR_CODES.upstreamResponseInvalid, {
      status: 502,
    });
  }

  return successJson(
    {
      verification_required: true,
      ...(upstream.data.expires_at
        ? { expires_at: upstream.data.expires_at }
        : {}),
    },
    { status: 201 },
  );
}

/**
 * Business purpose: Type-guard backend sign-up responses to ensure mandatory email verification posture is confirmed.
 * Business rules:
 * - A valid registration response must explicitly carry `verification_required: true`.
 * - Reject legacy or tampered session-issuing responses so BFF never mistakenly treats registration as logged-in.
 * Execution flow:
 * 1. Check that the payload is a non-null object.
 * 2. Assert `verification_required === true`.
 * Failure cases:
 * - Returns `false` for null, primitives, or payloads missing `verification_required: true`.
 * Side effects:
 * - Pure type-narrowing predicate.
 */
function isSignUpApiSuccess(payload: unknown): payload is SignUpApiSuccess {
  return (
    typeof payload === "object" &&
    payload !== null &&
    (payload as { verification_required?: unknown }).verification_required ===
      true
  );
}

/**
 * Business purpose: Allowlist safe sign-up error codes before returning failure problems to the browser.
 * Business rules:
 * - Only expose documented registration codes (`EMAIL_ALREADY_EXISTS`, `PASSWORD_TOO_SHORT`, `INVALID_REQUEST`, `VALIDATION_FAILED`).
 * - Mask unexpected backend error codes behind `UPSTREAM_RESPONSE_INVALID`.
 * Execution flow:
 * 1. Extract `problem.code` from the upstream failure payload.
 * 2. Match against allowlisted registration error codes and fall back to `UPSTREAM_RESPONSE_INVALID`.
 * Failure cases:
 * - Unrecognized or malformed error envelopes safely downgrade to generic upstream failure code.
 * Side effects:
 * - Pure error-code sanitizer.
 */
function safeSignUpErrorCode(payload: unknown): string {
  const code = getProblemCode(payload);
  return code === SIGN_UP_ERROR_CODES.emailAlreadyExists ||
    code === SIGN_UP_ERROR_CODES.passwordTooShort ||
    code === SIGN_UP_ERROR_CODES.invalidRequest ||
    code === AUTH_ERROR_CODES.validationFailed
    ? code
    : SHARED_ERROR_CODES.upstreamResponseInvalid;
}

function getProblemCode(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const candidate = payload as {
    ok?: unknown;
    problem?: { code?: unknown };
  };
  return candidate.ok === false && typeof candidate.problem?.code === "string"
    ? candidate.problem.code
    : undefined;
}
