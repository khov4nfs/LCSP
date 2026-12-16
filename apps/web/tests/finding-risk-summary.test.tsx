import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  type RuleDecision,
} from "@lcsp/contracts/assessment";

import { FindingRiskSummary } from "../src/features/assessment-runtime/components/molecules/finding-risk-summary.tsx";
import { setAppLocale } from "../src/lib/locale.ts";

const dimension = (level: string, rationale: string) => ({
  level,
  rationale,
  factIds: [],
  evidenceIds: ["00000000-0000-4000-8000-000000000001"],
});

const render = (compliance: string, riskBasis?: object) =>
  renderToStaticMarkup(
    <FindingRiskSummary
      decision={
        {
          applicability: RULE_DECISION_APPLICABILITIES.APPLICABLE,
          compliance,
          riskBasis,
        } as unknown as RuleDecision
      }
    />,
  );

describe("finding risk summary", () => {
  beforeEach(() => setAppLocale("vi"));

  it("shows the rubric level with both dimensions of a violation", () => {
    const html = render(RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT, {
      impact: dimension("HIGH", "Biometric data is exposed"),
      exposure: dimension("MEDIUM", "Reachable from the default API"),
    });
    assert.match(html, /Rủi ro của phát hiện: Cao/);
    assert.match(html, /Tác động: Cao/);
    assert.match(html, /Mức độ phơi nhiễm: Trung bình/);
    assert.match(html, /Reachable from the default API/);
  });

  it("labels a violation recorded without a basis as not assessed", () => {
    assert.match(
      render(RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT),
      /Rủi ro của phát hiện: Chưa đánh giá/,
    );
  });

  it("shows nothing for a compliant decision", () => {
    assert.equal(render(RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT), "");
  });
});
