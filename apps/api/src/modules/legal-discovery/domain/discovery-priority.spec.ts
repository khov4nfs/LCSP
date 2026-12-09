import { describe, expect, it } from "@jest/globals";
import { LEGAL_RELATION_KINDS as K } from "@lcsp/contracts/legal-source";

import {
  LEGAL_DISCOVERY_REFERENCE_PRIORITIES as P,
  referencePriorityOf,
  referencedCandidateKeys,
} from "./discovery-priority.js";

describe("referencePriorityOf", () => {
  it("treats relations that change or detail obligations as real dependencies", () => {
    for (const kind of [K.IMPLEMENTS, K.AMENDS, K.REPEALS, K.REPLACES]) {
      expect(referencePriorityOf(kind)).toBe(P.HIGH);
    }
  });

  it("treats a plain citation as a weak dependency", () => {
    expect(referencePriorityOf(K.CITES)).toBe(P.LOW);
  });

  it("ignores a legal basis, which only states why the document was issued", () => {
    expect(referencePriorityOf(K.LEGAL_BASIS)).toBe(P.NONE);
  });
});

describe("referencedCandidateKeys", () => {
  it("reads the candidate key of the cited instrument", () => {
    expect(referencedCandidateKeys("Nghị định số 134/2025/NĐ-CP")).toEqual([
      "134-2025-ND-CP",
    ]);
  });

  it("finds the instrument inside a provision locator", () => {
    expect(
      referencedCandidateKeys("khoản 2 Điều 10 Nghị định 134/2025/NĐ-CP"),
    ).toEqual(["134-2025-ND-CP"]);
  });

  it("returns every distinct instrument once", () => {
    expect(
      referencedCandidateKeys(
        "Luật 116/2025/QH15 và Nghị định 134/2025/NĐ-CP, Luật 116/2025/QH15",
      ),
    ).toEqual(["116-2025-QH15", "134-2025-ND-CP"]);
  });

  it("skips a number without a year, which cannot be matched to one candidate", () => {
    expect(referencedCandidateKeys("Quyết định số 15/QĐ-TTg")).toEqual([]);
  });

  it("returns nothing when no instrument number is named", () => {
    expect(referencedCandidateKeys("khoản 2 Điều 10 của Luật này")).toEqual([]);
  });
});
