import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  classifyReviewedVnAiRisk,
  type VnAiRiskClassificationInput,
} from "@lcsp/contracts/assessment-report";

// Shared public synthetic corpus is a deterministic regression gate, not a live-model score.
const corpus = JSON.parse(readFileSync(
  new URL("../deepagents/evals/corpora/lcsp-437-risk-classification-v1/cases.json", import.meta.url),
  "utf8",
)) as {
  cases: Array<{
    id: string;
    input: VnAiRiskClassificationInput;
    expected: { status: string; riskLevel: string | null };
  }>;
};

for (const fixture of corpus.cases) {
  test("LCSP-437 statutory precedence: " + fixture.id, () => {
    const result = classifyReviewedVnAiRisk(fixture.input);
    assert.equal(result.status, fixture.expected.status);
    assert.equal(result.riskLevel, fixture.expected.riskLevel);
    assert.deepEqual(result, classifyReviewedVnAiRisk(fixture.input));
  });
}
