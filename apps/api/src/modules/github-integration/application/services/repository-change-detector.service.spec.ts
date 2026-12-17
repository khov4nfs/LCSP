import { describe, expect, it, jest } from "@jest/globals";
import {
  CHANGE_SET_INCOMPLETE_REASONS,
  COMMIT_RELATIONS,
  type RepositoryChangeSet,
} from "@lcsp/contracts/assessment-domain";
import {
  CREDENTIAL_PROVIDERS,
  GITHUB_CREDENTIAL_ERROR_CODES,
  GITHUB_INTEGRATION_ERROR_CODES,
  REPOSITORY_AUTHENTICATION_MODES,
  REPOSITORY_CONNECTION_STATUSES,
} from "@lcsp/contracts/github-integration";

import { GitHubCliProviderError } from "../../infrastructure/github/github-cli-repository.provider.js";
import {
  COMPARE_FILE_STATUSES,
  COMPARE_MAX_FILES_PER_PAGE,
  COMPARE_MAX_FILES_TOTAL,
  COMPARE_STATUSES,
  type GitHubCompareFile,
  type GitHubComparePage,
} from "../../domain/repository-change-set.js";
import {
  ProviderCompareFailure,
  type GitHubRepositoryProviderPort,
} from "../ports/github-repository-provider.port.js";
import type {
  RepositoryChangeSetKey,
  RepositoryChangeSetRepository,
} from "../ports/persistence/repository-change-set.repository.js";
import { RepositoryChangeDetectorService } from "./repository-change-detector.service.js";
import {
  RepositoryRevisionResolver,
  RevisionResolutionFailure,
} from "./repository-revision-resolver.service.js";

const BASE = "a".repeat(40);
const TARGET = "b".repeat(40);

function connection(overrides: Record<string, unknown> = {}) {
  return {
    id: "conn-1",
    userId: "owner-1",
    assessmentId: "assessment-1",
    provider: CREDENTIAL_PROVIDERS.github,
    authenticationMode: REPOSITORY_AUTHENTICATION_MODES.githubCliCredential,
    installationIdOrNull: null,
    providerCredentialId: "cred-1",
    status: REPOSITORY_CONNECTION_STATUSES.active,
    repositoryFullName: "acme/backend",
    repositoryId: "42",
    defaultBranch: "main",
    ...overrides,
  };
}

function modified(name: string): GitHubCompareFile {
  return {
    filename: name,
    status: COMPARE_FILE_STATUSES.modified,
    additions: 1,
    deletions: 0,
    changes: 1,
    patch: "@@ -1 +1,2 @@\n a\n+b",
  };
}

function page(
  files: GitHubCompareFile[],
  overrides: Partial<GitHubComparePage> = {},
): GitHubComparePage {
  return {
    status: COMPARE_STATUSES.ahead,
    mergeBaseSha: BASE,
    totalCommits: 1,
    files,
    ...overrides,
  };
}

type CompareFn = NonNullable<GitHubRepositoryProviderPort["compareCommits"]>;

function harness(options: {
  compare?: jest.Mock<CompareFn> | null;
  conn?: Record<string, unknown> | null;
  stored?: RepositoryChangeSet | null;
  lacksCompareInLease?: boolean;
}) {
  const dispose = jest.fn();
  const lease = { credentialVersion: 3, dispose };
  const markInvalid = jest.fn((..._args: unknown[]) => {
    void _args;
    return Promise.resolve();
  });
  const resolveForConnection = jest.fn((..._args: unknown[]) => {
    void _args;
    return Promise.resolve(lease);
  });
  const provider =
    options.compare === null
      ? {}
      : { compareCommits: options.compare ?? jest.fn<CompareFn>() };
  const connections = {
    findById: jest.fn(() =>
      Promise.resolve(options.conn === undefined ? connection() : options.conn),
    ),
  };
  const saved: RepositoryChangeSet[] = [];
  const repository: RepositoryChangeSetRepository = {
    find: jest.fn((_key: RepositoryChangeSetKey) => {
      void _key;
      // Stateful like the real table: a row saved earlier is found later.
      return Promise.resolve(options.stored ?? saved.at(-1) ?? null);
    }),
    saveIfAbsent: jest.fn(
      (_key: RepositoryChangeSetKey, set: RepositoryChangeSet) => {
        void _key;
        saved.push(set);
        return Promise.resolve(set);
      },
    ),
  };
  let lookups = 0;
  const registry = {
    // The service looks the adapter up once before leasing and the resolver once inside the lease.
    get: () => (options.lacksCompareInLease && ++lookups > 1 ? {} : provider),
  };
  const resolver = new RepositoryRevisionResolver(
    { resolveForConnection, markInvalid } as never,
    registry as never,
    connections as never,
  );
  const service = new RepositoryChangeDetectorService(
    resolver,
    registry as never,
    connections as never,
    repository,
  );
  return {
    service,
    dispose,
    markInvalid,
    resolveForConnection,
    repository,
    saved,
    connections,
  };
}

