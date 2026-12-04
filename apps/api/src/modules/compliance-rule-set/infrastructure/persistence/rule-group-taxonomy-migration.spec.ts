import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@jest/globals";
import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
  RULE_CATALOG_TAXONOMY_VERSION,
} from "@lcsp/contracts/assessment-domain";
import { RuleCatalogGroupId } from "@prisma/client";

const sql = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20261203120000_rule_group_taxonomy_v2/migration.sql",
  ),
  "utf8",
);

describe("rule group taxonomy V2 migration", () => {
  it("keeps the Prisma enum identical to the contract group ids", () => {
    expect(Object.keys(RuleCatalogGroupId).sort()).toEqual(
      Object.values(RULE_CATALOG_GROUP_IDS).sort(),
    );
  });

  it("creates the enum with every contract group id", () => {
    for (const id of Object.values(RULE_CATALOG_GROUP_IDS))
      expect(sql).toContain(`'${id}'`);
  });

  it("copies the labels of every group from the shared config", () => {
    expect(sql).toContain(`'${RULE_CATALOG_TAXONOMY_VERSION}'`);
    for (const definition of Object.values(RULE_CATALOG_GROUP_DEFINITIONS))
      for (const text of Object.values(definition)) expect(sql).toContain(text);
  });

  it("maps the retired V1 groups, allows self-approval and drops the proposal table", () => {
    expect(sql).toContain(
      "WHEN 'ARCHITECTURE_SAFETY_BY_DESIGN' THEN 'CYBERSECURITY_TECHNICAL_CONTROLS'",
    );
    expect(sql).toContain(
      "WHEN 'TESTING_CHANGE_ASSURANCE' THEN 'AI_RISK_MANAGEMENT_ASSURANCE'",
    );
    expect(sql).toContain('DROP TABLE "RuleCatalogGroupingProposal"');
    expect(sql).toContain(
      '"approvedBy" IS NOT NULL AND "approvedAt" IS NOT NULL',
    );
  });
});
