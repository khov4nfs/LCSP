import {
  AUTH_BACKUP_EMAIL_POLICIES,
  AUTH_PRIMARY_EMAIL_ADDRESS_POLICIES,
  type AuthUserRole,
  type AuthBackupEmailPolicy,
  type AuthPrimaryEmailAddressPolicy,
  AUTH_ERROR_CODES,
  MFA_RECOVERY_CODE_ACCESS_ACTIONS,
  type MfaRecoveryCodeAccessAction,
  type ProblemMeta,
  PROBLEM_KEYS,
  REQUIRED_ACTIONS,
  SIGN_UP_ERROR_CODES,
  linkedIdentitiesResponseSchema,
  type LinkedIdentitiesResponse,
  type OAuthIdentitySummary,
  capabilitySettingsSchema,
  type CapabilitySettingsResponse,
  type UpdateCapabilitySettingsInput,
  privacySettingsSchema,
  type PrivacySettingsResponse,
  type UpdatePrivacySettingsInput,
} from "@lcsp/contracts/auth";
import type { MessageKey } from "@lcsp/i18n";
import type { GenerateMfaRecoveryCodesOutcome } from "./types/mfa-recovery-codes.types";

import type {
  MfaRecoveryCodeVerifyRequest,
  MfaVerifyOutcome,
  MfaVerifyRequest,
} from "./types/mfa-verify.types";
import { apiRequest } from "./api-request.ts";
import { API_OUTCOME_KINDS } from "./outcome-kinds.ts";
import {
  getProblemCode,
  getProblemMessageKeys,
  getProblemMeta,
  getProblemRequiredAction,
} from "./problem-envelope.ts";

export type { MfaVerifyOutcome } from "./types/mfa-verify.types";

const SIGN_IN_ERROR_TITLE_KEYS = {
  invalidCredentials: PROBLEM_KEYS.invalidCredentialsTitle,
  temporaryLock: PROBLEM_KEYS.temporaryLockTitle,
  emailVerificationRequired: PROBLEM_KEYS.emailVerificationRequiredTitle,
} as const;

const SIGN_IN_ERROR_DETAIL_KEYS = {
  invalidCredentials: PROBLEM_KEYS.invalidCredentialsDetail,
  temporaryLock: PROBLEM_KEYS.temporaryLockDetail,
  emailVerificationRequired: PROBLEM_KEYS.emailVerificationRequiredDetail,
} as const;

type SignInErrorTitleKey =
  (typeof SIGN_IN_ERROR_TITLE_KEYS)[keyof typeof SIGN_IN_ERROR_TITLE_KEYS];

type SignInErrorDetailKey =
  (typeof SIGN_IN_ERROR_DETAIL_KEYS)[keyof typeof SIGN_IN_ERROR_DETAIL_KEYS];

export type SignInRequest = {
  email: string;
  password: string;
};

export type SignUpRequest = {
  email: string;
  display_name: string;
  password: string;
};

export type SignInWorkspaceOption = {
  id: string;
  name: string;
};

export type EnrollMfaOutcome =
  | {
      kind: typeof API_OUTCOME_KINDS.loaded;
      totpUri: string;
      recoveryCodes: string[];
    }
  | { kind: typeof API_OUTCOME_KINDS.mfaRequired }
  | { kind: typeof API_OUTCOME_KINDS.reauthRequired }
  | { kind: typeof API_OUTCOME_KINDS.sessionInvalid }
  | {
      kind: typeof API_OUTCOME_KINDS.error;
      titleKey: MessageKey;
      detailKey: MessageKey;
    };

export type MfaRecoveryCodeAccessOutcome =
  | { kind: typeof API_OUTCOME_KINDS.saved }
  | {
      kind: typeof API_OUTCOME_KINDS.error;
      titleKey: MessageKey;
      detailKey: MessageKey;
    };

export type DisableMfaOutcome =
  | { kind: typeof API_OUTCOME_KINDS.disabled }
  | { kind: typeof API_OUTCOME_KINDS.mfaRequired }
  | { kind: typeof API_OUTCOME_KINDS.reauthRequired }
  | { kind: typeof API_OUTCOME_KINDS.sessionInvalid }
  | {
      kind: typeof API_OUTCOME_KINDS.error;
      titleKey: MessageKey;
      detailKey: MessageKey;
    };

export type PasswordReauthRequest = {
  password: string;
};

export type SensitiveRouteCheckRequest = {
  method: string;
  path: string;
};

export type SensitiveRouteCheck = {
  is_sensitive: boolean;
  route_id: string | null;
  reauth_required: boolean;
  verified_at: string | null;
  expires_at: string | null;
};

export type PasswordReauthOutcome =
  | { kind: typeof API_OUTCOME_KINDS.verified }
  | { kind: typeof API_OUTCOME_KINDS.invalid }
  | { kind: typeof API_OUTCOME_KINDS.sessionInvalid }
  | {
      kind: typeof API_OUTCOME_KINDS.error;
      titleKey: MessageKey;
      detailKey: MessageKey;
    };

export type RequestRecoveryRequest = {
  email: string;
};

export type RequestRecoveryOutcome =
  | { kind: typeof API_OUTCOME_KINDS.requested }
  | {
      kind: typeof API_OUTCOME_KINDS.error;
      titleKey: MessageKey;
      detailKey: MessageKey;
    };

export type ConfirmRecoveryRequest = {
  token: string;
  new_password: string;
};

export type ConfirmRecoveryOutcome =
  | { kind: typeof API_OUTCOME_KINDS.verified }
  | { kind: typeof API_OUTCOME_KINDS.invalid }
  | {
      kind: typeof API_OUTCOME_KINDS.error;
      titleKey: MessageKey;
      detailKey: MessageKey;
    };

export type UpdateProfileRequest = {
  display_name?: string;
  recovery_email?: string;
  primary_email_address_policy?: AuthPrimaryEmailAddressPolicy;
  backup_recovery_email_policy?: AuthBackupEmailPolicy;
};

export type UpdateProfileOutcome =
  | { kind: typeof API_OUTCOME_KINDS.saved }
  | { kind: typeof API_OUTCOME_KINDS.reauthRequired }
  | { kind: typeof API_OUTCOME_KINDS.mfaRequired }
  | { kind: typeof API_OUTCOME_KINDS.sessionInvalid }
  | {
      kind: typeof API_OUTCOME_KINDS.validationError;
      titleKey: MessageKey;
      detailKey: MessageKey;
    }
  | {
      kind: typeof API_OUTCOME_KINDS.error;
      titleKey: MessageKey;
      detailKey: MessageKey;
    };

