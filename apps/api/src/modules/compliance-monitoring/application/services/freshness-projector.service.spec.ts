import { describe, expect, it } from "@jest/globals";
import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_FRESHNESS_REASONS,
  COMPLIANCE_FRESHNESS_STATUSES,
  COMPLIANCE_MONITOR_PAUSE_REASONS,
  COMPLIANCE_MONITOR_REPOSITORY_STATES,
} from "@lcsp/contracts/compliance-monitoring";

import {
  toPrismaComplianceChangeEventKind,
  toPrismaComplianceChangeEventState,
  toPrismaComplianceFreshnessStatus,
  toPrismaComplianceMonitorPauseReason,
  toPrismaComplianceMonitorRepositoryState,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import {
  FreshnessProjectorService,
  type FreshnessProjectionClient,
} from "./freshness-projector.service.js";

const OWNER = "owner-1";
const MONITOR = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-18T10:00:00.000Z");
const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);

interface Scenario {
  pausedReason?: string | null;
  repositories?: Array<{ state: string; lastObservedCommit: string | null }>;
  events?: Array<{ kind: string; state: string; planSummary?: unknown }>;
  runs?: number;
}

/**
 * In-memory stand-in for the monitoring tables. Any property outside the four monitoring models throws, so a write (or
 * read) of an Assessment, decision or report table fails the test, and every write is recorded.
 */
function fakeTx(scenario: Scenario = {}) {
  const writes: Array<{ model: string; where: unknown; data: unknown }> = [];
  const stored = {
    enabled: scenario.pausedReason == null,
    pausedReason: scenario.pausedReason ?? null,
    freshnessStatus: toPrismaComplianceFreshnessStatus(
      COMPLIANCE_FRESHNESS_STATUSES.CURRENT,
    ),
  };
  const models = {
    complianceMonitor: {
      findFirst: ({ where }: { where: { id: string; ownerId: string } }) =>
        Promise.resolve(
          where.id === MONITOR && where.ownerId === OWNER ? stored : null,
        ),
      updateMany: (args: { where: unknown; data: unknown }) => {
        writes.push({ model: "complianceMonitor", ...args });
        return Promise.resolve({ count: 1 });
      },
    },
    complianceMonitorRepository: {
      findMany: () =>
        Promise.resolve(
          (scenario.repositories ?? []).map((repository) => ({
            baselineCommit: BASE,
            ...repository,
            state: toPrismaComplianceMonitorRepositoryState(
              repository.state as never,
            ),
          })),
        ),
    },
    complianceChangeEvent: {
      findMany: () =>
        Promise.resolve(
          (scenario.events ?? []).map((event) => ({
            planSummary: null,
            ...event,
            kind: toPrismaComplianceChangeEventKind(event.kind as never),
            state: toPrismaComplianceChangeEventState(event.state as never),
          })),
        ),
    },
    complianceMonitorRun: {
      count: () => Promise.resolve(scenario.runs ?? 0),
    },
  };
  const tx = new Proxy(models, {
    get(target, property) {
      if (property in target) return target[property as keyof typeof target];
      throw new Error(`projector touched ${String(property)}`);
    },
  }) as unknown as FreshnessProjectionClient;
  return { tx, writes };
}

const project = (scenario: Scenario) => {
  const fake = fakeTx(scenario);
  return new FreshnessProjectorService()
    .project(fake.tx, { ownerId: OWNER, monitorId: MONITOR, now: NOW })
    .then((result) => ({ result, writes: fake.writes }));
};

const active = (lastObservedCommit: string | null) => ({
  state: COMPLIANCE_MONITOR_REPOSITORY_STATES.ACTIVE,
  lastObservedCommit,
});

