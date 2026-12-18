import {
  LEGAL_DEPENDENCY_COMPLETENESS,
  type LegalDependencyManifest,
} from "@lcsp/contracts/assessment-domain";
import { describe, expect, it, jest } from "@jest/globals";
import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  COMPLIANCE_CHANGE_EVENT_STATES,
} from "@lcsp/contracts/compliance-monitoring";

import { LegalChangeSweeperService } from "./legal-change-sweeper.service.js";

const NOW = new Date("2026-12-18T10:00:00Z");
const OWNER = "owner";
const MONITOR = "monitor";
const BASE = "assessment";
const stored: LegalDependencyManifest = {
  assessmentRuleId: "rule",
  primaryProvisions: [],
  definitions: [],
  exceptions: [],
  exceptionTextDigests: [],
  applicabilityConditions: [],
  semanticClaimIds: [],
  effectDependencies: [],
  incomingRelations: [],
  effectiveDate: "2026-12-17",
  effectPolicyRevision: "revision",
  semanticClosureDigest: "closure",
  effectiveContentDigest: "content",
  incomingRelationsDigest: "relations",
  ruleContentDigest: "rule",
  dependencyDigest: "before",
  completeness: LEGAL_DEPENDENCY_COMPLETENESS.COMPLETE,
  incompleteReasons: [],
};

const TARGET = "rule-set-2";

function fixture(
  track = true,
  effectDate = false,
  manifest?: LegalDependencyManifest,
) {
  const create = jest
    .fn<(input: unknown) => Promise<{ id: string }>>()
    .mockResolvedValue({ id: "event" });
  const findUnique = jest.fn(() =>
    Promise.resolve(null as { id: string } | null),
  );
  const update = jest
    .fn<(input: unknown) => Promise<{ count: number }>>()
    .mockResolvedValue({ count: 1 });
  const monitor = {
    ownerId: OWNER,
    id: MONITOR,
    baselineAssessmentId: BASE,
    enabled: true,
    monitorLegalChanges: track,
    pausedReason: null,
    legalScopePolicy: {
      trackRuleSetActivation: true,
      trackEffectDates: effectDate,
    },
    baselineAssessment: {
      domainCase: { ruleSetVersionId: effectDate ? TARGET : "rule-set-1" },
    },
  };
  const tx = {
    $queryRaw: () => Promise.resolve([{ id: MONITOR }]),
    complianceRuleSetVersion: {
      findFirst: () => Promise.resolve({ id: TARGET }),
    },
    complianceMonitor: {
      findFirst: () => Promise.resolve(monitor),
      updateMany: update,
    },
    complianceChangeEvent: { create, findUnique, updateMany: update },
  };
  const prisma = {
    ...tx,
    complianceRuleSetVersion: {
      findFirst: () => Promise.resolve({ id: TARGET }),
    },
    assessmentRuleLineage: { findFirst: () => Promise.resolve(null) },
    assessmentRuleAuditRequest: {
      findFirst: () =>
        Promise.resolve(
          manifest
            ? {
                rules: [
                  {
                    assessmentRuleId: "rule",
                    legalDependencyDigest: manifest.dependencyDigest,
                    legalDependencyManifest: manifest,
                  },
                ],
              }
            : null,
        ),
    },
    $transaction: <T>(op: (client: typeof tx) => Promise<T>) => op(tx),
  };
  const analyze = jest.fn(() =>
    Promise.resolve({
      changes: [
        { documentId: "doc", locator: "article:1", affectedRuleIds: ["rule"] },
      ],
      uncoveredNewProvisions: [],
    }),
  );
  const build = jest.fn(() =>
    Promise.resolve(
      new Map([["rule", { ...stored, dependencyDigest: "after" }]]),
    ),
  );
  const project = jest.fn(() => Promise.resolve(null));
  const service = new LegalChangeSweeperService(
    prisma as never,
    { analyze } as never,
    { build } as never,
    { project },
    {
      enabled: true,
      pollIntervalMs: 900_000,
      settleMs: 600_000,
      batchSize: 20,
      failureThreshold: 5,
    },
  );
  return {
    service,
    monitor,
    create,
    findUnique,
    analyze,
    project,
    build,
    update,
  };
}

describe("LegalChangeSweeperService", () => {
  it("creates a ready event for a published rule-set change and deduplicates later checks", async () => {
    const h = fixture();
    await h.service.check(h.monitor, NOW);
    h.findUnique.mockResolvedValueOnce({ id: "event" });
    await h.service.check(h.monitor, NOW);
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          monitorId: MONITOR,
          ownerId: OWNER,
          kind: COMPLIANCE_CHANGE_EVENT_KINDS.LEGAL_RULE_SET_ACTIVATED,
          state: COMPLIANCE_CHANGE_EVENT_STATES.READY,
          payload: expect.objectContaining({ targetRuleSetVersionId: TARGET }),
        }),
      }),
    );
  });

  it("does not analyse monitors that do not track legal changes", async () => {
    const h = fixture(false);
    await h.service.check(h.monitor, NOW);
    expect(h.analyze).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
  });

  it("marks missing historical audit manifests as unverifiable", async () => {
    const h = fixture(true, true);
    await h.service.check(h.monitor, NOW);
    expect(h.create).not.toHaveBeenCalled();
    expect(h.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { legalBaselineUnverifiable: true },
      }),
    );
  });

  it("records an effective-date change only when the original projection can be reproduced", async () => {
    const h = fixture(true, true, stored);
    h.build.mockResolvedValueOnce(
      new Map([["rule", { ...stored, dependencyDigest: "after" }]]),
    );
    h.build.mockResolvedValueOnce(new Map([["rule", stored]]));
    await h.service.check(h.monitor, NOW);
    expect(h.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: COMPLIANCE_CHANGE_EVENT_KINDS.LEGAL_EFFECT_BECAME_APPLICABLE,
          payload: expect.objectContaining({
            affectedRuleIds: ["rule"],
            evaluatedAt: "2026-12-18",
          }),
        }),
      }),
    );
  });

  it("does not treat a change to historical legal inputs as a date-driven event", async () => {
    const h = fixture(true, true, stored);
    await h.service.check(h.monitor, NOW);
    expect(h.create).not.toHaveBeenCalled();
    expect(h.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { legalBaselineUnverifiable: true },
      }),
    );
  });
});
