export const AUTH_EMAIL_VERIFICATION_NOTIFIER =
  "AUTH_EMAIL_VERIFICATION_NOTIFIER";

/**
 * Out-of-band delivery port for sign-up email verification tokens.
 * Invariants (What): Raw verification tokens are only delivered via the out-of-band channel and never returned in API responses.
 */
export interface EmailVerificationNotifier {
  notify(input: {
    userId: string;
    email: string;
    displayName: string | null;
    token: string;
    correlationId: string;
    appOrigin?: string;
  }): Promise<void>;
}
