import { describe, expect, it } from "@jest/globals";
import {
  LEGAL_CHANGE_TYPES as T,
  LEGAL_DEPENDENCY_COMPLETENESS as C,
  type LegalDependencyManifest,
} from "@lcsp/contracts/assessment-domain";
import {
  LEGAL_RELATION_KINDS,
  LEGAL_RELATION_REVIEW_STATES,
  LEGAL_SOURCE_CHUNK_STATUSES,
} from "@lcsp/contracts/legal-source";
import { analyzeLegalChanges } from "./legal-change-analyzer.js";

const art = {
  documentId: "law",
  locator: "art-1",
  contentSha256: "a",
  legalEffectStatus: LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
};
const old = {
  assessmentRuleId: "rule",
  primaryProvisions: [art],
  definitions: [],
  exceptions: [],
  exceptionTextDigests: [],
  applicabilityConditions: [],
  semanticClaimIds: [],
  effectDependencies: [],
  incomingRelations: [],
  effectiveDate: "2026-12-14",
  effectPolicyRevision: "v1",
  semanticClosureDigest: "closure",
  effectiveContentDigest: "wording",
  incomingRelationsDigest: "links",
  ruleContentDigest: "rule-content",
  dependencyDigest: "law-content",
  completeness: C.COMPLETE,
  incompleteReasons: [],
} satisfies LegalDependencyManifest;

function compare(target: Partial<LegalDependencyManifest>) {
  return analyzeLegalChanges(
    new Map([["rule", old]]),
    new Map([["rule", { ...old, ...target }]]),
  );
}

describe("legal source change report", () => {
  it.each<[Partial<LegalDependencyManifest>, string]>([
    [
      { primaryProvisions: [art, { ...art, locator: "art-2" }] },
      T.PROVISION_ADDED,
    ],
    [{ primaryProvisions: [] }, T.PROVISION_REMOVED],
    [
      { primaryProvisions: [{ ...art, contentSha256: "b" }] },
      T.PROVISION_AMENDED,
    ],
    [
      {
        primaryProvisions: [
          { ...art, legalEffectStatus: LEGAL_SOURCE_CHUNK_STATUSES.REPEALED },
        ],
      },
      T.EFFECT_STATUS_CHANGED,
    ],
    [{ definitions: [art] }, T.DEFINITION_CHANGED],
    [{ exceptionTextDigests: ["exception"] }, T.EXCEPTION_ADDED],
    [{ applicabilityConditions: ["condition"] }, T.APPLICABILITY_CHANGED],
    [{ incomingRelationsDigest: "new-link" }, T.REFERENCE_CHANGED],
    [{ completeness: C.UNRESOLVED }, T.UNRESOLVED_EFFECT],
  ])("reports %j as %s", (patch, type) => {
    expect(compare(patch)).toContainEqual(
      expect.objectContaining({
        type,
        documentId: "law",
        affectedRuleIds: ["rule"],
      }),
    );
  });

  it("reports confirmed incoming amendment evidence as an exception", () => {
    expect(
      compare({
        incomingRelationsDigest: "new",
        incomingRelations: [
          {
            matchKey: "portable",
            kind: LEGAL_RELATION_KINDS.AMENDS,
            reviewState: LEGAL_RELATION_REVIEW_STATES.CONFIRMED,
            fromDocumentId: "other",
            evidenceSha256: "evidence",
          },
        ],
      })[0]?.type,
    ).toBe(T.EXCEPTION_ADDED);
  });

  it("ignores unchanged law and sorts the same affected rule set independently of input ordering", () => {
    expect(compare({})).toEqual([]);
    const original = new Map([
      ["rule-b", old],
      ["rule-a", old],
    ]);
    const changed = new Map([
      ["rule-a", { ...old, applicabilityConditions: ["x"] }],
      ["rule-b", { ...old, applicabilityConditions: ["x"] }],
    ]);
    expect(analyzeLegalChanges(original, changed)).toMatchObject([
      { affectedRuleIds: ["rule-a", "rule-b"] },
    ]);
    expect(
      analyzeLegalChanges(
        new Map([...original].reverse()),
        new Map([...changed].reverse()),
      ),
    ).toEqual(analyzeLegalChanges(original, changed));
  });

  it("includes every rule depending on the same changed provision", () => {
    const previous = new Map([
      ["a", old],
      ["b", old],
    ]);
    const current = new Map([
      ["a", { ...old, applicabilityConditions: ["narrower"] }],
      ["b", old],
    ]);
    expect(analyzeLegalChanges(previous, current)).toMatchObject([
      { type: T.APPLICABILITY_CHANGED, affectedRuleIds: ["a", "b"] },
    ]);
  });
});
