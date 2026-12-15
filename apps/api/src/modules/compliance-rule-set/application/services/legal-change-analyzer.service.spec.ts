import { expect, it, jest } from "@jest/globals";
import {
  LEGAL_CHANGE_TYPES,
  LEGAL_DEPENDENCY_COMPLETENESS,
  type LegalDependencyManifest,
} from "@lcsp/contracts/assessment-domain";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { LegalChangeAnalyzerService } from "./legal-change-analyzer.service.js";
import type { LegalDependencyManifestService } from "./legal-dependency-manifest.service.js";

it("reports truly uncovered source additions without reconstructing absent assessment history", async () => {
  const newCovered = {
    documentId: "law",
    locator: "art-2",
    contentSha256: "content",
  };
  const stored = {
    assessmentRuleId: "rule",
    primaryProvisions: [newCovered],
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
    dependencyDigest: "projection",
    completeness: LEGAL_DEPENDENCY_COMPLETENESS.COMPLETE,
    incompleteReasons: [],
  } satisfies LegalDependencyManifest;
  const db = {
    complianceRuleSetVersion: {
      findUniqueOrThrow: ({ where }: { where: { id: string } }) =>
        Promise.resolve({
          legalSourceVersionId: where.id,
        }),
    },
    legalDocumentChunk: {
      findMany: ({ where }: { where: { legalSourceVersionId: string } }) =>
        Promise.resolve(
          (where.legalSourceVersionId === "base"
            ? ["art-1"]
            : ["art-1", "art-2", "art-3"]
          ).map((locator) => ({ documentId: "law", locator })),
        ),
    },
  } as unknown as PrismaService;
  const build = jest.fn<LegalDependencyManifestService["build"]>();
  const service = new LegalChangeAnalyzerService(db, {
    build,
  } as unknown as LegalDependencyManifestService);

  await expect(
    service.analyze(
      "base",
      "target",
      new Date("2026-12-14"),
      new Map(),
      new Map([["rule", stored]]),
    ),
  ).resolves.toEqual({
    baseLegalVersion: "base",
    targetLegalVersion: "target",
    changes: [
      {
        type: LEGAL_CHANGE_TYPES.PROVISION_ADDED,
        documentId: "law",
        locator: "art-2",
        affectedRuleIds: ["rule"],
      },
    ],
    uncoveredNewProvisions: [{ documentId: "law", locator: "art-3" }],
  });
  expect(build).not.toHaveBeenCalled();
});
