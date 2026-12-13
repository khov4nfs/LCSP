import { describe, expect, it, jest } from "@jest/globals";
import { REASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment-domain";
import {
  CREDENTIAL_PROVIDERS,
  GITHUB_CREDENTIAL_ERROR_CODES,
  REPOSITORY_AUTHENTICATION_MODES,
  REPOSITORY_CONNECTION_STATUSES,
} from "@lcsp/contracts/github-integration";

import { GitHubCliProviderError } from "../../infrastructure/github/github-cli-repository.provider.js";
import {
  RepositoryRevisionResolver,
  RevisionResolutionFailure,
} from "./repository-revision-resolver.service.js";

const SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);

function connection(overrides: Record<string, unknown> = {}) {
  return {
    id: "conn-1",
    userId: "user-1",
    assessmentId: "base-1",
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

function harness(
  conn: Record<string, unknown> | null = connection(),
  providerResult: unknown = {
    sha: SHA,
    repositoryFullName: "acme/backend",
    htmlUrl: "https://example.test/c",
    authorDate: null,
    committerDate: null,
  },
) {
  const dispose = jest.fn();
  const lease = { credentialVersion: 3, dispose };
  const resolveCommit = jest.fn((..._args: unknown[]) => {
    void _args;
    return providerResult instanceof Error
      ? Promise.reject(providerResult)
      : Promise.resolve(providerResult);
  });
  const markInvalid = jest.fn((..._args: unknown[]) => {
    void _args;
    return Promise.resolve();
  });
  const resolveForConnection = jest.fn(() => Promise.resolve(lease));
  const resolver = new RepositoryRevisionResolver(
    { resolveForConnection, markInvalid } as never,
    { get: () => ({ resolveCommit }) } as never,
    { findById: jest.fn(() => Promise.resolve(conn)) } as never,
  );
  return { resolver, resolveCommit, dispose, markInvalid };
}

const base = {
  actorId: "user-1",
  assessmentId: "base-1",
  connectionId: "conn-1",
  correlationId: "cid",
};

describe("RepositoryRevisionResolver.resolveForReassessment", () => {
  it("resolves a full commit and requires the provider to return the same sha", async () => {
    const { resolver, resolveCommit, dispose } = harness();
    await expect(
      resolver.resolveForReassessment({
        ...base,
        selector: { commitSha: SHA },
      }),
    ).resolves.toMatchObject({
      commitSha: SHA,
      repositoryId: "42",
      requestedRevision: SHA,
    });
    expect(resolveCommit).toHaveBeenCalledWith(
      expect.anything(),
      "acme/backend",
      SHA,
      "42",
    );
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("rejects a commit selector when the provider answers a different sha", async () => {
    const { resolver } = harness(connection(), {
      sha: OTHER_SHA,
      repositoryFullName: "acme/backend",
      htmlUrl: "u",
      authorDate: null,
      committerDate: null,
    });
    await expect(
      resolver.resolveForReassessment({
        ...base,
        selector: { commitSha: SHA },
      }),
    ).rejects.toMatchObject({
      response: {
        problem: { code: REASSESSMENT_ERROR_CODES.REVISION_NOT_RESOLVABLE },
      },
    });
  });

  it("resolves a branch to the provider sha and never sends the default branch", async () => {
    const { resolver, resolveCommit } = harness(connection(), {
      sha: OTHER_SHA,
      repositoryFullName: "acme/backend",
      htmlUrl: "u",
      authorDate: null,
      committerDate: null,
    });
    await expect(
      resolver.resolveForReassessment({
        ...base,
        selector: { branch: "release" },
      }),
    ).resolves.toMatchObject({ commitSha: OTHER_SHA });
    expect(resolveCommit).toHaveBeenCalledWith(
      expect.anything(),
      "acme/backend",
      "release",
      "42",
    );
  });

  it("rejects short shas and blank revisions before calling the provider", async () => {
    const { resolver, resolveCommit } = harness();
    for (const selector of [
      { commitSha: "a12bc34" },
      { branch: "   " },
      { ref: "" },
    ]) {
      await expect(
        resolver.resolveForReassessment({ ...base, selector }),
      ).rejects.toMatchObject({
        response: {
          problem: { code: REASSESSMENT_ERROR_CODES.REVISION_NOT_RESOLVABLE },
        },
      });
    }
    expect(resolveCommit).not.toHaveBeenCalled();
  });

  it("reports lost access for a missing, revoked or foreign connection without calling the provider", async () => {
    for (const conn of [
      null,
      connection({ status: REPOSITORY_CONNECTION_STATUSES.revoked }),
      connection({ userId: "someone-else" }),
    ]) {
      const { resolver, resolveCommit } = harness(conn);
      await expect(
        resolver.resolveForReassessment({
          ...base,
          selector: { commitSha: SHA },
        }),
      ).rejects.toMatchObject({
        response: {
          problem: { code: REASSESSMENT_ERROR_CODES.REPOSITORY_ACCESS_LOST },
        },
      });
      expect(resolveCommit).not.toHaveBeenCalled();
    }
  });

  it("maps provider access failures to lost access, unknown revisions to not-resolvable, and keeps transient ones", async () => {
    const cases: Array<[string, string]> = [
      [
        GITHUB_CREDENTIAL_ERROR_CODES.credentialExpired,
        REASSESSMENT_ERROR_CODES.REPOSITORY_ACCESS_LOST,
      ],
      [
        GITHUB_CREDENTIAL_ERROR_CODES.repositoryAccessDenied,
        REASSESSMENT_ERROR_CODES.REPOSITORY_ACCESS_LOST,
      ],
      [
        GITHUB_CREDENTIAL_ERROR_CODES.repositoryUnavailable,
        REASSESSMENT_ERROR_CODES.REVISION_NOT_RESOLVABLE,
      ],
      [
        GITHUB_CREDENTIAL_ERROR_CODES.providerRateLimited,
        GITHUB_CREDENTIAL_ERROR_CODES.providerRateLimited,
      ],
    ];
    for (const [category, expected] of cases) {
      const { resolver, dispose } = harness(
        connection(),
        new GitHubCliProviderError(category as never),
      );
      await expect(
        resolver.resolveForReassessment({
          ...base,
          selector: { commitSha: SHA },
        }),
      ).rejects.toMatchObject({ response: { problem: { code: expected } } });
      expect(dispose).toHaveBeenCalledTimes(1);
    }
  });

  it("rejects a result that left the connection's repository", async () => {
    const { resolver } = harness(connection(), {
      sha: SHA,
      repositoryFullName: "evil/other",
      htmlUrl: "u",
      authorDate: null,
      committerDate: null,
    });
    await expect(
      resolver.resolveForReassessment({
        ...base,
        selector: { commitSha: SHA },
      }),
    ).rejects.toMatchObject({
      response: {
        problem: { code: REASSESSMENT_ERROR_CODES.REVISION_NOT_RESOLVABLE },
      },
    });
  });

  it("marks the exact credential version invalid on authoritative invalid-credential evidence", async () => {
    const { resolver, markInvalid } = harness(
      connection(),
      new GitHubCliProviderError(
        GITHUB_CREDENTIAL_ERROR_CODES.credentialInvalid,
      ),
    );
    await expect(
      resolver.resolveForReassessment({
        ...base,
        selector: { commitSha: SHA },
      }),
    ).rejects.toBeDefined();
    expect(markInvalid).toHaveBeenCalledWith(
      "conn-1",
      3,
      GITHUB_CREDENTIAL_ERROR_CODES.credentialInvalid,
    );
  });
});

describe("RepositoryRevisionResolver.resolve", () => {
  it("fails closed for a retired GitHub App connection", async () => {
    const { resolver } = harness();
    await expect(
      resolver.resolve({
        connection: connection({
          authenticationMode: REPOSITORY_AUTHENTICATION_MODES.githubApp,
        }) as never,
        actorId: "user-1",
        assessmentId: "base-1",
        correlationId: "cid",
        revision: "main",
      }),
    ).rejects.toBeInstanceOf(RevisionResolutionFailure);
  });
});
