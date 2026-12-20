import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RULE_AUDIT_PROGRESS_STATES } from "@lcsp/contracts/assessment-domain";
import { RULE_DECISION_COMPLIANCE_OUTCOMES } from "@lcsp/contracts/assessment";

import { AssessmentScopeBanner } from "../src/features/assessment-runtime/components/molecules/assessment-scope-banner";
import { summarizePreviousResults } from "../src/features/assessment-runtime/utils/previous-result";
import { setAppLocale } from "../src/lib/locale";

const P = RULE_AUDIT_PROGRESS_STATES;
const C = RULE_DECISION_COMPLIANCE_OUTCOMES;

describe("AssessmentScopeBanner selected-rule headline and reconciled counts", () => {
  beforeEach(() => {
    setAppLocale("vi");
  });

  afterEach(() => {
    setAppLocale("en");
  });

  it("displays only the count of rules with results (not a/b) and reconciles all outcome cells with selected rules", () => {
    // 3 selected rules out of 6 in the catalog: 1 compliant, 1 non-applicable (otherResults), 1 queued, plus 3 NOT_SELECTED.
    const summary = summarizePreviousResults(
      [
        { progress: P.RESULT_READY, previousCompliance: C.COMPLIANT, decisionId: "d1" },
        { progress: P.RESULT_READY, previousCompliance: null, decisionId: "d2" },
        { progress: P.QUEUED, previousCompliance: null, decisionId: null },
        { progress: P.NOT_SELECTED, previousCompliance: null, decisionId: null },
        { progress: P.NOT_SELECTED, previousCompliance: null, decisionId: null },
        { progress: P.NOT_SELECTED, previousCompliance: null, decisionId: null },
      ],
      { includeOtherResults: true, selectedOnly: true },
    );

    const html = renderToStaticMarkup(<AssessmentScopeBanner summary={summary} />);

    assert.match(html, /quy tắc đã có kết quả đánh giá/);
    assert.match(html, /Không áp dụng/);
    assert.match(html, /Chưa đủ chứng cứ/);
    assert.doesNotMatch(html, /Kết quả khác/);
    // Headline must show only the count with results ("2"), never "2 / 3" or "2 / 6".
    assert.doesNotMatch(html, /\d+\s*\/\s*\d+/);
    assert.match(html, /<p[^>]*>2<\/p>/);

    // Every metric cell count in the <dl> must add up to the 3 selected rules.
    const cellCounts = Array.from(
      html.matchAll(/<dd[^>]*>([^<]+)<\/dd>/g),
      (match) => Number(match[1].replace(/[,.]/g, "")),
    );
    assert.equal(
      cellCounts.reduce((acc, value) => acc + value, 0),
      3,
      `Expected outcome cells ${JSON.stringify(cellCounts)} to sum to 3 selected rules`,
    );
  });
});
