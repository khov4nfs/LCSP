import { describe, expect, it } from "@jest/globals";
import {
  CHANGE_FACTORS as F,
  CHANGE_FACTOR_STATES as S,
} from "@lcsp/contracts/assessment-domain";
import { attributeChanges } from "./change-attribution.js";
import type { AttributionSide } from "./types.js";

const side = (over: Partial<AttributionSide> = {}): AttributionSide => ({
  repositoryPin: "c1",
  legalSourceVersionId: "ls1",
  ruleSetVersionId: "rs1",
  ruleSetDigest: "d1",
  businessFactsDigest: "f1",
  models: ["p/m1"],
  rootAgentVersion: "v1",
  ...over,
});

describe("attributeChanges", () => {
  it("names a sole candidate only when exactly one factor changed and none is unknown", () => {
    const a = attributeChanges(side(), side({ repositoryPin: "c2" }));
    expect(a.factors[F.REPOSITORY]).toBe(S.CHANGED);
    expect(a.soleCandidate).toBe(F.REPOSITORY);
    expect(a.changedFactors).toEqual([F.REPOSITORY]);
    expect(a.causeEstablished).toBe(false);
  });
  it("names no sole candidate when repository and model both changed", () => {
    const a = attributeChanges(
      side(),
      side({ repositoryPin: "c2", models: ["p/m2"] }),
    );
    expect(a.changedFactors).toEqual([F.REPOSITORY, F.MODEL]);
    expect(a.soleCandidate).toBeNull();
  });
  it("marks model and instruction UNKNOWN when either side lacks data, and withholds a sole candidate", () => {
    const a = attributeChanges(
      side({ models: null, rootAgentVersion: null }),
      side({ repositoryPin: "c2" }),
    );
    expect(a.factors[F.MODEL]).toBe(S.UNKNOWN);
    expect(a.factors[F.INSTRUCTION]).toBe(S.UNKNOWN);
    expect(a.unknownFactors).toEqual([F.MODEL, F.INSTRUCTION]);
    expect(a.soleCandidate).toBeNull();
  });
  it("treats rule set as changed when version or digest differs", () => {
    expect(
      attributeChanges(side(), side({ ruleSetDigest: "d2" })).factors[
        F.RULE_SET
      ],
    ).toBe(S.CHANGED);
    expect(
      attributeChanges(side(), side({ ruleSetVersionId: "rs2" })).factors[
        F.RULE_SET
      ],
    ).toBe(S.CHANGED);
  });
  it("reports all UNCHANGED when nothing differs", () => {
    const a = attributeChanges(side(), side());
    expect(a.changedFactors).toEqual([]);
    expect(a.soleCandidate).toBeNull();
  });
});
