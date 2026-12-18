import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from "@nestjs/common";

import {
  CREDENTIAL_PROVIDERS,
  GITHUB_ARCHIVE_REDIRECT_VALIDATION_STATUSES,
  GITHUB_ARCHIVE_TRANSPORT_ERROR_CODES,
  GITHUB_CREDENTIAL_ERROR_CODES,
  GITHUB_CREDENTIAL_OPERATIONS,
  GITHUB_INTEGRATION_ERROR_CODES,
  REPOSITORY_CONNECTION_STATUSES,
  type ArchiveRootVerificationStatus,
} from "@lcsp/contracts/github-integration";
import { RepositoryAuthenticationMode } from "@prisma/client";

import { fromPrismaRepositoryConnectionStatus } from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { SnapshotArchiveCache } from "../../infrastructure/github/snapshot-archive-cache.js";
import { GitHubArchiveTransportError } from "../../infrastructure/github/github-secure-archive-http.transport.js";
import {
  REPOSITORY_ARCHIVE_TRANSPORT_REGISTRY,
  type GitHubArchiveTransportPort,
  type PinnedRepositoryTreeManifest,
  type RepositoryArchiveTransportRegistry,
} from "../ports/github-archive-transport.port.js";
import {
  REPOSITORY_PROVIDER_REGISTRY,
  type RepositoryProviderRegistry,
} from "../ports/github-repository-provider.port.js";
import {
  CREDENTIAL_AUTHORIZATION_RESOLVER,
  type CredentialAuthorizationResolverPort,
} from "../ports/security/credential-authorization-resolver.port.js";
import type { CredentialLease } from "../security/credential-lease.js";
import {
  providerFailureCategory,
  providerFailureStatus,
} from "../commands/github-cli-connect.support.js";
import {
  archiveFailureReason,
  archiveRootStatus,
  cacheFailureReason,
  hasValidAuthenticationShape,
  isArchiveRootMetadataSafe,
  isPinnedTreeManifestSafe,
  resolveArchiveProviderCategory,
} from "../queries/stream-snapshot-archive/stream-snapshot-archive.handler.js";

const FULL_SHA = /^[0-9a-f]{40,64}$/iu;

/** One commit archive opened through a connection, ready to be piped to the worker. */
export interface CommitArchiveStream {
  commitSha: string;
  repositoryFullName: string;
  contentType: string;
  archiveRoot?: string | null;
  treeManifest?: PinnedRepositoryTreeManifest;
  archiveRootStatus: ArchiveRootVerificationStatus;
  resolvedUrl: string;
  stream: NodeJS.ReadableStream;
}

/** What a caller asks for: an exact commit of the repository behind one of the owner's connections. */
export interface CommitArchiveRequest {
  ownerId: string;
  connectionId: string;
  repositoryFullName: string;
  commitSha: string;
  correlationId: string;
  /** Problem code used when the connection can no longer serve the owner (missing, foreign, revoked, malformed). */
  unavailableCode: string;
}

/**
 * Streams the archive of an exact commit through a repository connection, without a repository snapshot. Used by
 * jobs (the Graphify code-impact analysis) whose commit was resolved for a plan but never pinned as a snapshot.
 */
@Injectable()
export class CommitArchiveStreamService {
  private readonly logger = new Logger(CommitArchiveStreamService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: SnapshotArchiveCache,
    @Inject(CREDENTIAL_AUTHORIZATION_RESOLVER)
    private readonly credentialResolver: CredentialAuthorizationResolverPort,
    @Inject(REPOSITORY_ARCHIVE_TRANSPORT_REGISTRY)
    private readonly transports: RepositoryArchiveTransportRegistry,
    @Inject(REPOSITORY_PROVIDER_REGISTRY)
    private readonly providers: RepositoryProviderRegistry,
  ) {}

