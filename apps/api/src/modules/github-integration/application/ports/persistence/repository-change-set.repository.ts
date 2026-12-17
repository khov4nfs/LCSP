import type { RepositoryChangeSet } from "@lcsp/contracts/assessment-domain";

export const REPOSITORY_CHANGE_SET_REPOSITORY = Symbol(
  "REPOSITORY_CHANGE_SET_REPOSITORY",
);

/** Identity of a stored change set; a null prefix means the whole repository. */
export type RepositoryChangeSetKey = {
  repositoryKey: string;
  baseCommit: string;
  targetCommit: string;
  sourcePathPrefix: string | null;
};

/** Stores immutable change sets so a plan can pin exactly the comparison it was built from. */
export interface RepositoryChangeSetRepository {
  find(key: RepositoryChangeSetKey): Promise<RepositoryChangeSet | null>;
  /** Inserts the change set, or returns the row already stored for the key; a stored row is never overwritten. */
  saveIfAbsent(
    key: RepositoryChangeSetKey,
    changeSet: RepositoryChangeSet,
  ): Promise<RepositoryChangeSet>;
}
