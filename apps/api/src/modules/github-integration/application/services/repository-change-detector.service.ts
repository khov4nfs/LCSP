import { HttpStatus, Inject, Injectable } from "@nestjs/common";

import {
  CHANGE_SET_INCOMPLETE_REASONS,
  type ChangeSetIncompleteReason,
  type RepositoryChangeSet,
} from "@lcsp/contracts/assessment-domain";
import {
  GITHUB_INTEGRATION_ERROR_CODES,
  REPOSITORY_CONNECTION_STATUSES,
} from "@lcsp/contracts/github-integration";

import {
  COMPARE_MAX_FILES_PER_PAGE,
  COMPARE_MAX_FILES_TOTAL,
  COMPARE_MAX_PAGES,
  COMPARE_STATUSES,
  buildIncompleteChangeSet,
  normalizeComparePages,
  normalizeSourcePathPrefix,
  type GitHubComparePage,
} from "../../domain/repository-change-set.js";
import {
  ProviderCompareFailure,
  REPOSITORY_PROVIDER_REGISTRY,
  type RepositoryProviderRegistry,
} from "../ports/github-repository-provider.port.js";
import {
  REPOSITORY_CHANGE_SET_REPOSITORY,
  type RepositoryChangeSetKey,
  type RepositoryChangeSetRepository,
} from "../ports/persistence/repository-change-set.repository.js";
import {
  REPOSITORY_CONNECTION_REPOSITORY,
  type RepositoryConnectionRepository,
} from "../ports/persistence/repository-connection.repository.js";
import {
  RepositoryRevisionResolver,
  RevisionResolutionFailure,
} from "./repository-revision-resolver.service.js";

export type DetectRepositoryChangesInput = {
  ownerId: string;
  connectionId: string;
  repositoryKey: string;
  repositoryFullName: string;
  baseCommit: string;
  targetCommit: string;
  sourcePathPrefix: string | null;
  correlationId: string;
};

type PageFetchOutcome = {
  pages: GitHubComparePage[];
  truncated: boolean;
  /** The adapter turned out not to implement compare, so no page could ever be read. */
  unsupported?: boolean;
};

/**
 * Reasons that describe a failed attempt rather than a property of the commit pair. Such results are returned to the
 * caller but never stored, so a retry of the same pair asks the provider again. The remaining reasons are
 * deterministic for the pair and are pinned.
 */
const UNPERSISTED_INCOMPLETE_REASONS: readonly ChangeSetIncompleteReason[] = [
  CHANGE_SET_INCOMPLETE_REASONS.PROVIDER_ERROR,
  CHANGE_SET_INCOMPLETE_REASONS.PAGINATION_TRUNCATED,
];

/**
 * Determines, for one repository, which files changed between two commits and whether that answer can be trusted as
 * complete, so reassessment never mistakes an unreadable comparison for "nothing changed".
 */
@Injectable()
export class RepositoryChangeDetectorService {
  constructor(
    private readonly revisions: RepositoryRevisionResolver,
    @Inject(REPOSITORY_PROVIDER_REGISTRY)
    private readonly providerRegistry: RepositoryProviderRegistry,
    @Inject(REPOSITORY_CONNECTION_REPOSITORY)
    private readonly connections: RepositoryConnectionRepository,
    @Inject(REPOSITORY_CHANGE_SET_REPOSITORY)
    private readonly changeSets: RepositoryChangeSetRepository,
  ) {}

