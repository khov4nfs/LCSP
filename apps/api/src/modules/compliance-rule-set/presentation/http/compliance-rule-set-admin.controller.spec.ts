import { RuleCatalogGroupsService } from "../../infrastructure/persistence/rule-catalog-groups.service.js";
import { ResumeRuleSetPreparationCommand } from "../../application/commands/resume-rule-set-preparation/resume-rule-set-preparation.command.js";
import type { Server } from "node:http";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { AUTH_ERROR_CODES, AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { REVIEW_DECISIONS } from "@lcsp/contracts/assessment-domain";
import { AGENT_EXECUTION_STATES } from "@lcsp/contracts/assessment";
import { LEGAL_RULE_CATALOG_ERRORS } from "@lcsp/contracts/legal-rule-catalog";
import { LEGAL_DOCUMENT_NODE_TYPES } from "@lcsp/contracts/legal-source";
import {
  COMPLIANCE_RULE_SET_ERROR_CODES,
  PREPARATION_SOURCE_CONTENT_AVAILABILITY,
  RULE_SET_REACTIVATION_REASONS,
} from "@lcsp/contracts/compliance-rule-set";
import type { INestApplication } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { CommandBus, QueryBus } from "@nestjs/cqrs";
import { Test } from "@nestjs/testing";
import supertest from "supertest";
import { Session } from "../../../auth/domain/entities/session.entity.js";
import { User } from "../../../auth/domain/entities/user.entity.js";
import type { RbacContextLoader } from "../../../../platform/rbac/rbac-context.loader.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { CancelRuleSetPreparationCommand } from "../../application/commands/cancel-rule-set-preparation/cancel-rule-set-preparation.command.js";
import { RetryRuleSetPreparationCommand } from "../../application/commands/retry-rule-set-preparation/retry-rule-set-preparation.command.js";
import { ComplianceRuleSetAdminController } from "./compliance-rule-set-admin.controller.js";
import { PreparationSourceAnalysisReadService } from "../../infrastructure/persistence/preparation-source-analysis-read.service.js";
import { PreparationGeneratedCatalogReadService } from "../../infrastructure/persistence/preparation-generated-catalog-read.service.js";
import { ReactivateComplianceRuleSetCommand } from "../../application/commands/reactivate-compliance-rule-set/reactivate-compliance-rule-set.command.js";
import { AssessmentRuleLineageService } from "../../application/services/assessment-rule-lineage.service.js";

describe("Admin preparation HTTP authorization and command boundary", () => {
  let app: INestApplication<Server>;
  const listForPair = jest
    .fn<AssessmentRuleLineageService["listForPair"]>()
    .mockResolvedValue([]);
  const review = jest
    .fn<AssessmentRuleLineageService["review"]>()
    .mockResolvedValue([]);
  const listSourceUnits = jest.fn(
    (runId: string, request: unknown, correlationId: string) => {
      void runId;
      void request;
      void correlationId;
      return Promise.resolve({ units: [] as unknown[] });
    },
  );
  const readSourceContent = jest
    .fn<
      (
        runId: string,
        sourceNodeId: string,
        request: unknown,
        correlationId: string,
      ) => Promise<unknown>
    >()
    .mockResolvedValue({
      preparationRunId: "31e042e8-6b91-4bfd-8853-108bb4436efd",
      inventoryRevision: 3,
      legalSourceVersionId: "5ae8f595-1ae6-44a4-b7c1-ef9d4da37598",
      materializationId: "a".repeat(64),
      sourceNodeId: "b".repeat(64),
      documentId: "document-1",
      nodeType: LEGAL_DOCUMENT_NODE_TYPES.ARTICLE,
      parentNodeId: null,
      structuralPath: "Document/Article 3",
      sourcePath: "source/document-1",
      ordinal: 3,
      label: "3",
      title: "3",
      pageStart: null,
      pageEnd: null,
      charStart: null,
      charEnd: null,
      ancestors: [],
      children: [],
      childrenTruncated: false,
      contentFingerprint: "c".repeat(64),
      contentLength: 0,
      availability: PREPARATION_SOURCE_CONTENT_AVAILABILITY.EMPTY,
      offset: 0,
      content: "",
      nextCursor: null,
      complete: true,
    });
  const execute = jest.fn<CommandBus["execute"]>().mockResolvedValue({
    preparationRunId: "31e042e8-6b91-4bfd-8853-108bb4436efd",
    legalSourceVersionId: "5ae8f595-1ae6-44a4-b7c1-ef9d4da37598",
    executionState: AGENT_EXECUTION_STATES.QUEUED,
    ruleSetVersionId: null,
  });
  beforeAll(async () => {
    const loader = {
      load: (token: string) =>
        Promise.resolve({
          ok: true,
          session: Session.rehydrate({
            id: "session",
            userId: "owner-admin",
            tokenHash: "test-hash",
            expiresAt: Date.now() + 60_000,
          }),
          user: User.rehydrate({
            id: "owner-admin",
            email: "admin@example.test",
            passwordHash: "test-hash",
            emailVerified: true,
            failedLoginCount: 0,
            role:
              token === "admin"
                ? AUTH_USER_ROLES.admin
                : AUTH_USER_ROLES.customer,
          }),
        }),
    } as unknown as RbacContextLoader;
    const guard = new RbacGuard(new Reflector(), loader, {
      append: async () => {},
    });
    const module = await Test.createTestingModule({
      controllers: [ComplianceRuleSetAdminController],
      providers: [
        {
          provide: RuleCatalogGroupsService,
          useValue: { get: jest.fn(), submit: jest.fn(), approve: jest.fn() },
        },
        { provide: CommandBus, useValue: { execute } },
        { provide: QueryBus, useValue: { execute: jest.fn() } },
        {
          provide: AssessmentRuleLineageService,
          useValue: { listForPair, review },
        },
        {
          provide: PreparationSourceAnalysisReadService,
          useValue: {
            list: listSourceUnits,
            detail: jest.fn(),
            content: readSourceContent,
          },
        },
        {
          provide: PreparationGeneratedCatalogReadService,
          useValue: { list: jest.fn() },
        },
      ],
    })
      .overrideGuard(RbacGuard)
      .useValue(guard)
      .compile();
    app = module.createNestApplication();
    await app.init();
  });
  beforeEach(() => {
    execute.mockClear();
    listSourceUnits.mockClear();
    listForPair.mockClear();
    review.mockClear();
  });
  afterAll(async () => {
    await app.close();
  });

  it("limits rule lineage and review to admins and validates selectors at HTTP ingress", async () => {
    const baseRuleSetVersionId = "31e042e8-6b91-4bfd-8853-108bb4436efd";
    const target = "5ae8f595-1ae6-44a4-b7c1-ef9d4da37598";
    const path = "/admin/compliance-rule-sets/" + target + "/lineage";
    const request = {
      baseRuleSetVersionId,
      groupId: "group",
      edgeKey: null,
      decision: REVIEW_DECISIONS.VERIFY,
    };
    const client = supertest(app.getHttpServer());
    await client
      .get(path)
      .query({ baseRuleSetVersionId })
      .set("Authorization", "Bearer customer")
      .expect(403);
    await client
      .post(path + "/review")
      .set("Authorization", "Bearer customer")
      .send(request)
      .expect(403);
    expect(listForPair).not.toHaveBeenCalled();
    expect(review).not.toHaveBeenCalled();
    await client
      .get(path)
      .query({ baseRuleSetVersionId })
      .set("Authorization", "Bearer admin")
      .expect(200, { ok: true, data: [] });
    await client
      .post(path + "/review")
      .set("Authorization", "Bearer admin")
      .send({ ...request, edgeKey: "unexpected" })
      .expect(400);
    expect(review).not.toHaveBeenCalled();
    await client
      .post(path + "/review")
      .set("Authorization", "Bearer admin")
      .send(request)
      .expect(200, { ok: true, data: [] });
    expect(review).toHaveBeenCalledWith(
      expect.objectContaining({
        targetRuleSetVersionId: target,
        adminId: "owner-admin",
        request,
      }),
    );
  });

  it("ADMIN cannot implicitly start a source-wide workload without canonical rule selection", async () => {
    const response = await supertest(app.getHttpServer())
      .post("/admin/compliance-rule-sets/prepare")
      .set("Authorization", "Bearer admin")
      .expect(422);
    expect(response.body).toMatchObject({
      ok: false,
      problem: { code: LEGAL_RULE_CATALOG_ERRORS.EMPTY, status: 422 },
    });
    expect(execute).not.toHaveBeenCalled();
  });
  it("non-admin receives canonical 403 and cannot dispatch preparation", async () => {
    const response = await supertest(app.getHttpServer())
      .post("/admin/compliance-rule-sets/prepare")
      .set("Authorization", "Bearer customer")
      .expect(403);
    expect(response.body).toMatchObject({
      ok: false,
      problem: { code: AUTH_ERROR_CODES.rbacDenied, status: 403 },
    });
    expect(execute).not.toHaveBeenCalled();
  });
  it("requires authentication", async () => {
    await supertest(app.getHttpServer())
      .post("/admin/compliance-rule-sets/prepare")
      .expect(401);
    expect(execute).not.toHaveBeenCalled();
  });

  it("serves the pinned source-unit read to Admin and rejects non-Admin access", async () => {
    const runId = "31e042e8-6b91-4bfd-8853-108bb4436efd";
    const response = await supertest(app.getHttpServer())
      .get(
        `/admin/compliance-rule-sets/preparations/${runId}/source-units?inventoryRevision=3&limit=20`,
      )
      .set("Authorization", "Bearer admin")
      .expect(200);
    expect(response.body).toMatchObject({ ok: true, data: { units: [] } });
    expect(listSourceUnits).toHaveBeenCalledWith(
      runId,
      expect.objectContaining({ inventoryRevision: 3, limit: 20 }),
      expect.any(String),
    );

    await supertest(app.getHttpServer())
      .get(
        `/admin/compliance-rule-sets/preparations/${runId}/source-units?inventoryRevision=3`,
      )
      .set("Authorization", "Bearer customer")
      .expect(403);
  });

  it("rejects invalid Source Analysis query values", async () => {
    await supertest(app.getHttpServer())
      .get(
        "/admin/compliance-rule-sets/preparations/31e042e8-6b91-4bfd-8853-108bb4436efd/source-units?inventoryRevision=0&limit=101",
      )
      .set("Authorization", "Bearer admin")
      .expect(400);
    expect(listSourceUnits).not.toHaveBeenCalled();
  });

  it("serves bounded pinned source content to Admin and rejects invalid continuation or non-Admin access", async () => {
    const runId = "31e042e8-6b91-4bfd-8853-108bb4436efd";
    const sourceNodeId = "b".repeat(64);
    const response = await supertest(app.getHttpServer())
      .get(
        `/admin/compliance-rule-sets/preparations/${runId}/source-units/${sourceNodeId}/content?inventoryRevision=3&limit=256`,
      )
      .set("Authorization", "Bearer admin")
      .expect(200);
    expect(response.body).toMatchObject({
      ok: true,
      data: {
        preparationRunId: runId,
        inventoryRevision: 3,
        sourceNodeId,
        availability: PREPARATION_SOURCE_CONTENT_AVAILABILITY.EMPTY,
      },
    });
    expect(readSourceContent).toHaveBeenCalledWith(
      runId,
      sourceNodeId,
      expect.objectContaining({ inventoryRevision: 3, limit: 256 }),
      expect.any(String),
    );

    await supertest(app.getHttpServer())
      .get(
        `/admin/compliance-rule-sets/preparations/${runId}/source-units/${sourceNodeId}/content?inventoryRevision=3&cursor=&limit=256`,
      )
      .set("Authorization", "Bearer admin")
      .expect(400);
    expect(readSourceContent).toHaveBeenCalledTimes(1);

    await supertest(app.getHttpServer())
      .get(
        `/admin/compliance-rule-sets/preparations/${runId}/source-units/${sourceNodeId}/content?inventoryRevision=3&limit=256`,
      )
      .set("Authorization", "Bearer customer")
      .expect(403);
    expect(readSourceContent).toHaveBeenCalledTimes(1);
  });

  it("ADMIN resumes the same preparation through the canonical envelope", async () => {
    const id = "31e042e8-6b91-4bfd-8853-108bb4436efd";
    const response = await supertest(app.getHttpServer())
      .post(`/admin/compliance-rule-sets/preparations/${id}/resume`)
      .set("Authorization", "Bearer admin")
      .expect(202);
    expect(response.body).toMatchObject({
      ok: true,
      data: { preparationRunId: id },
    });
    expect(execute.mock.calls[0][0]).toBeInstanceOf(
      ResumeRuleSetPreparationCommand,
    );
    expect(execute.mock.calls[0][0]).toMatchObject({
      preparationRunId: id,
      requestedBy: "owner-admin",
    });
  });
  it.each(["customer", null])(
    "non-admin %s cannot resume a preparation",
    async (actor) => {
      const request = supertest(app.getHttpServer()).post(
        "/admin/compliance-rule-sets/preparations/31e042e8-6b91-4bfd-8853-108bb4436efd/resume",
      );
      if (actor) request.set("Authorization", `Bearer ${actor}`);
      await request.expect(actor ? 403 : 401);
      expect(execute).not.toHaveBeenCalled();
    },
  );

  const target = "30f83523-f8a4-40d9-ab8f-3c4e878d8c60";
  const reactivation = {
    expectedActiveRuleSetVersionId: "43eaa343-9fbe-40ef-a6a9-935249bbcb1e",
    idempotencyKey: "test-reactivation",
    reason: RULE_SET_REACTIVATION_REASONS.SEMANTIC_AUTHORITY_CONTAINMENT,
  };
  it("ADMIN dispatches explicit reactivation with authenticated actor", async () => {
    await supertest(app.getHttpServer())
      .post(`/admin/compliance-rule-sets/${target}/reactivate`)
      .set("Authorization", "Bearer admin")
      .send(reactivation)
      .expect(200);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0]).toBeInstanceOf(
      ReactivateComplianceRuleSetCommand,
    );
    expect(execute.mock.calls[0][0]).toMatchObject({
      targetRuleSetVersionId: target,
      actorId: "owner-admin",
      request: reactivation,
    });
  });
  it("customer cannot reactivate", async () => {
    await supertest(app.getHttpServer())
      .post(`/admin/compliance-rule-sets/${target}/reactivate`)
      .set("Authorization", "Bearer customer")
      .send(reactivation)
      .expect(403);
    expect(execute).not.toHaveBeenCalled();
  });
  it("missing actor cannot reactivate", async () => {
    await supertest(app.getHttpServer())
      .post(`/admin/compliance-rule-sets/${target}/reactivate`)
      .send(reactivation)
      .expect(401);
    expect(execute).not.toHaveBeenCalled();
  });
  it.each([
    { ...reactivation, expectedActiveRuleSetVersionId: "bad" },
    { ...reactivation, status: "ACTIVE" },
    { ...reactivation, actorId: "attacker" },
  ])(
    "rejects malformed or generic status/actor mutation input %#",
    async (body) => {
      await supertest(app.getHttpServer())
        .post(`/admin/compliance-rule-sets/${target}/reactivate`)
        .set("Authorization", "Bearer admin")
        .send(body)
        .expect(400);
      expect(execute).not.toHaveBeenCalled();
    },
  );
  it("rejects caller-selected source, identity or generated content", async () => {
    const response = await supertest(app.getHttpServer())
      .post("/admin/compliance-rule-sets/prepare")
      .set("Authorization", "Bearer admin")
      .send({
        legalSourceVersionId: "fixture",
        requestedBy: "attacker",
        packet: {},
      })
      .expect(400);
    expect(response.body).toMatchObject({
      ok: false,
      problem: {
        code: COMPLIANCE_RULE_SET_ERROR_CODES.submitRequestInvalid,
        status: 400,
      },
    });
    expect(execute).not.toHaveBeenCalled();
  });
  it("Retry still dispatches the existing canonical retry command", async () => {
    const id = "31e042e8-6b91-4bfd-8853-108bb4436efd";
    await supertest(app.getHttpServer())
      .post(`/admin/compliance-rule-sets/preparations/${id}/retries`)
      .set("Authorization", "Bearer admin")
      .expect(202);
    const dispatched = execute.mock
      .calls[0][0] as RetryRuleSetPreparationCommand;
    expect(dispatched).toBeInstanceOf(RetryRuleSetPreparationCommand);
    expect(dispatched.preparationRunId).toBe(id);
  });

  it("ADMIN cancels by canonical preparation ID without supplying runtime identity", async () => {
    const id = "31e042e8-6b91-4bfd-8853-108bb4436efd";
    await supertest(app.getHttpServer())
      .post(`/admin/compliance-rule-sets/preparations/${id}/cancel`)
      .set("Authorization", "Bearer admin")
      .expect(202);
    const dispatched = execute.mock
      .calls[0][0] as CancelRuleSetPreparationCommand;
    expect(dispatched).toBeInstanceOf(CancelRuleSetPreparationCommand);
    expect(dispatched.preparationRunId).toBe(id);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("non-admin cannot cancel a preparation", async () => {
    const id = "31e042e8-6b91-4bfd-8853-108bb4436efd";
    const response = await supertest(app.getHttpServer())
      .post(`/admin/compliance-rule-sets/preparations/${id}/cancel`)
      .set("Authorization", "Bearer customer")
      .expect(403);
    expect(response.body).toMatchObject({
      ok: false,
      problem: { code: AUTH_ERROR_CODES.rbacDenied, status: 403 },
    });
    expect(execute).not.toHaveBeenCalled();
  });
});
