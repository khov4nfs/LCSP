// rule-set-fingerprints.spec.ts
import { describe, expect, it, jest } from "@jest/globals";
import {
  loadActiveRuleSet,
  loadRuleSetFingerprints,
  packetRuleFingerprints,
} from "./rule-set-fingerprints.js";
import {
  canonicalJson,
  sha256Hex,
} from "../../domain/compliance-rule-set-integrity.validator.js";

describe("rule set fingerprints", () => {
  it("hashes a packet rule exactly like activation stores contentDigest", () => {
    const rule = {
      assessmentRuleId: "a",
      concept: "Logging",
      extra: { z: 1, a: 2 },
    };
    expect(packetRuleFingerprints([rule])).toEqual([
      {
        assessmentRuleId: "a",
        concept: "Logging",
        contentDigest: sha256Hex(canonicalJson(rule)),
      },
    ]);
  });

  it("reads stored rule fingerprints for one rule set", async () => {
    const findMany = jest
      .fn<(args: unknown) => Promise<unknown>>()
      .mockResolvedValue([
        { assessmentRuleId: "a", contentDigest: "d", concept: "C" },
      ]);
    const tx = { assessmentRule: { findMany } } as never;
    expect(await loadRuleSetFingerprints(tx, "rs-1")).toEqual([
      { assessmentRuleId: "a", contentDigest: "d", concept: "C" },
    ]);
    expect(findMany).toHaveBeenCalledWith({
      where: { ruleSetVersionId: "rs-1" },
      select: {
        assessmentRuleId: true,
        contentDigest: true,
        concept: true,
        contract: true,
      },
    });
  });

  it("returns null when no Rule Set is ACTIVE", async () => {
    const tx = {
      complianceRuleSetVersion: {
        findFirst: jest.fn<() => Promise<null>>().mockResolvedValue(null),
      },
    } as never;
    expect(await loadActiveRuleSet(tx)).toBeNull();
  });
});
