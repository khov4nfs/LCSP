import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import {
  CODE_IMPACT_ANALYSIS_STATUSES,
  CODE_IMPACT_GRAPH_ERROR_CODES,
  CODE_IMPACT_GRAPH_FAILURE_CODES,
  CODE_IMPACT_GRAPH_OUTCOMES,
  CODE_IMPACT_GRAPH_RESULT_STATUSES,
  GRAPH_IMPACT_STATUSES,
} from "@lcsp/contracts/assessment-domain";
import { AUTH_ERROR_CODES } from "@lcsp/contracts/auth";

import {
  BASE_COMMIT,
  TARGET_COMMIT,
  codeImpactChangeSet,
  codeImpactGraphFakes,
  codeImpactPin,
} from "../../../../../test/support/code-impact-graph-fakes.js";
import { httpRequest, problemBody } from "../../../../../test/support/http.js";
import { HttpExceptionFilter } from "../../../../platform/http/index.js";
import { WorkerApiKeyGuard } from "../../../../platform/rbac/guards/worker-api-key.guard.js";
import { CodeImpactGraphService } from "../../application/services/code-impact-graph.service.js";
import { InternalCodeImpactController } from "./internal-code-impact.controller.js";

const workerKey = "release-synthetic-worker-key-for-code-impact-tests";
const OWNER = "owner-1";

describe("internal code impact result endpoint", () => {
  let app: INestApplication;
  let fakes: ReturnType<typeof codeImpactGraphFakes>;
  let service: CodeImpactGraphService;
  let analysisId: string;

  beforeEach(async () => {
    fakes = codeImpactGraphFakes();
    service = new CodeImpactGraphService(fakes.prisma, fakes.outbox);
    const module = await Test.createTestingModule({
      controllers: [InternalCodeImpactController],
      providers: [
        WorkerApiKeyGuard,
        { provide: CodeImpactGraphService, useValue: service },
        { provide: ConfigService, useValue: { get: () => workerKey } },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
    ({ analysisId } = await service.requestOrGet({
      ownerId: OWNER,
      changeSet: codeImpactChangeSet(),
      sourcePathPrefix: null,
      base: codeImpactPin(BASE_COMMIT, "base"),
      target: codeImpactPin(TARGET_COMMIT, "target"),
      correlationId: "corr-1",
    }));
  });
  afterEach(async () => app.close());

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
