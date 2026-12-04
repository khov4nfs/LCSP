import { describe, expect, it } from "@jest/globals";
import {
  LEGAL_RELATION_DIRECTIONS,
  LEGAL_RELATION_KINDS,
  LEGAL_RELATION_REVIEW_STATES,
  legalRelationListQuerySchema,
  reviewLegalRelationRequestSchema,
} from "../src/legal-source/relations.ts";

describe("legal relation contracts", () => {
  it("exposes the six kinds in SCREAMING_SNAKE_CASE", () => {
    expect(Object.keys(LEGAL_RELATION_KINDS).sort()).toEqual([
      "AMENDS",
      "CITES",
      "IMPLEMENTS",
      "LEGAL_BASIS",
      "REPEALS",
      "REPLACES",
    ]);
    for (const [key, value] of Object.entries(LEGAL_RELATION_KINDS)) {
      expect(value).toBe(key);
    }
  });

  it("review request accepts CONFIRMED and REJECTED only", () => {
    expect(
      reviewLegalRelationRequestSchema.safeParse({
        decision: LEGAL_RELATION_REVIEW_STATES.CONFIRMED,
      }).success,
    ).toBe(true);
    expect(
      reviewLegalRelationRequestSchema.safeParse({
        decision: LEGAL_RELATION_REVIEW_STATES.REJECTED,
      }).success,
    ).toBe(true);
    expect(
      reviewLegalRelationRequestSchema.safeParse({
        decision: LEGAL_RELATION_REVIEW_STATES.SUGGESTED,
      }).success,
    ).toBe(false);
  });

  it("list query defaults direction to BOTH", () => {
    const parsed = legalRelationListQuerySchema.parse({});
    expect(parsed.direction).toBe(LEGAL_RELATION_DIRECTIONS.BOTH);
  });
});
