import { jest } from "@jest/globals";
import {
  COMMIT_RELATIONS,
  type RepositoryChangeSet,
} from "@lcsp/contracts/assessment-domain";
import type { OutboxMessageInput } from "@lcsp/contracts/outbox";
import type { CodeImpactAnalysis } from "@prisma/client";

import type { PrismaService } from "../../src/infrastructure/prisma/prisma.service.js";
import { OutboxMessageEntity } from "../../src/platform/outbox/outbox-message.entity.js";
import type { OutboxRepository } from "../../src/platform/outbox/outbox.repository.js";

/** The unique range key of CodeImpactAnalysis. */
interface RangeKey {
  ownerId: string;
  repositoryKey: string;
  baseCommit: string;
  targetCommit: string;
  changeSetDigest: string;
}
type Where = {
  id?: string;
  ownerId_repositoryKey_baseCommit_targetCommit_changeSetDigest?: RangeKey;
};

const rangeKey = (row: RangeKey) =>
  [
    row.ownerId,
    row.repositoryKey,
    row.baseCommit,
    row.targetCommit,
    row.changeSetDigest,
  ].join("\u0000");

type FindFn = (args: { where: Where }) => Promise<CodeImpactAnalysis | null>;
type EnqueueFn = (input: OutboxMessageInput) => Promise<string>;

export interface CodeImpactGraphFakes {
  rows: Map<string, CodeImpactAnalysis>;
  outboxRows: Map<string, OutboxMessageInput>;
  delegate: { findUnique: jest.Mock<FindFn> };
  prisma: PrismaService;
  outbox: OutboxRepository;
  enqueue: jest.Mock<EnqueueFn>;
}

/** In-memory CodeImpactAnalysis table honouring the unique range key, plus an outbox keyed by deterministic id. */
export function codeImpactGraphFakes(): CodeImpactGraphFakes {
  const rows = new Map<string, CodeImpactAnalysis>();
  const outboxRows = new Map<string, OutboxMessageInput>();
  const find = (where: Where): CodeImpactAnalysis | null => {
    if (where.id) return rows.get(where.id) ?? null;
    const key =
      where.ownerId_repositoryKey_baseCommit_targetCommit_changeSetDigest;
    if (!key) return null;
    return (
      [...rows.values()].find((row) => rangeKey(row) === rangeKey(key)) ?? null
    );
  };
  const delegate = {
    findUnique: jest.fn<FindFn>(({ where }) => Promise.resolve(find(where))),
    findUniqueOrThrow: jest.fn(({ where }: { where: Where }) => {
      const row = find(where);
      return row
        ? Promise.resolve(row)
        : Promise.reject(new Error("not found"));
    }),
    createMany: jest.fn(
      ({
        data,
      }: {
        data: Array<Partial<CodeImpactAnalysis> & RangeKey & { id: string }>;
        skipDuplicates?: boolean;
      }) => {
        let count = 0;
        for (const item of data) {
          if (
            [...rows.values()].some((row) => rangeKey(row) === rangeKey(item))
          )
            continue;
          rows.set(item.id, {
            sourcePathPrefix: null,
            connectionId: null,
            repositoryFullName: null,
            result: null,
            resultDigest: null,
            graphIdentity: null,
            completedAt: null,
            requestedAt: new Date(),
            ...item,
          } as CodeImpactAnalysis);
          count += 1;
        }
        return Promise.resolve({ count });
      },
    ),
    updateMany: jest.fn(
      ({
        where,
        data,
      }: {
        where: { id: string; ownerId: string; status: string };
        data: Partial<CodeImpactAnalysis>;
      }) => {
        const row = rows.get(where.id);
        if (
          !row ||
          row.ownerId !== where.ownerId ||
          row.status !== where.status
        )
          return Promise.resolve({ count: 0 });
        rows.set(row.id, { ...row, ...data });
        return Promise.resolve({ count: 1 });
      },
    ),
  };
  const prisma = {
    codeImpactAnalysis: delegate,
    $transaction: jest.fn((fn: (tx: unknown) => Promise<unknown>) =>
      fn(prisma),
    ),
  };
  const outbox = {
    enqueue: jest.fn<EnqueueFn>((input) => {
      const id = OutboxMessageEntity.create(input).id;
      if (!outboxRows.has(id)) outboxRows.set(id, input);
      return Promise.resolve(id);
    }),
  };
  return {
    rows,
    outboxRows,
    delegate,
    prisma: prisma as unknown as PrismaService,
    outbox: outbox as unknown as OutboxRepository,
    enqueue: outbox.enqueue,
  };
}

export const BASE_COMMIT = "a".repeat(40);
export const TARGET_COMMIT = "c".repeat(40);

export function codeImpactChangeSet(
  overrides: Partial<RepositoryChangeSet> = {},
): RepositoryChangeSet {
  return {
    repositoryKey: "repo-1",
    baseCommit: BASE_COMMIT,
    targetCommit: TARGET_COMMIT,
    relation: COMMIT_RELATIONS.AHEAD,
    mergeBaseCommit: BASE_COMMIT,
    addedFiles: ["src/new.ts"],
    modifiedFiles: ["src/a.ts", "assets/logo.png"],
    deletedFiles: [],
    renamedFiles: [
      { oldPath: "src/old.ts", newPath: "src/moved.ts", identical: false },
    ],
    typeChangedFiles: [],
    changedRanges: [
      {
        path: "src/a.ts",
        oldStart: 10,
        oldLines: 2,
        newStart: 10,
        newLines: 3,
      },
      {
        path: "src/a.ts",
        oldStart: 40,
        oldLines: 1,
        newStart: 41,
        newLines: 0,
      },
      {
        path: "src/new.ts",
        oldStart: 0,
        oldLines: 0,
        newStart: 1,
        newLines: 5,
      },
      {
        path: "src/moved.ts",
        oldStart: 3,
        oldLines: 1,
        newStart: 3,
        newLines: 1,
      },
    ],
    unpatchedFiles: ["assets/logo.png"],
    complete: true,
    incompleteReasons: [],
    digest: `sha256:${"d".repeat(64)}`,
    ...overrides,
  };
}

/** The owner's connection and base assessment a graph request is made under. */
export const CODE_IMPACT_SOURCE = {
  assessmentId: "base-assessment-1",
  connectionId: "conn-1",
  repositoryFullName: "acme/repo-1",
} as const;
