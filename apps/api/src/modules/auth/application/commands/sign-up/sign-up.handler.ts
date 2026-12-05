import { randomUUID } from "node:crypto";

import { AUDIT_DECISIONS, AUDIT_RESOURCE_TYPES } from "@lcsp/contracts/audit";
import {
  AUTH_AUDIT_EVENT_TYPES,
  AUTH_USER_ROLES,
  SIGN_UP_ERROR_CODES,
} from "@lcsp/contracts/auth";
import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";

import {
  AUTH_FAILURE_REASONS,
  authFailure,
} from "../../errors/auth-application.error.ts";
import { User } from "../../../domain/entities/user.entity.ts";
import {
  createCorrelationId,
  fingerprintToken,
  hashSecret,
  issueOpaqueToken,
} from "../../../../../platform/security/crypto.utils.js";
import type { SignUpResponse } from "../../contracts/auth/sign-up.contract.ts";
import {
  AUTH_EMAIL_VERIFICATION_NOTIFIER,
  type EmailVerificationNotifier,
} from "../../ports/notification/email-verification-notifier.ts";
import {
  AUTH_SIGN_UP_PERSISTENCE,
  type SignUpPersistence,
} from "../../ports/persistence/sign-up.persistence.ts";
import { AuthAuditService } from "../../services/auth/auth-audit.service.ts";
import { SignUpCommand } from "./sign-up.command.ts";

const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60_000;

/** Orchestrates self-service sign-up with mandatory email verification before first sign-in. */
@CommandHandler(SignUpCommand)
export class SignUpHandler implements ICommandHandler<SignUpCommand> {
  constructor(
    @Inject(AUTH_SIGN_UP_PERSISTENCE)
    private readonly signUps: SignUpPersistence,
    private readonly authAudit: AuthAuditService,
    @Inject(AUTH_EMAIL_VERIFICATION_NOTIFIER)
    private readonly notifier: EmailVerificationNotifier,
  ) {}

  /**
   * Business purpose: Register a new customer account in an unverified state and trigger email ownership verification before granting workspace access.
   *
   * Business rules:
   * - Self-registered accounts start with `emailVerified = false` and never receive an authenticated session prior to verifying their email.
   * - Duplicate normalized email addresses are rejected with `EMAIL_ALREADY_EXISTS`.
   * - Verification tokens are single-use, cryptographically opaque, time-bounded (24 hours), hashed with scrypt, and sent exclusively out-of-band.
   *
   * Execution flow:
   * 1. Normalize the submitted email and reject immediately if an account already uses that email.
   * 2. Hash the password and a fresh opaque email verification token asynchronously before opening a DB lock.
   * 3. Create the unverified `User`, persist the `EMAIL_VERIFICATION` `AuthRecord`, and record `AUTH_SIGN_UP_SUCCESS` atomically.
   * 4. Deliver the verification link out-of-band via `EmailVerificationNotifier` and return verification-required metadata.
   *
   * Failure cases:
   * - Duplicate emails or race-condition `P2002` unique violations throw `EMAIL_ALREADY_EXISTS` with a denied audit event.
   * - Persistence or audit failures roll back the transaction so no orphan account exists.
   *
   * Side effects:
   * - Creates an unverified user, an `EMAIL_VERIFICATION` token record, an audit event, and sends a verification email.
   *
   * @param command - Registration input, originating web origin, and correlation context.
   * @returns The created user ID, `verification_required: true`, token expiration, and correlation ID.
   */
  async execute(command: SignUpCommand): Promise<SignUpResponse> {
    const { email, displayName, password, appOrigin } = command.input;
    const correlationId = command.input.correlationId ?? createCorrelationId();
    const normalizedEmail = email.trim().toLowerCase();

    if (await this.signUps.emailExists(normalizedEmail)) {
      await this.recordFailure(
        correlationId,
        SIGN_UP_ERROR_CODES.emailAlreadyExists,
      );
      throw authFailure(SIGN_UP_ERROR_CODES.emailAlreadyExists, correlationId, {
        reason: AUTH_FAILURE_REASONS.resourceAlreadyExists,
      });
    }

    // Rationale (Why): Compute scrypt hashes asynchronously before opening a PostgreSQL transaction lock.
    // Mechanism (How): Generate both password hash and verification token hash concurrently/sequentially off the lock.
    // Invariants (What): Raw verification token is held only in memory for email delivery and never persisted in plaintext.
    const passwordHash = await hashSecret(password);
    const verificationToken = issueOpaqueToken();
    const verificationTokenHash = await hashSecret(verificationToken);
    const verificationExpiresAt = Date.now() + EMAIL_VERIFICATION_TTL_MS;
    const user = new User({
      email: normalizedEmail,
      displayName: displayName.trim(),
      passwordHash,
      emailVerified: false,
      role: AUTH_USER_ROLES.customer,
    });

    try {
      await this.signUps.createPendingVerificationAndAudit({
        user,
        verificationRecordId: randomUUID(),
        verificationTokenHash,
        tokenFingerprint: fingerprintToken(verificationToken),
        verificationExpiresAt,
        correlationId,
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error)) {
        await this.recordFailure(
          correlationId,
          SIGN_UP_ERROR_CODES.emailAlreadyExists,
        );
        throw authFailure(
          SIGN_UP_ERROR_CODES.emailAlreadyExists,
          correlationId,
          { reason: AUTH_FAILURE_REASONS.resourceAlreadyExists },
        );
      }
      throw error;
    }

    // Rationale (Why): Dispatch verification mail only after the transaction commits so users never receive links for rolled-back accounts.
    await this.notifier.notify({
      userId: user.id,
      email: user.email.toString(),
      displayName: user.displayName,
      token: verificationToken,
      correlationId,
      appOrigin,
    });

    return {
      user_id: user.id,
      verification_required: true,
      expires_at: new Date(verificationExpiresAt).toISOString(),
      correlationId,
    };
  }

  private recordFailure(
    correlationId: string,
    reasonCode: string,
  ): Promise<void> {
    return this.authAudit.write({
      eventType: AUTH_AUDIT_EVENT_TYPES.authSignUpFailed,
      actorId: null,
      resourceType: AUDIT_RESOURCE_TYPES.authSession,
      resourceId: null,
      decision: AUDIT_DECISIONS.deny,
      correlationId,
      reasonCode,
      payload: {
        event_type: AUTH_AUDIT_EVENT_TYPES.authSignUpFailed,
        decision: AUDIT_DECISIONS.deny,
        reason_code: reasonCode,
        correlationId,
      },
    });
  }
}

function isUniqueConstraintViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}
