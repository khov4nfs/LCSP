import { describe, expect, it, jest } from "@jest/globals";
import {
  ASSESSMENT_COMPARISON_ERROR_CODES,
  REVIEW_DECISIONS,
  RULE_LINEAGE_RELATIONSHIPS,
  RULE_LINEAGE_VERIFICATION_STATES as V,
} from "@lcsp/contracts/assessment-domain";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type { RuleSetRuleInputsLoader } from "../../infrastructure/persistence/rule-set-rule-inputs.loader.js";
import { AssessmentRuleLineageService } from "./assessment-rule-lineage.service.js";

function fixture() {
  const pending = {
    sourceRuleId: "old",
    targetRuleId: "new",
    edgeKey: "old→new",
    groupId: null,
    relationship: RULE_LINEAGE_RELATIONSHIPS.REPLACED,
    verificationState: V.PENDING_ADMIN_REVIEW,
    evidence: {},
  };
  const rows: unknown[] = [];
  const findMany = jest.fn(() => Promise.resolve(rows));
  const createMany = jest.fn<(_input: unknown) => Promise<void>>(() => {
    rows.push(pending);
    return Promise.resolve();
  });
  const updateMany = jest
    .fn<(_input: unknown) => Promise<{ count: number }>>()
    .mockResolvedValue({ count: 1 });
  const verify = jest.fn(() =>
    Promise.resolve([{ ...pending, verificationState: V.ADMIN_VERIFIED }]),
  );
  const transaction = jest.fn((run: (tx: unknown) => unknown) =>
    Promise.resolve(
      run({ assessmentRuleLineage: { updateMany, findMany: verify } }),
    ),
  );
  const load = jest.fn((id: string) =>
    Promise.resolve([
      {
        assessmentRuleId: id,
        assessmentRuleVersion: "1",
        contentDigest: id,
        legalRequirementIds: ["requirement"],
        citationKeys: [],
      },
    ]),
  );
  const service = new AssessmentRuleLineageService(
    {
      assessmentRuleLineage: { findMany, createMany },
      $transaction: transaction,
    } as unknown as PrismaService,
    { load } as unknown as RuleSetRuleInputsLoader,
  );
  return { service, findMany, createMany, updateMany };
}

describe("assessment rule lineage persistence", () => {
  it("skips same-version derivation and reuses the stored ordered pair", async () => {
    const { service, findMany, createMany } = fixture();
    await expect(service.ensure("old", "old")).resolves.toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
    const first = await service.ensure("old", "new");
    await expect(service.ensure("old", "new")).resolves.toEqual(first);
    expect(createMany).toHaveBeenCalledTimes(1);
    expect(createMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true }),
    );
  });

  it("updates only pending edges and rejects a duplicate review", async () => {
    const { service, updateMany } = fixture();
    const input = {
      targetRuleSetVersionId: "target",
      adminId: "admin",
      correlationId: "trace",
      request: {
        baseRuleSetVersionId: "base",
        groupId: "group",
        edgeKey: null,
        decision: REVIEW_DECISIONS.VERIFY,
      },
    };
    await expect(service.review(input)).resolves.toEqual([
      expect.objectContaining({ verificationState: V.ADMIN_VERIFIED }),
    ]);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          groupId: "group",
          verificationState: V.PENDING_ADMIN_REVIEW,
        }),
        data: expect.objectContaining({
          reviewedBy: "admin",
          reviewedAt: expect.any(Date),
        }),
      }),
    );
    updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.review(input)).rejects.toMatchObject({
      response: {
        problem: {
          code: ASSESSMENT_COMPARISON_ERROR_CODES.LINEAGE_REVIEW_NOT_FOUND,
          status: 404,
        },
      },
    });
  });
});
