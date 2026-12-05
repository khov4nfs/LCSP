import type { User } from "../../../domain/models/auth.models.ts";

export const AUTH_SIGN_UP_PERSISTENCE = Symbol("AUTH_SIGN_UP_PERSISTENCE");

export type CreatePendingSignUpRecords = {
  user: User;
  verificationRecordId: string;
  verificationTokenHash: string;
  tokenFingerprint: string;
  verificationExpiresAt: number;
  correlationId: string;
};

/** Coordinates atomic unverified sign-up persistence without exposing Prisma to the handler. */
export interface SignUpPersistence {
  emailExists(email: string): Promise<boolean>;
  createPendingVerificationAndAudit(
    input: CreatePendingSignUpRecords,
  ): Promise<void>;
}