export type AuthSettingsProfile = {
  user_id: string;
  email: string;
  email_verified: boolean;
  display_name: string | null;
  recovery_email: string | null;
  primary_email_address_policy: AuthPrimaryEmailAddressPolicy;
  backup_recovery_email_policy: AuthBackupEmailPolicy;
  created_at: string;
  updated_at: string;
  role: AuthUserRole;
  mfa_enrolled: boolean;
  mfa_enrolled_at: string | null;
  mfa_verified: boolean;
  mfa_verified_at: string | null;
  current_session_id: string;
  current_session_created_at: string;
  current_session_updated_at: string;
  current_session_expires_at: string;
};

export type AuthSessionSummary = {
  id: string;
  created_at: string;
  updated_at: string;
  expires_at: string;
  revoked_at: string | null;
  mfa_verified_at: string | null;
  is_current: boolean;
};

export type ConfirmEmailVerificationOutcome =
  | { kind: typeof API_OUTCOME_KINDS.verified }
  | { kind: typeof API_OUTCOME_KINDS.invalid }
  | {
      kind: typeof API_OUTCOME_KINDS.error;
      titleKey: MessageKey;
      detailKey: MessageKey;
    };

export type ResendEmailVerificationOutcome =
  | { kind: typeof API_OUTCOME_KINDS.requested }
  | {
      kind: typeof API_OUTCOME_KINDS.error;
      titleKey: MessageKey;
      detailKey: MessageKey;
    };

export type SignInOutcome =
  | { kind: typeof API_OUTCOME_KINDS.authenticated; role?: AuthUserRole }
  | {
      kind: typeof API_OUTCOME_KINDS.workspaceSelectionRequired;
      workspaces: SignInWorkspaceOption[];
    }
  | { kind: typeof API_OUTCOME_KINDS.mfaRequired }
  | { kind: typeof API_OUTCOME_KINDS.mfaEnrollmentRequired }
  | {
      kind: typeof API_OUTCOME_KINDS.error;
      titleKey: SignInErrorTitleKey;
      detailKey: SignInErrorDetailKey;
      lockedUntil?: string;
      retryAfterSeconds?: number;
      emailVerificationRequired?: boolean;
    };

export type SignUpOutcome =
  | { kind: typeof API_OUTCOME_KINDS.verificationRequired }
  | { kind: typeof API_OUTCOME_KINDS.emailAlreadyExists }
  | { kind: typeof API_OUTCOME_KINDS.passwordTooShort }
  | { kind: typeof API_OUTCOME_KINDS.validationError }
  | { kind: typeof API_OUTCOME_KINDS.error };

/**
 * Business purpose: Translate backend sign-in BFF responses into localized UI outcome states.
 * Business rules:
 * - Preserve explicit account challenges (`workspace_selection_required`, `mfa_required`, `mfa_enrolled`, `TEMPORARY_LOCKED`, `EMAIL_VERIFICATION_REQUIRED`).
 * - Fall back to generic invalid-credentials messaging only when no specific actionable state applies.
 * Execution flow:
 * 1. On success payloads, branch on workspace selection and MFA gates before reporting `authenticated`.
 * 2. On error payloads, preserve lockout metadata for `TEMPORARY_LOCKED` and flag `emailVerificationRequired` for `EMAIL_VERIFICATION_REQUIRED`.
 * 3. Default other failures to generic `invalidCredentials` localization keys.
 * Failure cases:
 * - Unrecognized error envelopes default to `invalidCredentials` without leaking backend internals.
 * Side effects:
 * - Pure mapping function; performs no network or state mutations.
 */
export function toSignInOutcome(
  payload: unknown,
  ok: boolean,
  problemCode = getProblemCode(payload),
): SignInOutcome {
  if (ok && isSignInSuccess(payload)) {
    if (payload.workspace_selection_required) {
      return {
        kind: API_OUTCOME_KINDS.workspaceSelectionRequired,
        workspaces: payload.workspaces ?? [],
      };
    }
    if (payload.mfa_required) {
      return payload.mfa_enrolled === false
        ? { kind: API_OUTCOME_KINDS.mfaEnrollmentRequired }
        : { kind: API_OUTCOME_KINDS.mfaRequired };
    }
    return {
      kind: API_OUTCOME_KINDS.authenticated,
      ...(payload.role ? { role: payload.role } : {}),
    };
  }

  if (problemCode === AUTH_ERROR_CODES.temporaryLock) {
    return {
      kind: API_OUTCOME_KINDS.error,
      titleKey: SIGN_IN_ERROR_TITLE_KEYS.temporaryLock,
      detailKey: SIGN_IN_ERROR_DETAIL_KEYS.temporaryLock,
      ...readTemporaryLockMetadata(getProblemMeta(payload)),
    };
  }

  if (problemCode === AUTH_ERROR_CODES.emailVerificationRequired) {
    return {
      kind: API_OUTCOME_KINDS.error,
      titleKey: SIGN_IN_ERROR_TITLE_KEYS.emailVerificationRequired,
      detailKey: SIGN_IN_ERROR_DETAIL_KEYS.emailVerificationRequired,
      emailVerificationRequired: true,
    };
  }

  return {
    kind: API_OUTCOME_KINDS.error,
    titleKey: SIGN_IN_ERROR_TITLE_KEYS.invalidCredentials,
    detailKey: SIGN_IN_ERROR_DETAIL_KEYS.invalidCredentials,
  };
}

function readTemporaryLockMetadata(meta: ProblemMeta | undefined) {
  const lockedUntil =
    typeof meta?.lockedUntil === "string" ? meta.lockedUntil : undefined;
  const retryAfterSeconds =
    typeof meta?.retryAfterSeconds === "number"
      ? meta.retryAfterSeconds
      : undefined;

  return {
    ...(lockedUntil ? { lockedUntil } : {}),
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  };
}

export async function signIn(
  credentials: SignInRequest,
): Promise<SignInOutcome> {
  const { payload, ok, problemCode } = await apiRequest("/api/auth/sign-in", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(credentials),
  });

  return toSignInOutcome(payload, ok, problemCode);
}

export async function signUp(request: SignUpRequest): Promise<SignUpOutcome> {
  const { ok, payload, problemCode } = await apiRequest("/api/auth/sign-up", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });

  return toSignUpOutcome(payload, ok, problemCode);
}

