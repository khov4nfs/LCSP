import { describe, expect, it } from "@jest/globals";
import {
  LEGAL_DEPENDENCY_COMPLETENESS as C,
  MANIFEST_COMPONENTS as M,
  type LegalDependencyManifest,
} from "@lcsp/contracts/assessment-domain";
import {
  computeLegalDependencyDigest,
  diffManifests,
} from "./legal-dependency-manifest.js";

const base: Omit<LegalDependencyManifest, "dependencyDigest"> = {
  assessmentRuleId: "rule-1",
  primaryProvisions: [
    { documentId: "doc", locator: "art-1", contentSha256: "a" },
  ],
  definitions: [],
  exceptions: [],
  exceptionTextDigests: [],
  applicabilityConditions: ["b", "a"],
  semanticClaimIds: [],
  effectDependencies: [],
  incomingRelations: [],
  effectiveDate: "2026-12-14",
  effectPolicyRevision: "v1",
  semanticClosureDigest: "empty",
  effectiveContentDigest: "wording",
  incomingRelationsDigest: "empty",
  ruleContentDigest: "rule",
  completeness: C.COMPLETE,
  incompleteReasons: [],
};

function manifest(input: Partial<typeof base> = {}): LegalDependencyManifest {
  const content = { ...base, ...input };
  return {
    ...content,
    dependencyDigest: computeLegalDependencyDigest(content),
  };
}

describe("portable legal dependency digests", () => {
  it("ignores evaluation day and row ids, and canonicalizes unordered components", () => {
    const provision = {
      ...base.primaryProvisions[0],
      chunkId: "different-row",
    };
    expect(
      manifest({
        primaryProvisions: [provision],
        effectiveDate: "2026-12-15",
        applicabilityConditions: ["a", "b"],
      }).dependencyDigest,
    ).toBe(manifest().dependencyDigest);
  });

  it.each<[Partial<typeof base>, string]>([
    [
      {
        primaryProvisions: [
          { documentId: "doc", locator: "art-1", contentSha256: "b" },
        ],
      },
      M.PROVISIONS,
    ],
    [{ effectiveContentDigest: "changed" }, M.EFFECTIVE_CONTENT],
    [{ definitions: base.primaryProvisions }, M.DEFINITIONS],
    [{ exceptionTextDigests: ["exception"] }, M.EXCEPTIONS],
    [{ applicabilityConditions: ["added"] }, M.APPLICABILITY],
    [{ semanticClosureDigest: "closure" }, M.SEMANTIC_CLOSURE],
    [{ incomingRelationsDigest: "reference" }, M.INCOMING_RELATIONS],
    [{ ruleContentDigest: "rule-2" }, M.RULE_CONTENT],
    [{ effectPolicyRevision: "v2" }, M.EFFECT_POLICY],
  ])("detects %j as %s", (update, component) => {
    const previous = manifest();
    const current = manifest(update);
    expect(previous.dependencyDigest).not.toBe(current.dependencyDigest);
    expect(diffManifests(previous, current)).toEqual({
      unchanged: false,
      changed: [component],
    });
  });

  it("never proves reuse with an incomplete manifest", () => {
    expect(diffManifests(manifest(), manifest())).toEqual({
      unchanged: true,
      changed: [],
    });
    expect(
      diffManifests(manifest(), manifest({ completeness: C.INCOMPLETE })),
    ).toEqual({ unchanged: false, changed: [] });
  });
});
