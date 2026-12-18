import { AUDIT_RESOURCE_TYPES } from "@lcsp/contracts/audit";
import type { AuthErrorCode } from "@lcsp/contracts/auth";
import { AUTH_ERROR_CODES, AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { BILLING_ACTIONS } from "@lcsp/contracts/billing";
import { COMPLIANCE_MONITORING_ACTIONS } from "@lcsp/contracts/compliance-monitoring";
import {
  RBAC_DECISIONS,
  RBAC_REASON_CODES,
  type RbacContextDenialReason,
  type RbacDecision,
  type RbacReasonCode,
} from "@lcsp/contracts/rbac";
import { SHARED_ERROR_CODES } from "@lcsp/contracts/shared";
import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  type CanActivate,
  type ExecutionContext,
  type HttpException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";

import type { AuthenticatedRequest } from "./interfaces/authenticated-request.interface.js";
import {
  AUTHORIZATION_DECISION_REPOSITORY,
  type AuthorizationDecisionRepository,
} from "./authorization-decision.repository.js";
import { problemException } from "../http/filters/error.factory.js";
import { RE_AUTH_FOR_SENSITIVE_ROUTE_METADATA_KEY } from "../security/decorators/re-auth-for-sensitive-route.decorator.js";
import { isSensitiveActionVerificationFresh } from "../security/sensitive-route-policy.js";
import { ALLOW_PENDING_MFA_METADATA_KEY } from "./decorators/allow-pending-mfa.decorator.js";
import {
  RBAC_METADATA_KEY,
  type RbacMetadata,
} from "./decorators/rbac-metadata.js";
import { RBAC_ACTIONS_METADATA_KEY } from "./decorators/require-actions.decorator.js";
import { RbacContextLoader } from "./rbac-context.loader.js";
import { normalizeCorrelationId } from "./correlation-id.js";

const DECISION_LOG_RESOURCE_TYPE = AUDIT_RESOURCE_TYPES.httpRoute;

export const LOCAL_RBAC_DECISIONS = RBAC_DECISIONS;

@Injectable()
export class RbacGuard implements CanActivate {
  private readonly logger = new Logger(RbacGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly loader: RbacContextLoader,
    @Inject(AUTHORIZATION_DECISION_REPOSITORY)
    private readonly decisions: AuthorizationDecisionRepository,
  ) {}

  /**
   * Business purpose: Gate an HTTP request using a valid account session, role and current step-up proof.
   *
   * Business rules:
   * - Protected routes may not rely on a session proof from a previous MFA generation.
   * - Pending MFA is allowed only on explicitly annotated setup and reauthentication routes.
   * - Authorization allow/deny outcomes must be audited with safe metadata.
   *
   * Execution flow:
   * 1. Resolve route policy, session identity and the authenticated account state.
   * 2. Enforce role and sensitive-action freshness using the current proof generation.
   * 3. Publish the accepted RBAC context and record the authorization decision.
   *
   * Failure cases:
   * - Missing metadata, unauthenticated sessions, wrong roles and stale proofs are rejected.
   *
   * Side effects:
   * - Records allow/deny authorization audit events and attaches RBAC metadata to the request.
   */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const metadata = this.reflector.getAllAndOverride<RbacMetadata | undefined>(
      RBAC_METADATA_KEY,
      [context.getHandler(), context.getClass()],
    );
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const correlationId = normalizeCorrelationId(
      request.headers?.["x-correlation-id"],
    );
    request.correlationId = correlationId;

    const requestKey = requestMethodAndPath(request);
    const resourceId = requestResourceId(request, requestKey);

    if (!metadata) {
      await this.recordDecision({
        actorId: null,
        sessionId: null,
        resourceId,
        decision: LOCAL_RBAC_DECISIONS.deny,
        reasonCode: RBAC_REASON_CODES.metadataMissing,
        correlationId,
      });
      throw this.rbacDenied(correlationId);
    }

    const token = this.extractToken(request);

    if (!token) {
      await this.recordDecision({
        actorId: null,
        sessionId: null,
        resourceId,
        decision: LOCAL_RBAC_DECISIONS.deny,
        reasonCode: RBAC_REASON_CODES.sessionInvalid,
        correlationId,
      });
      throw problemException(AUTH_ERROR_CODES.sessionInvalid, correlationId, {
        status: HttpStatus.UNAUTHORIZED,
      });
    }

    const loaderResult = await this.loader.load(token, Date.now(), {
      allowPendingMfa:
        this.reflector.getAllAndOverride<boolean | undefined>(
          ALLOW_PENDING_MFA_METADATA_KEY,
          [context.getHandler(), context.getClass()],
        ) === true,
    });

    if (!loaderResult.ok) {
      await this.recordDecision({
        actorId: null,
        sessionId: null,
        resourceId,
        decision: LOCAL_RBAC_DECISIONS.deny,
        reasonCode: loaderResult.reason,
        correlationId,
      });
      throw this.exceptionFor(loaderResult, correlationId);
    }

    const { session, user } = loaderResult;
    const requiresSensitiveReauth =
      this.reflector.getAllAndOverride<boolean | undefined>(
        RE_AUTH_FOR_SENSITIVE_ROUTE_METADATA_KEY,
        [context.getHandler(), context.getClass()],
      ) === true;

    if (metadata.type === "session") {
      await this.enforceSensitiveReauth({
        required: requiresSensitiveReauth,
        session,
        currentGenerationId: user.mfaGenerationId,
        resourceId,
        correlationId,
      });
      const sessionMetadata = session.metadata as
        Record<string, unknown> | null | undefined;
      const sessionPermissions = sessionMetadata?.permissions;
      const permissions: readonly string[] = Array.isArray(sessionPermissions)
        ? (sessionPermissions as string[])
        : defaultPermissionsForRole(user.role);

      request.rbacContext = {
        userId: session.userId,
        sessionId: session.id,
        role: user.role,
        scope: resourceId,
        permissions,
      };
      await this.recordDecision({
        actorId: session.userId,
        sessionId: session.id,
        resourceId,
        decision: LOCAL_RBAC_DECISIONS.allow,
        reasonCode: RBAC_REASON_CODES.authorized,
        correlationId,
      });
      return true;
    }

    // Handle "roles" metadata check
    const allowedRoles = metadata.roles;
    const hasRole = allowedRoles.includes(user.role);

    if (!hasRole) {
      await this.recordDecision({
        actorId: session.userId,
        sessionId: session.id,
        resourceId,
        decision: LOCAL_RBAC_DECISIONS.deny,
        reasonCode: RBAC_REASON_CODES.denied,
        correlationId,
      });
      throw this.rbacDenied(correlationId);
    }

    // Resolve caller action permissions (ADR-028 Line 173-174)
    const sessionMetadata = session.metadata as
      Record<string, unknown> | null | undefined;
    const sessionPermissions = sessionMetadata?.permissions;
    const permissions: readonly string[] = Array.isArray(sessionPermissions)
      ? (sessionPermissions as string[])
      : defaultPermissionsForRole(user.role);

    // Enforce action-level permissions if declared via @RequireActions decorator
    const requiredActions = this.reflector.getAllAndOverride<
      readonly string[] | undefined
    >(RBAC_ACTIONS_METADATA_KEY, [context.getHandler(), context.getClass()]);
    if (requiredActions && requiredActions.length > 0) {
      const hasAllActions = requiredActions.every((action) =>
        permissions.includes(action),
      );
      if (!hasAllActions) {
        await this.recordDecision({
          actorId: session.userId,
          sessionId: session.id,
          resourceId,
          decision: LOCAL_RBAC_DECISIONS.deny,
          reasonCode: RBAC_REASON_CODES.denied,
          correlationId,
        });
        throw this.rbacDenied(correlationId);
      }
    }

    await this.enforceSensitiveReauth({
      required: requiresSensitiveReauth,
      session,
      currentGenerationId: user.mfaGenerationId,
      resourceId,
      correlationId,
    });
    request.rbacContext = {
      userId: session.userId,
      sessionId: session.id,
      role: user.role,
      scope: resourceId,
      permissions,
    };
    await this.recordDecision({
      actorId: session.userId,
      sessionId: session.id,
      resourceId,
      decision: LOCAL_RBAC_DECISIONS.allow,
      reasonCode: RBAC_REASON_CODES.authorized,
      correlationId,
    });
    return true;
  }

  private extractToken(request: AuthenticatedRequest): string | null {
    const header = request.headers?.authorization;
    if (typeof header !== "string") return null;
    const [scheme, token] = header.split(" ");
    if (scheme !== "Bearer" || !token) return null;
    return token;
  }

  private async enforceSensitiveReauth(input: {
    required: boolean;
    session: {
      id: string;
      userId: string;
      mfaGenerationId: string | null;
      sensitiveActionVerifiedAt: number | null;
      passwordReauthenticatedAt?: number | null;
    };
    currentGenerationId: string;
    resourceId: string;
    correlationId: string;
  }): Promise<void> {
    if (
      !input.required ||
      isSensitiveActionVerificationFresh(
        input.session.mfaGenerationId === input.currentGenerationId
          ? (input.session.passwordReauthenticatedAt ?? null)
          : null,
        Date.now(),
      )
    ) {
      return;
    }

    await this.recordDecision({
      actorId: input.session.userId,
      sessionId: input.session.id,
      resourceId: input.resourceId,
      decision: LOCAL_RBAC_DECISIONS.deny,
      reasonCode: AUTH_ERROR_CODES.reauthRequired,
      correlationId: input.correlationId,
    });
    throw problemException(
      AUTH_ERROR_CODES.reauthRequired,
      input.correlationId,
      { status: HttpStatus.FORBIDDEN },
    );
  }

  private exceptionFor(
    denial:
      | { reason: RbacContextDenialReason; mfaEnrolled?: boolean }
      | RbacContextDenialReason,
    correlationId: string,
  ): HttpException {
    const reason = typeof denial === "string" ? denial : denial.reason;
    switch (reason) {
      case RBAC_REASON_CODES.accountSuspended:
        return problemException(
          AUTH_ERROR_CODES.accountSuspended,
          correlationId,
          { status: HttpStatus.FORBIDDEN },
        );
      case RBAC_REASON_CODES.sessionInvalid:
        return problemException(
          AUTH_ERROR_CODES.sessionInvalid,
          correlationId,
          { status: HttpStatus.UNAUTHORIZED },
        );
      case RBAC_REASON_CODES.mfaRequired:
        return problemException(AUTH_ERROR_CODES.mfaRequired, correlationId, {
          meta:
            typeof denial === "string"
              ? undefined
              : { mfaEnrolled: denial.mfaEnrolled === true },
          status: HttpStatus.UNAUTHORIZED,
        });
      case RBAC_REASON_CODES.loadError:
        return this.rbacDenied(correlationId);
    }
  }

  private rbacDenied(correlationId: string): HttpException {
    return problemException(AUTH_ERROR_CODES.rbacDenied, correlationId, {
      status: HttpStatus.FORBIDDEN,
    });
  }

  private async recordDecision(input: {
    actorId: string | null;
    sessionId: string | null;
    resourceId: string;
    decision: RbacDecision;
    reasonCode: AuthErrorCode | RbacReasonCode;
    correlationId: string;
  }): Promise<void> {
    try {
      await this.decisions.append({
        actor_id: input.actorId,
        session_id: input.sessionId,
        resource_type: DECISION_LOG_RESOURCE_TYPE,
        resource_id: input.resourceId,
        decision: input.decision,
        reason_code: input.reasonCode,
        correlationId: input.correlationId,
      });
    } catch (error) {
      // Repository rejection means both canonical AuditEvent and durable
      // fallback failed. DENY remains fail-closed; an unauditable ALLOW stops
      // with a masked dependency response instead of silently losing evidence.
      this.logger.error(
        `Authorization audit unavailable decision=${input.decision} correlationId=${input.correlationId} failure=${error instanceof Error ? error.name : typeof error}`,
      );
      if (input.decision === LOCAL_RBAC_DECISIONS.allow) {
        throw problemException(
          SHARED_ERROR_CODES.upstreamUnavailable,
          input.correlationId,
          { status: HttpStatus.SERVICE_UNAVAILABLE },
        );
      }
    }
  }
}

