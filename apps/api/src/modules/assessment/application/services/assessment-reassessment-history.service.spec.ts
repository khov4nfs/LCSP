import { describe, expect, it, jest } from "@jest/globals";
import { ASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment";
import { REASSESSMENT_TRIGGER_TYPES } from "@lcsp/contracts/assessment-domain";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AssessmentReassessmentHistoryService } from "./assessment-reassessment-history.service.js";

const date = new Date(0);
const nodes = ["root", "middle", "sibling", "leaf"].map((id) => ({
  id,
  name: id,
  createdAt: date,
  lifecycleState: null,
}));
const edges = [
  ["root", "middle"],
  ["root", "sibling"],
  ["middle", "leaf"],
].map(([baseAssessmentId, targetAssessmentId], index) => ({
  id: String(index),
  baseAssessmentId,
  targetAssessmentId,
  triggerType: REASSESSMENT_TRIGGER_TYPES.MANUAL_RERUN,
  createdAt: date,
}));

describe("assessment reassessment history", () => {
  it("rejects a missing or foreign assessment before any edge reads", async () => {
    const findFirstEdge = jest.fn();
    const service = new AssessmentReassessmentHistoryService({
      assessment: { findFirst: () => Promise.resolve(null) },
      assessmentReassessment: { findFirst: findFirstEdge },
    } as unknown as PrismaService);
    await expect(
      service.getHistory({
        assessmentId: "unknown",
        ownerId: "owner",
        correlationId: "trace",
      }),
    ).rejects.toMatchObject({
      response: {
        problem: { code: ASSESSMENT_ERROR_CODES.notFound, status: 404 },
      },
    });
    expect(findFirstEdge).not.toHaveBeenCalled();
  });

  it("rejects a cyclic ancestry before emitting a partial history", async () => {
    const service = new AssessmentReassessmentHistoryService({
      assessment: { findFirst: () => Promise.resolve(nodes[1]) },
      assessmentReassessment: {
        findFirst: () => Promise.resolve({ baseAssessmentId: "middle" }),
      },
    } as unknown as PrismaService);
    await expect(
      service.getHistory({
        assessmentId: "middle",
        ownerId: "owner",
        correlationId: "trace",
      }),
    ).rejects.toThrow("Invalid reassessment ancestry");
  });

  it("returns the whole owner-scoped connected history from a middle assessment", async () => {
    const findFirst = jest.fn(
      ({ where }: { where: { targetAssessmentId: string } }) =>
        Promise.resolve(
          edges.find(
            (edge) => edge.targetAssessmentId === where.targetAssessmentId,
          ),
        ),
    );
    const findMany = jest.fn(
      ({ where }: { where: { baseAssessmentId: { in: string[] } } }) =>
        Promise.resolve(
          edges.filter((edge) =>
            where.baseAssessmentId.in.includes(edge.baseAssessmentId),
          ),
        ),
    );
    const prisma = {
      assessment: {
        findFirst: () => Promise.resolve(nodes[1]),
        findMany: () => Promise.resolve(nodes),
      },
      assessmentReassessment: { findFirst, findMany },
      assessmentArtifact: { findMany: () => Promise.resolve([]) },
    };
    const service = new AssessmentReassessmentHistoryService(
      prisma as unknown as PrismaService,
    );
    const result = await service.getHistory({
      assessmentId: "middle",
      ownerId: "owner",
      correlationId: "trace",
    });
    expect(result.rootAssessmentId).toEqual("root");
    expect(result.nodes.map((node) => node.assessmentId).sort()).toEqual([
      "leaf",
      "middle",
      "root",
      "sibling",
    ]);
    expect(result.edges).toHaveLength(3);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          baseAssessment: { ownerId: "owner" },
          targetAssessment: { ownerId: "owner" },
        }),
      }),
    );
  });
});
