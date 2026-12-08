// rule-set-diff.spec.ts
import { describe, expect, it } from "@jest/globals";
import { RULE_SET_DIFF_CHANGE_KINDS as K } from "@lcsp/contracts/compliance-rule-set";
import { diffRuleSets, type RuleFingerprint } from "./rule-set-diff.js";

const fp = (id: string, digest: string, concept = id): RuleFingerprint => ({
  assessmentRuleId: id,
  contentDigest: digest.repeat(64).slice(0, 64),
  concept,
});

describe("diffRuleSets", () => {
  it("classifies added, removed, changed and unchanged rules", () => {
    const result = diffRuleSets(
      [fp("a", "1"), fp("b", "2"), fp("c", "3")],
      [fp("b", "2"), fp("c", "9"), fp("d", "4")],
    );
    expect(result).toMatchObject({
      added: 1,
      removed: 1,
      changed: 1,
      unchanged: 1,
      overlap: 2,
    });
    expect(result.entries.map((e) => [e.assessmentRuleId, e.kind])).toEqual([
      ["a", K.REMOVED],
      ["c", K.CHANGED],
      ["d", K.ADDED],
    ]);
    const changed = result.entries.find((e) => e.kind === K.CHANGED)!;
    expect(changed.baseDigest).toBe("3".repeat(64));
    expect(changed.candidateDigest).toBe("9".repeat(64));
  });

  it("is independent of input order", () => {
    const base = [fp("a", "1"), fp("b", "2")];
    const candidate = [fp("b", "3"), fp("c", "4")];
    expect(diffRuleSets([...base].reverse(), [...candidate].reverse())).toEqual(
      diffRuleSets(base, candidate),
    );
  });

  it("reports everything as added against an empty base and zero overlap", () => {
    const result = diffRuleSets([], [fp("a", "1"), fp("b", "2")]);
    expect(result).toMatchObject({ added: 2, removed: 0, overlap: 0 });
  });

  it("reports nothing for two empty sets", () => {
    expect(diffRuleSets([], [])).toEqual({
      added: 0,
      removed: 0,
      changed: 0,
      unchanged: 0,
      overlap: 0,
      entries: [],
    });
  });

  it("rejects duplicate identifiers inside one side", () => {
    expect(() => diffRuleSets([fp("a", "1"), fp("a", "2")], [])).toThrow(
      /duplicate assessmentRuleId a/,
    );
  });
});
