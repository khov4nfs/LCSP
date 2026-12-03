import { describe, expect, it } from "@jest/globals";
import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
  RULE_CATALOG_GROUP_IMPORT_RATIONALE,
  RULE_CATALOG_TAXONOMY_VERSION,
} from "../src/assessment-domain/index.ts";

const V2_IDS = [
  "AI_RISK_MANAGEMENT_ASSURANCE",
  "AUDIT_TRACEABILITY_ACCOUNTABILITY",
  "CONSENT_AND_NOTICE",
  "CYBERSECURITY_TECHNICAL_CONTROLS",
  "DATA_MODEL_LIFECYCLE",
  "DATA_SHARING_AND_TRANSFER",
  "DATA_SUBJECT_RIGHTS",
  "HUMAN_OVERSIGHT_INTERVENTION",
  "INCIDENT_AND_BREACH_RESPONSE",
  "PROHIBITED_FUNCTIONS_CONTENT_SAFETY",
  "USER_FACING_TRANSPARENCY",
];

describe("rule catalog taxonomy V2", () => {
  it("declares exactly the eleven V2 groups under the V2 taxonomy version", () => {
    expect(Object.values(RULE_CATALOG_GROUP_IDS).sort()).toEqual(V2_IDS);
    expect(RULE_CATALOG_TAXONOMY_VERSION).toBe("LCSP_RULE_THEMES_V2");
  });

  it("retires the two V1-only groups", () => {
    const ids = Object.values(RULE_CATALOG_GROUP_IDS) as string[];
    expect(ids).not.toContain("ARCHITECTURE_SAFETY_BY_DESIGN");
    expect(ids).not.toContain("TESTING_CHANGE_ASSURANCE");
  });

  it("defines non-empty English and Vietnamese labels for every group", () => {
    expect(Object.keys(RULE_CATALOG_GROUP_DEFINITIONS).sort()).toEqual(V2_IDS);
    for (const definition of Object.values(RULE_CATALOG_GROUP_DEFINITIONS)) {
      for (const text of Object.values(definition))
        expect(text.trim().length).toBeGreaterThan(0);
    }
    expect(RULE_CATALOG_GROUP_IMPORT_RATIONALE.en.length).toBeGreaterThan(0);
    expect(RULE_CATALOG_GROUP_IMPORT_RATIONALE.vi.length).toBeGreaterThan(0);
  });

  it("keeps SQL-safe labels because the migration copies them verbatim", () => {
    for (const definition of Object.values(RULE_CATALOG_GROUP_DEFINITIONS))
      for (const text of Object.values(definition))
        expect(text).not.toContain("'");
  });
});
