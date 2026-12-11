import { AUTH_PRIMARY_EMAIL_ADDRESS_POLICIES } from "@lcsp/contracts/auth";

/**
 * Business purpose: Select the verified destination email address for the Assessment owner.
 *
 * Business rules:
 * - Honors `RECOVERY_EMAIL` policy when `recoveryEmail` is populated; otherwise uses the account email when verified (or present).
 *
 * Execution flow:
 * 1. Check `primaryEmailAddressPolicy` and non-empty `recoveryEmail`.
 * 2. Fall back to `owner.email` if verified or fallback-eligible.
 *
 * Failure cases:
 * - Blank email fields return null so callers skip delivery cleanly.
 *
 * Side effects:
 * - Pure read of owner contact fields.
 */
export function resolveNotificationEmail(owner: {
  email: string;
  emailVerified: boolean;
  recoveryEmail: string | null;
  primaryEmailAddressPolicy: string;
}): string | null {
  if (
    owner.primaryEmailAddressPolicy ===
      AUTH_PRIMARY_EMAIL_ADDRESS_POLICIES.recoveryEmail &&
    owner.recoveryEmail?.trim()
  ) {
    return owner.recoveryEmail.trim();
  }
  const accountEmail = owner.email.trim();
  if (!accountEmail) {
    return null;
  }
  return owner.emailVerified || !owner.recoveryEmail?.trim()
    ? accountEmail
    : owner.recoveryEmail.trim();
}

/**
 * Business purpose: Redact email local-parts in delivery logs so PII never leaks in plaintext logs.
 *
 * Business rules:
 * - Preserve at most 2 prefix characters and the domain suffix.
 *
 * Execution flow:
 * 1. Split on `@` and mask characters after index 2.
 *
 * Failure cases:
 * - Strings without `@` still mask without throwing.
 *
 * Side effects:
 * - Pure string transformation.
 */
export function maskEmail(email: string): string {
  const [localPart = "", domain = ""] = email.split("@");
  const visibleLocal = localPart.slice(0, 2);
  return `${visibleLocal}${"*".repeat(Math.max(0, localPart.length - visibleLocal.length))}@${domain}`;
}
