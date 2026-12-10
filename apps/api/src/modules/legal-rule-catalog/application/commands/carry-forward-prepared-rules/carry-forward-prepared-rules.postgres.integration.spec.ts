import { randomUUID } from "node:crypto";

import { PrismaPg } from "@prisma/adapter-pg";
import {
  AgentExecutionState,
  AuthUserRole,
  PreparationExecutionContract,
  PrismaClient,
} from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import {
  LEGAL_OPERATIVE_MODALITIES,
  LEGAL_REQUIREMENT_COVERAGE_STATES,
} from "@lcsp/contracts/compliance-rule-set";
import {
  CARRY_FORWARD_CLASSIFICATIONS as CLASS,
  CARRY_FORWARD_OUTCOMES as OUTCOME,
  LEGAL_RULE_CATALOG_ERRORS,
  preparationRuleInputSchema,
  preparationRuleOutputSchema,
} from "@lcsp/contracts/legal-rule-catalog";

import { fixtureSourceAuthority } from "../../../../../../test/support/fixture-source-authority.js";
import {
  FIXTURE_DOCUMENT_ID,
  legalSourceFactory,
} from "../../../../../../test/support/compliance-rule-set-fixtures.js";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { sha256Hex } from "../../../../assessment/domain/domain-ids.js";
import { AuditWriterService } from "../../../../../platform/audit/audit-writer.service.js";
import { LegalDocumentGraphService } from "../../../../legal-source/application/services/legal-document-graph.service.js";
import { LegalRuleCatalogService } from "../../services/legal-rule-catalog.service.js";
import { preparationInputFingerprint } from "../../services/legal-rule-catalog-shared.js";
import { ImportAssessmentRulesCommand } from "../import-assessment-rules/import-assessment-rules.command.js";
import { ImportAssessmentRulesHandler } from "../import-assessment-rules/import-assessment-rules.handler.js";
import { CarryForwardPreparedRulesCommand } from "./carry-forward-prepared-rules.command.js";
import { CarryForwardPreparedRulesHandler } from "./carry-forward-prepared-rules.handler.js";

const databaseUrl = process.env.DATABASE_URL ?? "";
const disposableDatabase = (() => {
  try {
    const url = new URL(databaseUrl);
    return (
      ["localhost", "127.0.0.1"].includes(url.hostname) &&
      url.port === "55448" &&
      url.pathname === "/lcsp_r2_activation"
    );
  } catch {
    return false;
  }
})();
const describeDatabase = disposableDatabase ? describe : describe.skip;

const CHANGED_TEXT = "Điều 2 đã được sửa đổi: thời hạn lưu trữ là mười năm.";
const ATTESTATION = {
  confirmsSelfAttestation: true as const,
  reason: "Điều khoản không đổi so với phiên bản trước.",
};

function outputFor(
  ruleId: string,
  sourceRef: { documentId: string; locator: string; contentSha256: string },
) {
  const requirementId = `${ruleId}:requirement-1`;
  return preparationRuleOutputSchema.parse({
    analysis: "Synthetic previously persisted selected-rule output.",
    legalRequirements: [
      {
        legalRequirementId: requirementId,
        title: "Synthetic requirement",
        proposition:
          "The organization shall satisfy the synthetic requirement.",
        operativePropositions: [
          {
            actor: "The organization",
            modality: LEGAL_OPERATIVE_MODALITIES.DUTY,
            action: "Satisfy the synthetic requirement",
            sourceRefs: [sourceRef],
          },
        ],
        applicabilityConditions: ["Applies to the organization"],
        qualifiers: [],
        exceptions: [],
        nonRepositoryDuty: false,
        sourceRefs: [sourceRef],
        coverage: {
          state: LEGAL_REQUIREMENT_COVERAGE_STATES.COVERED_BY_ASSESSMENT_RULES,
          nonAssessableReason: null,
        },
      },
    ],
    assessmentRules: [
      {
        assessmentRuleId: `${ruleId}:assessment-1`,
        legalRequirementIds: [requirementId],
        concept: "Synthetic control",
        criteria: [
          {
            criterionId: `${ruleId}:criterion-1`,
            legalRequirementIds: [requirementId],
          },
        ],
        investigationGoals: ["Inspect the relevant repository evidence."],
        startingNodeTypes: [],
        targetNodeTypes: [],
        edgeStrategies: [],
        graphQueries: [],
        keywords: [],
        commonApis: [],
        commonLibraries: [],
        patterns: [],
        requiredEvidence: ["The relevant repository control."],
        supportingEvidence: [],
        negativeEvidence: [],
        sourceRefs: [sourceRef],
      },
    ],
    contextRelations: [],
  });
}