/**
 * Business purpose: Map BFF sign-up responses into localized verification-pending or registration-error outcomes.
 * Business rules:
 * - Successful registration must transition to `verificationRequired` (never direct authenticated workspace access).
 * - Map duplicate email, weak password, and validation problems to dedicated UI outcomes.
 * Execution flow:
 * 1. Return `verificationRequired` when `ok` is true.
 * 2. Switch on `problemCode` for `EMAIL_ALREADY_EXISTS`, `PASSWORD_TOO_SHORT`, and validation failures.
 * 3. Fall back to generic `error` outcome for unknown failures.
 * Failure cases:
 * - Any unknown upstream error maps safely to `API_OUTCOME_KINDS.error`.
 * Side effects:
 * - Pure outcome mapper.
 */
export function toSignUpOutcome(
  payload: unknown,
  ok: boolean,
  problemCode = getProblemCode(payload),
): SignUpOutcome {
  if (ok) {
    return { kind: API_OUTCOME_KINDS.verificationRequired };
  }

  switch (problemCode) {
    case SIGN_UP_ERROR_CODES.emailAlreadyExists:
      return { kind: API_OUTCOME_KINDS.emailAlreadyExists };
    case SIGN_UP_ERROR_CODES.passwordTooShort:
      return { kind: API_OUTCOME_KINDS.passwordTooShort };
    case SIGN_UP_ERROR_CODES.invalidRequest:
    case AUTH_ERROR_CODES.validationFailed:
      return { kind: API_OUTCOME_KINDS.validationError };
    default:
      return { kind: API_OUTCOME_KINDS.error };
  }
}

/**
 * Business purpose: Translate email confirmation API responses into verified, invalid-token, or failure UI states.
 * Business rules:
 * - Treat HTTP success envelopes as `verified`.
 * - Map `EMAIL_VERIFICATION_INVALID` explicitly to `invalid` so users are guided to request a fresh link.
 * Execution flow:
 * 1. Check `ok` boolean from `apiRequest`.
 * 2. Compare `problemCode` against `AUTH_ERROR_CODES.emailVerificationInvalid`.
 * 3. Default all other failures to localized generic request-failed keys.
 * Failure cases:
 * - Unexpected error responses map cleanly to typed `error` outcome without throwing.
 * Side effects:
 * - Pure outcome mapper.
 */
export function toConfirmEmailVerificationOutcome(
  payload: unknown,
  ok: boolean,
  problemCode = getProblemCode(payload),
): ConfirmEmailVerificationOutcome {
  if (ok) {
    return { kind: API_OUTCOME_KINDS.verified };
  }

  if (problemCode === AUTH_ERROR_CODES.emailVerificationInvalid) {
    return { kind: API_OUTCOME_KINDS.invalid };
  }

  return {
    kind: API_OUTCOME_KINDS.error,
    titleKey: "pages.verifyEmail.errors.requestFailedTitle",
    detailKey: "pages.verifyEmail.errors.requestFailedDetail",
  };
}

/**
 * Business purpose: Submit an email verification token to confirm ownership of a newly registered email address.
 * Business rules:
 * - Route all requests through `apiRequest` so cookie credentials and standard envelope parsing remain centralized.
 * - Return typed UI outcomes rather than exposing raw HTTP status codes or backend trace details.
 * Execution flow:
 * 1. POST `{ token }` JSON payload to `/api/auth/verify-email/confirm`.
 * 2. Map the response envelope through `toConfirmEmailVerificationOutcome`.
 * Failure cases:
 * - Rejected or invalid tokens map to `invalid` or `error` outcomes via `toConfirmEmailVerificationOutcome`.
 * Side effects:
 * - Triggers backend verification token consumption when valid.
 */
export async function confirmEmailVerification(request: {
  token: string;
}): Promise<ConfirmEmailVerificationOutcome> {
  const { payload, ok, problemCode } = await apiRequest(
    "/api/auth/verify-email/confirm",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    },
  );

  return toConfirmEmailVerificationOutcome(payload, ok, problemCode);
}

/**
 * Business purpose: Translate verification-email resend responses into safe UI feedback without leaking account status.
 * Business rules:
 * - Any HTTP 2xx response confirms the resend request safely.
 * - Non-2xx responses fall back to localized `pages.verifyEmail.errors.requestFailed*` messaging.
 * Execution flow:
 * 1. Return `{ kind: API_OUTCOME_KINDS.requested }` when `ok` is true.
 * 2. Return localized generic error keys otherwise.
 * Failure cases:
 * - Transport or validation failures surface generic error copy.
 * Side effects:
 * - Pure outcome mapper.
 */
export function toResendEmailVerificationOutcome(
  _payload: unknown,
  ok: boolean,
): ResendEmailVerificationOutcome {
  if (ok) {
    return { kind: API_OUTCOME_KINDS.requested };
  }

  return {
    kind: API_OUTCOME_KINDS.error,
    titleKey: "pages.verifyEmail.errors.requestFailedTitle",
    detailKey: "pages.verifyEmail.errors.requestFailedDetail",
  };
}

/**
 * Business purpose: Request a new email verification link for an unverified LCSP account.
 * Business rules:
 * - Uses shared `apiRequest` BFF transport so correlation headers and error envelopes remain consistent.
 * - Preserves backend anti-enumeration guarantees on nonexistent or already-verified addresses.
 * Execution flow:
 * 1. POST `{ email }` JSON payload to `/api/auth/verify-email/resend`.
 * 2. Return the normalized result from `toResendEmailVerificationOutcome`.
 * Failure cases:
 * - Invalid request payloads or server errors map to `API_OUTCOME_KINDS.error`.
 * Side effects:
 * - Requests token rotation and email delivery via the backend API.
 */
export async function resendEmailVerification(request: {
  email: string;
}): Promise<ResendEmailVerificationOutcome> {
  const { payload, ok } = await apiRequest("/api/auth/verify-email/resend", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });

  return toResendEmailVerificationOutcome(payload, ok);
}

/**
 * Business purpose: Map an MFA OTP or recovery-code verification API response to a typed UI outcome.
 *
 * Business rules:
 * - Successful API verification maps directly to the verified outcome.
 * - Decryption failures (retryRecovery required action) map to an invalid outcome with targeted recovery instructions.
 * - Expired MFA enrollment candidates map to mfaEnrollmentExpired with a restartEnrollment action instructing the user to restart setup.
 * - Step-up reauthentication requirements map to reauthRequired without falsely invalidating the session.
 * - Rate limiting, invalid codes, and session errors map to discrete domain-level error states.
 *
 * Execution flow:
 * 1. Check if the HTTP response indicates success.
 * 2. If rejected, extract problem code and required action metadata.
 * 3. Return matching typed MfaVerifyOutcome variant with localized message keys.
 *
 * Failure cases:
 * - Unrecognized failures fall back to a generic request failed outcome.
 *
 * Side effects:
 * - None: pure mapping function.
 */
