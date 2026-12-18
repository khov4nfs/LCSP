import "reflect-metadata";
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
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  COMPLIANCE_EXECUTION_POLICIES,
  COMPLIANCE_MONITORING_ACTIONS,
  COMPLIANCE_MONITORING_ERROR_CODES,
} from "@lcsp/contracts/compliance-monitoring";
import {
  HttpStatus,
  type ExecutionContext,
  type INestApplication,
} from "@nestjs/common";
import { CommandBus, QueryBus } from "@nestjs/cqrs";
import { Test } from "@nestjs/testing";
import supertest from "supertest";

import { HttpExceptionFilter } from "../../../../platform/http/filters/http-exception.filter.js";
import { RBAC_ACTIONS_METADATA_KEY } from "../../../../platform/rbac/decorators/require-actions.decorator.js";
import {
  RBAC_METADATA_KEY,
  type RbacMetadata,
} from "../../../../platform/rbac/decorators/rbac-metadata.js";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { ApproveChangeEventCommand } from "../../application/commands/approve-change-event/approve-change-event.command.js";
import { DismissChangeEventCommand } from "../../application/commands/dismiss-change-event/dismiss-change-event.command.js";
import { CreateComplianceMonitorCommand } from "../../application/commands/create-compliance-monitor/create-compliance-monitor.command.js";
import { PauseComplianceMonitorCommand } from "../../application/commands/pause-compliance-monitor/pause-compliance-monitor.command.js";
import { UpdateComplianceMonitorCommand } from "../../application/commands/update-compliance-monitor/update-compliance-monitor.command.js";
import { ListChangeEventsQuery } from "../../application/queries/list-change-events/list-change-events.query.js";
import { ListComplianceMonitorsQuery } from "../../application/queries/list-compliance-monitors/list-compliance-monitors.query.js";
import { monitoringProblem } from "../../application/shared/monitor-problems.js";
import { ComplianceMonitorController } from "./compliance-monitor.controller.js";

const BASELINE = "11111111-1111-4111-8111-111111111111";
const MONITOR = "22222222-2222-4222-8222-222222222222";