const input = {
  ownerId: "owner-1",
  connectionId: "conn-1",
  repositoryKey: "backend",
  repositoryFullName: "acme/backend",
  baseCommit: BASE,
  targetCommit: TARGET,
  sourcePathPrefix: null,
  correlationId: "cid",
};

describe("RepositoryChangeDetectorService.detect", () => {
  it("leases the credential once, compares, stores the change set and disposes the lease", async () => {
    const compare = jest
      .fn<CompareFn>()
      .mockResolvedValue(page([modified("a.ts")]));
    const { service, dispose, resolveForConnection, saved } = harness({
      compare,
    });

    const result = await service.detect(input);

    expect(result.complete).toBe(true);
    expect(result.modifiedFiles).toEqual(["a.ts"]);
    expect(resolveForConnection).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(compare).toHaveBeenCalledWith(
      expect.anything(),
      "acme/backend",
      BASE,
      TARGET,
      { page: 1, perPage: COMPARE_MAX_FILES_PER_PAGE },
    );
    expect(saved).toEqual([result]);
  });

  it("returns a stored row without asking the provider or leasing a credential", async () => {
    const compare = jest.fn<CompareFn>();
    const first = await harness({
      compare: jest.fn<CompareFn>().mockResolvedValue(page([modified("a.ts")])),
    }).service.detect(input);
    const { service, resolveForConnection } = harness({
      compare,
      stored: first,
    });

    await expect(service.detect(input)).resolves.toEqual(first);
    expect(compare).not.toHaveBeenCalled();
    expect(resolveForConnection).not.toHaveBeenCalled();
  });

  it("never serves a stored row to a caller that does not own the connection", async () => {
    const stored: RepositoryChangeSet = await harness({
      compare: jest.fn<CompareFn>().mockResolvedValue(page([])),
    }).service.detect(input);
    const { service, repository } = harness({
      stored,
      conn: connection({ userId: "someone-else" }),
    });

    await expect(service.detect(input)).rejects.toBeInstanceOf(
      RevisionResolutionFailure,
    );
    expect(repository.find).not.toHaveBeenCalled();
  });

  it("rejects a connection for another repository or an inactive connection", async () => {
    await expect(
      harness({
        conn: connection({ repositoryFullName: "acme/other" }),
      }).service.detect(input),
    ).rejects.toMatchObject({
      reasonCode: GITHUB_INTEGRATION_ERROR_CODES.connectionNotFound,
    });
    await expect(
      harness({
        conn: connection({ status: REPOSITORY_CONNECTION_STATUSES.revoked }),
      }).service.detect(input),
    ).rejects.toBeInstanceOf(RevisionResolutionFailure);
    await expect(
      harness({ conn: null }).service.detect(input),
    ).rejects.toBeInstanceOf(RevisionResolutionFailure);
  });

  it("reports IDENTICAL without a provider call when base equals target", async () => {
    const compare = jest.fn<CompareFn>();
    const { service, resolveForConnection, saved } = harness({ compare });

    const result = await service.detect({
      ...input,
      targetCommit: BASE.toUpperCase(),
    });

    expect(result.relation).toBe(COMMIT_RELATIONS.IDENTICAL);
    expect(result.complete).toBe(true);
    expect(compare).not.toHaveBeenCalled();
    expect(resolveForConnection).not.toHaveBeenCalled();
    expect(saved).toHaveLength(1);
  });

  it("fetches a further page only after a full page and stops at a short one", async () => {
    const fullPage = Array.from(
      { length: COMPARE_MAX_FILES_PER_PAGE },
      (_, index) => modified(`p1-${String(index)}.ts`),
    );
    const compare = jest
      .fn<CompareFn>()
      .mockResolvedValueOnce(page(fullPage))
      .mockResolvedValueOnce(page([modified("p2.ts")]));
    const { service } = harness({ compare });

    const result = await service.detect(input);

    expect(compare).toHaveBeenCalledTimes(2);
    expect(compare.mock.calls[1][4]).toEqual({
      page: 2,
      perPage: COMPARE_MAX_FILES_PER_PAGE,
    });
    expect(result.modifiedFiles).toContain("p2.ts");
    expect(result.complete).toBe(true);
  });

  it("does not page when the provider already returned more than a page of files", async () => {
    const files = Array.from(
      { length: COMPARE_MAX_FILES_PER_PAGE + 20 },
      (_, index) => modified(`f${String(index)}.ts`),
    );
    const compare = jest.fn<CompareFn>().mockResolvedValue(page(files));
    await harness({ compare }).service.detect(input);
    expect(compare).toHaveBeenCalledTimes(1);
  });

  it("stops at the file cap and reports FILE_LIMIT_REACHED", async () => {
    const files = Array.from({ length: COMPARE_MAX_FILES_TOTAL }, (_, index) =>
      modified(`f${String(index)}.ts`),
    );
    const compare = jest.fn<CompareFn>().mockResolvedValue(page(files));
    const result = await harness({ compare }).service.detect(input);
    expect(compare).toHaveBeenCalledTimes(1);
    expect(result.complete).toBe(false);
    expect(result.incompleteReasons).toContain(
      CHANGE_SET_INCOMPLETE_REASONS.FILE_LIMIT_REACHED,
    );
  });

  it("reports PAGINATION_TRUNCATED when a later page cannot be compared", async () => {
    const fullPage = Array.from(
      { length: COMPARE_MAX_FILES_PER_PAGE },
      (_, index) => modified(`p1-${String(index)}.ts`),
    );
    const compare = jest
      .fn<CompareFn>()
      .mockResolvedValueOnce(page(fullPage))
      .mockRejectedValueOnce(new ProviderCompareFailure());
    const { service, saved } = harness({ compare });
    const result = await service.detect(input);
    expect(result.complete).toBe(false);
    expect(result.incompleteReasons).toEqual([
      CHANGE_SET_INCOMPLETE_REASONS.PAGINATION_TRUNCATED,
    ]);
    expect(saved).toEqual([]);
  });

  it("returns PROVIDER_ERROR for a first-page compare failure without storing it, and asks the provider again on retry", async () => {
    const compare = jest
      .fn<CompareFn>()
      .mockRejectedValueOnce(new ProviderCompareFailure())
      .mockResolvedValueOnce(page([modified("a.ts")]));
    const { service, saved, dispose } = harness({ compare });

    const failed = await service.detect(input);
    expect(failed.complete).toBe(false);
    expect(failed.incompleteReasons).toEqual([
      CHANGE_SET_INCOMPLETE_REASONS.PROVIDER_ERROR,
    ]);
    expect(saved).toEqual([]);
    expect(dispose).toHaveBeenCalledTimes(1);

    const retried = await service.detect(input);
    expect(compare).toHaveBeenCalledTimes(2);
    expect(retried.complete).toBe(true);
    expect(retried.modifiedFiles).toEqual(["a.ts"]);
    expect(saved).toEqual([retried]);
  });

  it.each([
    [
      "NON_LINEAR_HISTORY",
      page([], { status: COMPARE_STATUSES.diverged }),
      CHANGE_SET_INCOMPLETE_REASONS.NON_LINEAR_HISTORY,
    ],
    [
      "FILE_LIMIT_REACHED",
      page(
        Array.from({ length: COMPARE_MAX_FILES_TOTAL }, (_, index) =>
          modified(`f${String(index)}.ts`),
        ),
      ),
      CHANGE_SET_INCOMPLETE_REASONS.FILE_LIMIT_REACHED,
    ],
    [
      "PATCH_UNAVAILABLE",
      page([{ ...modified("big.ts"), patch: undefined, additions: 900 }]),
      CHANGE_SET_INCOMPLETE_REASONS.PATCH_UNAVAILABLE,
    ],
  ])(
    "still stores the deterministic incomplete result %s",
    async (_name, answer, reason) => {
      const { service, saved } = harness({
        compare: jest.fn<CompareFn>().mockResolvedValue(answer),
      });
      const result = await service.detect(input);
      expect(result.incompleteReasons).toContain(reason);
      expect(saved).toEqual([result]);
    },
  );

  it("returns PROVIDER_UNSUPPORTED instead of throwing when the provider cannot compare", async () => {
    const { service, resolveForConnection } = harness({ compare: null });
    const result = await service.detect(input);
    expect(result.complete).toBe(false);
    expect(result.incompleteReasons).toEqual([
      CHANGE_SET_INCOMPLETE_REASONS.PROVIDER_UNSUPPORTED,
    ]);
    expect(resolveForConnection).not.toHaveBeenCalled();
  });

  it("marks the credential invalid exactly like the revision resolver and rethrows", async () => {
    const compare = jest
      .fn<CompareFn>()
      .mockRejectedValue(
        new GitHubCliProviderError(
          GITHUB_CREDENTIAL_ERROR_CODES.credentialInvalid,
        ),
      );
    const { service, markInvalid, dispose, saved } = harness({ compare });

    await expect(service.detect(input)).rejects.toMatchObject({
      reasonCode: GITHUB_CREDENTIAL_ERROR_CODES.credentialInvalid,
    });
    expect(markInvalid).toHaveBeenCalledWith(
      "conn-1",
      3,
      GITHUB_CREDENTIAL_ERROR_CODES.credentialInvalid,
    );
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(saved).toEqual([]);
  });

  it("rethrows transient provider failures as retryable and stores nothing", async () => {
    const compare = jest
      .fn<CompareFn>()
      .mockRejectedValue(
        new GitHubCliProviderError(
          GITHUB_CREDENTIAL_ERROR_CODES.providerRateLimited,
        ),
      );
    const { service, markInvalid, saved } = harness({ compare });
    await expect(service.detect(input)).rejects.toMatchObject({
      reasonCode: GITHUB_CREDENTIAL_ERROR_CODES.providerRateLimited,
    });
    expect(markInvalid).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
  });

  it("stores nothing after a transient 5xx and completes on the next call instead of serving a cached error", async () => {
    const compare = jest
      .fn<CompareFn>()
      .mockRejectedValueOnce(
        new GitHubCliProviderError(
          GITHUB_CREDENTIAL_ERROR_CODES.providerResponseInvalid,
          502,
        ),
      )
      .mockResolvedValueOnce(page([modified("a.ts")]));
    const { service, saved } = harness({ compare });

    await expect(service.detect(input)).rejects.toBeInstanceOf(
      RevisionResolutionFailure,
    );
    expect(saved).toEqual([]);

    const result = await service.detect(input);
    expect(compare).toHaveBeenCalledTimes(2);
    expect(result.complete).toBe(true);
  });

  it("reports PROVIDER_UNSUPPORTED (not PROVIDER_ERROR) when the adapter lacks compare inside the lease", async () => {
    const { service, dispose, saved } = harness({ lacksCompareInLease: true });
    const result = await service.detect(input);
    expect(result.incompleteReasons).toEqual([
      CHANGE_SET_INCOMPLETE_REASONS.PROVIDER_UNSUPPORTED,
    ]);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(saved).toEqual([result]);
  });

  it("keys the stored row on the normalized prefix and scopes the files", async () => {
    const compare = jest
      .fn<CompareFn>()
      .mockResolvedValue(
        page([modified("services/api/a.ts"), modified("docs/b.md")]),
      );
    const { service, repository } = harness({ compare });
    const result = await service.detect({
      ...input,
      sourcePathPrefix: "services/api/",
    });
    expect(result.modifiedFiles).toEqual(["services/api/a.ts"]);
    expect(repository.find).toHaveBeenCalledWith(
      expect.objectContaining({ sourcePathPrefix: "services/api" }),
    );
  });
});