  /**
   * Business purpose: Produce the immutable change set between a base and a target commit of one assessed repository,
   * so a reassessment can reuse decisions about code the new commit did not touch.
   * Business rules:
   * - Only the owner of an ACTIVE connection to exactly this repository may read or create the change set; the check
   *   happens before any stored row is returned, so one tenant never receives another tenant's stored comparison.
   * - A change set is keyed by repository, base commit, target commit and normalized source path prefix and is
   *   immutable: a stored row is returned as-is and the provider is not asked again.
   * - Identical commits are IDENTICAL by definition and need no provider call.
   * - Provider-side incompleteness (provider cannot compare, commits cannot be compared, a page was lost, history is
   *   not linear, files are too many or lack patches) is returned as complete=false with reasons; it is never
   *   reported as an empty change set.
   * - Only deterministic results are stored so a plan can pin them (complete sets, NON_LINEAR_HISTORY,
   *   FILE_LIMIT_REACHED, PATCH_UNAVAILABLE, PROVIDER_UNSUPPORTED). A failed attempt (PROVIDER_ERROR,
   *   PAGINATION_TRUNCATED) is returned but never stored, so a retry of the same pair asks the provider again.
   * - Credential problems and transient provider failures are not incompleteness: they keep the resolver's categorised
   *   failure so callers can retry, and an authoritative invalid credential is marked invalid exactly as revision
   *   resolution does.
   * Execution flow:
   * 1. Verify the connection (owner, ACTIVE, same repository) and normalize the key.
   * 2. Return the stored change set for the key, if any.
   * 3. For identical commits build the IDENTICAL change set; for a provider without compare support build an
   *    incomplete PROVIDER_UNSUPPORTED set.
   * 4. Otherwise lease the credential once, read compare pages while each page is full and the file cap is not
   *    reached, then dispose the lease.
   * 5. Normalize the pages (or an incomplete PROVIDER_ERROR / PROVIDER_UNSUPPORTED set when no page was read) and
   *    store the result unless it records a failed attempt.
   * Failure cases:
   * - RevisionResolutionFailure (connection not found, credential invalid/expired, access denied, rate limit,
   *   timeout, 5xx or network error) is thrown and nothing is stored; a deterministic comparison refusal (unknown
   *   sha) is returned as complete=false.
   * Side effects:
   * - Calls the provider (at most a few read-only compare requests), may mark a credential version invalid, and
   *   inserts at most one RepositoryChangeSet row (none for a failed attempt).
   */
  async detect(
    input: DetectRepositoryChangesInput,
  ): Promise<RepositoryChangeSet> {
    const connection = await this.connections.findById(input.connectionId);
    if (
      !connection ||
      connection.status !== REPOSITORY_CONNECTION_STATUSES.active ||
      connection.userId !== input.ownerId ||
      connection.repositoryFullName !== input.repositoryFullName
    ) {
      throw new RevisionResolutionFailure(
        GITHUB_INTEGRATION_ERROR_CODES.connectionNotFound,
        HttpStatus.NOT_FOUND,
      );
    }
    const baseCommit = input.baseCommit.toLowerCase();
    const targetCommit = input.targetCommit.toLowerCase();
    const sourcePathPrefix = normalizeSourcePathPrefix(input.sourcePathPrefix);
    const key: RepositoryChangeSetKey = {
      repositoryKey: input.repositoryKey,
      baseCommit,
      targetCommit,
      sourcePathPrefix,
    };
    const stored = await this.changeSets.find(key);
    if (stored) return stored;

    const common = { ...key, pages: [] as GitHubComparePage[] };
    if (baseCommit === targetCommit) {
      return this.changeSets.saveIfAbsent(
        key,
        normalizeComparePages({
          ...common,
          pages: [
            {
              status: COMPARE_STATUSES.identical,
              mergeBaseSha: targetCommit,
              totalCommits: 0,
              files: [],
            },
          ],
          fileLimit: COMPARE_MAX_FILES_TOTAL,
        }),
      );
    }
    if (!this.supportsCompare(connection.provider)) {
      return this.changeSets.saveIfAbsent(
        key,
        buildIncompleteChangeSet({
          ...key,
          reason: CHANGE_SET_INCOMPLETE_REASONS.PROVIDER_UNSUPPORTED,
        }),
      );
    }

    const outcome = await this.revisions.withConnectionLease(
      {
        connection,
        actorId: input.ownerId,
        assessmentId: connection.assessmentId,
        correlationId: input.correlationId,
      },
      async (provider, lease): Promise<PageFetchOutcome> => {
        if (!provider.compareCommits) {
          return { pages: [], truncated: false, unsupported: true };
        }
        return this.readPages(async (pageRequest) => {
          // The check above proved the method exists; the optional call only keeps the narrowing across the closure.
          const page = await provider.compareCommits?.(
            lease,
            connection.repositoryFullName,
            baseCommit,
            targetCommit,
            pageRequest,
          );
          if (!page) throw new ProviderCompareFailure();
          return page;
        });
      },
    );

    const changeSet =
      outcome.pages.length === 0
        ? buildIncompleteChangeSet({
            ...key,
            reason: outcome.unsupported
              ? CHANGE_SET_INCOMPLETE_REASONS.PROVIDER_UNSUPPORTED
              : CHANGE_SET_INCOMPLETE_REASONS.PROVIDER_ERROR,
          })
        : normalizeComparePages({
            ...common,
            pages: outcome.pages,
            truncated: outcome.truncated,
            fileLimit: COMPARE_MAX_FILES_TOTAL,
          });
    // A lost comparison or lost page says nothing durable about the commit pair, so it is returned but never pinned.
    if (
      changeSet.incompleteReasons.some((reason) =>
        UNPERSISTED_INCOMPLETE_REASONS.includes(reason),
      )
    ) {
      return changeSet;
    }
    return this.changeSets.saveIfAbsent(key, changeSet);
  }