describeDatabase("carry-forward onto a draft source on PostgreSQL", () => {
  const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });
  const db = prisma as unknown as PrismaService;
  const audit = new AuditWriterService(db);
  const graph = new LegalDocumentGraphService(db);
  const catalogs = new LegalRuleCatalogService(
    db,
    audit,
    graph,
    fixtureSourceAuthority,
  );
  const importHandler = new ImportAssessmentRulesHandler(
    db,
    catalogs,
    fixtureSourceAuthority,
  );
  // The import runs in-process: the bus only has to route the one command the handler dispatches.
  const bus = {
    execute: (command: ImportAssessmentRulesCommand) =>
      importHandler.execute(command),
  };
  const handler = new CarryForwardPreparedRulesHandler(db, bus as never);
  const runTag = `cf-${randomUUID()}`;
  const makeSource = legalSourceFactory(prisma, runTag);
  const correlationId = randomUUID();
  let actorId: string;
  let baseCatalogId: string;
  let targetCatalogId: string;
  let baseResultByLocator: Map<string, string>;
  let targetRuleByLocator: Map<string, string>;
  let draftSource: { id: string; version: string };
  let nonDraftCatalogId: string;
  let twinBaseCatalogId: string;

  /**
   * Catalog hydration verifies each chunk against the hash of its own content, and the database refuses to change the
   * chunks of a source that is no longer a draft. So a source is built as a draft, pinned, and only then given its status.
   */
  async function pinRealHashes(legalSourceVersionId: string) {
    const chunks = await prisma.legalDocumentChunk.findMany({
      where: { legalSourceVersionId },
      select: { id: true, content: true },
    });
    for (const chunk of chunks)
      await prisma.legalDocumentChunk.update({
        where: { id: chunk.id },
        data: { contentSha256: `sha256:${sha256Hex(chunk.content)}` },
      });
  }
  async function pinnedSource(status: "ACTIVE" | "SUPERSEDED" | "DRAFT") {
    // Only one draft may be open, so each source leaves the draft state before the next is built.
    const source = await makeSource(false, "DRAFT");
    await pinRealHashes(source.id);
    if (status === "DRAFT") return source;
    await graph.materialize(source.id);
    await prisma.legalSourceVersion.update({
      where: { id: source.id },
      data: { status, activatedAt: new Date() },
    });
    return source;
  }

  /** One catalog rule per locator, each with a prepared result when `withResults` is set. */
  async function seedCatalog(
    source: { id: string; version: string },
    locators: readonly string[],
    withResults: boolean,
    batchId?: string,
  ) {
    const index = await prisma.legalRetrievalIndex.findFirstOrThrow({
      where: { legalSourceVersionId: source.id },
    });
    const catalog = await prisma.legalRuleCatalogVersion.create({
      data: {
        version: `catalog-${randomUUID()}`,
        legalSourceVersionId: source.id,
        createdBy: actorId,
        updatedBy: actorId,
      },
    });
    const results = new Map<string, string>();
    const rules = new Map<string, string>();
    let batch = batchId;
    if (withResults && !batch) {
      const selection = await prisma.preparationRuleSelection.create({
        data: {
          catalogVersionId: catalog.id,
          catalogRevision: catalog.revision,
          createdBy: actorId,
          scope: { mode: "ALL_MATCHING" },
          inputs: [],
          fingerprint: "a".repeat(64),
        },
      });
      batch = (
        await prisma.preparationRuleBatch.create({
          data: {
            selectionId: selection.id,
            requestedBy: actorId,
            idempotencyKey: randomUUID(),
            requestHash: "b".repeat(64),
            items: [],
          },
        })
      ).id;
    }
    for (const locator of locators) {
      const chunk = await prisma.legalDocumentChunk.findFirstOrThrow({
        where: { legalSourceVersionId: source.id, locator },
      });
      const legalRule = await prisma.legalRule.create({
        data: {
          id: randomUUID(),
          catalogVersionId: catalog.id,
          legalRuleId: `rule-${locator}-${randomUUID()}`,
          title: `Rule ${locator}`,
          description: `Fixture rule for ${locator}.`,
          citationLocatorRefs: [{ documentId: chunk.documentId, locator }],
          authoredBy: actorId,
          updatedBy: actorId,
        },
      });
      rules.set(locator, legalRule.id);
      if (!withResults) continue;
      const preparationRule = await prisma.preparationRule.create({
        data: { legalRuleId: legalRule.id },
      });
      const inputSnapshot = preparationRuleInputSchema.parse({
        ruleId: legalRule.id,
        legalRuleId: legalRule.legalRuleId,
        title: legalRule.title,
        description: legalRule.description,
        catalogVersionId: catalog.id,
        catalogVersion: catalog.version,
        catalogRevision: catalog.revision,
        legalSourceVersionId: source.id,
        sourceVersion: source.version,
        indexId: index.id,
        indexContentHash: index.contentHash,
        citations: [
          {
            chunkId: chunk.id,
            documentId: chunk.documentId,
            locator: chunk.locator,
            contentSha256: chunk.contentSha256,
            content: chunk.content,
            hierarchy: {},
          },
        ],
      });
      const run = await prisma.ruleSetPreparationRun.create({
        data: {
          id: randomUUID(),
          idempotencyKey: randomUUID(),
          legalSourceVersionId: source.id,
          requestedBy: actorId,
          correlationId: randomUUID(),
          executionContract: PreparationExecutionContract.SELECTED_RULE_V1,
          executionState: AgentExecutionState.SUCCEEDED,
          startedAt: new Date(),
          completedAt: new Date(),
        },
      });
      const result = await prisma.preparationRuleResult.create({
        data: {
          preparationRuleId: preparationRule.id,
          preparationRunId: run.id,
          batchId: batch!,
          revision: 1,
          inputSnapshot,
          inputFingerprint: preparationInputFingerprint(inputSnapshot),
          output: outputFor(legalRule.id, {
            documentId: chunk.documentId,
            locator: chunk.locator,
            contentSha256: chunk.contentSha256,
          }),
        },
      });
      results.set(locator, result.id);
    }
    return { catalog, results, rules };
  }

  /** A catalog holding two rules on the same provision, each with a prepared result. */
  async function seedTwinCatalog(source: { id: string; version: string }) {
    const first = await seedCatalog(source, ["art-1"], true);
    const chunk = await prisma.legalDocumentChunk.findFirstOrThrow({
      where: { legalSourceVersionId: source.id, locator: "art-1" },
    });
    const twin = await prisma.legalRule.create({
      data: {
        id: randomUUID(),
        catalogVersionId: first.catalog.id,
        legalRuleId: `twin-${randomUUID()}`,
        title: "Twin of art-1",
        description: "Second rule on the same provision.",
        citationLocatorRefs: [
          { documentId: chunk.documentId, locator: "art-1" },
        ],
        authoredBy: actorId,
        updatedBy: actorId,
      },
    });
    const original = await prisma.preparationRuleResult.findFirstOrThrow({
      where: { id: first.results.get("art-1") },
    });
    const twinArtifact = await prisma.preparationRule.create({
      data: { legalRuleId: twin.id },
    });
    const twinRun = await prisma.ruleSetPreparationRun.create({
      data: {
        id: randomUUID(),
        idempotencyKey: randomUUID(),
        legalSourceVersionId: source.id,
        requestedBy: actorId,
        correlationId: randomUUID(),
        executionContract: PreparationExecutionContract.SELECTED_RULE_V1,
        executionState: AgentExecutionState.SUCCEEDED,
        startedAt: new Date(),
        completedAt: new Date(),
      },
    });
    await prisma.preparationRuleResult.create({
      data: {
        preparationRuleId: twinArtifact.id,
        preparationRunId: twinRun.id,
        batchId: original.batchId,
        revision: 1,
        inputSnapshot: original.inputSnapshot as object,
        inputFingerprint: original.inputFingerprint,
        output: original.output as object,
      },
    });
    return first.catalog.id;
  }

  const carry = async (
    overrides: Partial<{
      target: string;
      base: string;
      dryRun: boolean;
      attest: boolean;
    }> = {},
  ) =>
    handler.execute(
      new CarryForwardPreparedRulesCommand(
        overrides.target ?? targetCatalogId,
        {
          baseCatalogVersionId: overrides.base ?? baseCatalogId,
          dryRun: overrides.dryRun ?? false,
          ...(overrides.attest === false
            ? {}
            : { selfAttestation: ATTESTATION }),
        },
        actorId,
        correlationId,
      ),
    );
  const resultsOfTarget = () =>
    prisma.preparationRuleResult.findMany({
      where: {
        preparationRule: { legalRule: { catalogVersionId: targetCatalogId } },
      },
      select: { id: true, revision: true, carriedForwardFromId: true },
    });

  beforeAll(async () => {
    await prisma.$connect();
    actorId = (
      await prisma.user.create({
        data: {
          id: randomUUID(),
          email: `${randomUUID()}@test.invalid`,
          passwordHash: "test-only",
          emailVerified: true,
          failedLoginCount: 0,
          role: AuthUserRole.ADMIN,
        },
      })
    ).id;
    const locators = ["art-1", "art-2", "art-3"];
    // The base source is in force; the draft repeats it except for one provision whose wording changed.
    const base = await pinnedSource("ACTIVE");
    const baseSeed = await seedCatalog(base, locators, true);
    baseCatalogId = baseSeed.catalog.id;
    baseResultByLocator = baseSeed.results;

    // Fixtures for the refusal and ambiguity cases, built while no draft is open.
    const historical = await pinnedSource("SUPERSEDED");
    nonDraftCatalogId = (await seedCatalog(historical, ["art-1"], false))
      .catalog.id;
    const twinBase = await pinnedSource("SUPERSEDED");
    twinBaseCatalogId = await seedTwinCatalog(twinBase);

    const draft = await pinnedSource("DRAFT");
    await prisma.legalDocumentChunk.updateMany({
      where: { legalSourceVersionId: draft.id, locator: "art-2" },
      data: { content: CHANGED_TEXT },
    });
    // A provision only the draft has.
    const document = await prisma.legalSourceDocument.findFirstOrThrow({
      where: { legalSourceVersionId: draft.id },
    });
    await prisma.legalDocumentChunk.create({
      data: {
        id: `${runTag}-new-art-9`,
        legalSourceVersionId: draft.id,
        legalSourceDocumentId: document.id,
        documentId: FIXTURE_DOCUMENT_ID,
        locator: "art-9",
        content: "Điều 9 là điều khoản mới.",
        contentSha256: `sha256:${"9".repeat(64)}`,
        hierarchy: {},
        legalStatus: "ACTIVE",
        legalEffectStatus: "EFFECTIVE",
        legalStatusSourceRef: "source-metadata:fixture",
      },
    });
    await pinRealHashes(draft.id);
    await graph.materialize(draft.id);
    draftSource = draft;
    const targetSeed = await seedCatalog(draft, locators, false);
    targetCatalogId = targetSeed.catalog.id;
    targetRuleByLocator = targetSeed.rules;
  });

  afterAll(async () => {
    // Leave no open draft behind: the library allows only one, and other specs create their own.
    await prisma.legalSourceVersion.update({
      where: { id: draftSource.id },
      data: { status: "SUPERSEDED" },
    });
    await prisma.$disconnect();
  });

  it("reports a dry run without recording anything", async () => {
    const report = await carry({ dryRun: true });
    expect(report.dryRun).toBe(true);
    expect(report.counts).toEqual({
      CARRIED: 2,
      ALREADY_CURRENT: 0,
      NEEDS_PREPARATION: 1,
      NOT_PORTABLE: 0,
      UNMATCHED: 0,
    });
    expect(await resultsOfTarget()).toEqual([]);
    expect(
      (
        await prisma.legalRuleCatalogVersion.findUniqueOrThrow({
          where: { id: targetCatalogId },
        })
      ).basedOnCatalogVersionId,
    ).toBeNull();
  });

  it("carries unchanged rules, leaves the changed rule for preparation and reports the new provision", async () => {
    const report = await carry();
    expect(report.counts).toEqual({
      CARRIED: 2,
      ALREADY_CURRENT: 0,
      NEEDS_PREPARATION: 1,
      NOT_PORTABLE: 0,
      UNMATCHED: 0,
    });
    const changed = report.rules.find((rule) =>
      rule.legalRuleId.includes("art-2"),
    );
    expect(changed).toMatchObject({
      outcome: OUTCOME.NEEDS_PREPARATION,
      classification: CLASS.CONTENT_CHANGED,
      resultId: null,
    });
    expect(changed?.changes).toEqual([
      {
        documentId: FIXTURE_DOCUMENT_ID,
        locator: "art-2",
        change: "CONTENT_CHANGED",
      },
    ]);
    expect(report.newProvisions).toEqual([
      { documentId: FIXTURE_DOCUMENT_ID, locator: "art-9" },
    ]);
    expect(report.newProvisionCount).toBe(1);

    const stored = await resultsOfTarget();
    expect(stored).toHaveLength(2);
    const carriedFrom = new Set(stored.map((row) => row.carriedForwardFromId));
    expect(carriedFrom).toEqual(
      new Set([
        baseResultByLocator.get("art-1"),
        baseResultByLocator.get("art-3"),
      ]),
    );
    // The changed provision's rule has no result on the draft; its base result is untouched.
    const changedRule = await prisma.preparationRule.findUnique({
      where: { legalRuleId: targetRuleByLocator.get("art-2")! },
    });
    expect(changedRule).toBeNull();
    expect(
      await prisma.preparationRuleResult.count({
        where: { id: { in: [...baseResultByLocator.values()] } },
      }),
    ).toBe(3);
    expect(
      (
        await prisma.legalRuleCatalogVersion.findUniqueOrThrow({
          where: { id: targetCatalogId },
        })
      ).basedOnCatalogVersionId,
    ).toBe(baseCatalogId);
    // Fresh approval for the new source was recorded by the Admin's confirmation, never inherited.
    expect(
      await prisma.selectedRuleScopeAuthorization.count({
        where: { scopeKey: { not: "" } },
      }),
    ).toBeGreaterThan(0);
  });

  it("changes nothing when run again", async () => {
    const before = await resultsOfTarget();
    const report = await carry();
    expect(report.counts).toMatchObject({
      CARRIED: 0,
      ALREADY_CURRENT: 2,
      NEEDS_PREPARATION: 1,
    });
    expect(await resultsOfTarget()).toEqual(before);
  });

  it("requires approval for the new source when the Admin does not confirm it", async () => {
    // Only one draft may be open, so a second catalog on the same draft stands in for another target.
    const seed = await seedCatalog(draftSource, ["art-1"], false);
    await expect(
      carry({ target: seed.catalog.id, attest: false }),
    ).rejects.toBeDefined();
    expect(
      await prisma.preparationRuleResult.count({
        where: {
          preparationRule: { legalRule: { catalogVersionId: seed.catalog.id } },
        },
      }),
    ).toBe(0);
  });

  it("refuses a target whose source is not a draft", async () => {
    await expect(carry({ target: nonDraftCatalogId })).rejects.toMatchObject({
      response: { problem: { code: LEGAL_RULE_CATALOG_ERRORS.INELIGIBLE } },
    });
  });

  it("sets aside rules that cite exactly the same provision instead of guessing", async () => {
    const target = await seedCatalog(draftSource, ["art-1"], false);
    const report = await carry({
      target: target.catalog.id,
      base: twinBaseCatalogId,
    });
    expect(report.counts).toMatchObject({ CARRIED: 0, UNMATCHED: 2 });
    expect(report.rules.map((rule) => rule.unmatchedReason)).toEqual([
      "AMBIGUOUS",
      "AMBIGUOUS",
    ]);
  });
});
