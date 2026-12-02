import type { AuthRecord, User as PrismaUser } from "@prisma/client";

import {
  fromPrismaAuthBackupEmailPolicy,
  fromPrismaAuthPrimaryEmailAddressPolicy,
  fromPrismaAuthUserRole,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import {
  MfaEnrollment,
  MfaRateLimit,
  OAuthIdentity,
  OAuthState,
  RecoveryRequest,
  Session,
  User,
} from "../../domain/models/auth.models.ts";
import {
  authRecordMetadataDate,
  authRecordMetadataString,
} from "./auth-record.persistence.ts";

export function mapUserRecord(record: PrismaUser): User {
  return User.rehydrate({
    id: record.id,
    email: record.email,
    passwordHash: record.passwordHash,
    emailVerified: record.emailVerified,
    failedLoginCount: record.failedLoginCount,
    lockUntil: record.lockUntil?.getTime() ?? null,
    accessStatus: record.accessStatus,
    accessVersion: record.accessVersion,
    displayName: record.displayName ?? null,
    recoveryEmail: record.recoveryEmail ?? null,
    primaryEmailAddressPolicy: fromPrismaAuthPrimaryEmailAddressPolicy(
      record.primaryEmailAddressPolicy,
    ),
    backupEmailPolicy: fromPrismaAuthBackupEmailPolicy(
      record.backupEmailPolicy,
    ),
    role: fromPrismaAuthUserRole(record.role),
    mfaRequired: record.mfaRequired,
    mfaGenerationId: record.mfaGenerationId,
    mfaVerifiedAt: record.mfaVerifiedAt?.getTime() ?? null,
  });
}

export function mapRecoveryRequestRecord(record: AuthRecord): RecoveryRequest {
  return RecoveryRequest.rehydrate({
    id: record.id,
    userId: required(record.userId, "Recovery request userId"),
    tokenHash: required(record.secretHash, "Recovery request token hash"),
    expiresAt: required(record.expiresAt, "Recovery request expiry").getTime(),
    consumedAt: record.usedAt?.getTime() ?? null,
  });
}

export function mapSessionRecord(record: AuthRecord): Session {
  return Session.rehydrate({
    id: record.id,
    userId: required(record.userId, "Session userId"),
    accessVersion: Number(
      (record.metadata as Record<string, unknown> | null)?.accessVersion ?? 0,
    ),
    mfaGenerationId: authRecordMetadataString(record, "mfaGenerationId"),
    tokenHash: required(record.secretHash, "Session token hash"),
    expiresAt: required(record.expiresAt, "Session expiry").getTime(),
    revokedAt: record.revokedAt?.getTime() ?? null,
    mfaVerifiedAt:
      authRecordMetadataDate(record, "mfaVerifiedAt")?.getTime() ?? null,
    sensitiveActionVerifiedAt:
      authRecordMetadataDate(record, "sensitiveActionVerifiedAt")?.getTime() ??
      null,
    passwordReauthenticatedAt:
      authRecordMetadataDate(record, "passwordReauthenticatedAt")?.getTime() ??
      null,
    candidateMfaEnrollment: mapCandidateMfaEnrollment(record.metadata),
    metadata: (record.metadata as Record<string, unknown> | null) ?? null,
  });
}

function mapCandidateMfaEnrollment(metadata: unknown): {
  encryptedSecret: string;
  generationId: string;
  batchId: string;
  enrolledAt: number;
} | null {
  if (
    !metadata ||
    typeof metadata !== "object" ||
    Array.isArray(metadata) ||
    !("candidateMfaEnrollment" in metadata)
  ) {
    return null;
  }
  const candidate = (metadata as Record<string, unknown>)
    .candidateMfaEnrollment;
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return null;
  }
  const c = candidate as Record<string, unknown>;
  if (
    typeof c.encryptedSecret === "string" &&
    typeof c.generationId === "string" &&
    typeof c.batchId === "string" &&
    typeof c.enrolledAt === "number"
  ) {
    return {
      encryptedSecret: c.encryptedSecret,
      generationId: c.generationId,
      batchId: c.batchId,
      enrolledAt: c.enrolledAt,
    };
  }
  return null;
}

export function mapMfaEnrollmentRecord(record: PrismaUser): MfaEnrollment {
  return new MfaEnrollment({
    userId: record.id,
    encryptedSecret: required(
      record.mfaEncryptedSecret,
      "MFA encrypted secret",
    ),
    mfaGenerationId: record.mfaGenerationId,
    enrolledAt: required(record.mfaEnrolledAt, "MFA enrollment time").getTime(),
    verifiedAt: record.mfaVerifiedAt?.getTime() ?? null,
  });
}

export function mapMfaRateLimitRecord(record: PrismaUser): MfaRateLimit {
  return new MfaRateLimit({
    userId: record.id,
    failedCount: record.mfaFailedCount,
    lockedUntil: record.mfaLockedUntil?.getTime() ?? null,
  });
}

export function mapOAuthStateRecord(record: AuthRecord): OAuthState {
  return OAuthState.rehydrate({
    id: record.id,
    state: required(
      authRecordMetadataString(record, "state"),
      "OAuth state value",
    ),
    nonce: required(
      authRecordMetadataString(record, "nonce"),
      "OAuth state nonce",
    ),
    provider: required(
      authRecordMetadataString(record, "provider"),
      "OAuth state provider",
    ),
    redirectUri: required(
      authRecordMetadataString(record, "redirectUri"),
      "OAuth redirect URI",
    ),
    expiresAt: required(record.expiresAt, "OAuth state expiry").getTime(),
    userId: record.userId,
    sessionId: authRecordMetadataString(record, "sessionId"),
  });
}

export function mapOAuthIdentityRecord(record: AuthRecord): OAuthIdentity {
  return OAuthIdentity.rehydrate({
    id: record.id,
    userId: required(record.userId, "OAuth identity userId"),
    provider: required(
      authRecordMetadataString(record, "provider"),
      "OAuth identity provider",
    ),
    providerAccountId: required(
      authRecordMetadataString(record, "providerAccountId"),
      "OAuth provider account ID",
    ),
    providerEmail: authRecordMetadataString(record, "providerEmail"),
    createdAt: record.createdAt.getTime(),
  });
}

export function dateFromEpochMs(value: number | null): Date | null {
  return value === null ? null : new Date(value);
}

export function dateFromEpochMsRequired(value: number): Date {
  return new Date(value);
}

function required<T>(value: T | null, label: string): T {
  if (value === null) {
    throw new Error(`${label} is missing from AuthRecord persistence`);
  }
  return value;
}
