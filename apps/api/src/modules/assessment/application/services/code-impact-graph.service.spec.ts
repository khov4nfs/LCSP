import { beforeEach, describe, expect, it } from "@jest/globals";
import {
  CODE_IMPACT_ANALYSIS_STATUSES,
  CODE_IMPACT_FILE_STATUSES,
  CODE_IMPACT_GRAPH_COMMAND,
  CODE_IMPACT_GRAPH_ERROR_CODES,
  CODE_IMPACT_GRAPH_FAILURE_CODES,
  CODE_IMPACT_GRAPH_OUTCOMES,
  CODE_IMPACT_GRAPH_RESULT_STATUSES,
  CHANGE_SET_INCOMPLETE_REASONS,
  type CodeImpactGraphResultRequest,
  GRAPH_IMPACT_STATUSES,
  REASSESSMENT_ERROR_CODES,
  codeImpactGraphCommandSchema,
  codeImpactStoredResultSchema,
} from "@lcsp/contracts/assessment-domain";
import {
  OUTBOX_AGGREGATE_TYPES,
  type OutboxMessageInput,
} from "@lcsp/contracts/outbox";
import type { HttpException } from "@nestjs/common";

import {
  BASE_COMMIT,
  CODE_IMPACT_SOURCE,
  TARGET_COMMIT,
  codeImpactChangeSet,
  codeImpactGraphFakes,
} from "../../../../../test/support/code-impact-graph-fakes.js";
import {
  CodeImpactGraphService,
  assertPinnedCodeImpactAnalyses,
  commandFiles,
  readPinnedCodeImpactAnalyses,
} from "./code-impact-graph.service.js";

const OWNER = "owner-1";
const digest = (c: string) => `sha256:${c.repeat(64)}`;
// Keys the outbox envelope adds next to the business fields of the command.
const ENVELOPE_KEYS = [
  "schemaVersion",
  "correlationId",
  "causationId",
  "actor",
  "result",
  "redactionStatus",
  "idempotencyKey",
];

function request(
  overrides: Partial<
    Parameters<CodeImpactGraphService["requestOrGet"]>[0]
  > = {},
) {
  return {
    ownerId: OWNER,
    ...CODE_IMPACT_SOURCE,
    changeSet: codeImpactChangeSet(),
    sourcePathPrefix: null,
    correlationId: "corr-1",
    ...overrides,
  };
}

function problemOf(error: unknown) {
  const exception = error as HttpException;
  const body = exception.getResponse() as {
    problem: { code: string; status: number };
  };
  return { http: exception.getStatus(), ...body.problem };
}

