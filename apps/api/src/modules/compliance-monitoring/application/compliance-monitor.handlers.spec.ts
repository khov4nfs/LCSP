import { describe, expect, it } from "@jest/globals";
import { ASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment";
import { ASSESSMENT_LIFECYCLE_STATES } from "@lcsp/contracts/assessment";
import {
  COMPLIANCE_EXECUTION_POLICIES,
  COMPLIANCE_FRESHNESS_REASONS,
  COMPLIANCE_FRESHNESS_STATUSES,
  COMPLIANCE_MONITOR_PAUSE_REASONS,
  COMPLIANCE_MONITOR_REPOSITORY_STATES,
  COMPLIANCE_MONITORING_ERROR_CODES,
  complianceMonitorSchema,
  createComplianceMonitorRequestSchema,
  type ComplianceMonitor,
  type CreateComplianceMonitorRequest,
} from "@lcsp/contracts/compliance-monitoring";
import type { HttpException } from "@nestjs/common";

import {
  fakeMonitoringPrisma,
  type FakeBaseline,
} from "../../../../test/support/compliance-monitoring-fakes.js";
import { CreateComplianceMonitorCommand } from "./commands/create-compliance-monitor/create-compliance-monitor.command.js";
import { CreateComplianceMonitorHandler } from "./commands/create-compliance-monitor/create-compliance-monitor.handler.js";
import { PauseComplianceMonitorCommand } from "./commands/pause-compliance-monitor/pause-compliance-monitor.command.js";
import { PauseComplianceMonitorHandler } from "./commands/pause-compliance-monitor/pause-compliance-monitor.handler.js";
import { ResumeComplianceMonitorCommand } from "./commands/resume-compliance-monitor/resume-compliance-monitor.command.js";
import { ResumeComplianceMonitorHandler } from "./commands/resume-compliance-monitor/resume-compliance-monitor.handler.js";
import { UpdateComplianceMonitorCommand } from "./commands/update-compliance-monitor/update-compliance-monitor.command.js";
import { UpdateComplianceMonitorHandler } from "./commands/update-compliance-monitor/update-compliance-monitor.handler.js";
import { FreshnessProjectorService } from "./services/freshness-projector.service.js";
import { GetComplianceMonitorHandler } from "./queries/get-compliance-monitor/get-compliance-monitor.handler.js";
import { GetComplianceMonitorQuery } from "./queries/get-compliance-monitor/get-compliance-monitor.query.js";
import { ListChangeEventsHandler } from "./queries/list-change-events/list-change-events.handler.js";
import { ListChangeEventsQuery } from "./queries/list-change-events/list-change-events.query.js";
import { ListComplianceMonitorsHandler } from "./queries/list-compliance-monitors/list-compliance-monitors.handler.js";
import { ListComplianceMonitorsQuery } from "./queries/list-compliance-monitors/list-compliance-monitors.query.js";

const OWNER = "owner-1";
const OTHER = "owner-2";
const BASELINE = "11111111-1111-4111-8111-111111111111";
const CID = "cid-1";
const BUDGET = { monthlyCreditCap: 500, maxConcurrentReassessments: 2 };

function baseline(overrides: Partial<FakeBaseline> = {}): FakeBaseline {
  return {
    id: BASELINE,
    ownerId: OWNER,
    lifecycleState: ASSESSMENT_LIFECYCLE_STATES.COMPLETE,
    repositories: [
      {
        repositoryKey: "web",
        connectionId: "conn-web",
        repositoryFullName: "acme/web",
        repositoryCommit: "A".repeat(40),
        branch: "main",
      },
      {
        repositoryKey: "api",
        connectionId: "conn-api",
        repositoryFullName: "acme/api",
        repositoryCommit: "b".repeat(40),
        branch: "release",
      },
    ],
    ...overrides,
  };
}

function harness(baselines: FakeBaseline[] = [baseline()]) {
  const fake = fakeMonitoringPrisma(baselines);
  const create = (
    request: Partial<CreateComplianceMonitorRequest> = {},
    ownerId = OWNER,
  ): Promise<ComplianceMonitor> =>
    new CreateComplianceMonitorHandler(fake.prisma).execute(
      new CreateComplianceMonitorCommand(
        ownerId,
        createComplianceMonitorRequestSchema.parse({
          baselineAssessmentId: BASELINE,
          ...request,
        }),
        CID,
      ),
    );
  return {
    ...fake,
    create,
    update: (
      monitorId: string,
      input: ConstructorParameters<typeof UpdateComplianceMonitorCommand>[2],
      ownerId = OWNER,
    ) =>
      new UpdateComplianceMonitorHandler(fake.prisma).execute(
        new UpdateComplianceMonitorCommand(ownerId, monitorId, input, CID),
      ),
    pause: (monitorId: string, ownerId = OWNER) =>
      new PauseComplianceMonitorHandler(fake.prisma).execute(
        new PauseComplianceMonitorCommand(ownerId, monitorId, CID),
      ),
    resume: (monitorId: string, ownerId = OWNER) =>
      new ResumeComplianceMonitorHandler(
        fake.prisma,
        new FreshnessProjectorService(),
      ).execute(new ResumeComplianceMonitorCommand(ownerId, monitorId, CID)),
    get: (monitorId: string, ownerId = OWNER) =>
      new GetComplianceMonitorHandler(fake.prisma).execute(
        new GetComplianceMonitorQuery(ownerId, monitorId, CID),
      ),
    list: (ownerId = OWNER) =>
      new ListComplianceMonitorsHandler(fake.prisma).execute(
        new ListComplianceMonitorsQuery(ownerId, { limit: 50, offset: 0 }),
      ),
    events: (monitorId: string, ownerId = OWNER) =>
      new ListChangeEventsHandler(fake.prisma).execute(
        new ListChangeEventsQuery(
          ownerId,
          monitorId,
          { limit: 50, offset: 0 },
          CID,
        ),
      ),
  };
}

/** Awaits a handler call that must fail and returns the HTTP status and the problem code of the failure. */
async function failure(
  work: Promise<unknown>,
): Promise<{ status: number; code: string; bodyStatus: number }> {
  try {
    await work;
  } catch (error: unknown) {
    const exception = error as HttpException;
    const body = exception.getResponse() as {
      ok: boolean;
      problem: { code: string; status: number };
    };
    expect(body.ok).toBe(false);
    return {
      status: exception.getStatus(),
      code: body.problem.code,
      bodyStatus: body.problem.status,
    };
  }
  throw new Error("expected the call to fail");
}

describe("CreateComplianceMonitorHandler", () => {
  it("creates a notify-only monitor with freshness CURRENT over every baseline repository", async () => {
    const { create } = harness();
    const monitor = await create();
    expect(complianceMonitorSchema.safeParse(monitor).success).toBe(true);
    expect(monitor).toMatchObject({
      baselineAssessmentId: BASELINE,
      executionPolicy: COMPLIANCE_EXECUTION_POLICIES.NOTIFY_ONLY,
      enabled: true,
      monitorGitChanges: true,
      monitorLegalChanges: true,
      budgetPolicy: null,
      autoReassessConsentedAt: null,
      pausedReason: null,
      legalScopePolicy: {
        trackRuleSetActivation: true,
        trackEffectDates: true,
      },
      freshness: {
        status: COMPLIANCE_FRESHNESS_STATUSES.CURRENT,
        reasons: [COMPLIANCE_FRESHNESS_REASONS.NO_MATERIAL_CHANGE_OBSERVED],
      },
    });
    expect(monitor.repositories).toEqual([
      expect.objectContaining({
        repositoryKey: "web",
        branch: "main",
        baselineCommit: "a".repeat(40),
        state: COMPLIANCE_MONITOR_REPOSITORY_STATES.ACTIVE,
        lastObservedCommit: null,
      }),
      expect.objectContaining({ repositoryKey: "api", branch: "release" }),
    ]);
    expect(JSON.stringify(monitor)).not.toContain(OWNER);
  });

  it("lets the caller choose a subset of repositories and a branch", async () => {
    const { create } = harness();
    const monitor = await create({
      repositories: [{ repositoryKey: "api", branch: "develop" }],
    });
    expect(monitor.repositories).toHaveLength(1);
    expect(monitor.repositories[0]).toMatchObject({
      repositoryKey: "api",
      branch: "develop",
    });
  });

  it("looks like a missing assessment when the baseline belongs to another owner", async () => {
    const { create, monitors } = harness();
    await expect(failure(create({}, OTHER))).resolves.toEqual({
      status: 404,
      code: ASSESSMENT_ERROR_CODES.notFound,
      bodyStatus: 404,
    });
    expect(monitors.size).toBe(0);
  });

  it("rejects a baseline that is still running", async () => {
    const { create } = harness([
      baseline({ lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE }),
    ]);
    await expect(failure(create())).resolves.toEqual({
      status: 409,
      code: COMPLIANCE_MONITORING_ERROR_CODES.BASELINE_NOT_ELIGIBLE,
      bodyStatus: 409,
    });
  });

  it("rejects a repository that the baseline did not pin", async () => {
    const { create } = harness();
    await expect(
      failure(create({ repositories: [{ repositoryKey: "other" }] })),
    ).resolves.toEqual({
      status: 422,
      code: COMPLIANCE_MONITORING_ERROR_CODES.REPOSITORY_NOT_IN_BASELINE,
      bodyStatus: 422,
    });
  });

  it("never assumes a default branch for a baseline pinned without a branch", async () => {
    const pinned = baseline();
    pinned.repositories[0].branch = null;
    const { create } = harness([pinned]);
    await expect(failure(create())).resolves.toMatchObject({
      status: 422,
      code: COMPLIANCE_MONITORING_ERROR_CODES.BRANCH_REQUIRED,
    });
    await expect(
      create({
        repositories: [{ repositoryKey: "web", branch: "main" }],
      }),
    ).resolves.toMatchObject({ enabled: true });
  });

  it("refuses AUTO_REASSESS without consent and without a budget policy", async () => {
    const { create, monitors } = harness();
    await expect(
      failure(
        create({
          executionPolicy: COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
          budgetPolicy: BUDGET,
        }),
      ),
    ).resolves.toMatchObject({
      status: 422,
      code: COMPLIANCE_MONITORING_ERROR_CODES.AUTO_REASSESS_NOT_CONSENTED,
    });
    await expect(
      failure(
        create({
          executionPolicy: COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
          consentToAutoReassess: true,
        }),
      ),
    ).resolves.toMatchObject({
      status: 422,
      code: COMPLIANCE_MONITORING_ERROR_CODES.BUDGET_POLICY_REQUIRED,
    });
    expect(monitors.size).toBe(0);
  });

  it("stamps the consent time on the server for an automatic monitor", async () => {
    const { create } = harness();
    const monitor = await create({
      executionPolicy: COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
      consentToAutoReassess: true,
      budgetPolicy: BUDGET,
    });
    expect(monitor.executionPolicy).toBe(
      COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
    );
    expect(monitor.budgetPolicy).toEqual(BUDGET);
    expect(monitor.autoReassessConsentedAt).not.toBeNull();
  });

  it("allows only one monitor per baseline", async () => {
    const { create, monitors } = harness();
    await create();
    await expect(failure(create())).resolves.toEqual({
      status: 409,
      code: COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_ALREADY_EXISTS,
      bodyStatus: 409,
    });
    expect(monitors.size).toBe(1);
  });
});

describe("UpdateComplianceMonitorHandler", () => {
  it("changes the policy and refuses a stale update", async () => {
    const { create, update } = harness();
    const created = await create();
    const updated = await update(created.id, {
      updatedAt: created.updatedAt,
      executionPolicy: COMPLIANCE_EXECUTION_POLICIES.REQUIRE_APPROVAL,
      monitorLegalChanges: false,
    });
    expect(updated.executionPolicy).toBe(
      COMPLIANCE_EXECUTION_POLICIES.REQUIRE_APPROVAL,
    );
    expect(updated.monitorLegalChanges).toBe(false);
    expect(updated.updatedAt).not.toBe(created.updatedAt);

    // The first client's copy is now outdated: the second write must not silently overwrite the first.
    await expect(
      failure(
        update(created.id, {
          updatedAt: created.updatedAt,
          monitorGitChanges: false,
        }),
      ),
    ).resolves.toEqual({
      status: 409,
      code: COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_STALE,
      bodyStatus: 409,
    });
  });

  it("re-asserts consent when moving to AUTO_REASSESS and keeps it for budget-only changes", async () => {
    const { create, update } = harness();
    const created = await create();
    await expect(
      failure(
        update(created.id, {
          updatedAt: created.updatedAt,
          executionPolicy: COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
          budgetPolicy: BUDGET,
        }),
      ),
    ).resolves.toMatchObject({
      status: 422,
      code: COMPLIANCE_MONITORING_ERROR_CODES.AUTO_REASSESS_NOT_CONSENTED,
    });
    const automatic = await update(created.id, {
      updatedAt: created.updatedAt,
      executionPolicy: COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
      consentToAutoReassess: true,
      budgetPolicy: BUDGET,
    });
    expect(automatic.autoReassessConsentedAt).not.toBeNull();

    const rebudgeted = await update(created.id, {
      updatedAt: automatic.updatedAt,
      budgetPolicy: { monthlyCreditCap: 900, maxConcurrentReassessments: 1 },
    });
    expect(rebudgeted.autoReassessConsentedAt).toBe(
      automatic.autoReassessConsentedAt,
    );
    await expect(
      failure(
        update(created.id, {
          updatedAt: rebudgeted.updatedAt,
          budgetPolicy: null,
        }),
      ),
    ).resolves.toMatchObject({
      code: COMPLIANCE_MONITORING_ERROR_CODES.BUDGET_POLICY_REQUIRED,
    });

    const back = await update(created.id, {
      updatedAt: rebudgeted.updatedAt,
      executionPolicy: COMPLIANCE_EXECUTION_POLICIES.NOTIFY_ONLY,
    });
    expect(back.autoReassessConsentedAt).toBeNull();
  });

  it("cannot update another owner's monitor", async () => {
    const { create, update } = harness();
    const created = await create();
    await expect(
      failure(
        update(
          created.id,
          { updatedAt: created.updatedAt, monitorGitChanges: false },
          OTHER,
        ),
      ),
    ).resolves.toMatchObject({
      status: 404,
      code: COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_NOT_FOUND,
    });
  });
});

describe("pause and resume", () => {
  it("pauses and resumes idempotently", async () => {
    const { create, pause, resume } = harness();
    const created = await create();

    const paused = await pause(created.id);
    expect(paused.enabled).toBe(false);
    expect(paused.pausedReason).toBe(COMPLIANCE_MONITOR_PAUSE_REASONS.USER);
    expect(paused.repositories.map((repository) => repository.state)).toEqual([
      COMPLIANCE_MONITOR_REPOSITORY_STATES.PAUSED,
      COMPLIANCE_MONITOR_REPOSITORY_STATES.PAUSED,
    ]);
    const pausedAgain = await pause(created.id);
    expect(pausedAgain).toEqual(paused);

    const resumed = await resume(created.id);
    expect(resumed.enabled).toBe(true);
    expect(resumed.pausedReason).toBeNull();
    expect(resumed.repositories.map((repository) => repository.state)).toEqual([
      COMPLIANCE_MONITOR_REPOSITORY_STATES.ACTIVE,
      COMPLIANCE_MONITOR_REPOSITORY_STATES.ACTIVE,
    ]);
    expect(await resume(created.id)).toEqual(resumed);
  });

  it("re-projects freshness on resume instead of keeping a stale monitoring-unavailable status", async () => {
    const { create, pause, resume, monitors } = harness();
    const created = await create();
    await pause(created.id);
    const stored = monitors.get(created.id);
    if (!stored) throw new Error("monitor missing");
    // The system once paused this monitor for lost access and projected it as unavailable.
    stored.freshnessStatus =
      COMPLIANCE_FRESHNESS_STATUSES.MONITORING_UNAVAILABLE;
    stored.freshnessReasons = [
      COMPLIANCE_FRESHNESS_REASONS.REPOSITORY_ACCESS_LOST,
    ];

    const resumed = await resume(created.id);

    expect(resumed.freshness).toMatchObject({
      status: COMPLIANCE_FRESHNESS_STATUSES.CURRENT,
      reasons: [COMPLIANCE_FRESHNESS_REASONS.NO_MATERIAL_CHANGE_OBSERVED],
    });
  });

  it("does not let another owner pause or resume a monitor", async () => {
    const { create, pause, resume } = harness();
    const created = await create();
    for (const act of [pause, resume]) {
      await expect(failure(act(created.id, OTHER))).resolves.toMatchObject({
        status: 404,
        code: COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_NOT_FOUND,
      });
    }
  });

  it("keeps a monitor paused while its baseline is no longer an eligible base", async () => {
    const { create, pause, resume, setLifecycle } = harness();
    const created = await create();
    await pause(created.id);
    setLifecycle(BASELINE, ASSESSMENT_LIFECYCLE_STATES.ACTIVE);
    await expect(failure(resume(created.id))).resolves.toMatchObject({
      status: 409,
      code: COMPLIANCE_MONITORING_ERROR_CODES.BASELINE_NOT_ELIGIBLE,
    });
  });
});

describe("reads", () => {
  it("never lists, counts or returns another owner's monitors", async () => {
    const other = baseline({
      id: "22222222-2222-4222-8222-222222222222",
      ownerId: OTHER,
    });
    const { prisma, monitors } = harness([baseline(), other]);
    const create = (ownerId: string, baselineAssessmentId: string) =>
      new CreateComplianceMonitorHandler(prisma).execute(
        new CreateComplianceMonitorCommand(
          ownerId,
          createComplianceMonitorRequestSchema.parse({ baselineAssessmentId }),
          CID,
        ),
      );
    const mine = await create(OWNER, BASELINE);
    const theirs = await create(OTHER, other.id);
    expect(monitors.size).toBe(2);

    const list = await new ListComplianceMonitorsHandler(prisma).execute(
      new ListComplianceMonitorsQuery(OWNER, { limit: 50, offset: 0 }),
    );
    expect(list.items.map((item) => item.id)).toEqual([mine.id]);
    expect(list.total).toBe(1);

    const getHandler = new GetComplianceMonitorHandler(prisma);
    await expect(
      failure(
        getHandler.execute(
          new GetComplianceMonitorQuery(OWNER, theirs.id, CID),
        ),
      ),
    ).resolves.toMatchObject({
      status: 404,
      code: COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_NOT_FOUND,
    });
    await expect(
      getHandler.execute(new GetComplianceMonitorQuery(OWNER, mine.id, CID)),
    ).resolves.toMatchObject({ id: mine.id });
  });

  it("returns an empty page of events for an owned monitor and 404 for a foreign one", async () => {
    const { create, events: list } = harness();
    const created = await create();
    await expect(list(created.id)).resolves.toEqual({
      items: [],
      total: 0,
      limit: 50,
      offset: 0,
    });
    await expect(failure(list(created.id, OTHER))).resolves.toMatchObject({
      status: 404,
      code: COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_NOT_FOUND,
    });
  });
});
