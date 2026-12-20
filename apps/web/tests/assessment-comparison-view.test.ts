import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  RULE_TRANSITIONS as T,
  type RuleComparison,
} from "@lcsp/contracts/assessment-domain";
import { assessmentFinalReportV3Schema } from "@lcsp/contracts/assessment-report";
import { findComparisonReportRule } from "../src/features/assessment-comparison/utils/comparison-report-rule";
import {
  bucketComparisonRules,
  percentOf,
  splitGroupedRows,
  verdictChanged,
} from "../src/features/assessment-comparison/utils/comparison-view";

test("compares recorded verdicts without assigning improvement or regression", () => {
  const pair = {
    previousVerdict: "NOT_APPLICABLE",
    currentVerdict: "COMPLIANT",
    lineageGroupId: null,
  } as RuleComparison;
  assert.equal(verdictChanged(pair), true);
  assert.equal(
    verdictChanged({
      ...pair,
      previousVerdict: "COMPLIANT",
      currentVerdict: "NOT_APPLICABLE",
    }),
    true,
  );
  assert.equal(
    verdictChanged({
      ...pair,
      previousVerdict: "NOT_APPLICABLE",
      currentVerdict: "NOT_APPLICABLE",
    }),
    false,
  );
  assert.equal(
    verdictChanged({
      ...pair,
      previousVerdict: "COMPLIANT",
      currentVerdict: "COMPLIANT",
    }),
    false,
  );
  assert.equal(verdictChanged({ ...pair, previousVerdict: "NOT_RUN" }), null);
  assert.equal(verdictChanged({ ...pair, lineageGroupId: "split" }), null);
});

test("progress is rounded and handles no common rules", () => {
  assert.equal(percentOf(0, 0), 0);
  assert.equal(percentOf(18, 30), 60);
  assert.equal(percentOf(24, 30), 80);
});

test("reads only the exact rule in the pinned assessment report", () => {
  const artifact = assessmentFinalReportV3Schema.parse(
    JSON.parse(
      readFileSync(
        new URL(
          "../src/public/assets/mocks/assessment-comparison-report.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );
  const { assessmentId, artifactId } = artifact;
  const { assessmentRuleId, decision } = artifact.ruleDetails[0];
  // A shared rule ID cannot make an artifact from another comparison side eligible.
  assert.equal(
    findComparisonReportRule(
      artifact,
      artifactId,
      artifactId,
      assessmentRuleId,
    ),
    null,
  );
  assert.equal(
    findComparisonReportRule(
      artifact,
      assessmentId,
      assessmentId,
      assessmentRuleId,
    ),
    null,
  );
  assert.equal(
    findComparisonReportRule(
      artifact,
      assessmentId,
      artifactId,
      "missing-rule",
    ),
    null,
  );
  assert.equal(
    findComparisonReportRule(
      artifact,
      assessmentId,
      artifactId,
      assessmentRuleId,
    )?.rule.rationale,
    decision.rationale,
  );
});

test("keeps split members together and has a visible ungrouped bucket", () => {
  const rules = [
    { transition: T.IMPROVED, mainGroup: "G1", lineageGroupId: null },
    { transition: T.NOT_COMPARABLE, mainGroup: "L1", lineageGroupId: "split" },
    { transition: T.NOT_COMPARABLE, mainGroup: null, lineageGroupId: "split" },
  ] as RuleComparison[];
  assert.deepEqual(splitGroupedRows(rules), {
    rows: [rules[0]],
    groups: [{ groupId: "split", rules: rules.slice(1) }],
  });
  // Catalog grouping must preserve the lineage card even if a member moved between catalog groups.
  assert.deepEqual(bucketComparisonRules(rules), [
    { group: "G1", rows: [rules[0]], lineageGroups: [] },
    {
      group: null,
      rows: [],
      lineageGroups: [{ groupId: "split", rules: rules.slice(1) }],
    },
  ]);
});
