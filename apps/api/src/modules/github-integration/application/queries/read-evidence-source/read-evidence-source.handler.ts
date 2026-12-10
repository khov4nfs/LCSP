import { HttpStatus, Inject, Logger } from "@nestjs/common";
import { QueryHandler, type IQueryHandler } from "@nestjs/cqrs";
import { RepositoryAuthenticationMode } from "@prisma/client";
import { ASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DOMAIN_ERROR_CODES,
  type AssessmentSourceExcerpt,
} from "@lcsp/contracts/assessment-domain";
import {
  GITHUB_CREDENTIAL_OPERATIONS,
  isRepositoryPathInSourceScope,
  REPOSITORY_CONNECTION_STATUSES,
} from "@lcsp/contracts/github-integration";

import { fromPrismaRepositoryConnectionStatus } from "../../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import {
  CREDENTIAL_AUTHORIZATION_RESOLVER,
  type CredentialAuthorizationResolverPort,
} from "../../ports/security/credential-authorization-resolver.port.js";
import {
  REPOSITORY_PROVIDER_REGISTRY,
  type RepositoryProviderRegistry,
} from "../../ports/github-repository-provider.port.js";
import type { CredentialLease } from "../../security/credential-lease.js";
import { ReadEvidenceSourceQuery } from "./read-evidence-source.query.js";
import { evidenceSourceLocation, sourceExcerptOf } from "./source-excerpt.js";

/** Reads the lines behind one evidence location from the pinned commit, per request. */
@QueryHandler(ReadEvidenceSourceQuery)
export class ReadEvidenceSourceHandler implements IQueryHandler<
  ReadEvidenceSourceQuery,
  AssessmentSourceExcerpt
> {
  private readonly logger = new Logger(ReadEvidenceSourceHandler.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CREDENTIAL_AUTHORIZATION_RESOLVER)
    private readonly credentialResolver: CredentialAuthorizationResolverPort,
    @Inject(REPOSITORY_PROVIDER_REGISTRY)
    private readonly providerRegistry: RepositoryProviderRegistry,
  ) {}

  /**
   * Business purpose: Let the assessment owner read the code a decision relied on, without LCSP keeping that code.
   * Business rules:
   * - Only the owner, only evidence of that assessment and only a location stored in that evidence; no caller-supplied path.
   * - The file is read at the evidence's pinned commit, inside the pinned source scope, with the owner's active repository credential.
   * - Credentials are hidden in the returned lines; the file content is not persisted, cached or logged.
   * Execution flow:
   * 1. Load the owned evidence and its recorded location.
   * 2. Resolve the pinned snapshot and its connection.
   * 3. Lease the credential, read the file at the pinned commit and dispose the lease.
   * 4. Return the bounded excerpt.
   * Failure cases:
   * - Missing or foreign evidence raises not-found. An unrecorded location, a mismatched pin, a provider without file reading,
   *   a provider error, a binary or oversized file raise source-excerpt-unavailable.
   * Side effects:
   * - One read-only provider request and a credential lease; no database writes.
   */
  async execute(
    query: ReadEvidenceSourceQuery,
  ): Promise<AssessmentSourceExcerpt> {
    const { assessmentId, evidenceId, userId, correlationId } = query;
    const evidence = await this.prisma.assessmentEvidence.findFirst({
      where: {
        evidenceId,
        assessmentId,
        assessmentCase: { assessment: { ownerId: userId } },
      },
      select: {
        type: true,
        payload: true,
        repositoryKey: true,
        repositoryCommit: true,
        assessmentCase: {
          select: {
            repositorySnapshotId: true,
            repositories: {
              select: { repositoryKey: true, repositorySnapshotId: true },
            },
          },
        },
      },
    });
    if (!evidence) {
      throw problemException(ASSESSMENT_ERROR_CODES.notFound, correlationId, {
        status: HttpStatus.NOT_FOUND,
      });
    }

    const unavailable = problemException(
      ASSESSMENT_DOMAIN_ERROR_CODES.SOURCE_EXCERPT_UNAVAILABLE,
      correlationId,
      { status: HttpStatus.UNPROCESSABLE_ENTITY },
    );
    const location = evidenceSourceLocation(
      evidence.type,
      evidence.payload,
      query.selection,
    );
    // Evidence of a one-repository assessment recorded before repository keys uses the case's own snapshot.
    const snapshotId = evidence.repositoryKey
      ? evidence.assessmentCase.repositories.find(
          (pin) => pin.repositoryKey === evidence.repositoryKey,
        )?.repositorySnapshotId
      : evidence.assessmentCase.repositorySnapshotId;
    if (!location || !snapshotId) throw unavailable;

    const snapshot = await this.prisma.repositorySnapshot.findUnique({
      where: { id: snapshotId },
      select: {
        assessmentId: true,
        connectionId: true,
        repositoryId: true,
        repositoryFullName: true,
        commitSha: true,
        sourcePathPrefix: true,
        connection: {
          select: {
            userId: true,
            status: true,
            authenticationMode: true,
            provider: true,
            repositoryId: true,
            repositoryFullName: true,
          },
        },
      },
    });
    const connection = snapshot?.connection;
    if (
      !snapshot ||
      !connection ||
      snapshot.assessmentId !== assessmentId ||
      snapshot.commitSha !== evidence.repositoryCommit ||
      !isRepositoryPathInSourceScope(
        location.path,
        snapshot.sourcePathPrefix,
      ) ||
      connection.userId !== userId ||
      connection.repositoryId !== snapshot.repositoryId ||
      connection.repositoryFullName !== snapshot.repositoryFullName ||
      connection.authenticationMode ===
        RepositoryAuthenticationMode.GITHUB_APP ||
      fromPrismaRepositoryConnectionStatus(connection.status) !==
        REPOSITORY_CONNECTION_STATUSES.active
    ) {
      throw unavailable;
    }

    let lease: CredentialLease | null = null;
    let content: string;
    try {
      const provider = this.providerRegistry.get(connection.provider);
      if (!provider.readTextFile) throw unavailable;
      lease = await this.credentialResolver.resolveForConnection(
        {
          actorId: userId,
          userId,
          assessmentId,
          operation: GITHUB_CREDENTIAL_OPERATIONS.readSource,
          correlationId,
        },
        snapshot.connectionId,
        snapshot.repositoryFullName,
      );
      content = await provider.readTextFile(
        lease,
        snapshot.repositoryFullName,
        snapshot.commitSha,
        location.path,
      );
    } catch (error) {
      // The provider error carries a safe category only; the path and content stay out of the log.
      this.logger.warn(
        `source excerpt unavailable correlationId=${correlationId} reason=${error instanceof Error ? error.name : "unknown"}`,
      );
      throw unavailable;
    } finally {
      lease?.dispose();
    }

    const excerpt = sourceExcerptOf(content, location);
    if (!excerpt) throw unavailable;
    return {
      path: location.path,
      repositoryKey: evidence.repositoryKey,
      repositoryCommit: evidence.repositoryCommit,
      ...excerpt,
    };
  }
}
