import { describe, expect, it, jest } from "@jest/globals";
import { RULE_CATALOG_GROUP_IDS } from "@lcsp/contracts/assessment-domain";
import {
  RuleCatalogGroupId,
  RuleCatalogReviewState,
  type Prisma,
} from "@prisma/client";
import { materializeApprovedGroupMemberships } from "./rule-catalog-groups.service.js";

type Call = (...args: unknown[]) => Promise<unknown>;

const requirement = (overrides: Record<string, unknown> = {}) => ({
  operativePropositions: [{ actor: "Nhà cung cấp" }],
  provenance: [{ documentId: "doc-1", locator: "art-1::cl-1" }],
  claimBindings: [],
  ...overrides,
});
const row = (
  id: string,
  ordinal: number,
  mainGroup: unknown,
  legalRequirement = requirement(),
) => ({
  assessmentRuleId: id,
  assessmentRuleVersion: "v1",
  ordinal,
  contract: mainGroup === undefined ? {} : { mainGroup },
  legalRequirementLinks: [{ legalRequirement }],
});

function tx(rows: unknown[]) {
  const findMany = jest.fn<Call>().mockResolvedValue(rows);
  const createMany = jest.fn<Call>().mockResolvedValue({ count: 0 });
  return {
    client: {
      assessmentRule: { findMany },
      ruleCatalogGroupMembership: { createMany },
    } as unknown as Prisma.TransactionClient,
    findMany,
    createMany,
  };
}

describe("materializeApprovedGroupMemberships", () => {
  it("self-approves one membership per rule that declares a group", async () => {
    const { client, createMany } = tx([
      row("rule-a", 0, RULE_CATALOG_GROUP_IDS.DATA_SUBJECT_RIGHTS),
      row("rule-b", 1, undefined),
    ]);
    const written = await materializeApprovedGroupMemberships(
      client,
      "version-1",
      "admin-1",
    );
    expect(written).toBe(1);
    const { data, skipDuplicates } = createMany.mock.calls[0][0] as {
      data: Record<string, unknown>[];
      skipDuplicates: boolean;
    };
    expect(skipDuplicates).toBe(true);
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({
      ruleSetVersionId: "version-1",
      assessmentRuleId: "rule-a",
      groupId: RuleCatalogGroupId.DATA_SUBJECT_RIGHTS,
      state: RuleCatalogReviewState.APPROVED,
      submittedBy: "admin-1",
      approvedBy: "admin-1",
      actor: "Nhà cung cấp",
      sourceReferences: [{ documentId: "doc-1", locator: "art-1::cl-1" }],
    });
    expect(data[0].approvedAt).toBeInstanceOf(Date);
    expect(typeof data[0].id).toBe("string");
  });

  it("writes nothing when no rule declares a group", async () => {
    const { client, createMany } = tx([row("rule-a", 0, undefined)]);
    expect(
      await materializeApprovedGroupMemberships(client, "version-1", "admin-1"),
    ).toBe(0);
    expect(createMany).not.toHaveBeenCalled();
  });

  it("falls back to operative-claim sources when a requirement has no chunk provenance", async () => {
    const { client, createMany } = tx([
      row(
        "rule-a",
        0,
        RULE_CATALOG_GROUP_IDS.CYBERSECURITY_TECHNICAL_CONTROLS,
        requirement({
          provenance: [],
          claimBindings: [
            {
              claim: {
                sources: [
                  {
                    sourceNode: {
                      documentId: "doc-2",
                      structuralPath: "art-9",
                    },
                  },
                ],
              },
            },
          ],
        }),
      ),
    ]);
    await materializeApprovedGroupMemberships(client, "version-1", "admin-1");
    const { data } = createMany.mock.calls[0][0] as {
      data: { sourceReferences: unknown }[];
    };
    expect(data[0].sourceReferences).toEqual([
      { documentId: "doc-2", locator: "art-9" },
    ]);
  });
});
