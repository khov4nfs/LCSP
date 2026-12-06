import { AUDIT_DECISIONS } from "@lcsp/contracts/audit";
import {
  AUTH_ERROR_CODES,
  AUTH_USER_ROLES,
  USER_ACCESS_STATUSES,
  AUTH_LEGACY_AUDIT_EVENT_TYPES,
} from "@lcsp/contracts/auth";

import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";

import {
  hashSecret,
  issueOpaqueToken,
} from "../../../../../platform/security/crypto.utils.js";
import { User } from "../../../domain/entities/user.entity.ts";
import { EmailAddress } from "../../../domain/value-objects/email-address.value-object.ts";
import { authFailure } from "../../errors/auth-application.error.ts";
import type { OAuthCallbackClaims } from "../../ports/oauth/oauth-provider.port.ts";
import {
  AUTH_OAUTH_PROVIDER_RESOLVER,
  type OAuthProviderResolver,
} from "../../ports/oauth/oauth-provider.port.ts";
import type { OAuthCallbackSuccess } from "../../contracts/auth/oauth.contract.ts";
import {
  AUTH_MFA_ENROLLMENT_REPOSITORY,
  AUTH_OAUTH_IDENTITY_REPOSITORY,
  AUTH_OAUTH_STATE_REPOSITORY,
  AUTH_SESSION_REPOSITORY,
  AUTH_USER_REPOSITORY,
  type MfaEnrollmentRepository,
  type OAuthIdentityRepository,
  type OAuthStateRepository,
  type SessionRepository,
  type UserRepository,
} from "../../ports/persistence/index.ts";
import { AuthSupportService } from "../../services/auth/auth-support.service.ts";
import { OAuthCallbackCommand } from "./oauth-callback.command.ts";

/**
 * Handles completing an OAuth 2.0 / OIDC login flow.
 *
 * Enforces:
 * 1. Single-use atomic consumption of OAuth state to eliminate replay attacks.
 * 2. Validates state expiration, provider match, and non-link state invariant.
 * 3. Exchanges authorization code with upstream provider and validates claims (issuer, audience, nonce, expiry).
 * 4. Resolves federated user identity and ensures account is active and verified.
 * 5. Issues authenticated session and discovers MFA requirement.
 * 6. Records structured audit logs for login outcome.
 */
@CommandHandler(OAuthCallbackCommand)
export class OAuthCallbackHandler implements ICommandHandler<OAuthCallbackCommand> {
  constructor(
    private readonly support: AuthSupportService,
    @Inject(AUTH_OAUTH_STATE_REPOSITORY)
    private readonly oauthStates: OAuthStateRepository,
    @Inject(AUTH_OAUTH_IDENTITY_REPOSITORY)
    private readonly oauthIdentities: OAuthIdentityRepository,
    @Inject(AUTH_USER_REPOSITORY)
    private readonly users: UserRepository,
    @Inject(AUTH_SESSION_REPOSITORY)
    private readonly sessions: SessionRepository,
    @Inject(AUTH_MFA_ENROLLMENT_REPOSITORY)
    private readonly mfaEnrollments: MfaEnrollmentRepository,
    @Inject(AUTH_OAUTH_PROVIDER_RESOLVER)
    private readonly providerRegistry: OAuthProviderResolver,
  ) {}

