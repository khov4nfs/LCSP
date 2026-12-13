import { describe, expect, it, jest } from "@jest/globals";
import { ASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment";
import {
  REASSESSMENT_SELECTOR_TYPES,
  REASSESSMENT_STATUSES,
  REASSESSMENT_TRIGGER_TYPES,
} from "@lcsp/contracts/assessment-domain";

import { ReassessmentLineageService } from "./reassessment-lineage.service.js";

const row = {
  id: "11111111-1111-4111-8111-111111111111",
  baseAssessmentId: "base-1",
  targetAssessmentId: "target-1",
  status: REASSESSMENT_STATUSES.AUDIT_SUBMITTED,
  triggerType: REASSESSMENT_TRIGGER_TYPES.MANUAL_LEGAL_REASSESSMENT,
  baseRuleSetVersionId: "rs-old",
  targetRuleSetVersionId: "rs-new",
  historicalLegalBasis: true,
  legalEvaluationDate: new Date("2026-12-13T00:00:00.000Z"),
  createdAt: new Date("2026-12-13T10:00:00.000Z"),
  repositories: [
    {
      repositoryKey: "backend",
      selectorType: REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT,
      previousCommit: "a".repeat(40),
      targetCommit: "a".repeat(40),
      changed: false,
    },
  ],
};

function harness(owned: boolean) {
  const prisma = {
    assessment: {
      findFirst: jest.fn((..._a: unknown[]) => {
        void _a;
        return Promise.resolve(owned ? { id: "x" } : null);
      }),
    },
    assessmentReassessmentContextCandidate: {
      findMany: jest.fn((..._a: unknown[]) => {
        void _a;
        return Promise.resolve([
          {
            candidateId: "88888888-8888-4888-8888-888888888888",
            baseFactId: "66666666-6666-4666-8666-666666666666",
            kind: "USE_CASE",
            statement: "We rank applicants with a model.",
            useCaseId: "uc-1",
            question: null,
          },
        ]);
      }),
    },
    assessmentReassessment: {
      findMany: jest.fn((..._a: unknown[]) => {
        void _a;
        return Promise.resolve([row]);
      }),
      findUnique: jest.fn((..._a: unknown[]) => {
        void _a;
        return Promise.resolve(row);
      }),
    },
  };
  return { prisma, service: new ReassessmentLineageService(prisma as never) };
}

describe("ReassessmentLineageService", () => {
  it("lists children of an owned base with the historical-basis flag", async () => {
    const { service, prisma } = harness(true);
    const entries = await service.listChildren("base-1", "owner", "cid");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      reassessmentId: row.id,
      historicalLegalBasis: true,
      legalEvaluationDate: "2026-12-13",
    });
    expect(prisma.assessment.findFirst).toHaveBeenCalledWith({
      where: { id: "base-1", ownerId: "owner" },
      select: { id: true },
    });
  });

  it("returns the origin of an owned target and null when there is none", async () => {
    const { service, prisma } = harness(true);
    await expect(
      service.getOrigin("target-1", "owner", "cid"),
    ).resolves.toMatchObject({
      baseAssessmentId: "base-1",
    });
    prisma.assessmentReassessment.findUnique.mockResolvedValueOnce(
      null as never,
    );
    await expect(
      service.getOrigin("plain", "owner", "cid"),
    ).resolves.toBeNull();
  });

  it("lists the re-confirmation hints of an owned target and hides them from others", async () => {
    const owned = harness(true);
    await expect(
      owned.service.listContextCandidates("target-1", "owner", "cid"),
    ).resolves.toEqual([
      expect.objectContaining({ kind: "USE_CASE", useCaseId: "uc-1" }),
    ]);
    const foreign = harness(false);
    await expect(
      foreign.service.listContextCandidates("target-1", "intruder", "cid"),
    ).rejects.toMatchObject({
      response: { problem: { code: ASSESSMENT_ERROR_CODES.notFound } },
    });
    expect(
      foreign.prisma.assessmentReassessmentContextCandidate.findMany,
    ).not.toHaveBeenCalled();
  });

  it("hides lineage of an assessment the caller does not own", async () => {
    const { service, prisma } = harness(false);
    for (const call of [
      () => service.listChildren("base-1", "intruder", "cid"),
      () => service.getOrigin("target-1", "intruder", "cid"),
    ]) {
      await expect(call()).rejects.toMatchObject({
        response: { problem: { code: ASSESSMENT_ERROR_CODES.notFound } },
      });
    }
    expect(prisma.assessmentReassessment.findMany).not.toHaveBeenCalled();
    expect(prisma.assessmentReassessment.findUnique).not.toHaveBeenCalled();
  });
});
