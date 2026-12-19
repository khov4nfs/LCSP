import { describe, expect, it, jest } from "@jest/globals";
import {
  ASSESSMENT_ERROR_CODES,
  ASSESSMENT_LIFECYCLE_STATES,
} from "@lcsp/contracts/assessment";
import {
  REASSESSMENT_ERROR_CODES,
  RULE_SET_ADMISSION_PURPOSES,
  RULE_SET_REJECTION_REASONS,
} from "@lcsp/contracts/assessment-domain";

import { ReassessmentOptionsService } from "./reassessment-options.service.js";

const RS_BASE = "22222222-2222-4222-8222-222222222222";
const RS_NOW = "33333333-3333-4333-8333-333333333333";
const RS_OLD_OK = "44444444-4444-4444-8444-444444444444";
const RS_OLD_BAD = "55555555-5555-4555-8555-555555555555";
const SHA = "a".repeat(40);

const baseRow = (overrides: Record<string, unknown> = {}) => ({
  name: "Checkout audit",
  lifecycleState: ASSESSMENT_LIFECYCLE_STATES.COMPLETE,
  domainCase: {
    ruleSetVersionId: RS_BASE,
    repositories: [
      {
        repositoryKey: "backend",
        repositoryFullName: "acme/backend",
        repositorySnapshotId: "snap-1",
        repositoryCommit: SHA.toUpperCase(),
        sourcePathPrefix: null,
        snapshot: { branch: "main" },
      },
    ],
  },
  ...overrides,
});

function harness(
  options: {
    base?: unknown;
    currentAdmitted?: boolean;
    refused?: string[];
  } = {},
) {
  const base = options.base === undefined ? baseRow() : options.base;
  const labels: Record<string, string> = {
    [RS_BASE]: "v4",
    [RS_NOW]: "v5",
  };
  const tx = {
    assessment: {
      findFirst: jest.fn((..._a: unknown[]) => Promise.resolve(base)),
    },
    complianceRuleSetVersion: {
      findUniqueOrThrow: jest.fn((arg: { where: { id: string } }) =>
        Promise.resolve({ id: arg.where.id, version: labels[arg.where.id] }),
      ),
      findMany: jest.fn((..._a: unknown[]) =>
        Promise.resolve([
          {
            id: RS_OLD_OK,
            version: "v3",
            activatedAt: new Date("2026-01-01T00:00:00.000Z"),
            supersededAt: new Date("2026-06-01T00:00:00.000Z"),
          },
          {
            id: RS_OLD_BAD,
            version: "v2",
            activatedAt: null,
            supersededAt: null,
          },
        ]),
      ),
    },
    assessmentRule: {
      findMany: jest.fn((..._a: unknown[]) =>
        Promise.resolve([
          {
            assessmentRuleId: "R1",
            assessmentRuleVersion: "1",
            concept: "Retention",
          },
          {
            assessmentRuleId: "R2",
            assessmentRuleVersion: "2",
            concept: "Consent",
          },
        ]),
      ),
    },
    assessmentRuleAuditRequest: {
      findFirst: jest.fn((..._a: unknown[]) =>
        Promise.resolve({ rules: [{ assessmentRuleId: "R2" }] }),
      ),
    },
    assessmentDecisionCoverage: {
      findMany: jest.fn((..._a: unknown[]) => Promise.resolve([])),
    },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: unknown) => unknown) => fn(tx)),
  };
  const admitInTx = jest.fn(
    (
      _tx: unknown,
      request: { requestedRuleSetVersionId?: string; purpose?: string },
    ) => {
      if (!request.requestedRuleSetVersionId) {
        return Promise.resolve(
          options.currentAdmitted === false
            ? { admitted: false, reason: RULE_SET_REJECTION_REASONS.NOT_FOUND }
            : { admitted: true, ruleSetVersionId: RS_NOW },
        );
      }
      return Promise.resolve(
        (options.refused ?? [RS_OLD_BAD]).includes(
          request.requestedRuleSetVersionId,
        )
          ? {
              admitted: false,
              reason: RULE_SET_REJECTION_REASONS.ORIGINAL_SOURCE_MISSING,
            }
          : {
              admitted: true,
              ruleSetVersionId: request.requestedRuleSetVersionId,
            },
      );
    },
  );
  const service = new ReassessmentOptionsService(
    prisma as never,
    { admitInTx } as never,
  );
  return { service, tx, admitInTx };
}