  /**
   * Business purpose: Hand the agent runtime the source of an exact commit of a customer repository, under the same
   * credential, provider and archive-integrity rules as snapshot hydration, when no snapshot exists for that commit.
   *
   * Business rules:
   * - Only an ACTIVE connection of the requesting owner to exactly the named repository may be used; a retired GitHub
   *   App connection or a malformed credential binding is treated as unavailable. Nothing reveals whether another
   *   owner's connection exists.
   * - The commit must be a full SHA; the archive transport enforces the configured byte limit and redirect validation.
   * - Current credential authorization is resolved before the cache is read; a cached archive never substitutes for
   *   authorization. The cache is keyed by connection and commit, so one owner's archive is never served to another.
   * - Archive-root metadata must be provider-confirmed (or an Azure pinned tree manifest) exactly as for snapshots.
   *
   * Execution flow:
   * 1. Load the connection and verify owner, status, repository and authentication shape.
   * 2. Resolve the provider and archive transport, then lease the credential.
   * 3. Serve the cached archive or download it, validate root metadata and redirect, and capture it for reuse.
   *
   * Failure cases:
   * - `unavailableCode` (404) for a missing, foreign, inactive or malformed connection, or a malformed commit.
   * - Provider categories (credential invalid, rate limit, timeout...) with their status; any other retrieval failure
   *   is SNAPSHOT_RETRIEVAL_FAILED (502). Invalid-credential evidence marks that credential version invalid.
   *
   * Side effects:
   * - Resolves and disposes a credential lease, makes one outbound archive request on a cache miss, may write a
   *   temporary cache copy, may mark a credential invalid; never logs credentials or source.
   */
  async open(request: CommitArchiveRequest): Promise<CommitArchiveStream> {
    if (!FULL_SHA.test(request.commitSha)) throw connectionUnavailable(request);
    const commitSha = request.commitSha.toLowerCase();
    const connection = await this.prisma.repositoryConnection.findUnique({
      where: { id: request.connectionId },
      select: {
        id: true,
        userId: true,
        assessmentId: true,
        installationId: true,
        status: true,
        authenticationMode: true,
        provider: true,
        providerCredentialId: true,
        repositoryId: true,
        repositoryFullName: true,
      },
    });
    if (
      !connection ||
      connection.userId !== request.ownerId ||
      fromPrismaRepositoryConnectionStatus(connection.status) !==
        REPOSITORY_CONNECTION_STATUSES.active ||
      connection.repositoryFullName !== request.repositoryFullName ||
      connection.authenticationMode ===
        RepositoryAuthenticationMode.GITHUB_APP ||
      !hasValidAuthenticationShape(connection)
    ) {
      throw connectionUnavailable(request);
    }

    let transport: GitHubArchiveTransportPort;
    try {
      this.providers.get(connection.provider);
      transport = this.transports.get(connection.provider);
    } catch (error: unknown) {
      const category = providerFailureCategory(error);
      throw problemException(category, request.correlationId, {
        status: providerFailureStatus(category),
      });
    }

    // The cache key is scoped to the connection so an archive never crosses owners or repositories.
    const cacheKey = { snapshotId: `connection:${connection.id}`, commitSha };
    let lease: CredentialLease | null = null;
    try {
      lease = await this.credentialResolver.resolveForConnection(
        {
          actorId: null,
          userId: connection.userId,
          assessmentId: connection.assessmentId,
          operation: GITHUB_CREDENTIAL_OPERATIONS.retrieveArchive,
          correlationId: request.correlationId,
        },
        connection.id,
        connection.repositoryFullName,
      );

      const cached = await this.readCache(cacheKey, request.correlationId);
      if (cached) {
        if (
          !rootMetadataAcceptable(
            cached.archiveRoot,
            cached.treeManifest,
            connection.provider,
            commitSha,
          )
        ) {
          cached.stream.destroy();
          throw new GitHubArchiveTransportError(
            GITHUB_CREDENTIAL_ERROR_CODES.providerResponseInvalid,
          );
        }
        return {
          commitSha,
          repositoryFullName: connection.repositoryFullName,
          contentType: cached.contentType,
          ...(cached.archiveRoot === undefined
            ? {}
            : { archiveRoot: cached.archiveRoot }),
          ...(cached.treeManifest === undefined
            ? {}
            : { treeManifest: cached.treeManifest }),
          archiveRootStatus: archiveRootStatus(cached.archiveRoot),
          resolvedUrl: cached.resolvedUrl,
          stream: cached.stream,
        };
      }

      const result = await transport.downloadArchive({
        credentialLease: lease,
        repositoryId: connection.repositoryId,
        repositoryFullName: connection.repositoryFullName,
        commitSha,
      });
      if (
        !rootMetadataAcceptable(
          result.archiveRoot,
          result.treeManifest,
          connection.provider,
          commitSha,
        )
      ) {
        result.stream.destroy();
        throw new GitHubArchiveTransportError(
          GITHUB_CREDENTIAL_ERROR_CODES.providerResponseInvalid,
        );
      }
      if (
        result.redirectValidation !==
        GITHUB_ARCHIVE_REDIRECT_VALIDATION_STATUSES.verified
      ) {
        result.stream.destroy();
        throw new GitHubArchiveTransportError(
          GITHUB_ARCHIVE_TRANSPORT_ERROR_CODES.redirectValidationFailed,
        );
      }
      const resolvedUrl = `https://${result.validatedHost}/`;
      const root = {
        ...(result.archiveRoot === undefined
          ? {}
          : { archiveRoot: result.archiveRoot }),
        ...(result.treeManifest === undefined
          ? {}
          : { treeManifest: result.treeManifest }),
      };
      const stream = await this.capture(
        {
          ...cacheKey,
          contentType: result.contentType,
          ...root,
          resolvedUrl,
          source: result.stream,
        },
        request.correlationId,
      );
      return {
        commitSha,
        repositoryFullName: connection.repositoryFullName,
        contentType: result.contentType,
        ...root,
        archiveRootStatus: archiveRootStatus(result.archiveRoot),
        resolvedUrl,
        stream,
      };
    } catch (error: unknown) {
      if (
        lease &&
        error instanceof GitHubArchiveTransportError &&
        error.code === GITHUB_CREDENTIAL_ERROR_CODES.credentialInvalid
      ) {
        await this.credentialResolver.markInvalid(
          connection.id,
          lease.credentialVersion,
          GITHUB_CREDENTIAL_ERROR_CODES.credentialInvalid,
        );
      }
      if (error instanceof HttpException) throw error;
      // Only the failure category and identifiers are logged: never credentials, URLs with tokens or source.
      this.logger.error(
        `Commit archive retrieval failed: ${archiveFailureReason(error)}`,
        undefined,
        {
          correlationId: request.correlationId,
          connectionId: connection.id,
          commitSha,
        },
      );
      const category = resolveArchiveProviderCategory(error);
      if (category) {
        throw problemException(category, request.correlationId, {
          status: providerFailureStatus(category),
        });
      }
      throw problemException(
        GITHUB_INTEGRATION_ERROR_CODES.snapshotRetrievalFailed,
        request.correlationId,
        { status: HttpStatus.BAD_GATEWAY },
      );
    } finally {
      lease?.dispose();
    }
  }