/**
 * Default action permissions of a role when the session carries none.
 * Admins hold the billing actions; customers hold only the tenant-scoped continuous-monitoring action
 * (the handlers still restrict every monitor to its owner).
 */
function defaultPermissionsForRole(role: string): readonly string[] {
  if (role === AUTH_USER_ROLES.admin) return Object.values(BILLING_ACTIONS);
  if (role === AUTH_USER_ROLES.customer) {
    return Object.values(COMPLIANCE_MONITORING_ACTIONS);
  }
  return [];
}

function readStringAttribute(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function requestMethodAndPath(request: AuthenticatedRequest): string {
  const method = request.method;
  const routePath = readStringAttribute(request.route?.path);
  if (method && routePath) return `${method} ${routePath}`;

  const originalUrl = request.originalUrl;
  if (method && originalUrl) return `${method} ${originalUrl.split("?")[0]}`;

  return "unknown:request";
}

function requestResourceId(
  request: AuthenticatedRequest,
  fallbackRequestKey: string,
): string {
  const params = request.params;
  const assessmentId = readStringAttribute(params.assessmentId);
  const conflictId = readStringAttribute(params.conflictId);
  const userId = readStringAttribute(params.userId);

  if (assessmentId && conflictId)
    return `assessment:${assessmentId}:conflict:${conflictId}`;
  if (assessmentId) return `assessment:${assessmentId}`;
  if (userId) return `user:${userId}`;

  return fallbackRequestKey;
}
