import { Readable } from "node:stream";

import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import {
  ARCHIVE_ROOT_VERIFICATION_STATUSES,
  CREDENTIAL_PROVIDERS,
  GITHUB_ARCHIVE_REDIRECT_VALIDATION_STATUSES,
  GITHUB_INTEGRATION_ERROR_CODES,
} from "@lcsp/contracts/github-integration";
import {
  RepositoryAuthenticationMode,
  RepositoryConnectionStatus as PrismaRepositoryConnectionStatus,
} from "@prisma/client";
import {
  CODE_IMPACT_ANALYSIS_STATUSES,
  CODE_IMPACT_ARCHIVE_SIDES,
  CODE_IMPACT_GRAPH_ERROR_CODES,
  CODE_IMPACT_GRAPH_FAILURE_CODES,
  CODE_IMPACT_GRAPH_OUTCOMES,
  CODE_IMPACT_GRAPH_RESULT_STATUSES,
  GRAPH_IMPACT_STATUSES,
} from "@lcsp/contracts/assessment-domain";
import { AUTH_ERROR_CODES } from "@lcsp/contracts/auth";

import {
  BASE_COMMIT,
  CODE_IMPACT_SOURCE,
  TARGET_COMMIT,
  codeImpactChangeSet,
  codeImpactGraphFakes,
} from "../../../../../test/support/code-impact-graph-fakes.js";
import { httpRequest, problemBody } from "../../../../../test/support/http.js";
import { HttpExceptionFilter } from "../../../../platform/http/index.js";
import { WorkerApiKeyGuard } from "../../../../platform/rbac/guards/worker-api-key.guard.js";
import { CommitArchiveStreamService } from "../../../github-integration/application/services/commit-archive-stream.service.js";
import { CodeImpactArchiveService } from "../../application/services/code-impact-archive.service.js";
import { CodeImpactGraphService } from "../../application/services/code-impact-graph.service.js";
import { InternalCodeImpactController } from "./internal-code-impact.controller.js";

const workerKey = "release-synthetic-worker-key-for-code-impact-tests";
const OWNER = "owner-1";

/** A GitHub CLI connection of the owner to the analysed repository, as stored by Prisma. */
function connectionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CODE_IMPACT_SOURCE.connectionId,
    userId: OWNER,
    assessmentId: CODE_IMPACT_SOURCE.assessmentId,
    installationId: null,
    status: PrismaRepositoryConnectionStatus.ACTIVE,
    authenticationMode: RepositoryAuthenticationMode.GITHUB_CLI_CREDENTIAL,
    provider: CREDENTIAL_PROVIDERS.github,
    providerCredentialId: "credential-1",
    repositoryId: "42",
    repositoryFullName: CODE_IMPACT_SOURCE.repositoryFullName,
    ...overrides,
  };
}

/** Collects an archive body as bytes; problem envelopes (JSON) are parsed as usual. */
function binary(
  response: unknown,
  done: (error: Error | null, body: unknown) => void,
) {
  const stream = response as NodeJS.ReadableStream & {
    headers: Record<string, string | undefined>;
  };
  const chunks: Buffer[] = [];
  stream.on("data", (chunk: Buffer) => chunks.push(chunk));
  stream.on("end", () => {
    const bytes = Buffer.concat(chunks);
    done(
      null,
      stream.headers["content-type"]?.includes("json")
        ? (JSON.parse(bytes.toString("utf8")) as unknown)
        : bytes,
    );
  });
}

