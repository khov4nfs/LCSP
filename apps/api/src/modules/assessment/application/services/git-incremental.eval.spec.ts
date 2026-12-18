import { describe, expect, it } from "@jest/globals";
import {
  CODE_IMPACT_REASONS,
  CODE_REUSE_MODES,
  CODE_RULE_VERDICTS,
  DECISION_REUSE_FAILURE_CODES,
  GRAPH_IMPACT_STATUSES,
} from "@lcsp/contracts/assessment-domain";
import {
  evaluateCase,
  loadGoldCases,
  type CaseOutcome,
} from "../../fixtures/git-incremental/harness.js";
import type { GoldCase } from "../../fixtures/git-incremental/types.js";

/**
 * The corpus of hand-authored gold cases for Stage A of git incremental reassessment. Every verdict, action and reuse
 * decision in the JSON files is written by the author of the case; the system under test (the change classifier, the
 * change-set normalizer, `analyzeCodeImpact`, `planReassessmentRules`, `validateDecisionReuse` and the evidence
 * rebinder) is only run to compare against it.
 */
const cases = loadGoldCases();

// The rows of the acceptance table in the Task A8 brief; every row must be represented by at least one case.
const ACCEPTANCE_ROWS = [
  "Only line positions change",
  "Fix a violating function",
  "Add a bypass path",
  "Remove logging middleware",
  "Change a feature flag",
  "Add an AI dependency",
  "Change in another repository",
  "Graph cannot resolve",
  "Git diff missing",
  "Force push",
  "Docs-only change",
  "Model gateway fails",
];

// Stage B: cases whose dependency graph is RESOLVED or UNRESOLVED, with a hand-written graph result per case. Each is the
// scenario the Task B5 brief names; every one must be represented.
const GRAPH_ROWS = [
  "Graph: bypass in an uncited route",
  "Graph: unrelated module changed",
  "Graph: caller changed",
  "Graph: callee changed",
  "Graph: new call path only in the new graph",
  "Graph: removed dependency only in the old graph",
  "Graph: dynamic dispatch",
  "Graph: cross-repository call edge",
  "Graph: unsupported language",
  "Graph: unresolved files in a resolved result",
  "Graph: coverage at the repository root",
  "Graph: multi-repository graph is ignored",
];

interface CorpusMetrics {
  rules: number;
  incorrectReuseCount: number;
  impactDetectionRecall: number;
  conservativeFallbackRate: number;
  rulesExecutedFraction: number;
}

/**
 * Business purpose: Measure, over the gold corpus, whether the incremental planner ever reuses a decision it must not,
 * whether it flags every truly impacted rule, and how much model work it still sends to Root.
 * Business rules:
 * - incorrectReuseCount: rules the system would reuse although the gold says they must not be reused.
 * - impactDetectionRecall: truly impacted rules (gold) flagged IMPACTED or UNKNOWN by the system, over truly impacted
 *   rules.
 * - conservativeFallbackRate: rules flagged IMPACTED or UNKNOWN although the gold says the change cannot alter them,
 *   over rules the gold says are not impacted (the price of soundness).
 * - rulesExecutedFraction: rules that run in Root (not reused) over all rules.
 * Execution flow:
 * 1. Fold the per-rule outcomes of every case into the four counters.
 * Failure cases:
 * - A corpus without truly impacted or unimpacted rules yields a ratio of 1 or 0 rather than dividing by zero.
 * Side effects:
 * - Pure function.
 */
function measure(
  entries: ReadonlyArray<{ gold: GoldCase; outcome: CaseOutcome }>,
): CorpusMetrics {
  let rules = 0;
  let incorrect = 0;
  let impactedTruth = 0;
  let impactedFlagged = 0;
  let safeTruth = 0;
  let safeFlagged = 0;
  let executed = 0;
  for (const { gold, outcome } of entries) {
    for (const [ruleId, expectation] of Object.entries(gold.expected.perRule)) {
      const result = outcome.perRule[ruleId];
      const flagged =
        result.verdict === CODE_RULE_VERDICTS.IMPACTED ||
        result.verdict === CODE_RULE_VERDICTS.UNKNOWN;
      rules += 1;
      if (result.reuse && gold.expected.mustNotReuse.includes(ruleId)) {
        incorrect += 1;
      }
      if (!result.reuse) executed += 1;
      if (expectation.truthImpacted) {
        impactedTruth += 1;
        if (flagged) impactedFlagged += 1;
      } else {
        safeTruth += 1;
        if (flagged) safeFlagged += 1;
      }
    }
  }
  return {
    rules,
    incorrectReuseCount: incorrect,
    impactDetectionRecall: impactedTruth ? impactedFlagged / impactedTruth : 1,
    conservativeFallbackRate: safeTruth ? safeFlagged / safeTruth : 0,
    rulesExecutedFraction: rules ? executed / rules : 0,
  };
}