export function toMfaVerifyOutcome(
  payload: unknown,
  ok: boolean,
  problemCode = getProblemCode(payload),
): MfaVerifyOutcome {
  if (ok) {
    return { kind: API_OUTCOME_KINDS.verified };
  }

  if (
    problemCode === AUTH_ERROR_CODES.mfaEnrollmentExpired ||
    getProblemRequiredAction(payload) === REQUIRED_ACTIONS.restartEnrollment
  ) {
    return {
      kind: API_OUTCOME_KINDS.mfaEnrollmentExpired,
      requiredAction: REQUIRED_ACTIONS.restartEnrollment,
      titleKey: "pages.mfaVerify.enrollmentExpiredTitle",
      detailKey: "pages.mfaVerify.enrollmentExpiredDetail",
    };
  }

  if (problemCode === AUTH_ERROR_CODES.reauthRequired) {
    const action = getProblemRequiredAction(payload);
    const requiredAction =
      action && action !== REQUIRED_ACTIONS.none
        ? action
        : REQUIRED_ACTIONS.reauthenticate;
    return {
      kind: API_OUTCOME_KINDS.reauthRequired,
      requiredAction,
      titleKey: "auth.errors.reauthRequired.title",
      detailKey: "auth.errors.reauthRequired.detail",
    };
  }

  if (problemCode === AUTH_ERROR_CODES.sessionInvalid) {
    return { kind: API_OUTCOME_KINDS.sessionInvalid };
  }
  if (problemCode === AUTH_ERROR_CODES.mfaRateLimited) {
    return {
      kind: API_OUTCOME_KINDS.rateLimited,
      titleKey: "auth.errors.mfaRateLimited.title",
      detailKey: "auth.errors.mfaRateLimited.detail",
    };
  }
  if (problemCode === AUTH_ERROR_CODES.mfaRequired) {
    return { kind: API_OUTCOME_KINDS.mfaRequired };
  }
  if (problemCode === AUTH_ERROR_CODES.mfaInvalid) {
    const requiredAction = getProblemRequiredAction(payload);
    if (requiredAction === REQUIRED_ACTIONS.retryRecovery) {
      return {
        kind: API_OUTCOME_KINDS.invalid,
        requiredAction,
        titleKey: "pages.mfaVerify.errors.secretUnavailableTitle",
        detailKey: "pages.mfaVerify.errors.secretUnavailableDetail",
      };
    }
    return {
      kind: API_OUTCOME_KINDS.invalid,
      ...(requiredAction && requiredAction !== REQUIRED_ACTIONS.none
        ? { requiredAction }
        : {}),
      titleKey: "auth.errors.mfaInvalid.title",
      detailKey: "auth.errors.mfaInvalid.detail",
    };
  }

  return {
    kind: API_OUTCOME_KINDS.error,
    titleKey: "pages.mfaVerify.errors.requestFailedTitle",
    detailKey: "pages.mfaVerify.errors.requestFailedDetail",
  };
}

export async function verifyMfaOtp(
  request: MfaVerifyRequest,
): Promise<MfaVerifyOutcome> {
  const { payload, ok, problemCode } = await apiRequest(
    "/api/auth/mfa/verify-otp",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    },
  );

  return toMfaVerifyOutcome(payload, ok, problemCode);
}

export async function verifyMfaRecoveryCode(
  request: MfaRecoveryCodeVerifyRequest,
): Promise<MfaVerifyOutcome> {
  const { payload, ok, problemCode } = await apiRequest(
    "/api/auth/mfa/recovery-code/verify",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    },
  );

  return toMfaVerifyOutcome(payload, ok, problemCode);
}

/**
 * Business purpose: Map raw MFA enrollment API response into strongly typed client outcomes.
 *
 * Business rules:
 * - Successful responses must yield loaded outcome with TOTP URI and recovery codes.
 * - Session invalid, MFA required, and reauth required are mapped to discrete UI outcome kinds.
 * - Generic problem responses extract localized title and detail keys.
 *
 * Execution flow:
 * 1. Check success response and presence of totp_uri string.
 * 2. Check problemCode for sessionInvalid, mfaRequired, and reauthRequired.
 * 3. Extract localized problem keys if available.
 * 4. Fallback to generic requestFailed outcome.
 *
 * Failure cases:
 * - Non-200 responses map to typed failure outcomes without throwing.
 *
 * Side effects:
 * - None: pure mapping function.
 */
export function toEnrollMfaOutcome(
  payload: unknown,
  ok: boolean,
  problemCode = getProblemCode(payload),
): EnrollMfaOutcome {
  if (
    ok &&
    typeof payload === "object" &&
    payload !== null &&
    typeof (payload as { totp_uri?: unknown }).totp_uri === "string"
  ) {
    return {
      kind: API_OUTCOME_KINDS.loaded,
      totpUri: (payload as { totp_uri: string }).totp_uri,
      recoveryCodes: Array.isArray(
        (payload as { recovery_codes?: unknown }).recovery_codes,
      )
        ? (payload as { recovery_codes: unknown[] }).recovery_codes.filter(
            (code): code is string => typeof code === "string",
          )
        : [],
    };
  }

  if (
    problemCode === AUTH_ERROR_CODES.authRequired ||
    problemCode === AUTH_ERROR_CODES.sessionInvalid
  ) {
    return { kind: API_OUTCOME_KINDS.sessionInvalid };
  }

  if (problemCode === AUTH_ERROR_CODES.mfaRequired) {
    return { kind: API_OUTCOME_KINDS.mfaRequired };
  }

  if (problemCode === AUTH_ERROR_CODES.reauthRequired) {
    return { kind: API_OUTCOME_KINDS.reauthRequired };
  }

  const problemKeys = getProblemMessageKeys(payload);
  if (problemKeys) {
    return {
      kind: API_OUTCOME_KINDS.error,
      titleKey: problemKeys.titleKey,
      detailKey: problemKeys.detailKey,
    };
  }

  return {
    kind: API_OUTCOME_KINDS.error,
    titleKey: "pages.mfaEnroll.errors.requestFailedTitle",
    detailKey: "pages.mfaEnroll.errors.requestFailedDetail",
  };
}

export async function enrollMfa(): Promise<EnrollMfaOutcome> {
  const { payload, ok, problemCode } = await apiRequest(
    "/api/auth/mfa/enroll",
    {
      method: "POST",
    },
  );

  return toEnrollMfaOutcome(payload, ok, problemCode);
}

