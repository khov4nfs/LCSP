export const AUTH_EMAIL_VERIFICATION_PERSISTENCE = Symbol(
  "AUTH_EMAIL_VERIFICATION_PERSISTENCE",
);

export type EmailVerificationRecordSnapshot = {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: number;
  consumedAt: number | null;
  revokedAt: number | null;
};

export type IssueEmailVerificationInput = {
  userId: string;
  recordId: string;
  tokenHash: string;
  tokenFingerprint: string;
  expiresAt: number;
  now: number;
  correlationId: string;
};

export type ConfirmEmailVerificationInput = {
  recordId: string;
  userId: string;
  now: number;
  correlationId: string;
};

/**
 * Coordinates single-use verification token lookup, re-issuance, and atomic account email activation.
 */
export interface EmailVerificationPersistence {
  findVerificationRecordByFingerprint(
    fingerprint: string,
  ): Promise<EmailVerificationRecordSnapshot | null>;
  issueVerificationToken(input: IssueEmailVerificationInput): Promise<void>;
  confirmEmailVerification(
    input: ConfirmEmailVerificationInput,
  ): Promise<boolean>;
}
