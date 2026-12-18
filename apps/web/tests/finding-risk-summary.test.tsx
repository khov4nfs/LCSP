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

  it("shows the rubric level with both dimensions separated onto dedicated header and rationale lines", () => {
    const html = render(RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT, {
      impact: dimension("HIGH", "Biometric data is exposed"),
      exposure: dimension("MEDIUM", "Reachable from the default API"),
    });
    assert.match(html, /Mức độ rủi ro/);
    assert.match(html, /Cao/);
    assert.doesNotMatch(html, /Rủi ro của phát hiện/);

    // Impact and exposure headers must be separated from their rationale paragraph on the line below.
    assert.match(
      html,
      /data-slot="finding-risk-dimension"[^>]*data-dimension="impact"[\s\S]*Tác động[\s\S]*Cao[\s\S]*<\/div>[\s\S]*<p[^>]*>Biometric data is exposed<\/p>/,
    );
    assert.match(
      html,
      /data-slot="finding-risk-dimension"[^>]*data-dimension="exposure"[\s\S]*Khả năng xảy ra[\s\S]*Trung bình[\s\S]*<\/div>[\s\S]*<p[^>]*>Reachable from the default API<\/p>/,
    );
  });

  it("labels a violation recorded without a basis as not assessed", () => {
    const html = render(RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT);
    assert.match(html, /Mức độ rủi ro/);
    assert.match(html, /Chưa đánh giá/);
    assert.doesNotMatch(html, /Rủi ro của phát hiện/);
  });

  it("shows nothing for a compliant decision", () => {
    assert.equal(render(RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT), "");
  });
});
