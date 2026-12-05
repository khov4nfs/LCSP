import { AUDIT_DECISIONS, AUDIT_RESOURCE_TYPES } from "@lcsp/contracts/audit";
import { AUTH_AUDIT_EVENT_TYPES } from "@lcsp/contracts/auth";
import { Injectable } from "@nestjs/common";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";

import { toPrismaAuthUserRole } from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type {
  CreatePendingSignUpRecords,
  SignUpPersistence,
} from "../../application/ports/persistence/sign-up.persistence.ts";
import { AuthAuditService } from "../../application/services/auth/auth-audit.service.ts";
import { lockAccountLifecycle } from "./account-lifecycle.lock.ts";
import {
  AUTH_RECORD_TYPES,
  authRecordLookupKey,
} from "./auth-record.persistence.ts";

@Injectable()
export class PrismaSignUpPersistence implements SignUpPersistence {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuthAuditService,
    private readonly auditWriter: AuditWriterService,
  ) {}

  async emailExists(email: string): Promise<boolean> {
    return (
      (await this.prisma.user.findUnique({
        where: { email },
        select: { id: true },
      })) !== null
    );
  }

  /**
   * Business purpose: Atomically register an unverified customer account and its first email verification token without granting a login session.
   *
   * Business rules:
   * - Self-registered accounts must start with `emailVerified: false` until the user confirms ownership of the mailbox.
   * - No active `SESSION` auth record may be created during unverified sign-up.
   * - User row creation, single-use verification token storage, and registration audit commit together atomically.
   *
   * Execution flow:
   * 1. Reject pre-verified `User` objects before opening a database transaction so unverified sign-up invariants fail closed.
   * 2. Acquire the shared account lifecycle lock and persist the unverified `User` row.
   * 3. Store the hashed `EMAIL_VERIFICATION` `AuthRecord` indexed by SHA-256 fingerprint and record the registration audit event.
   *
   * Failure cases:
   * - Throws before starting a transaction if `user.emailVerified` is true.
   * - Unique email conflicts, database errors, or audit write failures roll back all changes cleanly.
   *
   * Side effects:
   * - Inserts an unverified `User`, one `EMAIL_VERIFICATION` `AuthRecord`, and one `AUTH_SIGN_UP_SUCCESS` audit event.
   */
  async createPendingVerificationAndAudit(
    input: CreatePendingSignUpRecords,
  ): Promise<void> {
    const {
      user,
      verificationRecordId,
      verificationTokenHash,
      tokenFingerprint,
      verificationExpiresAt,
      correlationId,
    } = input;

    // Rationale (Why): Enforce fail-closed verification boundary so unverified sign-up cannot accidentally persist an already-verified account.
    if (user.emailVerified) {
      throw new Error("Self sign-up user must start with emailVerified=false");
    }

    await this.prisma.$transaction(async (tx) => {
      // Password and verification token hashes are calculated BEFORE taking the shared lifecycle lock.
      await lockAccountLifecycle(tx);
      await tx.user.create({
        data: {
          id: user.id,
          email: user.email.toString(),
          passwordHash: user.passwordHash,
          emailVerified: false,
          failedLoginCount: user.failedLoginCount,
          lockUntil: user.lockUntil === null ? null : new Date(user.lockUntil),
          displayName: user.displayName,
          role: toPrismaAuthUserRole(user.role),
          mfaRequired: user.mfaRequired,
          mfaGenerationId: user.mfaGenerationId,
        },
      });

      await tx.authRecord.create({
        data: {
          id: verificationRecordId,
          userId: user.id,
          type: AUTH_RECORD_TYPES.emailVerification,
          lookupKey: authRecordLookupKey(
            AUTH_RECORD_TYPES.emailVerification,
            tokenFingerprint,
          ),
          secretHash: verificationTokenHash,
          expiresAt: new Date(verificationExpiresAt),
          usedAt: null,
          revokedAt: null,
          metadata: {
            tokenFingerprint,
          },
        },
      });

      await this.audit.writeInTx(
        {
          eventType: AUTH_AUDIT_EVENT_TYPES.authSignUpSuccess,
          actorId: user.id,
          resourceType: AUDIT_RESOURCE_TYPES.authSession,
          resourceId: user.id,
          decision: AUDIT_DECISIONS.allow,
          correlationId,
          payload: {
            event_type: AUTH_AUDIT_EVENT_TYPES.authSignUpSuccess,
            actor_id: user.id,
            decision: AUDIT_DECISIONS.allow,
            correlationId,
            role: user.role,
            verification_required: true,
          },
        },
        this.auditWriter.forTransaction(tx),
      );
    });
  }
}