/**
 * Business purpose: Replace the account's recovery credentials with a backend-committed batch.
 * Business rules:
 * - Accept only a nonempty batch containing exclusively nonempty strings.
 * - Preserve MFA and password challenges; never retry an ambiguous write automatically.
 * Execution flow:
 * 1. Request replacement through the authenticated BFF.
 * 2. Validate the committed batch or map the authentication failure for Settings.
 * Failure cases:
 * - Malformed successful responses throw an uncertain-result error because the old batch may be revoked.
 * - Network failures propagate without a retry.
 * Side effects:
 * - Revokes previous recovery codes and creates a new audited batch through the backend.
 */
export async function generateMfaRecoveryCodes(): Promise<GenerateMfaRecoveryCodesOutcome> {
  const { payload, ok, problemCode, requiredAction } = await apiRequest(
    "/api/auth/mfa/recovery-codes",
    { method: "POST" },
  );
  const codes = (payload as { recovery_codes?: unknown } | null)
    ?.recovery_codes;
  if (
    ok &&
    Array.isArray(codes) &&
    codes.length > 0 &&
    codes.every(
      (code): code is string =>
        typeof code === "string" && code.trim().length > 0,
    )
  ) {
    return { kind: API_OUTCOME_KINDS.loaded, recoveryCodes: codes };
  }
  if (ok) throw new Error("recovery-codes-not-confirmed");
  if (requiredAction === REQUIRED_ACTIONS.reauthenticate)
    return { kind: API_OUTCOME_KINDS.reauthRequired };
  const failure = toDisableMfaOutcome(payload, false, problemCode);
  if (
    failure.kind === API_OUTCOME_KINDS.mfaRequired ||
    failure.kind === API_OUTCOME_KINDS.reauthRequired ||
    failure.kind === API_OUTCOME_KINDS.sessionInvalid
  )
    return failure;
  const keys = getProblemMessageKeys(payload);
  return {
    kind: API_OUTCOME_KINDS.error,
    titleKey: keys?.titleKey ?? "pages.mfaEnroll.errors.requestFailedTitle",
    detailKey: keys?.detailKey ?? "pages.mfaEnroll.errors.requestFailedDetail",
  };
}

export async function recordMfaRecoveryCodeAccess(
  action: MfaRecoveryCodeAccessAction,
): Promise<MfaRecoveryCodeAccessOutcome> {
  const { payload, ok } = await apiRequest(
    "/api/auth/mfa/recovery-codes/access",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action }),
    },
  );

  if (ok) {
    return { kind: API_OUTCOME_KINDS.saved };
  }

  const problemKeys = getProblemMessageKeys(payload);
  return {
    kind: API_OUTCOME_KINDS.error,
    titleKey:
      problemKeys?.titleKey ?? "pages.mfaEnroll.errors.requestFailedTitle",
    detailKey:
      problemKeys?.detailKey ?? "pages.mfaEnroll.errors.requestFailedDetail",
  };
}

export { MFA_RECOVERY_CODE_ACCESS_ACTIONS };

/**
 * Business purpose: Map raw MFA disable API response into strongly typed client outcomes.
 *
 * Business rules:
 * - Successful delete responses yield disabled outcome.
 * - Session invalid, MFA required, and reauth required map to discrete UI outcome kinds.
 * - Other problems extract localized title and detail keys.
 *
 * Execution flow:
 * 1. Check success response.
 * 2. Check problemCode for sessionInvalid, mfaRequired, and reauthRequired.
 * 3. Extract localized problem keys if available.
 * 4. Fallback to generic disableFailed outcome.
 *
 * Failure cases:
 * - Non-200 responses map to typed failure outcomes without throwing.
 *
 * Side effects:
 * - None: pure mapping function.
 */
export function toDisableMfaOutcome(
  payload: unknown,
  ok: boolean,
  problemCode = getProblemCode(payload),
): DisableMfaOutcome {
  if (ok) {
    return { kind: API_OUTCOME_KINDS.disabled };
  }

  if (problemCode === AUTH_ERROR_CODES.sessionInvalid) {
    return { kind: API_OUTCOME_KINDS.sessionInvalid };
  }

  if (problemCode === AUTH_ERROR_CODES.mfaRequired) {
    return { kind: API_OUTCOME_KINDS.mfaRequired };
  }

  if (problemCode === AUTH_ERROR_CODES.reauthRequired) {
    return { kind: API_OUTCOME_KINDS.reauthRequired };
  }

  const problemKeys = getProblemMessageKeys(payload);
  if (problemKeys) {
    return {
      kind: API_OUTCOME_KINDS.error,
      titleKey: problemKeys.titleKey,
      detailKey: problemKeys.detailKey,
    };
  }

  return {
    kind: API_OUTCOME_KINDS.error,
    titleKey: "pages.workspace.settingsHub.password.disableFailedTitle",
    detailKey: "pages.workspace.settingsHub.password.disableFailedDescription",
  };
}

export async function disableMfa(): Promise<DisableMfaOutcome> {
  const { payload, ok, problemCode } = await apiRequest("/api/auth/mfa", {
    method: "DELETE",
  });

  return toDisableMfaOutcome(payload, ok, problemCode);
}

export function toPasswordReauthOutcome(
  payload: unknown,
  ok: boolean,
  problemCode = getProblemCode(payload),
): PasswordReauthOutcome {
  if (ok) {
    return { kind: API_OUTCOME_KINDS.verified };
  }

  if (problemCode === AUTH_ERROR_CODES.sessionInvalid) {
    return { kind: API_OUTCOME_KINDS.sessionInvalid };
  }

  if (problemCode === AUTH_ERROR_CODES.invalidCredentials) {
    return { kind: API_OUTCOME_KINDS.invalid };
  }

  const problemKeys = getProblemMessageKeys(payload);
  if (problemKeys) {
    return {
      kind: API_OUTCOME_KINDS.error,
      titleKey: problemKeys.titleKey,
      detailKey: problemKeys.detailKey,
    };
  }

  return {
    kind: API_OUTCOME_KINDS.error,
    titleKey: "pages.signIn.errors.requestFailedTitle",
    detailKey: "pages.signIn.errors.requestFailedDetail",
  };
}

export async function reauthenticateWithPassword(
  request: PasswordReauthRequest,
): Promise<PasswordReauthOutcome> {
  const { payload, ok, problemCode } = await apiRequest(
    "/api/auth/re-auth/password",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    },
  );

  return toPasswordReauthOutcome(payload, ok, problemCode);
}

