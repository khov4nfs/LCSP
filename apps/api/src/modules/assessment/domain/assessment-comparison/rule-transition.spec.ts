import { describe, expect, it } from "@jest/globals";
import {
  RULE_APPLICABILITY_CHANGES as AC,
  RULE_COMPARISON_VERDICTS as V,
  RULE_NOT_COMPARABLE_REASONS as NR,
  RULE_TRANSITIONS as T,
  RULE_TRANSITION_DETAILS as D,
} from "@lcsp/contracts/assessment-domain";
import { classifyVerdictTransition } from "./rule-transition.js";

const r = (
  transition: string,
  detail: string | null = null,
  applicabilityChange: string | null = null,
  notComparableReason: string | null = null,
) => ({ transition, detail, applicabilityChange, notComparableReason });

describe("classifyVerdictTransition", () => {
  it.each([
    [V.NON_COMPLIANT, V.COMPLIANT, r(T.IMPROVED)],
    [V.COMPLIANT, V.NON_COMPLIANT, r(T.REGRESSED)],
    [V.NON_COMPLIANT, V.NON_COMPLIANT, r(T.UNCHANGED, D.ISSUE_REMAINS)],
    [V.COMPLIANT, V.COMPLIANT, r(T.UNCHANGED)],
    [V.INSUFFICIENT_EVIDENCE, V.COMPLIANT, r(T.IMPROVED, D.EVIDENCE_RESOLVED)],
    [V.COMPLIANT, V.INSUFFICIENT_EVIDENCE, r(T.REGRESSED, D.EVIDENCE_GAP)],
    [V.INSUFFICIENT_EVIDENCE, V.INSUFFICIENT_EVIDENCE, r(T.UNCHANGED)],
    [V.NOT_APPLICABLE, V.NOT_APPLICABLE, r(T.UNCHANGED)],
    [
      V.NOT_APPLICABLE,
      V.NON_COMPLIANT,
      r(T.NOT_COMPARABLE, null, AC.BECAME_APPLICABLE, NR.APPLICABILITY_CHANGED),
    ],
    [
      V.COMPLIANT,
      V.NOT_APPLICABLE,
      r(
        T.NOT_COMPARABLE,
        null,
        AC.BECAME_NOT_APPLICABLE,
        NR.APPLICABILITY_CHANGED,
      ),
    ],
    [
      V.NON_COMPLIANT,
      V.INSUFFICIENT_EVIDENCE,
      r(T.NOT_COMPARABLE, null, null, NR.UNCERTAIN_VERDICT_SHIFT),
    ],
    [
      V.INSUFFICIENT_EVIDENCE,
      V.NON_COMPLIANT,
      r(T.NOT_COMPARABLE, null, null, NR.UNCERTAIN_VERDICT_SHIFT),
    ],
    [V.NOT_RUN, V.COMPLIANT, r(T.NOT_COMPARABLE, null, null, NR.NOT_RUN_BASE)],
    [
      V.COMPLIANT,
      V.NOT_RUN,
      r(T.NOT_COMPARABLE, null, null, NR.NOT_RUN_TARGET),
    ],
    [V.NOT_RUN, V.NOT_RUN, r(T.NOT_COMPARABLE, null, null, NR.NOT_RUN_BASE)],
  ])("%s -> %s", (previous, current, expected) => {
    expect(classifyVerdictTransition(previous, current)).toEqual(expected);
  });
});
