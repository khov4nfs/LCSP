import { expect, it } from "@jest/globals";
import {
  LEGAL_CHANGE_TYPES,
  LEGAL_DEPENDENCY_COMPLETENESS,
  legalChangeReportSchema,
  legalDependencyManifestSchema,
} from "../src/assessment-domain/index.ts";

const manifest = {
  assessmentRuleId: "obligation",
  primaryProvisions: [
    { documentId: "law", locator: "art-1", contentSha256: "source-digest" },
  ],
  definitions: [],
  exceptions: [],
  exceptionTextDigests: [],
  applicabilityConditions: [],
  semanticClaimIds: [],
  effectDependencies: [],
  incomingRelations: [],
  effectiveDate: "2026-12-14",
  effectPolicyRevision: "legal-effect-v1",
  semanticClosureDigest: "closure",
  effectiveContentDigest: "wording",
  incomingRelationsDigest: "relations",
  ruleContentDigest: "rule",
  dependencyDigest: "snapshot",
  completeness: LEGAL_DEPENDENCY_COMPLETENESS.COMPLETE,
  incompleteReasons: [],
};

it("validates an immutable snapshot and refuses internal chunk row ids", () => {
  expect(legalDependencyManifestSchema.parse(manifest)).toEqual(manifest);
  expect(
    legalDependencyManifestSchema.safeParse({
      ...manifest,
      primaryProvisions: [
        { ...manifest.primaryProvisions[0], chunkId: "row-id" },
      ],
    }).success,
  ).toBe(false);
  expect(
    legalDependencyManifestSchema.safeParse({
      ...manifest,
      effectiveDate: "2026-02-30",
    }).success,
  ).toBe(false);
});

it("binds legal changes to portable provisions and affected assessment rules", () => {
  const report = {
    baseLegalVersion: "base",
    targetLegalVersion: "target",
    changes: [
      {
        type: LEGAL_CHANGE_TYPES.PROVISION_AMENDED,
        documentId: "law",
        locator: "art-1",
        affectedRuleIds: ["obligation"],
      },
    ],
    uncoveredNewProvisions: [{ documentId: "law", locator: "art-2" }],
  };
  expect(legalChangeReportSchema.parse(report)).toEqual(report);
});