export async function checkSensitiveRoute(
  request: SensitiveRouteCheckRequest,
): Promise<SensitiveRouteCheck> {
  const { payload, ok } = await apiRequest("/api/auth/sensitive-route/check", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });

  return ok && isSensitiveRouteCheck(payload)
    ? payload
    : {
        is_sensitive: true,
        route_id: null,
        reauth_required: true,
        verified_at: null,
        expires_at: null,
      };
}

function isSensitiveRouteCheck(
  payload: unknown,
): payload is SensitiveRouteCheck {
  if (typeof payload !== "object" || payload === null) {
    return false;
  }

  const value = payload as Partial<SensitiveRouteCheck>;
  return (
    typeof value.is_sensitive === "boolean" &&
    isNullableString(value.route_id) &&
    typeof value.reauth_required === "boolean" &&
    isNullableString(value.verified_at) &&
    isNullableString(value.expires_at)
  );
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

export function toRequestRecoveryOutcome(
  payload: unknown,
  ok: boolean,
): RequestRecoveryOutcome {
  if (ok) {
    return { kind: API_OUTCOME_KINDS.requested };
  }

  return {
    kind: API_OUTCOME_KINDS.error,
    titleKey: "pages.recoveryRequest.errors.requestFailedTitle",
    detailKey: "pages.recoveryRequest.errors.requestFailedDetail",
  };
}

export async function requestPasswordRecovery(
  request: RequestRecoveryRequest,
): Promise<RequestRecoveryOutcome> {
  const { payload, ok } = await apiRequest("/api/auth/recovery/request", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });

  return toRequestRecoveryOutcome(payload, ok);
}

export function toConfirmRecoveryOutcome(
  payload: unknown,
  ok: boolean,
  problemCode = getProblemCode(payload),
): ConfirmRecoveryOutcome {
  if (ok) {
    return { kind: API_OUTCOME_KINDS.verified };
  }

  if (problemCode === AUTH_ERROR_CODES.recoveryInvalid) {
    return {
      kind: API_OUTCOME_KINDS.invalid,
    };
  }

  return {
    kind: API_OUTCOME_KINDS.error,
    titleKey: "pages.recoveryConfirm.errors.requestFailedTitle",
    detailKey: "pages.recoveryConfirm.errors.requestFailedDetail",
  };
}

export async function confirmPasswordRecovery(
  request: ConfirmRecoveryRequest,
): Promise<ConfirmRecoveryOutcome> {
  const { payload, ok, problemCode } = await apiRequest(
    "/api/auth/recovery/confirm",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    },
  );

  return toConfirmRecoveryOutcome(payload, ok, problemCode);
}

/**
 * Business purpose: Translate profile-save responses into safe account editing outcomes.
 * Business rules:
 * - Only successful envelopes count as saved; authentication challenges never count as success.
 * Execution flow:
 * 1. Accept success, then classify session, MFA, reauthentication and validation failures.
 * 2. Return localized failure keys for remaining rejected requests.
 * Failure cases:
 * - Unrecognized backend codes remain errors; response payloads and credentials stay hidden.
 * Side effects:
 * - None: pure response classification.
 */
export function toUpdateProfileOutcome(
  payload: unknown,
  ok: boolean,
  problemCode = getProblemCode(payload),
): UpdateProfileOutcome {
  if (ok) {
    return { kind: API_OUTCOME_KINDS.saved };
  }

  if (problemCode === AUTH_ERROR_CODES.sessionInvalid) {
    return { kind: API_OUTCOME_KINDS.sessionInvalid };
  }

  if (problemCode === AUTH_ERROR_CODES.mfaRequired) {
    return { kind: API_OUTCOME_KINDS.mfaRequired };
  }

  if (
    problemCode === AUTH_ERROR_CODES.reauthRequired ||
    getProblemRequiredAction(payload) === REQUIRED_ACTIONS.reauthenticate
  ) {
    return { kind: API_OUTCOME_KINDS.reauthRequired };
  }

  if (problemCode === AUTH_ERROR_CODES.validationFailed) {
    return {
      kind: API_OUTCOME_KINDS.validationError,
      titleKey: "auth.errors.validationFailed.title",
      detailKey: "auth.errors.validationFailed.detail",
    };
  }

  return {
    kind: API_OUTCOME_KINDS.error,
    titleKey: "pages.workspace.security.errors.requestFailedTitle",
    detailKey: "pages.workspace.security.errors.requestFailedDetail",
  };
}

/**
 * Business purpose: Save supported profile fields for the currently authenticated account.
 * Business rules:
 * - Send only the supplied profile patch; backend ownership and MFA policies remain authoritative.
 * Execution flow:
 * 1. Submit the patch through the shared authenticated API client.
 * 2. Map the backend envelope into a profile-save outcome.
 * Failure cases:
 * - Transport errors propagate; rejected saves return validation, authentication or error outcomes.
 * Side effects:
 * - Requests profile persistence and sanitized auditing through the backend.
 */
export async function updateProfile(
  request: UpdateProfileRequest,
): Promise<UpdateProfileOutcome> {
  const { payload, ok, problemCode } = await apiRequest("/api/auth/profile", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });

  return toUpdateProfileOutcome(payload, ok, problemCode);
}

export async function getAuthSettingsProfile(): Promise<AuthSettingsProfile> {
  const { payload, ok } = await apiRequest("/api/auth/profile");
  if (!ok || !isAuthSettingsProfile(payload)) {
    throw new Error("auth-settings-profile-load-failed");
  }

  return payload;
}

export async function getAuthSessions(): Promise<AuthSessionSummary[]> {
  const { payload, ok } = await apiRequest("/api/auth/sessions");
  if (!ok || !isAuthSessionsPayload(payload)) {
    throw new Error("auth-sessions-load-failed");
  }

  return payload.sessions;
}

/**
 * Business purpose: Retrieve linked OAuth identities for the authenticated account from the BFF API.
 *
 * Business rules:
 * - Requests linked identities from /api/auth/oauth/identities.
 * - Validates response payload against linked identities schema.
 * - Throws descriptive error on network failure or schema mismatch.
 *
 * Execution flow:
 * 1. Issue GET request via apiRequest helper.
 * 2. Validate response envelope and identity list schema.
 * 3. Return array of linked identity summaries.
 *
 * Failure cases:
 * - Network failure, non-200 status, or schema mismatch throws an Error.
 *
 * Side effects:
 * - Dispatches an HTTP GET request to the BFF endpoint.
 */