describe("internal code impact endpoints", () => {
  let app: INestApplication;
  let fakes: ReturnType<typeof codeImpactGraphFakes>;
  let service: CodeImpactGraphService;
  let analysisId: string;
  let connection: ReturnType<typeof connectionRow> | null;
  let downloadArchive: jest.Mock<
    (input: { commitSha: string; repositoryFullName: string }) => Promise<{
      stream: Readable;
      contentType: string;
      redirectValidation: string;
      validatedHost: string;
      archiveRoot: string;
    }>
  >;
  let resolveForConnection: jest.Mock<
    (...args: unknown[]) => Promise<{
      credentialVersion: number;
      dispose: () => void;
    }>
  >;

  beforeEach(async () => {
    fakes = codeImpactGraphFakes();
    service = new CodeImpactGraphService(fakes.prisma, fakes.outbox);
    connection = connectionRow();
    Object.assign(fakes.prisma, {
      repositoryConnection: {
        findUnique: jest.fn(() => Promise.resolve(connection)),
      },
    });
    downloadArchive = jest.fn((input) =>
      Promise.resolve({
        // The fake provider serves an archive whose bytes name the requested commit.
        stream: Readable.from([Buffer.from(`archive:${input.commitSha}`)]),
        contentType: "application/gzip",
        redirectValidation:
          GITHUB_ARCHIVE_REDIRECT_VALIDATION_STATUSES.verified,
        validatedHost: "codeload.github.com",
        archiveRoot: "acme-repo-1-abc",
      }),
    );
    resolveForConnection = jest.fn(() =>
      Promise.resolve({ credentialVersion: 1, dispose: jest.fn() }),
    );
    const archives = new CommitArchiveStreamService(
      fakes.prisma,
      {
        get: () => Promise.resolve(null),
        capture: () => Promise.reject(new Error("cache disabled")),
      } as never,
      { resolveForConnection, markInvalid: jest.fn() } as never,
      { get: () => ({ downloadArchive }) } as never,
      { get: () => ({}) } as never,
    );
    const module = await Test.createTestingModule({
      controllers: [InternalCodeImpactController],
      providers: [
        WorkerApiKeyGuard,
        { provide: CodeImpactGraphService, useValue: service },
        {
          provide: CodeImpactArchiveService,
          useValue: new CodeImpactArchiveService(fakes.prisma, archives),
        },
        { provide: ConfigService, useValue: { get: () => workerKey } },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
    ({ analysisId } = await service.requestOrGet({
      ownerId: OWNER,
      ...CODE_IMPACT_SOURCE,
      changeSet: codeImpactChangeSet(),
      sourcePathPrefix: null,
      correlationId: "corr-1",
    }));
  });
  afterEach(async () => app.close());

  const archive = (
    id: string,
    side: string,
    owner: string | null = OWNER,
    key: string | null = workerKey,
  ) => {
    const call = httpRequest(app)
      .get(`/internal/code-impact-analyses/${id}/archive/${side}`)
      .query(owner ? { ownerId: owner } : {})
      .buffer(true)
      .parse(binary);
    return key ? call.set("x-worker-api-key", key) : call;
  };

  it("streams the BASE and TARGET commits of the analysis through the owner's connection", async () => {
    const base = await archive(analysisId, CODE_IMPACT_ARCHIVE_SIDES.BASE);
    const target = await archive(analysisId, CODE_IMPACT_ARCHIVE_SIDES.TARGET);

    expect(base.status).toBe(200);
    expect((base.body as Buffer).toString()).toBe(`archive:${BASE_COMMIT}`);
    expect(base.headers).toMatchObject({
      "content-type": "application/gzip",
      "cache-control": "no-store",
      "x-commit-sha": BASE_COMMIT,
      "x-code-impact-archive-side": CODE_IMPACT_ARCHIVE_SIDES.BASE,
      "x-repository-archive-root": "acme-repo-1-abc",
      "x-repository-archive-root-status":
        ARCHIVE_ROOT_VERIFICATION_STATUSES.verifiedWrapper,
    });
    expect(target.status).toBe(200);
    expect((target.body as Buffer).toString()).toBe(`archive:${TARGET_COMMIT}`);
    expect(target.headers["x-commit-sha"]).toBe(TARGET_COMMIT);
    expect(downloadArchive.mock.calls.map(([input]) => input)).toEqual([
      expect.objectContaining({
        commitSha: BASE_COMMIT,
        repositoryFullName: CODE_IMPACT_SOURCE.repositoryFullName,
      }),
      expect.objectContaining({ commitSha: TARGET_COMMIT }),
    ]);
    // A fresh credential lease of the owner's connection authorises every read.
    expect(resolveForConnection).toHaveBeenCalledTimes(2);
    expect(resolveForConnection.mock.calls[0]?.slice(1)).toEqual([
      CODE_IMPACT_SOURCE.connectionId,
      CODE_IMPACT_SOURCE.repositoryFullName,
    ]);
  });

  it("answers 404 for an unknown or foreign analysis, a missing owner or an unknown side without reading", async () => {
    for (const response of [
      await archive(
        "11111111-1111-4111-8111-111111111111",
        CODE_IMPACT_ARCHIVE_SIDES.BASE,
      ),
      await archive(analysisId, CODE_IMPACT_ARCHIVE_SIDES.BASE, "owner-2"),
      await archive(analysisId, CODE_IMPACT_ARCHIVE_SIDES.BASE, null),
      await archive(analysisId, "HEAD"),
      await archive("not-a-uuid", CODE_IMPACT_ARCHIVE_SIDES.TARGET),
    ]) {
      expect(response.status).toBe(404);
      const problem = problemBody(response);
      expect(problem.code).toBe(
        CODE_IMPACT_GRAPH_ERROR_CODES.ANALYSIS_NOT_FOUND,
      );
      expect(problem.status).toBe(404);
    }
    expect(resolveForConnection).not.toHaveBeenCalled();
    expect(downloadArchive).not.toHaveBeenCalled();
  });

  it("refuses when the recorded connection is no longer the owner's ACTIVE connection to the repository", async () => {
    for (const changed of [
      connectionRow({ userId: "owner-2" }),
      connectionRow({ status: PrismaRepositoryConnectionStatus.REVOKED }),
      connectionRow({ repositoryFullName: "acme/other" }),
      null,
    ]) {
      connection = changed;
      const response = await archive(
        analysisId,
        CODE_IMPACT_ARCHIVE_SIDES.TARGET,
      );
      expect(response.status).toBe(404);
      expect(problemBody(response)).toMatchObject({
        code: CODE_IMPACT_GRAPH_ERROR_CODES.ARCHIVE_UNAVAILABLE,
        status: 404,
      });
    }
    expect(downloadArchive).not.toHaveBeenCalled();
  });

  it("maps a provider failure to the shared 502 problem and always releases the credential lease", async () => {
    const dispose = jest.fn();
    resolveForConnection.mockResolvedValue({ credentialVersion: 1, dispose });
    downloadArchive.mockRejectedValue(new Error("socket hang up"));
    const response = await archive(analysisId, CODE_IMPACT_ARCHIVE_SIDES.BASE);
    expect(response.status).toBe(502);
    expect(problemBody(response)).toMatchObject({
      code: GITHUB_INTEGRATION_ERROR_CODES.snapshotRetrievalFailed,
      status: 502,
    });
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("serves no source once the analysis is completed", async () => {
    await service.recordResult({
      analysisId,
      correlationId: "corr-w",
      body: {
        ownerId: OWNER,
        outcome: CODE_IMPACT_GRAPH_OUTCOMES.FAILED,
        failureCode: CODE_IMPACT_GRAPH_FAILURE_CODES.HYDRATION_FAILED,
      },
    });
    const response = await archive(analysisId, CODE_IMPACT_ARCHIVE_SIDES.BASE);
    expect(response.status).toBe(409);
    expect(problemBody(response).code).toBe(
      CODE_IMPACT_GRAPH_ERROR_CODES.ANALYSIS_ALREADY_COMPLETED,
    );
    expect(downloadArchive).not.toHaveBeenCalled();
  });

  it("enforces the worker key on the archive read", async () => {
    for (const response of [
      await archive(analysisId, CODE_IMPACT_ARCHIVE_SIDES.BASE, OWNER, null),
      await archive(
        analysisId,
        CODE_IMPACT_ARCHIVE_SIDES.BASE,
        OWNER,
        "wrong-key",
      ),
    ]) {
      expect(response.status).toBe(401);
      expect(problemBody(response).status).toBe(401);
    }
    expect(downloadArchive).not.toHaveBeenCalled();
  });

  const post = (id: string, body: unknown, key: string | null = workerKey) => {
    const call = httpRequest(app).post(
      `/internal/code-impact-analyses/${id}/result`,
    );
    return (key ? call.set("x-worker-api-key", key) : call).send(
      body as object,
    );
  };

  it("stores a completed result and answers with the success envelope", async () => {
    const response = await post(analysisId, {
      ownerId: OWNER,
      outcome: CODE_IMPACT_GRAPH_OUTCOMES.COMPLETED,
      graphIdentity: "graphify:base:target",
      result: {
        status: CODE_IMPACT_GRAPH_RESULT_STATUSES.RESOLVED,
        affectedFiles: [{ path: "src/a.ts" }],
        unresolvedFiles: [],
        truncated: false,
        digest: `sha256:${"e".repeat(64)}`,
      },
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      ok: true,
      data: {
        analysisId,
        status: GRAPH_IMPACT_STATUSES.RESOLVED,
        failureCode: null,
      },
    });
    expect(fakes.rows.get(analysisId)).toMatchObject({
      status: CODE_IMPACT_ANALYSIS_STATUSES.RESOLVED,
      graphIdentity: "graphify:base:target",
    });
  });

  it("stores a FAILED run as UNRESOLVED", async () => {
    const response = await post(analysisId, {
      ownerId: OWNER,
      outcome: CODE_IMPACT_GRAPH_OUTCOMES.FAILED,
      failureCode: CODE_IMPACT_GRAPH_FAILURE_CODES.GRAPH_EXTRACTION_FAILED,
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      ok: true,
      data: {
        status: GRAPH_IMPACT_STATUSES.UNRESOLVED,
        failureCode: CODE_IMPACT_GRAPH_FAILURE_CODES.GRAPH_EXTRACTION_FAILED,
      },
    });
    expect(fakes.rows.get(analysisId)?.status).toBe(
      CODE_IMPACT_ANALYSIS_STATUSES.UNRESOLVED,
    );
  });

  it("rejects a schema-invalid result with a 422 problem whose status matches", async () => {
    const response = await post(analysisId, {
      ownerId: OWNER,
      outcome: CODE_IMPACT_GRAPH_OUTCOMES.COMPLETED,
      graphIdentity: null,
      result: { status: "MAYBE", affectedFiles: "all", digest: "x" },
    });

    expect(response.status).toBe(422);
    const problem = problemBody(response);
    expect(problem.code).toBe(CODE_IMPACT_GRAPH_ERROR_CODES.REQUEST_INVALID);
    expect(problem.status).toBe(422);
    expect(fakes.rows.get(analysisId)?.status).toBe(
      CODE_IMPACT_ANALYSIS_STATUSES.REQUESTED,
    );
  });

  it("answers 404 for an unknown or another owner's analysis", async () => {
    const failed = {
      outcome: CODE_IMPACT_GRAPH_OUTCOMES.FAILED,
      failureCode: CODE_IMPACT_GRAPH_FAILURE_CODES.HYDRATION_FAILED,
    };
    for (const response of [
      await post("11111111-1111-4111-8111-111111111111", {
        ownerId: OWNER,
        ...failed,
      }),
      await post(analysisId, { ownerId: "owner-2", ...failed }),
      await post("not-a-uuid", { ownerId: OWNER, ...failed }),
    ]) {
      expect(response.status).toBe(404);
      const problem = problemBody(response);
      expect(problem.code).toBe(
        CODE_IMPACT_GRAPH_ERROR_CODES.ANALYSIS_NOT_FOUND,
      );
      expect(problem.status).toBe(404);
    }
    expect(fakes.rows.get(analysisId)?.status).toBe(
      CODE_IMPACT_ANALYSIS_STATUSES.REQUESTED,
    );
  });

  it("enforces the worker key before touching the analysis", async () => {
    const body = {
      ownerId: OWNER,
      outcome: CODE_IMPACT_GRAPH_OUTCOMES.FAILED,
      failureCode: CODE_IMPACT_GRAPH_FAILURE_CODES.HYDRATION_FAILED,
    };
    for (const response of [
      await post(analysisId, body, null),
      await post(analysisId, body, "wrong-key"),
    ]) {
      expect(response.status).toBe(401);
      expect(problemBody(response).code).toBe(AUTH_ERROR_CODES.sessionInvalid);
      expect(problemBody(response).status).toBe(401);
    }
    expect(fakes.rows.get(analysisId)?.status).toBe(
      CODE_IMPACT_ANALYSIS_STATUSES.REQUESTED,
    );
  });
});
