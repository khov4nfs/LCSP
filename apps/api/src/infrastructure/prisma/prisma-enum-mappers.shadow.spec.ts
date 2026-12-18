import { describe, expect, it } from "@jest/globals";
import {
  CODE_RULE_VERDICTS,
  REASSESSMENT_RULE_ACTIONS,
  SHADOW_OUTCOMES,
} from "@lcsp/contracts/assessment-domain";
import {
  CodeRuleVerdict as PrismaCodeRuleVerdict,
  ReassessmentRuleAction as PrismaReassessmentRuleAction,
  ShadowOutcome as PrismaShadowOutcome,
} from "@prisma/client";
import {
  fromPrismaCodeRuleVerdict,
  fromPrismaReassessmentRuleAction,
  fromPrismaShadowOutcome,
  toPrismaCodeRuleVerdict,
  toPrismaReassessmentRuleAction,
  toPrismaShadowOutcome,
} from "./prisma-enum-mappers.js";

describe("shadow evaluation enum mappers", () => {
  it.each([
    [
      CODE_RULE_VERDICTS,
      PrismaCodeRuleVerdict,
      toPrismaCodeRuleVerdict,
      fromPrismaCodeRuleVerdict,
    ],
    [
      REASSESSMENT_RULE_ACTIONS,
      PrismaReassessmentRuleAction,
      toPrismaReassessmentRuleAction,
      fromPrismaReassessmentRuleAction,
    ],
    [
      SHADOW_OUTCOMES,
      PrismaShadowOutcome,
      toPrismaShadowOutcome,
      fromPrismaShadowOutcome,
    ],
  ] as const)(
    "round-trips every value and covers both value sets exactly",
    (contract, prismaEnum, toPrisma, fromPrisma) => {
      expect(Object.values(prismaEnum).sort()).toEqual(
        Object.values(contract).sort(),
      );
      for (const value of Object.values(contract)) {
        const mapped = (toPrisma as (input: string) => string)(value);
        expect(mapped).toBe(value);
        expect((fromPrisma as (input: string) => string)(mapped)).toBe(value);
      }
    },
  );

  it("rejects an unknown or prototype key instead of passing it through", () => {
    expect(() => toPrismaShadowOutcome("MAYBE" as never)).toThrow();
    expect(() => toPrismaCodeRuleVerdict("constructor" as never)).toThrow();
    expect(() =>
      fromPrismaReassessmentRuleAction("toString" as never),
    ).toThrow();
  });
});