  /**
   * Business purpose: Reuse an archive already fetched for the same connection and commit.
   * Business rules:
   * - Called only after authorization succeeded; a cache failure is a miss, never an error.
   * Execution flow:
   * 1. Read the cache by key, converting failures to a miss.
   * Failure cases:
   * - None surfaced: read errors are logged by category and treated as a miss.
   * Side effects:
   * - Reads temporary cache state; may log a safe diagnostic.
   */
  private async readCache(
    key: { snapshotId: string; commitSha: string },
    correlationId: string,
  ) {
    try {
      return await this.cache.get(key);
    } catch (error: unknown) {
      this.logger.warn("Commit archive cache read failed; downloading", {
        correlationId,
        reason: cacheFailureReason(error),
      });
      return null;
    }
  }

  /**
   * Business purpose: Keep a temporary copy of the delivered archive so the other side or a retry does not download
   * it again, without delaying or breaking the delivery.
   * Business rules:
   * - Cache metadata stays bound to the connection-scoped key and the commit; a cache failure streams directly.
   * Execution flow:
   * 1. Tee the stream into the cache and observe its completion; fall back to the source stream.
   * Failure cases:
   * - None surfaced: cache failures are logged by category only.
   * Side effects:
   * - May write ephemeral archive bytes and metadata.
   */
  private async capture(
    input: Parameters<SnapshotArchiveCache["capture"]>[0],
    correlationId: string,
  ): Promise<NodeJS.ReadableStream> {
    try {
      const cached = await this.cache.capture(input);
      void cached.completion.catch((error: unknown) => {
        this.logger.warn("Commit archive cache write failed", {
          correlationId,
          reason: cacheFailureReason(error),
        });
      });
      return cached.stream;
    } catch (error: unknown) {
      this.logger.warn("Commit archive cache unavailable; streaming directly", {
        correlationId,
        reason: cacheFailureReason(error),
      });
      return input.source;
    }
  }
}

/**
 * Business purpose: Answer every unusable connection the same way, so a worker cannot learn whether another owner's
 * connection exists or why it cannot be used.
 * Business rules:
 * - Always 404 with the caller's problem code; the HTTP status equals problem.status.
 * Execution flow:
 * 1. Build the problem exception for the request's correlation id.
 * Failure cases:
 * - Cannot fail; it only constructs the exception the caller throws.
 * Side effects:
 * - Pure function.
 */
function connectionUnavailable(request: CommitArchiveRequest) {
  return problemException(request.unavailableCode, request.correlationId, {
    status: HttpStatus.NOT_FOUND,
  });
}

/**
 * Business purpose: Accept only archive-root metadata the workspace can verify, exactly as snapshot delivery does.
 * Business rules:
 * - A provider-confirmed wrapper name (or explicit rootless null) must be a safe single component; an unknown root
 *   is acceptable only for Azure DevOps with a pinned tree manifest bound to the same commit.
 * Execution flow:
 * 1. Reject an unknown root without an Azure manifest, a manifest from another provider or commit, or an unsafe name.
 * Failure cases:
 * - Returns false; the caller destroys the stream and reports an invalid provider response.
 * Side effects:
 * - Pure validation.
 */
function rootMetadataAcceptable(
  archiveRoot: string | null | undefined,
  treeManifest: PinnedRepositoryTreeManifest | undefined,
  provider: string,
  commitSha: string,
): boolean {
  const azure = provider === CREDENTIAL_PROVIDERS.azureDevOps;
  if (archiveRoot === undefined && (!treeManifest || !azure)) return false;
  if (
    treeManifest !== undefined &&
    (!azure || !isPinnedTreeManifestSafe(treeManifest, commitSha))
  ) {
    return false;
  }
  return archiveRoot === undefined || isArchiveRootMetadataSafe(archiveRoot);
}
