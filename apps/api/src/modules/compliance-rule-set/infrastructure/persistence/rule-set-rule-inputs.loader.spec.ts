import { describe, expect, it, jest } from "@jest/globals";
import { RULE_CATALOG_GROUP_IDS } from "@lcsp/contracts/assessment-domain";
import { COMPLIANCE_RULE_SET_FAILURE_CODES } from "@lcsp/contracts/compliance-rule-set";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { RuleSetRuleInputsLoader } from "./rule-set-rule-inputs.loader.js";

const mainGroup = RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE;
const rule = {
  assessmentRuleId: "r1",
  assessmentRuleVersion: "1",
  contentDigest: "digest",
  concept: "Consent",
  contract: { mainGroup },
  legalRequirementLinks: [
    { legalRequirement: { id: "row-b", legalRequirementId: "Q2" } },
    { legalRequirement: { id: "row-a", legalRequirementId: "Q1" } },
  ],
};

function fixture(rules = [rule]) {
  const findMany = jest
    .fn<(_input: unknown) => Promise<unknown[]>>()
    .mockResolvedValue([
      {
        legalRequirementRowId: "row-b",
        documentId: "doc",
        locator: "B",
        contentSha256: "hash-b",
      },
      {
        legalRequirementRowId: "row-a",
        documentId: "doc",
        locator: "A",
        contentSha256: "hash-a",
      },
    ]);
  const prisma = {
    assessmentRule: { findMany: () => Promise.resolve(rules) },
    legalRequirementProvenance: { findMany },
  } as unknown as PrismaService;
  return { loader: new RuleSetRuleInputsLoader(prisma), findMany };
}

describe("rule-set comparison inputs", () => {
  it("retains the declared group and sorts legal IDs and citation keys separately", async () => {
    const { loader, findMany } = fixture();
    const [result] = await loader.load("set");
    expect(result).toMatchObject({
      mainGroup,
      legalRequirementIds: ["Q1", "Q2"],
      citationKeys: ["doc\u0000A", "doc\u0000B"],
      legalCitationKeys: ["doc\u0000A\u0000hash-a", "doc\u0000B\u0000hash-b"],
    });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          ruleSetVersionId: "set",
          legalRequirementRowId: { in: ["row-b", "row-a"] },
        },
      }),
    );
  });

  it("rejects duplicate business IDs before reading provenance", async () => {
    const { loader, findMany } = fixture([rule, rule]);
    await expect(loader.load("set")).rejects.toThrow(
      COMPLIANCE_RULE_SET_FAILURE_CODES.DUPLICATE_ASSESSMENT_RULE_ID,
    );
    expect(findMany).not.toHaveBeenCalled();
  });
});
