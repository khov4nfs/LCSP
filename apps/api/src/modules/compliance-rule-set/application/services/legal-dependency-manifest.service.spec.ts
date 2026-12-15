import { describe, expect, it, jest } from "@jest/globals";
import {
  LEGAL_DEPENDENCY_COMPLETENESS as C,
  LEGAL_DEPENDENCY_INCOMPLETE_REASONS as R,
} from "@lcsp/contracts/assessment-domain";
import {
  LEGAL_EFFECTIVE_PROVISION_ISSUES as I,
  LEGAL_RELATION_KINDS,
  LEGAL_RELATION_REVIEW_STATES,
  LEGAL_SOURCE_CHUNK_STATUSES,
} from "@lcsp/contracts/legal-source";
import type { Prisma } from "@prisma/client";
import type { LegalEffectiveProvisionService } from "../../../legal-source/application/services/legal-effective-provision.service.js";
import { LegalDependencyManifestService } from "./legal-dependency-manifest.service.js";

const evaluatedAt = new Date("2026-12-14T00:00:00.000Z");
const input = { ruleSetVersionId: "rules", evaluatedAt };
const effectPlan = { writes: [], states: new Map() };

function fixture(
  chunkId = "chunk",
  hasGraph = true,
  hasAuthoredContext = false,
) {
  const status = LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE;
  const effects = {
    resolveWithRelations: jest
      .fn<LegalEffectiveProvisionService["resolveWithRelations"]>()
      .mockResolvedValue({
        resolution: { provisions: [], issues: [] },
        relations: [],
        effectPlan,
      }),
  };
  const db = {
    complianceRuleSetVersion: {
      findUniqueOrThrow: () => Promise.resolve({ legalSourceVersionId: "law" }),
    },
    assessmentRule: {
      findMany: () =>
        Promise.resolve([
          {
            assessmentRuleId: "rule",
            contentDigest: "rule-content",
            legalRequirementLinks: [
              {
                legalRequirement: {
                  provenance: [
                    {
                      chunkId,
                      documentId: "doc",
                      locator: "art-1",
                      contentSha256: "wording",
                      legalEffectStatus: status,
                      chunk: { content: "A pays in 30 days" },
                    },
                  ],
                  applicabilityConditions: [],
                  applicabilityLogic: null,
                  exceptions: [],
                  qualifiers: [],
                  claimBindings: [],
                  outgoingRelations: hasAuthoredContext
                    ? [{ relationId: "definition" }]
                    : [],
                },
              },
            ],
          },
        ]),
    },
    legalDocumentMaterialization: {
      findFirst: () => Promise.resolve(hasGraph ? { id: "graph" } : null),
    },
    legalSemanticGraph: { findUnique: () => Promise.resolve(null) },
    legalDocumentChunkNode: {
      findMany: () =>
        Promise.resolve([{ chunkId, legalDocumentNodeId: "article" }]),
    },
    legalDocumentNode: {
      findMany: () =>
        Promise.resolve([
          { nodeId: "article", parentNodeId: "document" },
          { nodeId: "document", parentNodeId: null },
        ]),
    },
    legalDocumentReference: { findMany: () => Promise.resolve([]) },
  } as unknown as Prisma.TransactionClient;
  const service = new LegalDependencyManifestService(
    effects as unknown as LegalEffectiveProvisionService,
  );
  return {
    effects,
    build: async () => (await service.build(db, input)).get("rule")!,
  };
}

describe("legal dependency loading", () => {
  it("is portable across materializations with different chunk row ids", async () => {
    expect((await fixture("a").build()).dependencyDigest).toBe(
      (await fixture("b").build()).dependencyDigest,
    );
  });

  it("records a missing document graph as incomplete", async () => {
    const manifest = await fixture("legacy", false).build();
    expect(manifest.completeness).toBe(C.INCOMPLETE);
    expect(manifest.incompleteReasons).toContain(R.NO_DOCUMENT_GRAPH);
  });

  it("requires investigation when selected-result context has no semantic closure to verify it", async () => {
    const manifest = await fixture("chunk", true, true).build();
    expect(manifest.completeness).toBe(C.INCOMPLETE);
    expect(manifest.incompleteReasons).toContain(
      R.SEMANTIC_CLOSURE_UNAVAILABLE,
    );
  });

  it.each([
    ["document", C.UNRESOLVED],
    ["unrelated", C.COMPLETE],
  ])("scopes blocking issues on %s", async (targetNodeId, completeness) => {
    const f = fixture();
    f.effects.resolveWithRelations.mockResolvedValue({
      resolution: {
        provisions: [],
        issues: [{ relationId: "amend", targetNodeId, issue: I.NOT_CONFIRMED }],
      },
      relations: [],
      effectPlan,
    });
    expect((await f.build()).completeness).toBe(completeness);
  });

  it("captures a new incoming relation without pretending it changed the wording", async () => {
    const f = fixture();
    const baseline = await f.build();
    f.effects.resolveWithRelations.mockResolvedValue({
      resolution: { provisions: [], issues: [] },
      effectPlan,
      relations: [
        {
          id: "row",
          referenceId: null,
          kind: LEGAL_RELATION_KINDS.AMENDS,
          granularity: null,
          reviewState: LEGAL_RELATION_REVIEW_STATES.CONFIRMED,
          changedSinceRejection: false,
          fromDocumentId: "new-law",
          fromNodeId: "new-article",
          toDocumentId: "doc",
          toNodeId: "article",
          targetText: "Article 1",
          evidenceText: "adds an exception",
          matchKey: "portable",
          actingEffectiveDate: evaluatedAt,
        },
      ],
    });
    const result = await f.build();
    expect(result.incomingRelationsDigest).not.toBe(
      baseline.incomingRelationsDigest,
    );
    expect(result.effectiveContentDigest).toBe(baseline.effectiveContentDigest);
  });
});
