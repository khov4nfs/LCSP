import { AUDIT_DECISIONS, AUDIT_RESOURCE_TYPES } from "@lcsp/contracts/audit";
import {
  AUTH_AUDIT_EVENT_TYPES,
  USER_ACCESS_STATUSES,
} from "@lcsp/contracts/auth";
import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import type {
  ConfirmEmailVerificationInput,
  EmailVerificationPersistence,
  EmailVerificationRecordSnapshot,
  IssueEmailVerificationInput,
} from "../../application/ports/persistence/email-verification.persistence.ts";
import { AuthAuditService } from "../../application/services/auth/auth-audit.service.ts";
import {
  AUTH_RECORD_TYPES,
  authRecordLookupKey,
} from "./auth-record.persistence.ts";

@Injectable()
export class PrismaEmailVerificationPersistence implements EmailVerificationPersistence {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuthAuditService,
    private readonly auditWriter: AuditWriterService,
  ) {}

  async findVerificationRecordByFingerprint(
    fingerprint: string,
  ): Promise<EmailVerificationRecordSnapshot | null> {
    const record = await this.prisma.authRecord.findUnique({
      where: {
        lookupKey: authRecordLookupKey(
          AUTH_RECORD_TYPES.emailVerification,
          fingerprint,
        ),
      },
    });
    if (
      !record ||
      record.type !== AUTH_RECORD_TYPES.emailVerification ||
      !record.userId ||
      !record.secretHash ||
      !record.expiresAt
    ) {
      return null;
    }

    return {
      id: record.id,
      userId: record.userId,
      tokenHash: record.secretHash,
      expiresAt: record.expiresAt.getTime(),
      consumedAt: record.usedAt?.getTime() ?? null,
      revokedAt: record.revokedAt?.getTime() ?? null,
    };
  }

  /**
   * Business purpose: Replace any open email verification tokens for an account and store a fresh single-use verification token.
   *
   * Business rules:
   * - Revoking prior open tokens ensures only the latest verification link remains valid when users resend.
   * - Issuing the token and recording the verification-requested audit event happen atomically.
   *
   * Execution flow:
   * 1. Acquire a row-level lock on the target `User` row.
   * 2. Revoke all active unused `EMAIL_VERIFICATION` records for the user.
   * 3. Insert the new hashed `EMAIL_VERIFICATION` `AuthRecord` and commit the request audit event.
   *
   * Failure cases:
   * - Database or audit write errors roll back the token rotation cleanly.
   *
   * Side effects:
   * - Updates prior `AuthRecord` rows (`revokedAt`), inserts a new `AuthRecord`, and records an audit event.
   */
  async issueVerificationToken(
    input: IssueEmailVerificationInput,
  ): Promise<void> {
    const nowDate = new Date(input.now);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "User" WHERE "id" = ${input.userId} FOR UPDATE`,
      );

      await tx.authRecord.updateMany({
        where: {
          userId: input.userId,
          type: AUTH_RECORD_TYPES.emailVerification,
          usedAt: null,
          revokedAt: null,
        },
        data: { revokedAt: nowDate },
      });

      await tx.authRecord.create({
        data: {
          id: input.recordId,
          userId: input.userId,
          type: AUTH_RECORD_TYPES.emailVerification,
          lookupKey: authRecordLookupKey(
            AUTH_RECORD_TYPES.emailVerification,
            input.tokenFingerprint,
          ),
          secretHash: input.tokenHash,
          expiresAt: new Date(input.expiresAt),
          usedAt: null,
          revokedAt: null,
          metadata: {
            tokenFingerprint: input.tokenFingerprint,
          },
        },
      });

      await this.audit.writeInTx(
        {
          eventType: AUTH_AUDIT_EVENT_TYPES.authEmailVerificationRequested,
          actorId: input.userId,
          resourceType: AUDIT_RESOURCE_TYPES.authSession,
          resourceId: input.userId,
          decision: AUDIT_DECISIONS.allow,
          correlationId: input.correlationId,
          payload: {
            event_type: AUTH_AUDIT_EVENT_TYPES.authEmailVerificationRequested,
            actor_id: input.userId,
            decision: AUDIT_DECISIONS.allow,
            correlationId: input.correlationId,
          },
        },
        this.auditWriter.forTransaction(tx),
      );
    });
  }

  /**
   * Business purpose: Atomically consume a single-use email verification token and mark the user's email verified.
   *
   * Business rules:
   * - Only active (`ACTIVE`) accounts with an unconsumed, unrevoked, non-expired token may be verified.
   * - Conditional claim (`updateMany` with `usedAt: null, revokedAt: null`) prevents parallel replay of the same link.
   * - All remaining open verification tokens for the user are revoked once verified.
   *
   * Execution flow:
   * 1. Lock the `User` row with `FOR UPDATE` and verify the account is active.
   * 2. Atomically claim the matching `EMAIL_VERIFICATION` record if still valid at `now`.
   * 3. Update `User.emailVerified = true`, revoke sibling open tokens, and commit the verification audit event.
   *
   * Failure cases:
   * - Returns `false` cleanly if the account is suspended/missing or the token was already consumed/revoked/expired.
   *
   * Side effects:
   * - Updates `AuthRecord` rows, sets `User.emailVerified = true`, and writes `AUTH_EMAIL_VERIFIED` audit log.
   */
  async confirmEmailVerification(
    input: ConfirmEmailVerificationInput,
  ): Promise<boolean> {
    const nowDate = new Date(input.now);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "User" WHERE "id" = ${input.userId} FOR UPDATE`,
      );

      const user = await tx.user.findUnique({
        where: { id: input.userId },
        select: { accessStatus: true },
      });
      if (!user || user.accessStatus !== USER_ACCESS_STATUSES.active) {
        return false;
      }

      // Rationale (Why): Conditional updateMany enforces strict single-use under concurrent callback requests.
      const consumed = await tx.authRecord.updateMany({
        where: {
          id: input.recordId,
          userId: input.userId,
          type: AUTH_RECORD_TYPES.emailVerification,
          usedAt: null,
          revokedAt: null,
          expiresAt: { gt: nowDate },
        },
        data: { usedAt: nowDate },
      });
      if (consumed.count !== 1) {
        return false;
      }

      await tx.user.update({
        where: { id: input.userId },
        data: { emailVerified: true },
      });

      await tx.authRecord.updateMany({
        where: {
          userId: input.userId,
          type: AUTH_RECORD_TYPES.emailVerification,
          id: { not: input.recordId },
          usedAt: null,
          revokedAt: null,
        },
        data: { revokedAt: nowDate },
      });

      await this.audit.writeInTx(
        {
          eventType: AUTH_AUDIT_EVENT_TYPES.authEmailVerified,
          actorId: input.userId,
          resourceType: AUDIT_RESOURCE_TYPES.authSession,
          resourceId: input.userId,
          decision: AUDIT_DECISIONS.allow,
          correlationId: input.correlationId,
          payload: {
            event_type: AUTH_AUDIT_EVENT_TYPES.authEmailVerified,
            actor_id: input.userId,
            decision: AUDIT_DECISIONS.allow,
            correlationId: input.correlationId,
          },
        },
        this.auditWriter.forTransaction(tx),
      );

      return true;
    });
  }
}