  /**
   * Business purpose: Read the compare pages of one commit pair without ever turning a lost page into a smaller diff.
   * Business rules:
   * - A further page is requested only after a page that is exactly full, while the file cap and page bound allow it;
   *   a short page, or a page holding more files than a page (the provider lists all files on the first page), ends
   *   reading, as does a comparison that is not a linear increment.
   * - Failing to compare the first page yields no pages; failing a later page, or running out of page budget while
   *   pages are still full, marks the result truncated.
   * Execution flow:
   * 1. Request pages in order and collect them.
   * 2. Stop on a short/oversized page, a non-AHEAD status, the file cap or the page bound.
   * Failure cases:
   * - ProviderCompareFailure is absorbed into "no pages" or "truncated"; any other provider error propagates.
   * Side effects:
   * - Read-only provider calls.
   */
  private async readPages(
    fetchPage: (page: {
      page: number;
      perPage: number;
    }) => Promise<GitHubComparePage>,
  ): Promise<PageFetchOutcome> {
    const pages: GitHubComparePage[] = [];
    let total = 0;
    for (let number = 1; number <= COMPARE_MAX_PAGES; number += 1) {
      let current: GitHubComparePage;
      try {
        current = await fetchPage({
          page: number,
          perPage: COMPARE_MAX_FILES_PER_PAGE,
        });
      } catch (error: unknown) {
        if (error instanceof ProviderCompareFailure) {
          return { pages, truncated: pages.length > 0 };
        }
        throw error;
      }
      pages.push(current);
      total += current.files.length;
      const moreMayExist =
        current.status === COMPARE_STATUSES.ahead &&
        current.files.length === COMPARE_MAX_FILES_PER_PAGE &&
        total < COMPARE_MAX_FILES_TOTAL;
      if (!moreMayExist) return { pages, truncated: false };
    }
    return { pages, truncated: true };
  }

  /**
   * Business purpose: Decide up front whether the connection's provider can compare commits at all, so an unsupported
   * provider never costs a credential lease.
   * Business rules:
   * - An unavailable or unregistered adapter is not "unsupported"; it falls through to the leased path, which reports
   *   the categorised provider failure.
   * Execution flow:
   * 1. Look the adapter up and test for compare support.
   * Failure cases:
   * - Registry errors are swallowed here and surface from the leased path instead.
   * Side effects:
   * - None (read-only registry lookup).
   */
  private supportsCompare(
    provider: Parameters<RepositoryProviderRegistry["get"]>[0],
  ): boolean {
    try {
      return (
        typeof this.providerRegistry.get(provider).compareCommits === "function"
      );
    } catch {
      return true;
    }
  }
}
