import { describe, expect, it, jest } from "@jest/globals";
import { CHANGE_SET_INCOMPLETE_REASONS } from "@lcsp/contracts/assessment-domain";

import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { buildIncompleteChangeSet } from "../../domain/repository-change-set.js";
import { PrismaRepositoryChangeSetRepository } from "./prisma-repository-change-set.repository.js";

const BASE = "a".repeat(40);
const TARGET = "b".repeat(40);
const changeSet = buildIncompleteChangeSet({
  repositoryKey: "backend",
  baseCommit: BASE,
  targetCommit: TARGET,
  reason: CHANGE_SET_INCOMPLETE_REASONS.PROVIDER_ERROR,
});
const key = {
  repositoryKey: "backend",
  baseCommit: BASE,
  targetCommit: TARGET,
  sourcePathPrefix: null,
};

function harness(stored: unknown) {
  const findFirst = jest.fn<(args: unknown) => Promise<unknown>>();
  findFirst.mockResolvedValue(stored === null ? null : { payload: stored });
  const createMany = jest.fn<(args: unknown) => Promise<unknown>>();
  createMany.mockResolvedValue({ count: 1 });
  const prisma = {
    repositoryChangeSet: { findFirst, createMany },
  } as unknown as PrismaService;
  return {
    repository: new PrismaRepositoryChangeSetRepository(prisma),
    findFirst,
    createMany,
  };
}

describe("PrismaRepositoryChangeSetRepository", () => {
  it("maps a null prefix to the empty sentinel when reading", async () => {
    const { repository, findFirst } = harness(changeSet);
    await expect(repository.find(key)).resolves.toEqual(changeSet);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ sourcePathPrefix: "" }),
      }),
    );
  });

  it("returns null when no row is stored and rejects a corrupt payload", async () => {
    await expect(harness(null).repository.find(key)).resolves.toBeNull();
    await expect(
      harness({ nonsense: true }).repository.find(key),
    ).rejects.toBeInstanceOf(Error);
  });

  it("inserts with skipDuplicates and returns the stored row", async () => {
    const { repository, createMany } = harness(changeSet);
    await expect(
      repository.saveIfAbsent(
        { ...key, sourcePathPrefix: "services/api" },
        changeSet,
      ),
    ).resolves.toEqual(changeSet);
    expect(createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skipDuplicates: true,
        data: [
          expect.objectContaining({
            digest: changeSet.digest,
            complete: false,
            sourcePathPrefix: "services/api",
          }),
        ],
      }),
    );
  });

  it("fails loudly when nothing is stored after the insert", async () => {
    await expect(
      harness(null).repository.saveIfAbsent(key, changeSet),
    ).rejects.toThrow("repository_change_set_not_persisted");
  });
});
