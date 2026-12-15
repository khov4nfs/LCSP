import { describe, expect, it } from "@jest/globals";
import {
  CARRY_FORWARD_CITATION_CHANGES as CHANGE,
  CARRY_FORWARD_CLASSIFICATIONS as CLASS,
} from "@lcsp/contracts/legal-rule-catalog";

import {
  classifyCarryForward,
  findNewProvisionKeys,
  provisionKey,
  splitProvisionKey,
  type ProvisionWording,
} from "./carry-forward-classification.js";

const wording = (
  fingerprints: string[],
  effectiveFingerprints?: string[] | null,
): ProvisionWording => ({ fingerprints, effectiveFingerprints });

const DOC = "doc-1";
const draftOf = (
  entries: Array<[string, ProvisionWording]>,
): Map<string, ProvisionWording> =>
  new Map(
    entries.map(([locator, value]) => [provisionKey(DOC, locator), value]),
  );
const cite = (locator: string, base: ProvisionWording) => ({
  documentId: DOC,
  locator,
  base,
});

describe("classifyCarryForward", () => {
  it("is UNCHANGED when every cited provision keeps the same wording", () => {
    const verdict = classifyCarryForward(
      {
        legalRuleId: "rule-1",
        citations: [
          cite("Điều 10", wording(["a"])),
          cite("Điều 11", wording(["b"])),
        ],
      },
      draftOf([
        ["Điều 10", wording(["a"])],
        ["Điều 11", wording(["b"])],
      ]),
    );
    expect(verdict).toEqual({
      legalRuleId: "rule-1",
      classification: CLASS.UNCHANGED,
      changes: [],
    });
  });

  it("treats wording as unchanged when any plausible layout reading matches", () => {
    // A gazette page header can be read before or after its page number; either reading proves the same text.
    const verdict = classifyCarryForward(
      {
        legalRuleId: "rule-1",
        citations: [cite("Điều 10", wording(["reading-1", "reading-2"]))],
      },
      draftOf([["Điều 10", wording(["reading-2", "reading-3"])]]),
    );
    expect(verdict.classification).toBe(CLASS.UNCHANGED);
  });

  it("is CONTENT_CHANGED when the stored wording differs", () => {
    const verdict = classifyCarryForward(
      {
        legalRuleId: "rule-1",
        citations: [
          cite("Điều 10", wording(["a"])),
          cite("Điều 11", wording(["b"])),
        ],
      },
      draftOf([
        ["Điều 10", wording(["a"])],
        ["Điều 11", wording(["changed"])],
      ]),
    );
    expect(verdict.classification).toBe(CLASS.CONTENT_CHANGED);
    expect(verdict.changes).toEqual([
      { documentId: DOC, locator: "Điều 11", change: CHANGE.CONTENT_CHANGED },
    ]);
  });

  it("is CITATION_REMOVED when a cited provision no longer exists in the draft", () => {
    const verdict = classifyCarryForward(
      { legalRuleId: "rule-1", citations: [cite("Điều 10", wording(["a"]))] },
      draftOf([]),
    );
    expect(verdict.classification).toBe(CLASS.CITATION_REMOVED);
    expect(verdict.changes).toEqual([
      { documentId: DOC, locator: "Điều 10", change: CHANGE.REMOVED },
    ]);
  });

  it("looks a provision up by document as well as locator", () => {
    const verdict = classifyCarryForward(
      {
        legalRuleId: "rule-1",
        citations: [
          { documentId: "doc-2", locator: "Điều 10", base: wording(["a"]) },
        ],
      },
      draftOf([["Điều 10", wording(["a"])]]),
    );
    expect(verdict.classification).toBe(CLASS.CITATION_REMOVED);
  });

  it("is AMENDED when the stored wording is unchanged but the effective wording moved", () => {
    const verdict = classifyCarryForward(
      { legalRuleId: "rule-1", citations: [cite("Điều 10", wording(["a"]))] },
      draftOf([["Điều 10", wording(["a"], ["a-amended"])]]),
    );
    expect(verdict.classification).toBe(CLASS.AMENDED);
    expect(verdict.changes).toEqual([
      { documentId: DOC, locator: "Điều 10", change: CHANGE.AMENDED },
    ]);
  });

  it("prevents an unchanged citation from carrying forward when an amendment is unresolved", () => {
    const verdict = classifyCarryForward(
      { legalRuleId: "rule-1", citations: [cite("Điều 10", wording(["a"]))] },
      draftOf([["Điều 10", { ...wording(["a"]), effectUnresolved: true }]]),
    );
    expect(verdict).toMatchObject({
      classification: CLASS.EFFECT_UNRESOLVED,
      changes: [
        {
          documentId: DOC,
          locator: "Điều 10",
          change: CHANGE.EFFECT_UNRESOLVED,
        },
      ],
    });
  });

  it("ranks unresolved wording above an amendment and below changed stored wording", () => {
    const citations = [
      cite("Điều 1", wording(["a"])),
      cite("Điều 2", wording(["b"])),
    ];
    const classify = (second: string[]) =>
      classifyCarryForward(
        { legalRuleId: "rule-1", citations },
        draftOf([
          ["Điều 1", { ...wording(["a"]), effectUnresolved: true }],
          ["Điều 2", wording(second, ["amended"])],
        ]),
      );
    expect(classify(["b"]).classification).toBe(CLASS.EFFECT_UNRESOLVED);
    expect(classify(["changed"]).classification).toBe(CLASS.CONTENT_CHANGED);
  });

  it("is AMENDED when an amendment that applied on the base no longer applies on the draft", () => {
    const verdict = classifyCarryForward(
      {
        legalRuleId: "rule-1",
        citations: [cite("Điều 10", wording(["a"], ["a-amended"]))],
      },
      draftOf([["Điều 10", wording(["a"])]]),
    );
    expect(verdict.classification).toBe(CLASS.AMENDED);
  });

  it("is UNCHANGED when the same amendment applies on both sides", () => {
    const verdict = classifyCarryForward(
      {
        legalRuleId: "rule-1",
        citations: [cite("Điều 10", wording(["a"], ["x"]))],
      },
      draftOf([["Điều 10", wording(["a"], ["x"])]]),
    );
    expect(verdict.classification).toBe(CLASS.UNCHANGED);
  });

  it("is AMENDED when the provision is removed in force on the draft only", () => {
    const verdict = classifyCarryForward(
      { legalRuleId: "rule-1", citations: [cite("Điều 10", wording(["a"]))] },
      draftOf([["Điều 10", wording(["a"], [])]]),
    );
    expect(verdict.classification).toBe(CLASS.AMENDED);
  });

  it("is UNCHANGED when the provision is removed in force on both sides", () => {
    const verdict = classifyCarryForward(
      {
        legalRuleId: "rule-1",
        citations: [cite("Điều 10", wording(["a"], []))],
      },
      draftOf([["Điều 10", wording(["a"], [])]]),
    );
    expect(verdict.classification).toBe(CLASS.UNCHANGED);
  });

  it("reports changed stored wording ahead of an effective change on the same citation", () => {
    const verdict = classifyCarryForward(
      { legalRuleId: "rule-1", citations: [cite("Điều 10", wording(["a"]))] },
      draftOf([["Điều 10", wording(["b"], ["b-amended"])]]),
    );
    expect(verdict.changes).toEqual([
      { documentId: DOC, locator: "Điều 10", change: CHANGE.CONTENT_CHANGED },
    ]);
  });

  it("ranks the most severe change for the rule and lists every changed citation in citation order", () => {
    const verdict = classifyCarryForward(
      {
        legalRuleId: "rule-1",
        citations: [
          cite("Điều 1", wording(["a"])),
          cite("Điều 2", wording(["b"])),
          cite("Điều 3", wording(["c"])),
          cite("Điều 4", wording(["d"])),
        ],
      },
      draftOf([
        ["Điều 1", wording(["a"], ["a-amended"])],
        ["Điều 2", wording(["changed"])],
        ["Điều 4", wording(["d"])],
      ]),
    );
    expect(verdict.classification).toBe(CLASS.CITATION_REMOVED);
    expect(verdict.changes).toEqual([
      { documentId: DOC, locator: "Điều 1", change: CHANGE.AMENDED },
      { documentId: DOC, locator: "Điều 2", change: CHANGE.CONTENT_CHANGED },
      { documentId: DOC, locator: "Điều 3", change: CHANGE.REMOVED },
    ]);
  });

  it("never proves a rule unchanged when it cites nothing", () => {
    const verdict = classifyCarryForward(
      { legalRuleId: "rule-1", citations: [] },
      draftOf([]),
    );
    expect(verdict.classification).toBe(CLASS.CONTENT_CHANGED);
  });

  it("never proves a provision unchanged without any fingerprint to compare", () => {
    const verdict = classifyCarryForward(
      { legalRuleId: "rule-1", citations: [cite("Điều 10", wording([]))] },
      draftOf([["Điều 10", wording([])]]),
    );
    expect(verdict.classification).toBe(CLASS.CONTENT_CHANGED);
  });
});

describe("findNewProvisionKeys", () => {
  it("returns draft provisions the base did not have, once and in a stable order", () => {
    const base = [provisionKey(DOC, "Điều 1"), provisionKey(DOC, "Điều 2")];
    const draft = [
      provisionKey(DOC, "Điều 9"),
      provisionKey(DOC, "Điều 1"),
      provisionKey(DOC, "Điều 3"),
      provisionKey(DOC, "Điều 9"),
    ];
    expect(findNewProvisionKeys(base, draft)).toEqual([
      provisionKey(DOC, "Điều 3"),
      provisionKey(DOC, "Điều 9"),
    ]);
  });

  it("returns nothing when the draft adds no provision", () => {
    expect(
      findNewProvisionKeys(
        [provisionKey(DOC, "Điều 1")],
        [provisionKey(DOC, "Điều 1")],
      ),
    ).toEqual([]);
  });
});

describe("splitProvisionKey", () => {
  it("returns the document and locator a key was built from", () => {
    expect(splitProvisionKey(provisionKey("doc-1", "art-7::cl-5"))).toEqual({
      documentId: "doc-1",
      locator: "art-7::cl-5",
    });
  });
});
