import { AUDIT_DECISIONS, AUDIT_RESOURCE_TYPES } from "@lcsp/contracts/audit";
import { AUTH_AUDIT_EVENT_TYPES, AUTH_ERROR_CODES } from "@lcsp/contracts/auth";
import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";

import {
  fingerprintToken,
  verifySecret,
} from "../../../../../platform/security/crypto.utils.js";
import type { ConfirmEmailVerificationSuccess } from "../../contracts/auth/email-verification.contract.ts";
import { authFailure } from "../../errors/auth-application.error.ts";
import {
  AUTH_EMAIL_VERIFICATION_PERSISTENCE,
  type EmailVerificationPersistence,
} from "../../ports/persistence/email-verification.persistence.ts";
import { AuthAuditService } from "../../services/auth/auth-audit.service.ts";
import { AuthSupportService } from "../../services/auth/auth-support.service.ts";
import { ConfirmEmailVerificationCommand } from "./confirm-email-verification.command.ts";

/** Validates single-use verification tokens and activates customer email ownership. */
@CommandHandler(ConfirmEmailVerificationCommand)
export class ConfirmEmailVerificationHandler implements ICommandHandler<ConfirmEmailVerificationCommand> {
  constructor(
    private readonly support: AuthSupportService,
    private readonly authAudit: AuthAuditService,
    @Inject(AUTH_EMAIL_VERIFICATION_PERSISTENCE)
    private readonly verifications: EmailVerificationPersistence,
  ) {}

  /**
   * Business purpose: Confirm a user's email address by verifying and consuming their single-use verification token.
   *
   * Business rules:
   * - Tokens are indexed by SHA-256 fingerprint and verified in constant time against their stored scrypt digest.
   * - Consumed, revoked, or expired tokens must be rejected with `EMAIL_VERIFICATION_INVALID`.
   * - Concurrent requests with the same token allow at most one verification confirmation.
   *
   * Execution flow:
   * 1. Look up the verification record by SHA-256 fingerprint of the supplied opaque token.
   * 2. Verify the record is unconsumed, unrevoked, and unexpired at the current timestamp.
   * 3. Verify the opaque token secret in constant time using `verifySecret`.
   * 4. Atomically consume the token and mark `User.emailVerified = true` in persistence.
   * 5. Record a denied audit event and throw `EMAIL_VERIFICATION_INVALID` if any check fails.
   *
   * Failure cases:
   * - Throws `EMAIL_VERIFICATION_INVALID` when the token does not exist, fails secret verification, or fails atomic consumption.
   *
   * Side effects:
   * - Sets `User.emailVerified = true`, marks the `AuthRecord` consumed, revokes sibling verification records, and writes an audit event.
   */
  async execute(
    command: ConfirmEmailVerificationCommand,
  ): Promise<ConfirmEmailVerificationSuccess> {
    const { payload, requestMeta } = command;
    const correlationId =
      requestMeta.correlationId ?? this.support.createCorrelationId();
    const now = this.support.now();

    const record = await this.verifications.findVerificationRecordByFingerprint(
      fingerprintToken(payload.token),
    );
    if (
      !record ||
      record.consumedAt !== null ||
      record.revokedAt !== null ||
      record.expiresAt <= now
    ) {
      await this.recordFailure(record?.userId ?? null, correlationId);
      throw authFailure(
        AUTH_ERROR_CODES.emailVerificationInvalid,
        correlationId,
      );
    }

    const secretMatches = await verifySecret(payload.token, record.tokenHash);
    if (!secretMatches) {
      await this.recordFailure(record.userId, correlationId);
      throw authFailure(
        AUTH_ERROR_CODES.emailVerificationInvalid,
        correlationId,
      );
    }

    const confirmed = await this.verifications.confirmEmailVerification({
      recordId: record.id,
      userId: record.userId,
      now,
      correlationId,
    });
    if (!confirmed) {
      await this.recordFailure(record.userId, correlationId);
      throw authFailure(
        AUTH_ERROR_CODES.emailVerificationInvalid,
        correlationId,
      );
    }

    return { ok: true, verified: true, correlationId };
  }

  /**
   * Business purpose: Persist an audit event when an email verification token confirmation fails.
   * Business rules:
   * - Never log the raw verification token inside the security audit payload.
   * - Attribute the denial to the candidate user ID when resolved, otherwise record null actor attribution.
   * Execution flow:
   * 1. Construct a denied audit event with `AUTH_EMAIL_VERIFICATION_FAILED` and `EMAIL_VERIFICATION_INVALID`.
   * 2. Persist the sanitized audit record through `AuthAuditService`.
   * Failure cases:
   * - Audit writer failures propagate cleanly so un-audited security denials never silently commit.
   * Side effects:
   * - Writes a denied authentication security audit record.
   */
  private recordFailure(
    actorId: string | null,
    correlationId: string,
  ): Promise<void> {
    return this.authAudit.write({
      eventType: AUTH_AUDIT_EVENT_TYPES.authEmailVerificationFailed,
      actorId,
      resourceType: AUDIT_RESOURCE_TYPES.authSession,
      resourceId: actorId,
      decision: AUDIT_DECISIONS.deny,
      correlationId,
      reasonCode: AUTH_ERROR_CODES.emailVerificationInvalid,
      payload: {
        event_type: AUTH_AUDIT_EVENT_TYPES.authEmailVerificationFailed,
        decision: AUDIT_DECISIONS.deny,
        reason_code: AUTH_ERROR_CODES.emailVerificationInvalid,
        correlationId,
      },
    });
  }
}
