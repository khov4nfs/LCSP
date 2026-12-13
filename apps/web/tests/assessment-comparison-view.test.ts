import assert from "node:assert/strict";
import { test } from "node:test";
import {
  RULE_TRANSITIONS as T,
  type RuleComparison,
} from "@lcsp/contracts/assessment-domain";
import {
  groupRulesByMainGroup,
  percentOf,
  splitGroupedRows,
} from "../src/features/assessment-comparison/utils/comparison-view";

test("progress is rounded and handles no common rules", () => {
  assert.equal(percentOf(0, 0), 0);
  assert.equal(percentOf(18, 30), 60);
  assert.equal(percentOf(24, 30), 80);
});

test("keeps split members together and has a visible ungrouped bucket", () => {
  const rules = [
    { transition: T.IMPROVED, mainGroup: "G1", lineageGroupId: null },
    { transition: T.NOT_COMPARABLE, mainGroup: null, lineageGroupId: "split" },
    { transition: T.NOT_COMPARABLE, mainGroup: null, lineageGroupId: "split" },
  ] as RuleComparison[];
  assert.deepEqual(splitGroupedRows(rules), {
    rows: [rules[0]],
    groups: [{ groupId: "split", rules: rules.slice(1) }],
  });
  const groups = groupRulesByMainGroup(rules);
  assert.equal(
    groups.find(({ group }) => group === null)?.counts[T.NOT_COMPARABLE],
    2,
  );
  assert.equal(
    groups.find(({ group }) => group === "G1")?.counts[T.IMPROVED],
    1,
  );
});