const get = (service: ReassessmentOptionsService) =>
  service.getOptions("base-1", "owner-1", "cid");

describe("ReassessmentOptionsService.getOptions", () => {
  it("hides a missing or foreign assessment behind not-found, scoped to the owner", async () => {
    const { service, tx } = harness({ base: null });
    await expect(get(service)).rejects.toMatchObject({
      response: { problem: { code: ASSESSMENT_ERROR_CODES.notFound } },
    });
    expect(tx.assessment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "base-1", ownerId: "owner-1" } }),
    );
  });

  it("rejects a base that is still running or has nothing pinned", async () => {
    for (const base of [
      baseRow({ lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE }),
      baseRow({ domainCase: { ruleSetVersionId: null, repositories: [] } }),
    ]) {
      await expect(get(harness({ base }).service)).rejects.toMatchObject({
        response: {
          problem: { code: REASSESSMENT_ERROR_CODES.BASE_NOT_ELIGIBLE },
        },
      });
    }
  });

  it("returns repositories, labels, base catalog and the previous selection", async () => {
    const { service } = harness();
    await expect(get(service)).resolves.toEqual({
      assessmentName: "Checkout audit",
      repositories: [
        {
          baseRepositorySnapshotId: "snap-1",
          repositoryKey: "backend",
          repositoryFullName: "acme/backend",
          sourcePathPrefix: null,
          commit: SHA,
          branch: "main",
        },
      ],
      baseRuleSet: { id: RS_BASE, version: "v4" },
      currentRuleSet: { id: RS_NOW, version: "v5" },
      historicalRuleSets: [
        {
          id: RS_OLD_OK,
          version: "v3",
          activatedAt: "2026-01-01T00:00:00.000Z",
          supersededAt: "2026-06-01T00:00:00.000Z",
        },
      ],
      rules: [
        {
          assessmentRuleId: "R1",
          assessmentRuleVersion: "1",
          concept: "Retention",
        },
        {
          assessmentRuleId: "R2",
          assessmentRuleVersion: "2",
          concept: "Consent",
        },
      ],
      previousSelectedRuleIds: ["R2"],
    });
  });

  it("offers only historical rule sets that pass admission for historical replay", async () => {
    const { service, admitInTx } = harness();
    const options = await get(service);
    expect(options.historicalRuleSets.map((row) => row.id)).toEqual([
      RS_OLD_OK,
    ]);
    expect(admitInTx).toHaveBeenCalledWith(expect.anything(), {
      requestedRuleSetVersionId: RS_OLD_BAD,
      purpose: RULE_SET_ADMISSION_PURPOSES.HISTORICAL_REPLAY,
    });
  });

  it("does not promise a current rule set when none is admitted", async () => {
    const { service } = harness({ currentAdmitted: false });
    await expect(get(service)).resolves.toMatchObject({
      currentRuleSet: null,
    });
  });

  it("has no previous selection when the base never ran an audit", async () => {
    const { service, tx } = harness();
    tx.assessmentRuleAuditRequest.findFirst.mockResolvedValueOnce(
      null as never,
    );
    await expect(get(service)).resolves.toMatchObject({
      previousSelectedRuleIds: [],
    });
  });

  it("includes all decided rules across earlier audit runs in previousSelectedRuleIds", async () => {
    const { service, tx } = harness();
    tx.assessmentDecisionCoverage.findMany.mockResolvedValueOnce([
      { assessmentRuleId: "R1" },
      { assessmentRuleId: "R2" },
    ] as never);
    await expect(get(service)).resolves.toMatchObject({
      previousSelectedRuleIds: ["R1", "R2"],
    });
  });
});
