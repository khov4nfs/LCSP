import { HttpStatus, Inject, Injectable } from "@nestjs/common";

import { REASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment-domain";
import {
  GITHUB_CREDENTIAL_ERROR_CODES,
  GITHUB_CREDENTIAL_OPERATIONS,
  GITHUB_INTEGRATION_ERROR_CODES,
  REPOSITORY_AUTHENTICATION_MODES,
  REPOSITORY_CONNECTION_STATUSES,
} from "@lcsp/contracts/github-integration";

import { problemException } from "../../../../platform/http/filters/error.factory.js";
import {
  REPOSITORY_PROVIDER_REGISTRY,
  type GitHubResolvedCommit,
  type RepositoryProviderAdapter,
  type RepositoryProviderRegistry,
} from "../ports/github-repository-provider.port.js";
import {
  REPOSITORY_CONNECTION_REPOSITORY,
  type RepositoryConnectionRepository,
} from "../ports/persistence/repository-connection.repository.js";
import {
  CREDENTIAL_AUTHORIZATION_RESOLVER,
  type CredentialAuthorizationResolverPort,
} from "../ports/security/credential-authorization-resolver.port.js";
import type { CredentialLease } from "../security/credential-lease.js";
import {
  providerFailureCategory,
  providerFailureStatus,
} from "../commands/github-cli-connect.support.js";

export type ResolvableConnection = NonNullable<
  Awaited<ReturnType<RepositoryConnectionRepository["findById"]>>
>;

/** A provider-side refusal, carrying the stable reason code and HTTP status callers must surface. */
export class RevisionResolutionFailure extends Error {
  constructor(
    readonly reasonCode: string,
    readonly status: number,
  ) {
    super(reasonCode);
    this.name = "RevisionResolutionFailure";
  }
}

export type ReassessmentRevisionSelector =
  { commitSha: string } | { branch: string } | { ref: string };

export type ResolvedRepositoryRevision = {
  commitSha: string;
  repositoryFullName: string;
  repositoryId: string;
  authorDate: string | null;
  committerDate: string | null;
  htmlUrl: string;
  /** The exact revision text sent to the provider, kept as provenance. */
  requestedRevision: string;
};

const FULL_SHA = /^[0-9a-f]{40,64}$/iu;

/**
 * Resolves a revision to an immutable commit through a connection's bound credential without writing a
 * snapshot, so snapshot pinning and reassessment planning share one provider boundary.
 */
@Injectable()
export class RepositoryRevisionResolver {
  constructor(
    @Inject(CREDENTIAL_AUTHORIZATION_RESOLVER)
    private readonly credentialResolver: CredentialAuthorizationResolverPort,
    @Inject(REPOSITORY_PROVIDER_REGISTRY)
    private readonly providerRegistry: RepositoryProviderRegistry,
    @Inject(REPOSITORY_CONNECTION_REPOSITORY)
    private readonly connections: RepositoryConnectionRepository,
  ) {}

  /**
   * Business purpose: Turn a user-selected revision into the exact provider commit for a connection the
   * caller already authorized, preserving the pin-snapshot credential and provider rules.
   * Business rules:
   * - Only CLI/REST credential connections with a bound provider credential may resolve; retired GitHub App
   *   and malformed connections fail closed.
   * - The connection's current credential lease is the only authority; it is always released.
   * - Authoritative invalid-credential evidence marks that exact credential version invalid.
   * Execution flow:
   * 1. Verify the authentication mode and credential binding.
   * 2. Lease the credential, ask the registered provider to resolve the revision, release the lease.
   * Failure cases:
   * - Throws RevisionResolutionFailure with the stable reason code and status; the caller audits and maps it.
   * Side effects:
   * - Calls the provider and may mark a credential version invalid; writes no snapshot.
   */
  async resolve(input: {
    connection: ResolvableConnection;
    actorId: string;
    assessmentId: string;
    correlationId: string;
    revision: string;
  }): Promise<GitHubResolvedCommit> {
    const { connection } = input;
    return this.withConnectionLease(input, (provider, lease) =>
      provider.resolveCommit(
        lease,
        connection.repositoryFullName,
        input.revision,
        connection.repositoryId,
      ),
    );
  }

  /**
   * Business purpose: Run one read-only provider operation through a connection's bound credential for any caller that
   * must follow the same credential rules as revision resolution (for example repository change detection).
   * Business rules:
   * - Only CLI/REST credential connections with a bound provider credential may be used; retired GitHub App and
   *   malformed connections fail closed.
   * - The connection's current credential lease is the only authority; it is always released.
   * - Authoritative invalid-credential evidence marks that exact credential version invalid.
   * Execution flow:
   * 1. Verify the authentication mode and credential binding.
   * 2. Lease the credential, run the operation against the registered provider, release the lease.
   * Failure cases:
   * - Throws RevisionResolutionFailure with the stable reason code and status; an operation that wants to report a
   *   provider-side answer without failing must return it instead of throwing.
   * Side effects:
   * - Calls the provider and may mark a credential version invalid.
   */
  async withConnectionLease<T>(
    input: {
      connection: ResolvableConnection;
      actorId: string;
      assessmentId: string | null;
      correlationId: string;
    },
    action: (
      provider: RepositoryProviderAdapter,
      lease: CredentialLease,
    ) => Promise<T>,
  ): Promise<T> {
    const { connection } = input;
    switch (connection.authenticationMode) {
      case REPOSITORY_AUTHENTICATION_MODES.githubApp:
        throw new RevisionResolutionFailure(
          GITHUB_INTEGRATION_ERROR_CODES.repositoryAuthenticationModeUnsupported,
          HttpStatus.CONFLICT,
        );
      case REPOSITORY_AUTHENTICATION_MODES.githubCliCredential:
      case REPOSITORY_AUTHENTICATION_MODES.gitlabCliCredential:
      case REPOSITORY_AUTHENTICATION_MODES.bitbucketCliCredential:
      case REPOSITORY_AUTHENTICATION_MODES.azureDevOpsCliCredential:
        if (
          connection.installationIdOrNull !== null ||
          connection.providerCredentialId == null
        ) {
          throw this.connectionNotFound();
        }
        return this.runWithLease(input, action);
      default:
        throw this.connectionNotFound();
    }
  }

  /**
   * Business purpose: Resolve a reassessment's repository revision for the connection a base assessment
   * already pinned, so a plan can show the exact commit before the customer confirms.
   * Business rules:
   * - The caller must own an ACTIVE connection; anything else is reported as lost access, never as "not found".
   * - Only an explicit commit, branch or ref is resolved; the connection's default branch is never a fallback.
   * - A requested full commit must come back identical, and the result must stay inside the connection's repository.
   * - Transient provider failures (rate limit, timeout, cancel) keep their provider problem so the customer can retry.
   * Execution flow:
   * 1. Load the connection and verify owner and status.
   * 2. Resolve the selector through the shared provider boundary.
   * 3. Check repository scope and, for a commit selector, the exact sha.
   * Failure cases:
   * - REASSESSMENT_REPOSITORY_ACCESS_LOST (409) for missing/revoked/unauthorized access;
   *   REASSESSMENT_REVISION_NOT_RESOLVABLE (422) for an unknown revision, sha mismatch or foreign repository.
   * Side effects:
   * - Calls the provider; writes nothing.
   */
  async resolveForReassessment(input: {
    actorId: string;
    assessmentId: string;
    connectionId: string;
    selector: ReassessmentRevisionSelector;
    correlationId: string;
  }): Promise<ResolvedRepositoryRevision> {
    const connection = await this.connections.findById(input.connectionId);
    if (
      !connection ||
      connection.status !== REPOSITORY_CONNECTION_STATUSES.active ||
      connection.userId !== input.actorId
    ) {
      throw this.accessLost(input.correlationId);
    }
    const revision =
      "commitSha" in input.selector
        ? input.selector.commitSha.trim()
        : "branch" in input.selector
          ? input.selector.branch.trim()
          : input.selector.ref.trim();
    if (
      !revision ||
      ("commitSha" in input.selector && !FULL_SHA.test(revision))
    ) {
      throw this.notResolvable(input.correlationId);
    }
    let resolved: GitHubResolvedCommit;
    try {
      resolved = await this.resolve({
        connection,
        actorId: input.actorId,
        assessmentId: input.assessmentId,
        correlationId: input.correlationId,
        revision,
      });
    } catch (error: unknown) {
      throw this.mapFailure(error, input.correlationId);
    }
    if (
      resolved.repositoryFullName !== connection.repositoryFullName ||
      !FULL_SHA.test(resolved.sha) ||
      ("commitSha" in input.selector &&
        resolved.sha.toLowerCase() !== revision.toLowerCase())
    ) {
      throw this.notResolvable(input.correlationId);
    }
    return {
      commitSha: resolved.sha.toLowerCase(),
      repositoryFullName: resolved.repositoryFullName,
      repositoryId: connection.repositoryId,
      authorDate: resolved.authorDate,
      committerDate: resolved.committerDate,
      htmlUrl: resolved.htmlUrl,
      requestedRevision: revision,
    };
  }

  /**
   * Business purpose: Run a provider operation using the connection's current credential lease.
   * Business rules:
   * - The lease is the only credential authority and is always released.
   * - Authoritative invalid-credential evidence marks that exact credential version invalid.
   * Execution flow:
   * 1. Resolve the provider adapter and lease the credential.
   * 2. Run the operation, translating any failure to a categorised refusal, then release the lease.
   * Failure cases:
   * - Throws RevisionResolutionFailure carrying the provider failure category and its HTTP status.
   * Side effects:
   * - Calls the provider and may mark a credential version invalid.
   */
  private async runWithLease<T>(
    input: {
      connection: ResolvableConnection;
      actorId: string;
      assessmentId: string | null;
      correlationId: string;
    },
    action: (
      provider: RepositoryProviderAdapter,
      lease: CredentialLease,
    ) => Promise<T>,
  ): Promise<T> {
    const { connection } = input;
    let lease: CredentialLease | undefined;
    try {
      const provider = this.providerRegistry.get(connection.provider);
      lease = await this.credentialResolver.resolveForConnection(
        {
          actorId: input.actorId,
          userId: input.actorId,
          assessmentId: input.assessmentId,
          operation: GITHUB_CREDENTIAL_OPERATIONS.pinSnapshot,
          correlationId: input.correlationId,
        },
        connection.id,
        connection.repositoryFullName,
      );
      return await action(provider, lease);
    } catch (error: unknown) {
      const category = providerFailureCategory(error);
      if (
        lease &&
        category === GITHUB_CREDENTIAL_ERROR_CODES.credentialInvalid
      ) {
        await this.credentialResolver.markInvalid(
          connection.id,
          lease.credentialVersion,
          category,
        );
      }
      throw new RevisionResolutionFailure(
        category,
        providerFailureStatus(category),
      );
    } finally {
      lease?.dispose();
    }
  }

  /**
   * Business purpose: Translate a provider refusal into the reassessment problem the customer should see.
   * Business rules:
   * - Access and credential failures mean lost access; unknown repository or revision means not resolvable; rate limits and timeouts stay retryable provider problems.
   * Execution flow:
   * 1. Ignore non-resolution errors, then map the failure category to a reassessment or provider problem.
   * Failure cases:
   * - Unrecognised categories default to lost access rather than leaking provider details.
   * Side effects:
   * - Pure mapping with no persistence.
   */
  private mapFailure(error: unknown, correlationId: string): Error {
    if (!(error instanceof RevisionResolutionFailure)) {
      return error instanceof Error ? error : new Error(String(error));
    }
    switch (error.reasonCode) {
      case GITHUB_CREDENTIAL_ERROR_CODES.repositoryUnavailable:
      case GITHUB_CREDENTIAL_ERROR_CODES.providerResponseInvalid:
        return this.notResolvable(correlationId);
      case GITHUB_CREDENTIAL_ERROR_CODES.providerRateLimited:
      case GITHUB_CREDENTIAL_ERROR_CODES.providerTimeout:
      case GITHUB_CREDENTIAL_ERROR_CODES.operationCancelled:
        return problemException(error.reasonCode, correlationId, {
          status: error.status,
        });
      default:
        return this.accessLost(correlationId);
    }
  }

  /**
   * Business purpose: Build the refusal used when a connection cannot legally resolve revisions.
   * Business rules:
   * - Retired or malformed connections look like a missing connection.
   * Execution flow:
   * 1. Create a connection-not-found refusal with HTTP 404.
   * Failure cases:
   * - Callers throw the returned refusal; this builder never throws.
   * Side effects:
   * - Pure construction with no persistence.
   */
  private connectionNotFound(): RevisionResolutionFailure {
    return new RevisionResolutionFailure(
      GITHUB_INTEGRATION_ERROR_CODES.connectionNotFound,
      HttpStatus.NOT_FOUND,
    );
  }

  /**
   * Business purpose: Build the problem telling the customer repository access is no longer available for a reassessment.
   * Business rules:
   * - Missing, revoked, foreign and unauthorised connections are indistinguishable to the caller.
   * Execution flow:
   * 1. Create the REASSESSMENT_REPOSITORY_ACCESS_LOST problem with HTTP 409.
   * Failure cases:
   * - Callers throw the returned problem; this builder never throws.
   * Side effects:
   * - Pure construction of an error object with no persistence.
   */
  private accessLost(correlationId: string) {
    return problemException(
      REASSESSMENT_ERROR_CODES.REPOSITORY_ACCESS_LOST,
      correlationId,
      { status: HttpStatus.CONFLICT },
    );
  }

  /**
   * Business purpose: Build the problem telling the customer the requested revision cannot be turned into a commit.
   * Business rules:
   * - Covers unknown revisions, short or blank revisions, sha mismatches and results outside the repository.
   * Execution flow:
   * 1. Create the REASSESSMENT_REVISION_NOT_RESOLVABLE problem with HTTP 422.
   * Failure cases:
   * - Callers throw the returned problem; this builder never throws.
   * Side effects:
   * - Pure construction of an error object with no persistence.
   */
  private notResolvable(correlationId: string) {
    return problemException(
      REASSESSMENT_ERROR_CODES.REVISION_NOT_RESOLVABLE,
      correlationId,
      { status: HttpStatus.UNPROCESSABLE_ENTITY },
    );
  }
}