describe("FreshnessProjectorService", () => {
  it("stores CURRENT with the no-material-change reason", async () => {
    const { result, writes } = await project({
      repositories: [active(BASE)],
    });
    expect(result).toEqual({
      status: COMPLIANCE_FRESHNESS_STATUSES.CURRENT,
      reasons: [COMPLIANCE_FRESHNESS_REASONS.NO_MATERIAL_CHANGE_OBSERVED],
    });
    expect(writes).toEqual([
      {
        model: "complianceMonitor",
        where: { id: MONITOR, ownerId: OWNER },
        data: {
          freshnessStatus: toPrismaComplianceFreshnessStatus(
            COMPLIANCE_FRESHNESS_STATUSES.CURRENT,
          ),
          freshnessReasons: [
            COMPLIANCE_FRESHNESS_REASONS.NO_MATERIAL_CHANGE_OBSERVED,
          ],
          freshnessEvaluatedAt: NOW,
        },
      },
    ]);
  });

  it("projects CODE_OUTDATED from an open repository event", async () => {
    const { result } = await project({
      repositories: [active(HEAD)],
      events: [
        {
          kind: COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED,
          state: COMPLIANCE_CHANGE_EVENT_STATES.COALESCING,
        },
      ],
    });
    expect(result?.status).toBe(COMPLIANCE_FRESHNESS_STATUSES.CODE_OUTDATED);
  });

  it("projects LAW_OUTDATED, and CODE_OUTDATED with both reasons when both changed", async () => {
    const legal = {
      kind: COMPLIANCE_CHANGE_EVENT_KINDS.LEGAL_RULE_SET_ACTIVATED,
      state: COMPLIANCE_CHANGE_EVENT_STATES.READY,
    };
    expect((await project({ events: [legal] })).result?.status).toBe(
      COMPLIANCE_FRESHNESS_STATUSES.LAW_OUTDATED,
    );
    const both = await project({
      repositories: [active(HEAD)],
      events: [legal],
    });
    expect(both.result).toEqual({
      status: COMPLIANCE_FRESHNESS_STATUSES.CODE_OUTDATED,
      reasons: [
        COMPLIANCE_FRESHNESS_REASONS.REPOSITORY_CODE_CHANGED,
        COMPLIANCE_FRESHNESS_REASONS.LEGAL_RULES_CHANGED,
      ],
    });
  });

  it("projects REVIEW_REQUIRED when an advisory plan has rules that need a human", async () => {
    const { result } = await project({
      events: [
        {
          kind: COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED,
          state: COMPLIANCE_CHANGE_EVENT_STATES.AWAITING_APPROVAL,
          planSummary: { hasReviewOrUnmappedRules: true },
        },
      ],
    });
    expect(result?.status).toBe(COMPLIANCE_FRESHNESS_STATUSES.REVIEW_REQUIRED);
  });

  it("projects REASSESSMENT_RUNNING from a running ledger entry or an executing event", async () => {
    expect((await project({ runs: 1 })).result?.status).toBe(
      COMPLIANCE_FRESHNESS_STATUSES.REASSESSMENT_RUNNING,
    );
    expect(
      (
        await project({
          events: [
            {
              kind: COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED,
              state: COMPLIANCE_CHANGE_EVENT_STATES.EXECUTING,
            },
          ],
        })
      ).result?.status,
    ).toBe(COMPLIANCE_FRESHNESS_STATUSES.REASSESSMENT_RUNNING);
  });

  it("projects MONITORING_UNAVAILABLE for a monitor paused because access was lost", async () => {
    const { result } = await project({
      pausedReason: toPrismaComplianceMonitorPauseReason(
        COMPLIANCE_MONITOR_PAUSE_REASONS.REPOSITORY_ACCESS_LOST,
      ),
      repositories: [
        {
          state: COMPLIANCE_MONITOR_REPOSITORY_STATES.ACCESS_LOST,
          lastObservedCommit: BASE,
        },
      ],
    });
    expect(result?.status).toBe(
      COMPLIANCE_FRESHNESS_STATUSES.MONITORING_UNAVAILABLE,
    );
  });

  it("writes only the monitor's freshness columns and never touches assessment tables", async () => {
    const fake = fakeTx({
      repositories: [active(HEAD)],
      events: [
        {
          kind: COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED,
          state: COMPLIANCE_CHANGE_EVENT_STATES.READY,
        },
      ],
    });
    await new FreshnessProjectorService().project(fake.tx, {
      ownerId: OWNER,
      monitorId: MONITOR,
      now: NOW,
    });
    expect(fake.writes.map((write) => write.model)).toEqual([
      "complianceMonitor",
    ]);
    const [write] = fake.writes;
    expect(Object.keys(write?.data as object).sort()).toEqual([
      "freshnessEvaluatedAt",
      "freshnessReasons",
      "freshnessStatus",
    ]);
    // Any access to an Assessment*/decision/report model throws through the guarded client.
    expect(
      () => (fake.tx as unknown as Record<string, unknown>).assessmentDecision,
    ).toThrow("projector touched assessmentDecision");
    expect(
      () => (fake.tx as unknown as Record<string, unknown>).assessment,
    ).toThrow("projector touched assessment");
  });

  it("ignores a monitor that belongs to someone else", async () => {
    const fake = fakeTx({});
    const result = await new FreshnessProjectorService().project(fake.tx, {
      ownerId: "intruder",
      monitorId: MONITOR,
      now: NOW,
    });
    expect(result).toBeNull();
    expect(fake.writes).toEqual([]);
  });
});