describe("git incremental gold corpus (Stage A, ENFORCED)", () => {
  it("covers every row of the acceptance table", () => {
    expect(new Set(cases.map(({ row }) => row))).toEqual(
      new Set([...ACCEPTANCE_ROWS, ...GRAPH_ROWS]),
    );
    expect(new Set(cases.map(({ id }) => id)).size).toBe(cases.length);
  });

  it("covers every graph scenario with a graph-carrying case", () => {
    for (const row of GRAPH_ROWS) {
      const matching = cases.filter((gold) => gold.row === row);
      expect(matching.length).toBeGreaterThan(0);
      for (const gold of matching) {
        expect(
          gold.repositories.some(
            ({ graph }) =>
              graph?.status === GRAPH_IMPACT_STATUSES.RESOLVED ||
              graph?.status === GRAPH_IMPACT_STATUSES.UNRESOLVED,
          ),
        ).toBe(true);
      }
    }
  });

  it("narrows only the rules the graph does not reach: a reached rule is never reused and an unreached one is", () => {
    const outcomes = Object.fromEntries(
      cases
        .filter(({ row }) => GRAPH_ROWS.includes(row))
        .map((gold) => [gold.id, evaluateCase(gold)]),
    );
    // The bypass is uncited, yet the rule whose middleware it calls is impacted and the others are carried over.
    expect(outcomes["graph-bypass-uncited-route"].perRule).toMatchObject({
      "R-LOGGING": { verdict: CODE_RULE_VERDICTS.IMPACTED, reuse: false },
      "R-CONSENT": { verdict: CODE_RULE_VERDICTS.CLEAN, reuse: true },
      "R-RETENTION": { verdict: CODE_RULE_VERDICTS.CLEAN, reuse: true },
    });
    // An unrelated change reaches no cited file, so nothing goes back to Root.
    expect(
      Object.values(outcomes["graph-unrelated-module"].perRule).every(
        ({ reuse }) => reuse,
      ),
    ).toBe(true);
    // A multi-repository assessment gets no graph narrowing (R9): a RESOLVED graph of one repository that misses the
    // evidence of another repository must not carry that rule over, and no other rule either.
    for (const id of [
      "graph-multi-repository-graph-miss",
      "graph-cross-repository-edge",
    ]) {
      expect(
        Object.values(outcomes[id].perRule).map(
          ({ verdict, reasons, reuse }) => [verdict, reasons, reuse],
        ),
      ).toEqual(
        Object.values(outcomes[id].perRule).map(() => [
          CODE_RULE_VERDICTS.IMPACTED,
          [CODE_IMPACT_REASONS.CODE_IMPACT_UNSCOPED],
          false,
        ]),
      );
    }
    // Unresolved analyses (dynamic dispatch, unsupported language) send every rule to Root.
    for (const id of ["graph-dynamic-dispatch", "graph-unsupported-language"]) {
      expect(
        Object.values(outcomes[id].perRule).map(({ verdict }) => verdict),
      ).toEqual(
        Object.values(outcomes[id].perRule).map(
          () => CODE_RULE_VERDICTS.UNKNOWN,
        ),
      );
    }
  });

  it.each(cases.map((gold) => [gold.id, gold] as const))(
    "%s: gold verdicts equal the production pipeline",
    (_id, gold) => {
      const outcome = evaluateCase(gold);
      expect(
        Object.fromEntries(
          Object.entries(outcome.changeSets).map(([key, set]) => [
            key,
            {
              complete: set.complete,
              incompleteReasons: [...set.incompleteReasons].sort(),
            },
          ]),
        ),
      ).toEqual(gold.expected.changeSets);
      expect(outcome.fileClasses).toEqual(gold.expected.fileClasses);
      expect(outcome.newCapabilitySignals).toEqual(
        gold.expected.newCapabilitySignals,
      );
      expect(Object.keys(outcome.perRule).sort()).toEqual(
        Object.keys(gold.expected.perRule).sort(),
      );
      for (const [ruleId, expected] of Object.entries(gold.expected.perRule)) {
        const actual = outcome.perRule[ruleId];
        expect({
          ruleId,
          verdict: actual.verdict,
          reasons: actual.reasons,
          action: actual.action,
          rebindRequired: actual.rebindRequired,
          reuse: actual.reuse,
        }).toEqual({
          ruleId,
          verdict: expected.verdict,
          reasons: expected.reasons,
          action: expected.action,
          rebindRequired: expected.rebindRequired,
          reuse: expected.reuse,
        });
        if (expected.failureCodes) {
          expect(actual.failureCodes).toEqual(expected.failureCodes);
        }
        if (expected.rebinding) {
          expect(actual.rebinding).toEqual(expected.rebinding);
        }
      }
      if (gold.expected.rootRuns) {
        expect(
          Object.entries(outcome.perRule)
            .filter(([, result]) => !result.reuse)
            .map(([ruleId]) => ruleId)
            .sort(),
        ).toEqual([...gold.expected.rootRuns].sort());
      }
    },
  );

  it.each(cases.map((gold) => [gold.id, gold] as const))(
    "%s: the gold itself is consistent (truly impacted or unprovable rules are never expected to be reused)",
    (_id, gold) => {
      for (const [ruleId, expected] of Object.entries(gold.expected.perRule)) {
        if (expected.truthImpacted) {
          expect(gold.expected.mustNotReuse).toContain(ruleId);
        }
        if (gold.expected.mustNotReuse.includes(ruleId)) {
          expect(expected.reuse).toBe(false);
        }
      }
    },
  );

  it.each(cases.map((gold) => [gold.id, gold] as const))(
    "%s: nothing is carried across a code change while the mode is SHADOW or OFF",
    (_id, gold) => {
      for (const mode of [CODE_REUSE_MODES.SHADOW, CODE_REUSE_MODES.OFF]) {
        const outcome = evaluateCase(gold, mode);
        for (const [ruleId, result] of Object.entries(outcome.perRule)) {
          expect({ mode, ruleId, reuse: result.reuse }).toEqual({
            mode,
            ruleId,
            reuse: false,
          });
          if (result.action === "REVALIDATE") {
            expect(result.failureCodes).toContain(
              DECISION_REUSE_FAILURE_CODES.CODE_CHANGED,
            );
          }
        }
      }
    },
  );

  it("never reuses a rule it must not and flags every truly impacted rule", () => {
    const entries = cases.map((gold) => ({
      gold,
      outcome: evaluateCase(gold),
    }));
    const metrics = measure(entries);
    expect(metrics.rules).toBeGreaterThan(0);
    expect(metrics.incorrectReuseCount).toBe(0);
    expect(metrics.impactDetectionRecall).toBe(1);
    expect(metrics.conservativeFallbackRate).toBeGreaterThanOrEqual(0);
    expect(metrics.conservativeFallbackRate).toBeLessThanOrEqual(1);
    expect(metrics.rulesExecutedFraction).toBeGreaterThan(0);
    expect(metrics.rulesExecutedFraction).toBeLessThanOrEqual(1);
    // Surfaces the measured values in the test log so a release review can read them.
    process.stdout.write(`git-incremental-eval ${JSON.stringify(metrics)}\n`);
  });

  it("measures an unsound reuse when the gold forbids a reuse the system makes (the metric can fail)", () => {
    const [lineShift] = cases.filter(({ id }) => id === "line-shift-only");
    const forbidding: GoldCase = {
      ...lineShift,
      expected: { ...lineShift.expected, mustNotReuse: ["R-CONSENT"] },
    };
    const metrics = measure([
      { gold: forbidding, outcome: evaluateCase(forbidding) },
    ]);
    expect(metrics.incorrectReuseCount).toBe(1);
  });
});
