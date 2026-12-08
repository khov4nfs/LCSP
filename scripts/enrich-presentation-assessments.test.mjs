import { test } from "node:test";
import assert from "node:assert/strict";
import {
  scenarioFor,
  SOURCE,
  buildScenarioRuntime,
} from "./enrich-presentation-assessments.mjs";
test("repository scenarios are deterministic and select only unique catalog rules with repo-specific interviews", () => {
  const rules = Array.from({ length: 194 }, (_, i) => ({
    assessmentRuleId: `rule-${i}`,
  }));
  const seen = new Set(),
    sizes = new Set();
  for (let i = 0; i < 142; i++) {
    const a = { id: `assessment-${i}` },
      s = scenarioFor(a, rules);
    assert.deepEqual(s, scenarioFor(a, rules));
    assert.equal(s.source, SOURCE);
    assert.equal(s.qa.length, 3);
    assert.ok(s.qa[0].question.includes(s.repo.fullName));
    assert.ok(s.qa.every((q) => q.answer.length > 50));
    assert.equal(
      new Set(s.selected.map((x) => x.assessmentRuleId)).size,
      s.selected.length,
    );
    assert.ok(s.selected.every((r) => rules.includes(r)));
    seen.add(s.repo.fullName);
    sizes.add(s.selected.length);
  }
  assert.equal(seen.size, 10);
  assert.ok(sizes.size >= 5);
  assert.throws(() => scenarioFor({ id: "empty" }, []));
});

test("runtime namespace is scoped to its assessment, not the provenance marker", () => {
  const a = {
    id: "11111111-1111-4111-a111-111111111111",
    createdAt: new Date("2026-08-01T00:00:00Z"),
  };
  const r = buildScenarioRuntime(a, "22222222-2222-4222-a222-222222222222", 6);
  assert.equal(r.checkpointNamespace, a.id);
  assert.notEqual(r.checkpointNamespace, SOURCE);
  assert.equal(r.currentExecutionId, null);
  assert.equal(r.checkpointId, null);
  assert.equal(r.eventSequence, 6);
});