describe("ComplianceMonitorController", () => {
  let app: INestApplication<Server>;
  const commandExecute = jest.fn<(command: unknown) => Promise<unknown>>();
  const queryExecute = jest.fn<(query: unknown) => Promise<unknown>>();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ComplianceMonitorController],
      providers: [
        { provide: CommandBus, useValue: { execute: commandExecute } },
        { provide: QueryBus, useValue: { execute: queryExecute } },
      ],
    })
      .overrideGuard(RbacGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
          req.correlationId = "test-corr-id";
          req.rbacContext = {
            userId: "session-owner",
            role: AUTH_USER_ROLES.customer,
          } as unknown as AuthenticatedRequest["rbacContext"];
          return true;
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
    jest.resetAllMocks();
  });

  it("is routed under compliance-monitors, behind the RBAC guard, the customer role and the manage action", () => {
    expect(Reflect.getMetadata("path", ComplianceMonitorController)).toBe(
      "compliance-monitors",
    );
    expect(
      Reflect.getMetadata("__guards__", ComplianceMonitorController),
    ).toContain(RbacGuard);
    expect(
      Reflect.getMetadata(RBAC_METADATA_KEY, ComplianceMonitorController) as
        RbacMetadata | undefined,
    ).toMatchObject({ type: "roles", roles: [AUTH_USER_ROLES.customer] });
    expect(
      Reflect.getMetadata(
        RBAC_ACTIONS_METADATA_KEY,
        ComplianceMonitorController,
      ),
    ).toEqual([COMPLIANCE_MONITORING_ACTIONS.manage]);
  });

  it("creates a monitor for the session owner and answers inside the success envelope", async () => {
    commandExecute.mockResolvedValue({ id: MONITOR });

    const res = await supertest(app.getHttpServer())
      .post("/compliance-monitors")
      .send({ baselineAssessmentId: BASELINE })
      .expect(HttpStatus.CREATED);

    expect(res.body).toEqual({ ok: true, data: { id: MONITOR } });
    const command = commandExecute.mock
      .calls[0][0] as CreateComplianceMonitorCommand;
    expect(command).toBeInstanceOf(CreateComplianceMonitorCommand);
    expect(command.ownerId).toBe("session-owner");
    expect(command.input).toMatchObject({
      baselineAssessmentId: BASELINE,
      executionPolicy: COMPLIANCE_EXECUTION_POLICIES.NOTIFY_ONLY,
    });
    expect(command.correlationId).toBe("test-corr-id");
  });

  it("rejects an owner supplied in the body as a validation problem with status 422", async () => {
    const res = await supertest(app.getHttpServer())
      .post("/compliance-monitors")
      .send({ baselineAssessmentId: BASELINE, ownerId: "attacker" })
      .expect(HttpStatus.UNPROCESSABLE_ENTITY);

    const body = res.body as {
      ok: boolean;
      problem: { code: string; status: number };
    };
    expect(body.ok).toBe(false);
    expect(body.problem.code).toBe(
      COMPLIANCE_MONITORING_ERROR_CODES.REQUEST_INVALID,
    );
    expect(body.problem.status).toBe(422);
    expect(commandExecute).not.toHaveBeenCalled();
  });

  it("answers a handler failure with an HTTP status equal to problem.status", async () => {
    commandExecute.mockRejectedValue(
      monitoringProblem(
        COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_ALREADY_EXISTS,
        "test-corr-id",
      ),
    );

    const res = await supertest(app.getHttpServer())
      .post("/compliance-monitors")
      .send({ baselineAssessmentId: BASELINE })
      .expect(HttpStatus.CONFLICT);

    const body = res.body as {
      ok: boolean;
      problem: { code: string; status: number; correlationId: string };
    };
    expect(body.ok).toBe(false);
    expect(body.problem).toMatchObject({
      code: COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_ALREADY_EXISTS,
      status: 409,
      correlationId: "test-corr-id",
    });
  });

  it("updates with a client supplied updatedAt and refuses a body without one", async () => {
    commandExecute.mockResolvedValue({ id: MONITOR });
    await supertest(app.getHttpServer())
      .patch(`/compliance-monitors/${MONITOR}`)
      .send({ monitorGitChanges: false })
      .expect(HttpStatus.UNPROCESSABLE_ENTITY);
    expect(commandExecute).not.toHaveBeenCalled();

    await supertest(app.getHttpServer())
      .patch(`/compliance-monitors/${MONITOR}`)
      .send({
        updatedAt: "2026-12-18T00:00:00.000Z",
        monitorGitChanges: false,
      })
      .expect(HttpStatus.OK);
    const command = commandExecute.mock
      .calls[0][0] as UpdateComplianceMonitorCommand;
    expect(command.ownerId).toBe("session-owner");
    expect(command.monitorId).toBe(MONITOR);
  });

  it("pauses through the command bus with HTTP 200", async () => {
    commandExecute.mockResolvedValue({ id: MONITOR, enabled: false });
    const res = await supertest(app.getHttpServer())
      .post(`/compliance-monitors/${MONITOR}/pause`)
      .expect(HttpStatus.OK);
    expect(res.body).toEqual({
      ok: true,
      data: { id: MONITOR, enabled: false },
    });
    expect(commandExecute.mock.calls[0][0]).toBeInstanceOf(
      PauseComplianceMonitorCommand,
    );
  });

  it("approves an event for the session owner with customer-supplied acknowledgements only", async () => {
    const eventId = "33333333-3333-4333-8333-333333333333";
    commandExecute.mockResolvedValue({ eventId, reassessmentId: "r-1" });

    const res = await supertest(app.getHttpServer())
      .post(`/compliance-monitors/${MONITOR}/events/${eventId}/approve`)
      .send({ acknowledgedReviewRuleIds: ["rule-1"] })
      .expect(HttpStatus.OK);

    expect(res.body).toEqual({
      ok: true,
      data: { eventId, reassessmentId: "r-1" },
    });
    const command = commandExecute.mock
      .calls[0][0] as ApproveChangeEventCommand;
    expect(command).toBeInstanceOf(ApproveChangeEventCommand);
    expect(command.ownerId).toBe("session-owner");
    expect(command.monitorId).toBe(MONITOR);
    expect(command.eventId).toBe(eventId);
    expect(command.body).toEqual({
      acknowledgedUnmappedRuleIds: [],
      acknowledgedReviewRuleIds: ["rule-1"],
    });
    expect(command.correlationId).toBe("test-corr-id");
  });

  it("rejects an owner in the approval body and answers a not-approvable event with 409", async () => {
    const eventId = "33333333-3333-4333-8333-333333333333";
    await supertest(app.getHttpServer())
      .post(`/compliance-monitors/${MONITOR}/events/${eventId}/approve`)
      .send({ ownerId: "attacker" })
      .expect(HttpStatus.UNPROCESSABLE_ENTITY);
    expect(commandExecute).not.toHaveBeenCalled();

    commandExecute.mockRejectedValue(
      monitoringProblem(
        COMPLIANCE_MONITORING_ERROR_CODES.EVENT_NOT_APPROVABLE,
        "test-corr-id",
      ),
    );
    const res = await supertest(app.getHttpServer())
      .post(`/compliance-monitors/${MONITOR}/events/${eventId}/approve`)
      .send({})
      .expect(HttpStatus.CONFLICT);
    const body = res.body as {
      ok: boolean;
      problem: { code: string; status: number };
    };
    expect(body.ok).toBe(false);
    expect(body.problem).toMatchObject({
      code: COMPLIANCE_MONITORING_ERROR_CODES.EVENT_NOT_APPROVABLE,
      status: 409,
    });
  });

  it("dismisses an event through the command bus and rejects malformed ids", async () => {
    const eventId = "33333333-3333-4333-8333-333333333333";
    commandExecute.mockResolvedValue({ id: eventId, state: "DISMISSED" });
    const res = await supertest(app.getHttpServer())
      .post(`/compliance-monitors/${MONITOR}/events/${eventId}/dismiss`)
      .expect(HttpStatus.OK);
    expect(res.body).toEqual({
      ok: true,
      data: { id: eventId, state: "DISMISSED" },
    });
    const command = commandExecute.mock
      .calls[0][0] as DismissChangeEventCommand;
    expect(command).toBeInstanceOf(DismissChangeEventCommand);
    expect(command.ownerId).toBe("session-owner");

    await supertest(app.getHttpServer())
      .post(`/compliance-monitors/${MONITOR}/events/nope/dismiss`)
      .expect(HttpStatus.UNPROCESSABLE_ENTITY);
  });

  it("rejects a malformed monitor id before dispatching", async () => {
    await supertest(app.getHttpServer())
      .post("/compliance-monitors/not-a-uuid/resume")
      .expect(HttpStatus.UNPROCESSABLE_ENTITY);
    expect(commandExecute).not.toHaveBeenCalled();
  });

  it("lists monitors and events for the session owner with validated paging", async () => {
    queryExecute.mockResolvedValue({
      items: [],
      total: 0,
      limit: 10,
      offset: 0,
    });

    await supertest(app.getHttpServer())
      .get(`/compliance-monitors?baselineAssessmentId=${BASELINE}&limit=10`)
      .expect(HttpStatus.OK);
    const list = queryExecute.mock.calls[0][0] as ListComplianceMonitorsQuery;
    expect(list.ownerId).toBe("session-owner");
    expect(list.filter).toEqual({
      baselineAssessmentId: BASELINE,
      limit: 10,
      offset: 0,
    });

    await supertest(app.getHttpServer())
      .get(`/compliance-monitors/${MONITOR}/events?state=READY`)
      .expect(HttpStatus.OK);
    const events = queryExecute.mock.calls[1][0] as ListChangeEventsQuery;
    expect(events.ownerId).toBe("session-owner");
    expect(events.monitorId).toBe(MONITOR);

    await supertest(app.getHttpServer())
      .get("/compliance-monitors?limit=100000")
      .expect(HttpStatus.UNPROCESSABLE_ENTITY);
  });
});
