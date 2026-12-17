import type { GitHubArchiveRedirectValidationStatus } from "@lcsp/contracts/github-integration";
import type { CredentialProvider } from "@lcsp/contracts/github-integration";

import type { CredentialLease } from "../security/credential-lease.js";
import type { GitHubComparePage } from "../../domain/repository-change-set.js";

export type {
  GitHubCompareFile,
  GitHubComparePage,
} from "../../domain/repository-change-set.js";

/** The provider could not compare the two commits (unknown sha, history rewritten, malformed answer). */
export class ProviderCompareFailure extends Error {
  constructor() {
    super("provider_compare_failure");
    this.name = "ProviderCompareFailure";
  }
}

export const GITHUB_REPOSITORY_PROVIDER = Symbol("GITHUB_REPOSITORY_PROVIDER");
export const REPOSITORY_PROVIDER_REGISTRY = Symbol(
  "REPOSITORY_PROVIDER_REGISTRY",
);

export type GitHubIdentity = {
  id: string;
  login: string;
  htmlUrl: string;
};

export type GitHubRepositorySummary = {
  id: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  private: boolean;
};

export type GitHubRepositoryMetadata = GitHubRepositorySummary;

export type GitHubRepositoryPagePolicy = {
  perPage: number;
  maxPages: number;
  maxRepositories: number;
  startPage?: number;
};

export type GitHubResolvedCommit = {
  sha: string;
  repositoryFullName: string;
  htmlUrl: string;
  authorDate: string | null;
  committerDate: string | null;
};

export type RepositoryProviderAdapter = GitHubRepositoryProviderPort;

export type RepositoryProviderRegistry = {
  get(provider: CredentialProvider): RepositoryProviderAdapter;
  isEnabled?(provider: CredentialProvider): boolean;
  isAvailable?(provider: CredentialProvider): boolean;
};

export type GitHubArchiveStream = {
  stream: NodeJS.ReadableStream;
  contentType: string;
  repositoryFullName: string;
  commitSha: string;
  finalRedirectHostValidation: GitHubArchiveRedirectValidationStatus;
  archiveRoot?: string | null;
};

/** GitHub-specific application boundary for the CLI-only MVP. */
export interface GitHubRepositoryProviderPort {
  /** False only for a registered adapter whose local runtime dependency failed startup validation. */
  readonly isRuntimeAvailable?: boolean;
  validateIdentity(credential: CredentialLease): Promise<GitHubIdentity>;
  listAccessibleRepositories(
    credential: CredentialLease,
    pagePolicy: GitHubRepositoryPagePolicy,
  ): Promise<GitHubRepositorySummary[]>;
  validateRepositoryAccess(
    credential: CredentialLease,
    repositoryFullName: string,
    allowCanonicalRename?: boolean,
  ): Promise<GitHubRepositoryMetadata>;
  /**
   * One text file at an exact commit, for showing evidence on demand. Absent when the provider
   * cannot read a single file; callers then show the location only.
   */
  readTextFile?(
    credential: CredentialLease,
    repositoryFullName: string,
    commitSha: string,
    path: string,
  ): Promise<string>;
  /**
   * One page of the file-level comparison between two commits. Absent for providers that cannot compare; callers
   * then treat the change set as unsupported. Throws ProviderCompareFailure when the provider cannot compare the
   * commits (unknown or garbage-collected sha); transient provider errors keep their provider category.
   */
  compareCommits?(
    credential: CredentialLease,
    repositoryFullName: string,
    baseSha: string,
    headSha: string,
    page: { page: number; perPage: number },
  ): Promise<GitHubComparePage>;
  resolveCommit(
    credential: CredentialLease,
    repositoryFullName: string,
    revision: string,
    expectedRepositoryId?: string,
  ): Promise<GitHubResolvedCommit>;
  downloadArchive(
    credential: CredentialLease,
    repositoryFullName: string,
    commitSha: string,
    abortSignal?: AbortSignal,
    expectedRepositoryId?: string,
  ): Promise<GitHubArchiveStream>;
}
