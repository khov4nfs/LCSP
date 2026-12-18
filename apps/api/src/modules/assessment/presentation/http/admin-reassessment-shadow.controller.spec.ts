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
import {
  HttpStatus,
  type ExecutionContext,
  type INestApplication,
} from "@nestjs/common";
import { Test } from "@nestjs/testing";
import supertest from "supertest";
import { AUTH_USER_ROLES, type AuthUserRole } from "@lcsp/contracts/auth";
import {
  shadowMetricsSchema,
  type ShadowMetrics,
} from "@lcsp/contracts/assessment-domain";
import { HttpExceptionFilter } from "../../../../platform/http/filters/http-exception.filter.js";
import {
  RBAC_METADATA_KEY,
  type RbacMetadata,
} from "../../../../platform/rbac/decorators/rbac-metadata.js";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { ReassessmentShadowService } from "../../application/services/reassessment-shadow.service.js";
import { AdminReassessmentShadowController } from "./admin-reassessment-shadow.controller.js";

const emptyMetrics: ShadowMetrics = {
  shadowComparisons: 0,
  wouldReuseRules: 0,
  match: 0,
  mismatch: 0,
  notComparable: 0,
  unresolved: 0,
  incorrectReuseCount: 0,
  decisionAccuracy: null,
  conservativeFallbackRate: null,
  rulesWouldReuseFraction: null,
  observedReassessments: 0,
  observedPlanRules: 0,
  byCodeVerdict: [],
  generatedAt: "2026-12-18T00:00:00.000Z",
};

describe("AdminReassessmentShadowController", () => {
  let app: INestApplication<Server>;
  let currentRole: AuthUserRole = AUTH_USER_ROLES.customer;
  const getMetrics = jest
    .fn<ReassessmentShadowService["getMetrics"]>()
    .mockResolvedValue(emptyMetrics);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminReassessmentShadowController],
      providers: [
        { provide: ReassessmentShadowService, useValue: { getMetrics } },
      ],
    })
      .overrideGuard(RbacGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
          req.correlationId = "test-corr-id";
          req.rbacContext = {
            userId: "user-1",
            role: currentRole,
          } as unknown as AuthenticatedRequest["rbacContext"];
          const metadata = (Reflect.getMetadata(
            RBAC_METADATA_KEY,
            context.getHandler(),
          ) || Reflect.getMetadata(RBAC_METADATA_KEY, context.getClass())) as
            RbacMetadata | undefined;
          return !(
            metadata &&
            metadata.type === "roles" &&
            !metadata.roles.includes(currentRole)
          );
        },
      })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    currentRole = AUTH_USER_ROLES.customer;
    jest.clearAllMocks();
  });

  it("serves the metrics to an admin inside the success envelope, with zeros and nulls when empty", async () => {
    currentRole = AUTH_USER_ROLES.admin;

    const res = await supertest(app.getHttpServer())
      .get("/admin/reassessments/shadow-metrics")
      .expect(HttpStatus.OK);

    const body = res.body as { ok: boolean; data: unknown };
    expect(body).toEqual({ ok: true, data: emptyMetrics });
    expect(shadowMetricsSchema.safeParse(body.data).success).toBe(true);
    expect(getMetrics).toHaveBeenCalledTimes(1);
  });

  it("rejects a customer with 403 and never reads the metrics", async () => {
    currentRole = AUTH_USER_ROLES.customer;

    await supertest(app.getHttpServer())
      .get("/admin/reassessments/shadow-metrics")
      .expect(HttpStatus.FORBIDDEN);

    expect(getMetrics).not.toHaveBeenCalled();
  });

  it("is declared admin-only at the route", () => {
    const handler: unknown = Object.getOwnPropertyDescriptor(
      AdminReassessmentShadowController.prototype,
      "shadowMetrics",
    )?.value;
    const metadata = Reflect.getMetadata(
      RBAC_METADATA_KEY,
      handler as object,
    ) as RbacMetadata | undefined;
    expect(metadata).toMatchObject({
      type: "roles",
      roles: [AUTH_USER_ROLES.admin],
    });
  });
});
