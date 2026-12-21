import { describe, expect, it } from "@jest/globals";

import { buildCustomerReportSummary } from "./generate-assessment-final-report.handler.js";

const settled = {
  evaluatedRulesCount: 3,
  totalRulesCount: 3,
  compliantCount: 2,
  nonCompliantCount: 1,
  notApplicableCount: 0,
  insufficientEvidenceCount: 0,
};

describe("buildCustomerReportSummary", () => {
  it("keeps the established wording when every rule was settled", () => {
    expect(buildCustomerReportSummary(settled)).toBe(
      "Compliance assessment report covering 3 evaluated rules (2 compliant, 1 non-compliant, 0 not applicable).",
    );
  });

  it("states rules the auditor could not settle apart from the compliant and non-compliant totals", () => {
    expect(
      buildCustomerReportSummary({
        ...settled,
        compliantCount: 1,
        nonCompliantCount: 0,
        insufficientEvidenceCount: 2,
      }),
    ).toBe(
      "Compliance assessment report covering 3 evaluated rules (1 compliant, 0 non-compliant, 0 not applicable, 2 not determined (insufficient evidence)).",
    );
  });

  it("keeps the partial-coverage notice alongside the undetermined count", () => {
    expect(
      buildCustomerReportSummary({
        ...settled,
        totalRulesCount: 5,
        insufficientEvidenceCount: 1,
        compliantCount: 1,
      }),
    ).toContain("not determined (insufficient evidence)). Remaining rules");
  });

  it("explains when evaluated rules were excluded for evidence/verification review", () => {
    const summary = buildCustomerReportSummary({
      evaluatedRulesCount: 6,
      totalRulesCount: 17,
      compliantCount: 3,
      nonCompliantCount: 1,
      notApplicableCount: 1,
      insufficientEvidenceCount: 1,
      needsReviewCount: 9,
    });
    expect(summary).toContain("9");
    expect(summary).toContain("need evidence or verification review");
  });
});
