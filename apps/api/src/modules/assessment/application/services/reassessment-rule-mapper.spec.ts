import { describe, expect, it } from "@jest/globals";
import {
  REASSESSMENT_SCOPE_TYPES,
  RULE_AUDIT_SCOPE_MODES,
} from "@lcsp/contracts/assessment-domain";

import { mapReassessmentRules } from "./reassessment-rule-mapper.js";

const rule = (id: string, version = "1") => ({
  assessmentRuleId: id,
  assessmentRuleVersion: version,
});
const catalog = [rule("R1"), rule("R2", "2"), rule("R3")];

describe("mapReassessmentRules", () => {
  it("selects the whole target catalog for FULL_CATALOG and ignores earlier selections", () => {
    expect(
      mapReassessmentRules({
        scopeType: REASSESSMENT_SCOPE_TYPES.FULL_CATALOG,
        previousSelected: [rule("GONE")],
        customRules: [],
        targetCatalog: catalog,
      }),
    ).toEqual({
      scopeMode: RULE_AUDIT_SCOPE_MODES.FULL_RULE_SET,
      selectedRules: catalog,
      unmappedRules: [],
      versionChangedRuleCount: 0,
    });
  });

  it("keeps previously selected rules of an identical catalog without version changes", () => {
    expect(
      mapReassessmentRules({
        scopeType: REASSESSMENT_SCOPE_TYPES.PREVIOUS_SELECTED_RULES,
        previousSelected: [rule("R3"), rule("R1")],
        customRules: [],
        targetCatalog: catalog,
      }),
    ).toEqual({
      scopeMode: RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
      // Target catalog order, not request order.
      selectedRules: [rule("R1"), rule("R3")],
      unmappedRules: [],
      versionChangedRuleCount: 0,
    });
  });

  it("selects the TARGET version when only the version changed and counts it", () => {
    const result = mapReassessmentRules({
      scopeType: REASSESSMENT_SCOPE_TYPES.PREVIOUS_SELECTED_RULES,
      previousSelected: [rule("R2", "1")],
      customRules: [],
      targetCatalog: catalog,
    });
    expect(result.selectedRules).toEqual([rule("R2", "2")]);
    expect(result.versionChangedRuleCount).toBe(1);
    expect(result.unmappedRules).toEqual([]);
  });

  it("reports a rule that no longer exists as unmapped with its old version and does not select it", () => {
    const result = mapReassessmentRules({
      scopeType: REASSESSMENT_SCOPE_TYPES.PREVIOUS_SELECTED_RULES,
      previousSelected: [rule("R1"), rule("RETIRED", "7")],
      customRules: [],
      targetCatalog: catalog,
    });
    expect(result.selectedRules).toEqual([rule("R1")]);
    expect(result.unmappedRules).toEqual([rule("RETIRED", "7")]);
  });

  it("uses the custom rules for a CUSTOM scope", () => {
    const result = mapReassessmentRules({
      scopeType: REASSESSMENT_SCOPE_TYPES.CUSTOM,
      previousSelected: [rule("R1")],
      customRules: [rule("R2", "2")],
      targetCatalog: catalog,
    });
    expect(result.selectedRules).toEqual([rule("R2", "2")]);
    expect(result.scopeMode).toBe(RULE_AUDIT_SCOPE_MODES.SELECTED_RULES);
  });

  it("de-duplicates repeated identities and tolerates an empty previous selection", () => {
    expect(
      mapReassessmentRules({
        scopeType: REASSESSMENT_SCOPE_TYPES.PREVIOUS_SELECTED_RULES,
        previousSelected: [rule("R1"), rule("R1")],
        customRules: [],
        targetCatalog: catalog,
      }).selectedRules,
    ).toEqual([rule("R1")]);
    expect(
      mapReassessmentRules({
        scopeType: REASSESSMENT_SCOPE_TYPES.PREVIOUS_SELECTED_RULES,
        previousSelected: [],
        customRules: [],
        targetCatalog: catalog,
      }).selectedRules,
    ).toEqual([]);
  });
});
