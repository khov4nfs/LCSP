import { HttpStatus, Inject, Logger } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";

import {
  AUDIT_ACTOR_TYPES,
  AUDIT_DECISIONS,
  AUDIT_REDACTION_STATUSES,
  AUDIT_RESOURCE_TYPES,
} from "@lcsp/contracts/audit";
import { AUTH_ERROR_CODES, AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { REPOSITORY_SET_ERROR_CODES } from "@lcsp/contracts/assessment-domain";
import {
  GITHUB_INTEGRATION_ERROR_CODES,
  GITHUB_INTEGRATION_EVENT_TYPES,
  REPOSITORY_CONNECTION_STATUSES,
  repositorySourcePathPrefixSchema,
} from "@lcsp/contracts/github-integration";
import {
  buildOutboxMessageInput,
  OUTBOX_AGGREGATE_TYPES,
} from "@lcsp/contracts/outbox";

import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../../platform/audit/audit-writer.service.js";
import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import { RepositorySnapshot } from "../../../domain/entities/repository-snapshot.entity.js";
import type { PinSnapshotDto } from "../../contracts/github-integration/pin-snapshot.contract.js";
import {
  REPOSITORY_CONNECTION_REPOSITORY,
  type RepositoryConnectionRepository,
} from "../../ports/persistence/repository-connection.repository.js";
import {
  REPOSITORY_SNAPSHOT_REPOSITORY,
  RepositorySnapshotAuthorityChangedError,
  type RepositorySnapshotRepository,
} from "../../ports/persistence/repository-snapshot.repository.js";
import { PinSnapshotCommand } from "./pin-snapshot.command.js";
import {
  CREDENTIAL_AUTHORIZATION_RESOLVER,
  type CredentialAuthorizationResolverPort,
} from "../../ports/security/credential-authorization-resolver.port.js";
import {
  type GitHubResolvedCommit,
  REPOSITORY_PROVIDER_REGISTRY,
  type RepositoryProviderRegistry,
} from "../../ports/github-repository-provider.port.js";
import {
  RepositoryRevisionResolver,
  RevisionResolutionFailure,
} from "../../services/repository-revision-resolver.service.js";

/**
 * Resolves an authorized Git revision to an immutable commit and persists an assessment-bound repository snapshot plus outbox/audit evidence.
 */
@CommandHandler(PinSnapshotCommand)
export class PinSnapshotHandler implements ICommandHandler<PinSnapshotCommand> {
  private readonly logger = new Logger(PinSnapshotHandler.name);
  private readonly revisionResolver: RepositoryRevisionResolver;

  /**
   * Creates the snapshot handler with connection/snapshot persistence, GitHub resolution, assessment lookup, and audit dependencies.
   *
   * @param connectionRepository - Repository used to resolve the active GitHub repository connection.
   * @param snapshotRepository - Repository used to atomically persist the snapshot and created outbox event.
   * @param prisma - Prisma service used to validate assessment ownership.
   * @param auditWriter - Audit writer used to record allowed and denied pin attempts.
   */
  constructor(
    @Inject(REPOSITORY_CONNECTION_REPOSITORY)
    private readonly connectionRepository: RepositoryConnectionRepository,
    @Inject(REPOSITORY_SNAPSHOT_REPOSITORY)
    private readonly snapshotRepository: RepositorySnapshotRepository,
    @Inject(CREDENTIAL_AUTHORIZATION_RESOLVER)
    private readonly credentialResolver: CredentialAuthorizationResolverPort,
    private readonly prisma: PrismaService,
    private readonly auditWriter: AuditWriterService,
    @Inject(REPOSITORY_PROVIDER_REGISTRY)
    providerRegistry: RepositoryProviderRegistry,
  ) {
    this.revisionResolver = new RepositoryRevisionResolver(
      credentialResolver,
      providerRegistry,
      connectionRepository,
    );
  }

  /**
   * Business purpose: Pin the customer's authorized repository revision and source directory as immutable assessment inputs.
   *
   * Business rules:
   * - Only the assessment's customer owner may use an active owned repository connection.
   * - Once the assessment's repository set is pinned no new snapshot may be created (REPOSITORY_SET_IMMUTABLE).
   * - A non-null source prefix must be canonical and is preserved exactly; invalid input never widens to the repository root.
   * - Commit resolution must remain inside the authorized repository.
   *
   * Execution flow:
   * 1. Validate ownership, connection, exact source prefix and revision selectors.
   * 2. Resolve the authorized provider revision to its commit.
   * 3. Persist the snapshot and outbox event, audit the pin, and return the commit and source scope.
   *
   * Failure cases:
   * - Missing ownership or connection rejects before provider access.
   * - Invalid source scope or revision syntax rejects without creating a snapshot; provider failures preserve their mapped problem.
   *
   * Side effects:
   * - Resolves provider metadata and writes the snapshot, transactional outbox event and pin audit.
   */
  async execute(command: PinSnapshotCommand): Promise<PinSnapshotDto> {
    const connectionId = clean(command.connectionId);
    const assessment = await this.prisma.assessment.findUnique({
      where: { id: command.assessmentId },
      select: {
        id: true,
        ownerId: true,
        domainCase: { select: { repositoryCount: true } },
      },
    });
    if (!assessment) {
      await this.auditDenied(
        command,
        GITHUB_INTEGRATION_ERROR_CODES.connectionNotFound,
      );
      throw problemException(
        GITHUB_INTEGRATION_ERROR_CODES.connectionNotFound,
        command.correlationId,
        { status: HttpStatus.NOT_FOUND },
      );
    }

    const isCustomerOwner =
      command.subjectRole === AUTH_USER_ROLES.customer &&
      assessment.ownerId === command.actorId;
    if (!isCustomerOwner) {
      await this.auditDenied(command, AUTH_ERROR_CODES.rbacDenied);
      throw problemException(
        AUTH_ERROR_CODES.rbacDenied,
        command.correlationId,
        {
          status: HttpStatus.FORBIDDEN,
        },
      );
    }

    // The repository set is immutable once pinned; a new snapshot could never join it.
    if ((assessment.domainCase?.repositoryCount ?? 0) > 0) {
      await this.auditDenied(command, REPOSITORY_SET_ERROR_CODES.immutable);
      throw problemException(
        REPOSITORY_SET_ERROR_CODES.immutable,
        command.correlationId,
        { status: HttpStatus.CONFLICT },
      );
    }

    const connection = connectionId
      ? await this.connectionRepository.findById(connectionId)
      : null;
    if (
      !connection ||
      connection.status !== REPOSITORY_CONNECTION_STATUSES.active ||
      connection.userId !== command.actorId ||
      (connection.assessmentId !== null &&
        connection.assessmentId !== command.assessmentId)
    ) {
      await this.auditDenied(
        command,
        GITHUB_INTEGRATION_ERROR_CODES.connectionNotFound,
      );
      throw problemException(
        GITHUB_INTEGRATION_ERROR_CODES.connectionNotFound,
        command.correlationId,
        { status: HttpStatus.NOT_FOUND },
      );
    }

    const sourcePathPrefix = command.sourcePathPrefix ?? null;
    if (
      sourcePathPrefix !== null &&
      !repositorySourcePathPrefixSchema.safeParse(sourcePathPrefix).success
    ) {
      await this.auditDenied(
        command,
        GITHUB_INTEGRATION_ERROR_CODES.sourcePathPrefixInvalid,
      );
      throw problemException(
        GITHUB_INTEGRATION_ERROR_CODES.sourcePathPrefixInvalid,
        command.correlationId,
        { status: HttpStatus.BAD_REQUEST },
      );
    }

    const branch = clean(command.branch);
    const ref = clean(command.ref);
    const commitSha = clean(command.commitSha);
    if (commitSha && !/^[0-9a-f]{40}$/i.test(commitSha)) {
      await this.auditDenied(
        command,
        GITHUB_INTEGRATION_ERROR_CODES.refNotResolvable,
      );
      throw problemException(
        GITHUB_INTEGRATION_ERROR_CODES.refNotResolvable,
        command.correlationId,
        { status: HttpStatus.BAD_REQUEST },
      );
    }
    const revision = commitSha ?? ref ?? branch ?? connection.defaultBranch;

    const resolved = await this.resolveCommit(command, connection, revision);

    if (resolved.repositoryFullName !== connection.repositoryFullName) {
      await this.auditDenied(
        command,
        GITHUB_INTEGRATION_ERROR_CODES.refOutOfScope,
      );
      throw problemException(
        GITHUB_INTEGRATION_ERROR_CODES.refOutOfScope,
        command.correlationId,
        { status: HttpStatus.BAD_REQUEST },
      );
    }
    if (!/^[0-9a-f]{40}$/iu.test(resolved.sha)) {
      await this.auditDenied(
        command,
        GITHUB_INTEGRATION_ERROR_CODES.refNotResolvable,
      );
      throw problemException(
        GITHUB_INTEGRATION_ERROR_CODES.refNotResolvable,
        command.correlationId,
        { status: HttpStatus.BAD_REQUEST },
      );
    }

    const snapshot = RepositorySnapshot.create({
      assessmentId: command.assessmentId,
      connectionId: connection.id,
      repositoryId: connection.repositoryId,
      repositoryFullName: connection.repositoryFullName,
      branch,
      ref,
      commitSha: resolved.sha,
      sourcePathPrefix,
      providerMetadata: {
        authorDate: resolved.authorDate,
        committerDate: resolved.committerDate,
        htmlUrl: resolved.htmlUrl,
        requestedRevision: revision,
      },
      actorId: command.actorId,
    });

    const createdEvent = buildOutboxMessageInput({
      aggregateType: OUTBOX_AGGREGATE_TYPES.repositorySnapshot,
      aggregateId: snapshot.id,
      eventType: GITHUB_INTEGRATION_EVENT_TYPES.snapshotCreated,
      assessmentId: snapshot.assessmentId,
      correlationId: command.correlationId,
      causationId: command.correlationId,
      actor: { id: command.actorId, type: AUDIT_ACTOR_TYPES.user },
      result: GITHUB_INTEGRATION_EVENT_TYPES.snapshotCreatedAudit,
      redactionStatus: AUDIT_REDACTION_STATUSES.none,
      idempotencyKey: `${snapshot.id}:${GITHUB_INTEGRATION_EVENT_TYPES.snapshotCreated}`,
      payload: {
        snapshotId: snapshot.id,
        assessmentId: snapshot.assessmentId,
        commitSha: snapshot.commitSha,
        connectionId: snapshot.connectionId,
        correlationId: command.correlationId,
      },
    });
    const createdAudit = {
      eventType: GITHUB_INTEGRATION_EVENT_TYPES.snapshotCreatedAudit,
      actorId: command.actorId,
      assessmentId: snapshot.assessmentId,
      resourceType: AUDIT_RESOURCE_TYPES.repositorySnapshot,
      resourceId: snapshot.id,
      correlationId: command.correlationId,
      causationId: command.correlationId,
      decision: AUDIT_DECISIONS.allow,
      result: GITHUB_INTEGRATION_EVENT_TYPES.snapshotCreatedAudit,
      redactionStatus: AUDIT_REDACTION_STATUSES.none,
      payload: {
        snapshotId: snapshot.id,
        assessmentId: snapshot.assessmentId,
        commitSha: snapshot.commitSha,
        connectionId: snapshot.connectionId,
        correlationId: command.correlationId,
      },
    } as const;

    try {
      // Why: The repository owns the single transaction for snapshot, outbox
      // and audit, and rechecks authority after the external provider lookup.
      await this.snapshotRepository.saveWithCreatedEvent(
        snapshot,
        createdEvent,
        createdAudit,
      );
    } catch (error: unknown) {
      if (error instanceof RepositorySnapshotAuthorityChangedError) {
        throw problemException(
          GITHUB_INTEGRATION_ERROR_CODES.connectionNotFound,
          command.correlationId,
          { status: HttpStatus.NOT_FOUND },
        );
      }
      throw error;
    }

    return {
      snapshot_id: snapshot.id,
      repository_full_name: snapshot.repositoryFullName,
      commit_sha: snapshot.commitSha,
      source_path_prefix: snapshot.sourcePathPrefix,
      branch: snapshot.branch,
      status: snapshot.status,
      created_at: snapshot.createdAt.toISOString(),
      correlationId: command.correlationId,
    };
  }

  /**
   * Business purpose: Resolve the customer's selected revision to an immutable commit through the shared provider boundary while keeping pin attempts auditable.
   * Business rules:
   * - Provider and credential rules live in the shared resolver; this handler only adds the denial audit and the established problem mapping.
   * - Every refusal is audited before the problem is thrown.
   * Execution flow:
   * 1. Ask the resolver for the commit.
   * 2. On refusal write the denial audit with the reason code, then throw the established problem with its status.
   * Failure cases:
   * - Refusals become problems carrying the resolver's reason code and HTTP status; unknown errors propagate.
   * Side effects:
   * - Calls the provider via the resolver and writes a denial audit event on refusal.
   */
  private async resolveCommit(
    command: PinSnapshotCommand,
    connection: NonNullable<
      Awaited<ReturnType<RepositoryConnectionRepository["findById"]>>
    >,
    revision: string,
  ): Promise<GitHubResolvedCommit> {
    try {
      return await this.revisionResolver.resolve({
        connection,
        actorId: command.actorId,
        assessmentId: command.assessmentId,
        correlationId: command.correlationId,
        revision,
      });
    } catch (error: unknown) {
      if (error instanceof RevisionResolutionFailure) {
        await this.auditDenied(command, error.reasonCode);
        throw problemException(error.reasonCode, command.correlationId, {
          status: error.status,
        });
      }
      throw error;
    }
  }

  /**
   * Writes a denial audit event for snapshot pin failures before the handler throws the external problem.
   *
   * @param command - Snapshot command containing actor, connection, and correlation context.
   * @param reasonCode - Stable reason explaining the rejected pin attempt.
   * @returns A promise that resolves after the denial audit event is written.
   */
  private async auditDenied(
    command: PinSnapshotCommand,
    reasonCode: string,
  ): Promise<void> {
    await this.auditWriter.write({
      eventType: GITHUB_INTEGRATION_EVENT_TYPES.snapshotPinFailedAudit,
      actorId: command.actorId,
      resourceType: AUDIT_RESOURCE_TYPES.repositoryConnection,
      resourceId: clean(command.connectionId) ?? command.assessmentId,
      correlationId: command.correlationId,
      decision: AUDIT_DECISIONS.deny,
      payload: {
        assessmentId: command.assessmentId,
        connectionId: command.connectionId,
        reasonCode,
        correlationId: command.correlationId,
      },
    });
  }
}

/**
 * Normalizes a non-empty string without coercing other runtime types.
 *
 * @param value - Unknown value to normalize.
 * @returns Trimmed string, or null for empty/non-string input.
 */
function clean(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}
