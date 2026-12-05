import { randomUUID } from "node:crypto";

import { AUDIT_DECISIONS, AUDIT_RESOURCE_TYPES } from "@lcsp/contracts/audit";
import {
  AUTH_AUDIT_EVENT_TYPES,
  USER_ACCESS_STATUSES,
} from "@lcsp/contracts/auth";
import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";

import {
  fingerprintToken,
  hashSecret,
  issueOpaqueToken,
} from "../../../../../platform/security/crypto.utils.js";
import type { ResendEmailVerificationSuccess } from "../../contracts/auth/email-verification.contract.ts";
import {
  AUTH_EMAIL_VERIFICATION_NOTIFIER,
  type EmailVerificationNotifier,
} from "../../ports/notification/email-verification-notifier.ts";
import {
  AUTH_EMAIL_VERIFICATION_PERSISTENCE,
  type EmailVerificationPersistence,
} from "../../ports/persistence/email-verification.persistence.ts";
import {
  AUTH_USER_REPOSITORY,
  type UserRepository,
} from "../../ports/persistence/user.repository.ts";
import { AuthAuditService } from "../../services/auth/auth-audit.service.ts";
import { AuthSupportService } from "../../services/auth/auth-support.service.ts";
import { ResendEmailVerificationCommand } from "./resend-email-verification.command.ts";

const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60_000;

/** Issues and delivers a fresh verification token for unverified active customer accounts. */
@CommandHandler(ResendEmailVerificationCommand)
export class ResendEmailVerificationHandler implements ICommandHandler<ResendEmailVerificationCommand> {
  constructor(
    private readonly support: AuthSupportService,
    private readonly authAudit: AuthAuditService,
    @Inject(AUTH_USER_REPOSITORY)
    private readonly users: UserRepository,
    @Inject(AUTH_EMAIL_VERIFICATION_PERSISTENCE)
    private readonly verifications: EmailVerificationPersistence,
    @Inject(AUTH_EMAIL_VERIFICATION_NOTIFIER)
    private readonly notifier: EmailVerificationNotifier,
  ) {}

  /**
   * Business purpose: Allow unverified users to request a fresh email verification link without disclosing account registration status.
   *
   * Business rules:
   * - Missing, suspended, or already-verified accounts perform constant-time decoy hashing and return generic success to prevent account enumeration.
   * - Issuing a new verification token atomically revokes prior unused verification tokens for the account.
   *
   * Execution flow:
   * 1. Normalize the submitted email and inspect user registration/verification state.
   * 2. If absent, suspended, or already verified, execute a constant-time decoy hash, log audit safely, and return `{ ok: true }`.
   * 3. Generate a fresh opaque token and scrypt digest, rotate tokens in persistence, and send the link via email.
   *
   * Failure cases:
   * - Non-actionable accounts return generic success without sending email; persistence failures propagate cleanly.
   *
   * Side effects:
   * - Revokes prior unused verification tokens, creates a new `EMAIL_VERIFICATION` record, writes an audit event, and sends email.
   */
  async execute(
    command: ResendEmailVerificationCommand,
  ): Promise<ResendEmailVerificationSuccess> {
    const { payload, requestMeta } = command;
    const correlationId =
      requestMeta.correlationId ?? this.support.createCorrelationId();
    const email = payload.email.trim().toLowerCase();
    const user = await this.users.findByEmail(email);

    if (
      !user ||
      user.accessStatus !== USER_ACCESS_STATUSES.active ||
      user.emailVerified
    ) {
      // Rationale (Why): Match password recovery enumeration protection by keeping missing/verified timing constant.
      await hashSecret("decoy-verification-lookup-for-constant-time-compare");
      await this.authAudit.write({
        eventType: AUTH_AUDIT_EVENT_TYPES.authEmailVerificationRequested,
        actorId: user?.id ?? null,
        resourceType: AUDIT_RESOURCE_TYPES.authSession,
        resourceId: user?.id ?? null,
        decision: AUDIT_DECISIONS.allow,
        correlationId,
        payload: {
          event_type: AUTH_AUDIT_EVENT_TYPES.authEmailVerificationRequested,
          decision: AUDIT_DECISIONS.allow,
          correlationId,
        },
      });
      return { ok: true, correlationId };
    }

    const token = issueOpaqueToken();
    const tokenHash = await hashSecret(token);
    const now = this.support.now();
    const expiresAt = now + EMAIL_VERIFICATION_TTL_MS;

    await this.verifications.issueVerificationToken({
      userId: user.id,
      recordId: randomUUID(),
      tokenHash,
      tokenFingerprint: fingerprintToken(token),
      expiresAt,
      now,
      correlationId,
    });

    await this.notifier.notify({
      userId: user.id,
      email: user.email.toString(),
      displayName: user.displayName,
      token,
      correlationId,
      appOrigin: requestMeta.app_origin,
    });

    return { ok: true, correlationId };
  }
}