describe("CodeImpactGraphService", () => {
  let fakes: ReturnType<typeof codeImpactGraphFakes>;
  let service: CodeImpactGraphService;

  beforeEach(() => {
    fakes = codeImpactGraphFakes();
    service = new CodeImpactGraphService(fakes.prisma, fakes.outbox);
  });

  describe("requestOrGet", () => {
    it("stores one REQUESTED row and enqueues the worker command in the same transaction", async () => {
      const lookup = await service.requestOrGet(request());

      expect(lookup).toEqual({
        analysisId: expect.any(String),
        status: GRAPH_IMPACT_STATUSES.PENDING,
        graph: null,
        failureCode: null,
      });
      expect(fakes.rows.size).toBe(1);
      expect([...fakes.rows.values()][0]).toMatchObject({
        ownerId: OWNER,
        repositoryKey: "repo-1",
        baseCommit: BASE_COMMIT,
        targetCommit: TARGET_COMMIT,
        changeSetDigest: digest("d"),
        status: CODE_IMPACT_ANALYSIS_STATUSES.REQUESTED,
        // The archive endpoint later reads both commits through this connection.
        connectionId: CODE_IMPACT_SOURCE.connectionId,
        repositoryFullName: CODE_IMPACT_SOURCE.repositoryFullName,
      });
      const [input, tx] = (fakes.enqueue.mock.calls[0] ?? []) as unknown as [
        OutboxMessageInput | undefined,
        unknown,
      ];
      // The enqueue joined the transaction that created the row.
      expect(tx).toBe(fakes.prisma);
      expect(input).toMatchObject({
        eventType: CODE_IMPACT_GRAPH_COMMAND,
        aggregateType: OUTBOX_AGGREGATE_TYPES.assessment,
        aggregateId: CODE_IMPACT_SOURCE.assessmentId,
        correlationId: "corr-1",
      });
      const payload = Object.fromEntries(
        Object.entries(input?.payload ?? {}).filter(
          ([key]) => !ENVELOPE_KEYS.includes(key),
        ),
      );
      const command = codeImpactGraphCommandSchema.parse(payload);
      expect(command).toMatchObject({
        analysisId: lookup.analysisId,
        ownerId: OWNER,
        repositoryKey: "repo-1",
        changeSetDigest: digest("d"),
        sourcePathPrefix: null,
        // Commits only: no snapshot pins (the target commit has no snapshot at preview time).
        base: { commitSha: BASE_COMMIT },
        target: { commitSha: TARGET_COMMIT },
      });
      expect(command.files.map((file) => file.path)).toEqual([
        "assets/logo.png",
        "src/a.ts",
        "src/moved.ts",
        "src/new.ts",
      ]);
    });

    it("is idempotent: a second request returns PENDING and creates no second row or outbox message", async () => {
      const first = await service.requestOrGet(request());
      const second = await service.requestOrGet(
        request({ correlationId: "corr-2" }),
      );

      expect(second).toEqual(first);
      expect(fakes.rows.size).toBe(1);
      expect(fakes.outboxRows.size).toBe(1);
      expect(fakes.enqueue).toHaveBeenCalledTimes(1);
    });

    it("keeps the same outbox identity when two requests race past the cache read", async () => {
      // Both callers missed the cache; the second insert is skipped by the unique key.
      fakes.delegate.findUnique.mockResolvedValueOnce(null);
      await service.requestOrGet(request());
      fakes.delegate.findUnique.mockResolvedValueOnce(null);
      await service.requestOrGet(request());

      expect(fakes.rows.size).toBe(1);
      expect(fakes.outboxRows.size).toBe(1);
    });

    it("scopes the cache by owner", async () => {
      await service.requestOrGet(request());
      await service.requestOrGet(request({ ownerId: "owner-2" }));

      expect(fakes.rows.size).toBe(2);
      expect(fakes.outboxRows.size).toBe(2);
    });

    it("returns a cached RESOLVED analysis with repository keys filled in", async () => {
      const { analysisId } = await service.requestOrGet(request());
      await service.recordResult({
        analysisId,
        correlationId: "corr-w",
        body: {
          ownerId: OWNER,
          outcome: CODE_IMPACT_GRAPH_OUTCOMES.COMPLETED,
          graphIdentity: "graph-identity",
          result: {
            status: CODE_IMPACT_GRAPH_RESULT_STATUSES.RESOLVED,
            affectedFiles: [{ path: "src/a.ts" }, { path: "src/b.ts" }],
            unresolvedFiles: [],
            truncated: false,
            digest: digest("e"),
          },
        },
      });

      const cached = await service.requestOrGet(request());

      expect(cached).toEqual({
        analysisId,
        status: GRAPH_IMPACT_STATUSES.RESOLVED,
        graph: {
          status: GRAPH_IMPACT_STATUSES.RESOLVED,
          affectedFiles: [
            { repositoryKey: "repo-1", path: "src/a.ts" },
            { repositoryKey: "repo-1", path: "src/b.ts" },
          ],
          unresolvedFiles: [],
          digest: digest("e"),
        },
        failureCode: null,
      });
      expect(fakes.enqueue).toHaveBeenCalledTimes(1);
    });

    it("stores an incomplete change set as UNRESOLVED without asking the worker", async () => {
      const lookup = await service.requestOrGet(
        request({
          changeSet: codeImpactChangeSet({
            complete: false,
            incompleteReasons: [
              CHANGE_SET_INCOMPLETE_REASONS.FILE_LIMIT_REACHED,
            ],
          }),
        }),
      );

      expect(lookup.status).toBe(GRAPH_IMPACT_STATUSES.UNRESOLVED);
      expect(lookup.failureCode).toBe(
        CODE_IMPACT_GRAPH_FAILURE_CODES.CHANGE_SET_INCOMPLETE,
      );
      expect(fakes.enqueue).not.toHaveBeenCalled();
      expect([...fakes.rows.values()][0]?.status).toBe(
        CODE_IMPACT_ANALYSIS_STATUSES.UNRESOLVED,
      );
    });

    it("stores a change set above the Compare cap as UNRESOLVED without asking the worker", async () => {
      const addedFiles = Array.from({ length: 301 }, (_, i) => `src/f${i}.ts`);
      const lookup = await service.requestOrGet(
        request({ changeSet: codeImpactChangeSet({ addedFiles }) }),
      );

      expect(lookup.failureCode).toBe(
        CODE_IMPACT_GRAPH_FAILURE_CODES.CHANGE_SET_TOO_LARGE,
      );
      expect(fakes.enqueue).not.toHaveBeenCalled();
    });
  });

  describe("recordResult", () => {
    it("returns 404 for an unknown analysis", async () => {
      const error = await service
        .recordResult({
          analysisId: "11111111-1111-4111-8111-111111111111",
          correlationId: "corr-w",
          body: {
            ownerId: OWNER,
            outcome: CODE_IMPACT_GRAPH_OUTCOMES.FAILED,
            failureCode: CODE_IMPACT_GRAPH_FAILURE_CODES.HYDRATION_FAILED,
          },
        })
        .catch((caught: unknown) => caught);

      expect(problemOf(error)).toMatchObject({
        http: 404,
        status: 404,
        code: CODE_IMPACT_GRAPH_ERROR_CODES.ANALYSIS_NOT_FOUND,
      });
    });

    it("returns 404 for another owner's analysis and leaves it untouched", async () => {
      const { analysisId } = await service.requestOrGet(request());
      const error = await service
        .recordResult({
          analysisId,
          correlationId: "corr-w",
          body: {
            ownerId: "owner-2",
            outcome: CODE_IMPACT_GRAPH_OUTCOMES.FAILED,
            failureCode: CODE_IMPACT_GRAPH_FAILURE_CODES.HYDRATION_FAILED,
          },
        })
        .catch((caught: unknown) => caught);

      expect(problemOf(error).code).toBe(
        CODE_IMPACT_GRAPH_ERROR_CODES.ANALYSIS_NOT_FOUND,
      );
      expect(fakes.rows.get(analysisId)?.status).toBe(
        CODE_IMPACT_ANALYSIS_STATUSES.REQUESTED,
      );
    });

    it("stores a FAILED run as UNRESOLVED with its failure code", async () => {
      const { analysisId } = await service.requestOrGet(request());
      const recorded = await service.recordResult({
        analysisId,
        correlationId: "corr-w",
        body: {
          ownerId: OWNER,
          outcome: CODE_IMPACT_GRAPH_OUTCOMES.FAILED,
          failureCode: CODE_IMPACT_GRAPH_FAILURE_CODES.HYDRATION_FAILED,
        },
      });

      expect(recorded.status).toBe(GRAPH_IMPACT_STATUSES.UNRESOLVED);
      expect(recorded.failureCode).toBe(
        CODE_IMPACT_GRAPH_FAILURE_CODES.HYDRATION_FAILED,
      );
      const row = fakes.rows.get(analysisId);
      expect(row?.status).toBe(CODE_IMPACT_ANALYSIS_STATUSES.UNRESOLVED);
      expect(row?.completedAt).toBeInstanceOf(Date);
      const stored = codeImpactStoredResultSchema.parse(row?.result);
      expect(stored).toMatchObject({
        status: CODE_IMPACT_GRAPH_RESULT_STATUSES.UNRESOLVED,
        affectedFiles: [],
        failureCode: CODE_IMPACT_GRAPH_FAILURE_CODES.HYDRATION_FAILED,
      });
      expect(row?.resultDigest).toBe(stored.digest);
    });

    it("accepts an identical replay and rejects a different result for a completed analysis", async () => {
      const { analysisId } = await service.requestOrGet(request());
      const result = {
        status: CODE_IMPACT_GRAPH_RESULT_STATUSES.UNRESOLVED,
        affectedFiles: [{ path: "src/a.ts" }],
        unresolvedFiles: [{ path: "src/a.ts", reason: "graph unavailable" }],
        truncated: false,
        digest: digest("1"),
      };
      const body: CodeImpactGraphResultRequest = {
        ownerId: OWNER,
        outcome: CODE_IMPACT_GRAPH_OUTCOMES.COMPLETED,
        graphIdentity: null,
        result,
      };
      await service.recordResult({ analysisId, correlationId: "c", body });
      await expect(
        service.recordResult({ analysisId, correlationId: "c", body }),
      ).resolves.toMatchObject({ status: GRAPH_IMPACT_STATUSES.UNRESOLVED });

      const error = await service
        .recordResult({
          analysisId,
          correlationId: "c",
          body: { ...body, result: { ...result, digest: digest("2") } },
        })
        .catch((caught: unknown) => caught);
      expect(problemOf(error)).toMatchObject({
        http: 409,
        status: 409,
        code: CODE_IMPACT_GRAPH_ERROR_CODES.ANALYSIS_ALREADY_COMPLETED,
      });
      expect(fakes.rows.get(analysisId)?.resultDigest).toBe(digest("1"));
    });
  });

  describe("pinned analysis re-read at confirm", () => {
    const resolve = async () => {
      const { analysisId } = await service.requestOrGet(request());
      await service.recordResult({
        analysisId,
        correlationId: "corr-w",
        body: {
          ownerId: OWNER,
          outcome: CODE_IMPACT_GRAPH_OUTCOMES.COMPLETED,
          graphIdentity: null,
          result: {
            status: CODE_IMPACT_GRAPH_RESULT_STATUSES.RESOLVED,
            affectedFiles: [{ path: "src/a.ts" }],
            unresolvedFiles: [],
            truncated: false,
            digest: digest("e"),
          },
        },
      });
      return analysisId;
    };
    const plan = (
      graphImpactStatus: string,
      graphImpactDigest: string | null,
    ) =>
      ({
        repositories: [
          {
            repositoryKey: "repo-1",
            // Plans may carry provider casing; the row key is lower-case.
            previousCommit: BASE_COMMIT.toUpperCase(),
            targetCommit: TARGET_COMMIT,
          },
        ],
        codeImpact: {
          repositories: [
            {
              repositoryKey: "repo-1",
              changeSetDigest: digest("d"),
              complete: true,
              classHistogram: {},
              graphImpactStatus,
              graphImpactDigest,
            },
          ],
        },
      }) as never;
    const confirm = (payload: never, ownerId = OWNER) =>
      assertPinnedCodeImpactAnalyses(fakes.prisma, {
        payload,
        ownerId,
        correlationId: "corr-c",
      });

    it("accepts the stored RESOLVED analysis the plan pinned", async () => {
      await resolve();
      await expect(
        confirm(plan(GRAPH_IMPACT_STATUSES.RESOLVED, digest("e"))),
      ).resolves.toBeUndefined();
    });

    it("rejects digest drift, a different status, a missing row and another owner's row with 409", async () => {
      await resolve();
      for (const attempt of [
        confirm(plan(GRAPH_IMPACT_STATUSES.RESOLVED, digest("f"))),
        confirm(plan(GRAPH_IMPACT_STATUSES.UNRESOLVED, digest("e"))),
        confirm(plan(GRAPH_IMPACT_STATUSES.RESOLVED, digest("e")), "owner-2"),
      ]) {
        const error = await attempt.catch((caught: unknown) => caught);
        expect(problemOf(error)).toMatchObject({
          http: 409,
          status: 409,
          code: REASSESSMENT_ERROR_CODES.CODE_PROJECTION_CHANGED,
        });
      }
      fakes.rows.clear();
      const missing = await confirm(
        plan(GRAPH_IMPACT_STATUSES.RESOLVED, digest("e")),
      ).catch((caught: unknown) => caught);
      expect(problemOf(missing).status).toBe(409);
    });

    it("does not check PENDING or NOT_REQUESTED repositories (their verdicts are conservative)", async () => {
      fakes.delegate.findUnique.mockClear();
      await confirm(plan(GRAPH_IMPACT_STATUSES.PENDING, null));
      await confirm(plan(GRAPH_IMPACT_STATUSES.NOT_REQUESTED, null));
      expect(fakes.delegate.findUnique).not.toHaveBeenCalled();
      const read = await readPinnedCodeImpactAnalyses(fakes.prisma, {
        payload: plan(GRAPH_IMPACT_STATUSES.RESOLVED, digest("e")),
        ownerId: OWNER,
      });
      expect([...read.driftedRepositoryKeys]).toEqual(["repo-1"]);
    });
  });

  describe("commandFiles", () => {
    it("maps statuses and splits new-side and old-side hunks per file", () => {
      expect(commandFiles(codeImpactChangeSet())).toEqual([
        {
          path: "assets/logo.png",
          status: CODE_IMPACT_FILE_STATUSES.MODIFIED,
          oldPath: null,
          ranges: [],
          oldRanges: [],
        },
        {
          path: "src/a.ts",
          status: CODE_IMPACT_FILE_STATUSES.MODIFIED,
          oldPath: null,
          ranges: [
            [10, 3],
            [41, 0],
          ],
          oldRanges: [
            [10, 2],
            [40, 1],
          ],
        },
        {
          path: "src/moved.ts",
          status: CODE_IMPACT_FILE_STATUSES.RENAMED,
          oldPath: "src/old.ts",
          ranges: [[3, 1]],
          oldRanges: [[3, 1]],
        },
        {
          path: "src/new.ts",
          status: CODE_IMPACT_FILE_STATUSES.ADDED,
          oldPath: null,
          ranges: [[1, 5]],
          oldRanges: [[0, 0]],
        },
      ]);
    });
  });
});