export async function getLinkedOAuthIdentities(): Promise<OAuthIdentitySummary[]> {
  const { payload, ok } = await apiRequest("/api/auth/oauth/identities");
  if (!ok || !isLinkedIdentitiesPayload(payload)) {
    throw new Error("linked-identities-load-failed");
  }

  return payload.identities;
}

/**
 * Business purpose: Type guard verifying that the response payload conforms to the linked identities contract.
 *
 * Business rules:
 * - Uses linkedIdentitiesResponseSchema to validate object shape and identity array.
 *
 * Execution flow:
 * 1. Validate payload using linkedIdentitiesResponseSchema.safeParse.
 * 2. Return true if parse succeeds, false otherwise.
 *
 * Failure cases:
 * - Returns false for invalid shapes.
 *
 * Side effects:
 * - None: pure type guard.
 */
function isLinkedIdentitiesPayload(
  payload: unknown,
): payload is LinkedIdentitiesResponse {
  return linkedIdentitiesResponseSchema.safeParse(payload).success;
}

/**
 * Business purpose: Fetch current privacy settings and policy enforcement configuration for the authenticated user.
 *
 * Business rules:
 * - Dispatches request to the web BFF privacy endpoint (/api/auth/privacy).
 * - Validates response envelope data against privacySettingsSchema.
 * - Rejects responses that fail contract validation.
 *
 * Execution flow:
 * 1. Dispatch GET request to /api/auth/privacy using apiRequest helper.
 * 2. Validate payload conformity using privacySettingsSchema.safeParse.
 * 3. Return validated PrivacySettingsResponse.
 *
 * Failure cases:
 * - Network failures or non-200 responses throw an Error.
 * - Schema validation mismatches throw Error("privacy-settings-load-failed").
 *
 * Side effects:
 * - Dispatches an HTTP GET request to the BFF endpoint.
 */
export async function getPrivacySettings(): Promise<PrivacySettingsResponse> {
  // Rationale (Why): apiRequest centralizes session cookie/credential handling and envelope parsing.
  // Mechanism (How): Dispatches GET to BFF route /api/auth/privacy.
  // Invariants (What): Ensures payload matches privacySettingsSchema before exposing to UI components.
  const { payload, ok } = await apiRequest("/api/auth/privacy");
  const parsed = privacySettingsSchema.safeParse(payload);
  if (!ok || !parsed.success) {
    throw new Error("privacy-settings-load-failed");
  }

  return parsed.data as PrivacySettingsResponse;
}

/**
 * Business purpose: Update privacy settings and telemetry options for the authenticated account.
 *
 * Business rules:
 * - Transmits partial privacy settings updates to the web BFF endpoint (/api/auth/privacy).
 * - Enforces update payload conforms to contract rules.
 * - Validates updated response data against privacySettingsSchema.
 *
 * Execution flow:
 * 1. Dispatch PATCH request to /api/auth/privacy with update input body.
 * 2. Validate response payload against privacySettingsSchema.safeParse.
 * 3. Return confirmed PrivacySettingsResponse.
 *
 * Failure cases:
 * - Network errors or rejection by backend throw an Error.
 * - Invalid response shapes throw Error("privacy-settings-update-failed").
 *
 * Side effects:
 * - Mutates privacy preferences in database and writes an audit event.
 */
export async function updatePrivacySettings(
  input: UpdatePrivacySettingsInput,
): Promise<PrivacySettingsResponse> {
  // Rationale (Why): Dispatches verified mutations to BFF proxy with session credentials.
  // Mechanism (How): HTTP PATCH with JSON-serialized input.
  // Invariants (What): Rejects and surfaces unexpected errors to UI caller.
  const { payload, ok } = await apiRequest("/api/auth/privacy", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });

  const parsed = privacySettingsSchema.safeParse(payload);
  if (!ok || !parsed.success) {
    throw new Error("privacy-settings-update-failed");
  }

  return parsed.data as PrivacySettingsResponse;
}

/**
 * Business purpose: Retrieve effective capability settings and enforced platform policies for the authenticated account.
 *
 * Business rules:
 * - Queries /api/auth/capabilities BFF route using shared apiRequest helper.
 * - Validates response against capabilitySettingsSchema.
 *
 * Execution flow:
 * 1. Request capability settings from /api/auth/capabilities.
 * 2. Validate response payload with capabilitySettingsSchema.safeParse.
 * 3. Return validated CapabilitySettingsResponse.
 *
 * Failure cases:
 * - Network failures or invalid schema shapes throw Error("capability-settings-load-failed").
 *
 * Side effects:
 * - None: read-only GET request.
 */
export async function getCapabilitySettings(): Promise<CapabilitySettingsResponse> {
  // Rationale (Why): apiRequest centralizes session cookie/credential handling and envelope parsing.
  // Mechanism (How): Dispatches GET to BFF route /api/auth/capabilities.
  // Invariants (What): Ensures payload matches capabilitySettingsSchema before exposing to UI components.
  const { payload, ok } = await apiRequest("/api/auth/capabilities");
  const parsed = capabilitySettingsSchema.safeParse(payload);
  if (!ok || !parsed.success) {
    throw new Error("capability-settings-load-failed");
  }

  return parsed.data as CapabilitySettingsResponse;
}

/**
 * Business purpose: Update customer-configurable capability settings for the authenticated account.
 *
 * Business rules:
 * - Transmits configurable updates to /api/auth/capabilities BFF route.
 * - Validates updated response against capabilitySettingsSchema.
 *
 * Execution flow:
 * 1. Dispatch PATCH request to /api/auth/capabilities with update input body.
 * 2. Validate response payload against capabilitySettingsSchema.safeParse.
 * 3. Return confirmed CapabilitySettingsResponse.
 *
 * Failure cases:
 * - Network errors or policy rejections throw Error("capability-settings-update-failed").
 *
 * Side effects:
 * - Mutates capability preferences in database and records an audit event.
 */
export async function updateCapabilitySettings(
  input: UpdateCapabilitySettingsInput,
): Promise<CapabilitySettingsResponse> {
  // Rationale (Why): Dispatches verified mutations to BFF proxy with session credentials.
  // Mechanism (How): HTTP PATCH with JSON-serialized input.
  // Invariants (What): Rejects and surfaces unexpected errors to UI caller.
  const { payload, ok } = await apiRequest("/api/auth/capabilities", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });

  const parsed = capabilitySettingsSchema.safeParse(payload);
  if (!ok || !parsed.success) {
    throw new Error("capability-settings-update-failed");
  }

  return parsed.data as CapabilitySettingsResponse;
}

