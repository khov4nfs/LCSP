import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import {
  repositoryChangeSetSchema,
  type RepositoryChangeSet,
} from "@lcsp/contracts/assessment-domain";

import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type {
  RepositoryChangeSetKey,
  RepositoryChangeSetRepository,
} from "../../application/ports/persistence/repository-change-set.repository.js";

/** Non-null stand-in for "no source path prefix" so the composite unique key stays enforceable. */
const NO_PREFIX = "";

function where(key: RepositoryChangeSetKey) {
  return {
    repositoryKey: key.repositoryKey,
    baseCommit: key.baseCommit,
    targetCommit: key.targetCommit,
    sourcePathPrefix: key.sourcePathPrefix ?? NO_PREFIX,
  };
}

/**
 * Stores immutable repository change sets in Prisma, translating the domain's null prefix to the "" sentinel only at
 * this persistence boundary.
 */
@Injectable()
export class PrismaRepositoryChangeSetRepository implements RepositoryChangeSetRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Reuse an earlier comparison of the same commit pair so a repeated reassessment plan sees the
   * identical change set and the provider is not asked again.
   * Business rules:
   * - The key is repository, base commit, target commit and source path prefix; a stored payload that no longer
   *   satisfies the change-set contract is rejected rather than trusted.
   * Execution flow:
   * 1. Look the row up by the composite key.
   * 2. Validate and return its payload.
   * Failure cases:
   * - A corrupt payload raises a validation error; a missing row returns null.
   * Side effects:
   * - Read-only.
   */
  async find(key: RepositoryChangeSetKey): Promise<RepositoryChangeSet | null> {
    const row = await this.prisma.repositoryChangeSet.findFirst({
      where: where(key),
      select: { payload: true },
    });
    return row ? repositoryChangeSetSchema.parse(row.payload) : null;
  }

  /**
   * Business purpose: Pin a comparison result, complete or not, so every plan built from it sees the same facts.
   * Business rules:
   * - A stored change set is immutable: a concurrent or repeated save keeps the first row and returns it.
   * - Incomplete results are stored too so a plan can reference exactly what was known.
   * Execution flow:
   * 1. Insert the row, skipping duplicates of the key or digest.
   * 2. Read back and return the row that won.
   * Failure cases:
   * - If no row exists after the insert (a digest collision under a different key) an error is raised rather than
   *   returning an unpinned result.
   * Side effects:
   * - Inserts at most one RepositoryChangeSet row.
   */
  async saveIfAbsent(
    key: RepositoryChangeSetKey,
    changeSet: RepositoryChangeSet,
  ): Promise<RepositoryChangeSet> {
    await this.prisma.repositoryChangeSet.createMany({
      data: [
        {
          ...where(key),
          digest: changeSet.digest,
          payload: changeSet as unknown as Prisma.InputJsonValue,
          complete: changeSet.complete,
        },
      ],
      skipDuplicates: true,
    });
    const stored = await this.find(key);
    if (!stored) {
      throw new Error("repository_change_set_not_persisted");
    }
    return stored;
  }
}