  /**
   * Business purpose: Sign in an eligible OAuth user, provisioning a customer on first Google sign-in.
   *
   * Business rules:
   * - A single-use login state and valid provider claims are required before looking up or creating an account.
   * - Existing identities resolve only by provider and subject. Provisioning requires a verified Google email and a new account.
   * - Only active users with verified LCSP email receive sessions. The normal MFA policy applies.
   *
   * Execution flow:
   * 1. Consume and validate login state, then exchange the code and validate provider claims.
   * 2. Load the linked user or try to provision a verified customer with the Google identity.
   * 3. Check account access, issue a session, and return its MFA requirements.
   *
   * Failure cases:
   * - Invalid state or claims, an unsupported provider, an unavailable eligible account, or suspended access rejects sign-in.
   *
   * Side effects:
   * - Consumes OAuth state, may persist a customer and identity, creates a session on success, and audits the outcome.
   */
  async execute(command: OAuthCallbackCommand): Promise<OAuthCallbackSuccess> {
    const { payload, requestMeta } = command;
    const { oauthStates, oauthIdentities, users, sessions, mfaEnrollments } =
      this;
    const correlationId =
      requestMeta.correlationId ?? this.support.createCorrelationId();

    const code = payload.code;
    const stateValue = payload.state;
    const providerParam = payload.provider;

    // Atomic delete-and-return: a state value can only ever be consumed once,
    // closing the replay window even under concurrent callback requests.
    const oauthState = await oauthStates.consumeByState(stateValue);

    if (
      !oauthState ||
      oauthState.isExpired(this.support.now()) ||
      oauthState.provider !== providerParam ||
      oauthState.isLinkState()
    ) {
      await this.recordFailure(
        correlationId,
        AUTH_ERROR_CODES.oauthStateInvalid,
        null,
      );
      throw authFailure(AUTH_ERROR_CODES.oauthStateInvalid, correlationId);
    }

    const provider = this.providerRegistry.resolve(oauthState.provider);
    if (!provider) {
      await this.recordFailure(
        correlationId,
        AUTH_ERROR_CODES.unsupportedProvider,
        null,
      );
      throw authFailure(AUTH_ERROR_CODES.unsupportedProvider, correlationId);
    }

    let claims: OAuthCallbackClaims;
    try {
      claims = await provider.handleCallback({
        code,
        redirectUri: oauthState.redirectUri,
        expectedNonce: oauthState.nonce,
      });
    } catch {
      // Never leak provider-specific error detail (token exchange failure
      // reason, network error, etc.) to the caller or the audit trail.
      await this.recordFailure(
        correlationId,
        AUTH_ERROR_CODES.oauthCallbackInvalid,
        null,
      );
      throw authFailure(AUTH_ERROR_CODES.oauthCallbackInvalid, correlationId);
    }

    const claimsValid =
      Boolean(claims.providerAccountId) &&
      (provider.expectedIssuer === null ||
        claims.issuer === provider.expectedIssuer) &&
      (provider.expectedAudience === null ||
        claims.audience === provider.expectedAudience) &&
      (claims.nonce === null || claims.nonce === oauthState.nonce) &&
      (claims.expiresAt === null || claims.expiresAt >= this.support.now());

    if (!claimsValid) {
      await this.recordFailure(
        correlationId,
        AUTH_ERROR_CODES.oauthCallbackInvalid,
        null,
      );
      throw authFailure(AUTH_ERROR_CODES.oauthCallbackInvalid, correlationId);
    }

    const identity = await oauthIdentities.findByProviderAccount(
      oauthState.provider,
      claims.providerAccountId,
    );
    // Only an authenticated provider subject can select an existing LCSP account.
    const user = identity
      ? await users.findById(identity.userId)
      : await this.provisionGoogleCustomer(oauthState.provider, claims);
    if (!user || !user.emailVerified) {
      await this.recordFailure(
        correlationId,
        AUTH_ERROR_CODES.accountNotFound,
        identity?.userId ?? null,
      );
      throw authFailure(AUTH_ERROR_CODES.accountNotFound, correlationId);
    }

    if (user.accessStatus !== USER_ACCESS_STATUSES.active) {
      await this.recordFailure(
        correlationId,
        AUTH_ERROR_CODES.accountSuspended,
        user.id,
      );
      throw authFailure(AUTH_ERROR_CODES.accountSuspended, correlationId);
    }

    const sessionState = await this.support.createSession(
      sessions,
      user,
      correlationId,
    );

    await this.support.recordAudit({
      event_type: AUTH_LEGACY_AUDIT_EVENT_TYPES.oauthLoginSucceeded,
      actor_id: user.id,
      decision: AUDIT_DECISIONS.allow,
      correlationId: correlationId,
      provider: oauthState.provider,
    });

    const mfaEnrollment = await this.support.findMfaEnrollment(
      mfaEnrollments,
      user.id,
    );
    const mfaRequired = this.support.isMfaRequired(user, mfaEnrollment);

    return {
      ok: true,
      correlationId: correlationId,
      session_token: sessionState.token,
      expires_at: sessionState.session.expiresAt,
      mfa_required: mfaRequired,
      mfa_enrolled: this.support.isMfaEnrolled(mfaEnrollment),
    };
  }

  /**
   * Business purpose: Enable first-time Google users to enter LCSP as verified customers.
   *
   * Business rules:
   * - Only a verified, valid email from Google can provision a customer here.
   * - Email uniqueness protects existing accounts. A conflict can resolve only through the same provider subject.
   *
   * Execution flow:
   * 1. Validate the provider and its email claim, and prepare a customer with an undisclosed random credential.
   * 2. Commit the customer and OAuth identity together.
   * 3. On conflict, reload by provider subject to recover a concurrent sign-in or explicit link.
   *
   * Failure cases:
   * - Ineligible claims or a conflict without a matching identity return no account. Unexpected storage failures propagate.
   *
   * Side effects:
   * - May persist a new customer and its identity. A failed insert leaves neither record behind.
   */
  private async provisionGoogleCustomer(
    provider: string,
    claims: OAuthCallbackClaims,
  ): Promise<User | null> {
    if (
      provider !== "google" ||
      claims.emailVerified !== true ||
      !claims.email ||
      !EmailAddress.isValid(claims.email)
    ) {
      return null;
    }

    // User requires a password hash. Hash a fresh secret that is never disclosed or used as a password.
    const user = new User({
      email: claims.email,
      emailVerified: true,
      passwordHash: await hashSecret(issueOpaqueToken()),
      role: AUTH_USER_ROLES.customer,
    });
    const created = await this.oauthIdentities.createCustomerWithIdentity(
      user,
      provider,
      claims.providerAccountId,
    );
    if (created) return user;

    // The winning subject may have signed in concurrently. An email collision alone grants no access.
    const identity = await this.oauthIdentities.findByProviderAccount(
      provider,
      claims.providerAccountId,
    );
    return identity ? this.users.findById(identity.userId) : null;
  }

  private async recordFailure(
    correlationId: string,
    reasonCode: string,
    actorId: string | null,
  ): Promise<void> {
    await this.support.recordAudit({
      event_type: AUTH_LEGACY_AUDIT_EVENT_TYPES.oauthLoginFailed,
      actor_id: actorId,
      decision: AUDIT_DECISIONS.deny,
      reason_code: reasonCode,
      correlationId: correlationId,
    });
  }
}