export type SessionActionOutcome = {
  kind:
    | typeof API_OUTCOME_KINDS.saved
    | typeof API_OUTCOME_KINDS.reauthRequired
    | typeof API_OUTCOME_KINDS.mfaRequired
    | typeof API_OUTCOME_KINDS.sessionInvalid
    | typeof API_OUTCOME_KINDS.notFound
    | typeof API_OUTCOME_KINDS.error;
};

/**
 * Business purpose: Revoke an owned session while retaining actionable authentication failures.
 * Business rules:
 * - Acknowledge success only when the backend returns the exact requested session ID.
 * Execution flow:
 * 1. Send the DELETE through apiRequest and validate the returned target.
 * 2. Map rejected requests into stable UI outcomes.
 * Failure cases:
 * - Malformed acknowledgments and network failures cannot become success.
 * Side effects:
 * - Requests backend session revocation; expired sessions use shared redirect handling.
 */
export async function revokeAuthSession(
  sessionId: string,
): Promise<SessionActionOutcome> {
  const result = await apiRequest(
    `/api/auth/sessions/${encodeURIComponent(sessionId)}`,
    { method: "DELETE" },
  );
  const data = result.payload as { revoked_session_id?: unknown } | null;
  return sessionActionOutcome(result, data?.revoked_session_id === sessionId);
}

/**
 * Business purpose: End all devices including the current one with explicit server acknowledgment.
 * Business rules:
 * - Ordinary local sign-out is insufficient; require revoked_all=true from the backend.
 * Execution flow:
 * 1. Delete the caller's sessions through the BFF and classify its confirmed result.
 * Failure cases:
 * - Transport failures propagate and failed responses never report completion.
 * Side effects:
 * - Revokes all sessions; the BFF removes the cookie only after confirmation.
 */
export async function revokeAllAuthSessions(): Promise<SessionActionOutcome> {
  const result = await apiRequest("/api/auth/sessions", { method: "DELETE" });
  return sessionActionOutcome(
    result,
    (result.payload as { revoked_all?: unknown } | null)?.revoked_all === true,
  );
}

/**
 * Business purpose: Preserve the distinction between a missing target and invalid caller authentication.
 * Business rules:
 * - Only a valid acknowledgment on HTTP success reports saved; authorization failures remain actionable.
 * Execution flow:
 * 1. Check successful acknowledgment, then canonical problem codes and required actions.
 * Failure cases:
 * - Unrecognized problems and malformed acknowledgments produce a recoverable error outcome.
 * Side effects:
 * - Pure outcome mapping without logging response contents.
 */
function sessionActionOutcome(
  result: Awaited<ReturnType<typeof apiRequest>>,
  confirmed: boolean,
): SessionActionOutcome {
  if (result.ok && confirmed) return { kind: API_OUTCOME_KINDS.saved };
  if (result.problemCode === AUTH_ERROR_CODES.sessionInvalid)
    return { kind: API_OUTCOME_KINDS.sessionInvalid };
  if (result.problemCode === AUTH_ERROR_CODES.mfaRequired)
    return { kind: API_OUTCOME_KINDS.mfaRequired };
  if (
    result.problemCode === AUTH_ERROR_CODES.reauthRequired ||
    result.requiredAction === REQUIRED_ACTIONS.reauthenticate
  )
    return { kind: API_OUTCOME_KINDS.reauthRequired };
  if (result.status === 404) return { kind: API_OUTCOME_KINDS.notFound };
  return { kind: API_OUTCOME_KINDS.error };
}

export async function signOut(): Promise<void> {
  await apiRequest("/api/auth/sign-out", {
    method: "POST",
  }).catch(() => null);
}

function isSignInSuccess(payload: unknown): payload is {
  ok?: true;
  mfa_required?: boolean;
  mfa_enrolled?: boolean;
  workspace_selection_required?: boolean;
  workspaces?: SignInWorkspaceOption[];
  role?: AuthUserRole;
} {
  if (typeof payload !== "object" || payload === null) {
    return false;
  }
  const candidate = payload as { ok?: unknown };
  return candidate.ok === undefined || candidate.ok === true;
}

function isAuthSettingsProfile(
  payload: unknown,
): payload is AuthSettingsProfile {
  if (typeof payload !== "object" || payload === null) {
    return false;
  }

  const candidate = payload as Record<string, unknown>;
  return (
    typeof candidate.user_id === "string" &&
    typeof candidate.email === "string" &&
    typeof candidate.email_verified === "boolean" &&
    (typeof candidate.display_name === "string" ||
      candidate.display_name === null) &&
    (typeof candidate.recovery_email === "string" ||
      candidate.recovery_email === null) &&
    Object.values(AUTH_PRIMARY_EMAIL_ADDRESS_POLICIES).includes(
      candidate.primary_email_address_policy as AuthPrimaryEmailAddressPolicy,
    ) &&
    Object.values(AUTH_BACKUP_EMAIL_POLICIES).includes(
      candidate.backup_recovery_email_policy as AuthBackupEmailPolicy,
    ) &&
    typeof candidate.created_at === "string" &&
    typeof candidate.updated_at === "string" &&
    typeof candidate.role === "string" &&
    typeof candidate.mfa_enrolled === "boolean" &&
    (typeof candidate.mfa_enrolled_at === "string" ||
      candidate.mfa_enrolled_at === null) &&
    typeof candidate.mfa_verified === "boolean" &&
    (typeof candidate.mfa_verified_at === "string" ||
      candidate.mfa_verified_at === null) &&
    typeof candidate.current_session_id === "string" &&
    typeof candidate.current_session_created_at === "string" &&
    typeof candidate.current_session_updated_at === "string" &&
    typeof candidate.current_session_expires_at === "string"
  );
}

function isAuthSessionsPayload(
  payload: unknown,
): payload is { sessions: AuthSessionSummary[] } {
  if (typeof payload !== "object" || payload === null) {
    return false;
  }

  const sessions = (payload as { sessions?: unknown }).sessions;
  return (
    Array.isArray(sessions) &&
    sessions.every((session) => {
      if (typeof session !== "object" || session === null) {
        return false;
      }

      const candidate = session as Record<string, unknown>;
      return (
        typeof candidate.id === "string" &&
        typeof candidate.created_at === "string" &&
        typeof candidate.updated_at === "string" &&
        typeof candidate.expires_at === "string" &&
        (typeof candidate.revoked_at === "string" ||
          candidate.revoked_at === null) &&
        (typeof candidate.mfa_verified_at === "string" ||
          candidate.mfa_verified_at === null) &&
        typeof candidate.is_current === "boolean"
      );
    })
  );
}
