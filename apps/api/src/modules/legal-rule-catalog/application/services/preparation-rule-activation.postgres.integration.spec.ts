import { fixtureSourceAuthority } from "../../../../../test/support/fixture-source-authority.js";
import { createHash, randomUUID } from "node:crypto";

import { PrismaPg } from "@prisma/adapter-pg";
import {
  AgentExecutionState,
  AuthUserRole,
  PreparationExecutionContract,
  Prisma,
  PrismaClient,
  RuleCatalogReviewState,
  RuleSetPreparationFailureReason,
} from "@prisma/client";
import {
  LEGAL_OPERATIVE_MODALITIES,
  LEGAL_REQUIREMENT_COVERAGE_STATES,
  RULE_SET_DIFF_CHANGE_KINDS,
  complianceRuleSetPacketSchema,
} from "@lcsp/contracts/compliance-rule-set";
import {
  LEGAL_RULE_SELECTION_MODES,
  ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
  LEGAL_RULE_PREPARATION_STATES,
  SEMANTIC_VALIDATION_STATUSES,
  SEMANTIC_VALIDATION_VERDICTS,
  assessmentRuleImportRequestSchema,
  preparationRuleInputSchema,
  preparationRuleOutputSchema,
} from "@lcsp/contracts/legal-rule-catalog";
import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { LEGAL_SOURCE_ERROR_CODES } from "@lcsp/contracts/legal-source";
import { RULE_CATALOG_GROUP_IDS } from "@lcsp/contracts/assessment-domain";

import { LegalDocumentGraphService } from "../../../legal-source/application/services/legal-document-graph.service.js";
import { AssessmentRuntimePreparation } from "../../../assessment/application/services/assessment-runtime-preparation.service.js";
import { AssessmentCaseSupport } from "../../../assessment/infrastructure/persistence/assessment-case-support.service.js";
import { ComplianceRuleSetActivation } from "../../../compliance-rule-set/infrastructure/persistence/compliance-rule-set-activation.service.js";
import { validateComplianceRuleSetPacket } from "../../../compliance-rule-set/domain/compliance-rule-set-integrity.validator.js";
import { ComplianceRuleSetReadModelLoader } from "../../../compliance-rule-set/infrastructure/persistence/compliance-rule-set-read-model.service.js";
import { LegalSourceSnapshotLoader } from "../../../compliance-rule-set/infrastructure/persistence/legal-source-snapshot.service.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import {
  legalSourceFactory,
  FIXTURE_DOCUMENT_ID,
} from "../../../../../test/support/compliance-rule-set-fixtures.js";
import {
  LegalRuleCatalogService,
  preparationInputFingerprint,
} from "./legal-rule-catalog.service.js";
import { PreparationRuleService } from "./preparation-rule.service.js";

const databaseUrl = process.env.DATABASE_URL ?? "";
const disposableDatabase = (() => {
  try {
    const url = new URL(databaseUrl);
    return (
      ["localhost", "127.0.0.1"].includes(url.hostname) &&
      url.port === "55448" &&
      ["/lcsp_r2_activation", "/lcsp_r2_activation_scope"].includes(
        url.pathname,
      )
    );
  } catch {
    return false;
  }
})();
const describeDatabase = disposableDatabase ? describe : describe.skip;
type SeededResult = {
  legalRule: { id: string };
  result: { id: string };
};

let positiveThree: SeededResult;
let positiveOne: SeededResult;
let zero: SeededResult;
let stale: SeededResult;
let foreign: SeededResult;

describeDatabase(
  "selected LegalRule publication on disposable PostgreSQL",
  () => {
    const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });
    const db = prisma as unknown as PrismaService;
    const audit = new AuditWriterService(db);
    const outbox = new OutboxRepository(db);
    const graph = new LegalDocumentGraphService(db);
    // Catalog browsing and preparation share the same derived source authority.
    const catalogs = new LegalRuleCatalogService(
      db,
      audit,
      graph,
      fixtureSourceAuthority,
    );
    const activation = new ComplianceRuleSetActivation(
      outbox,
      audit,
      fixtureSourceAuthority,
    );
    const sourceSnapshot = new LegalSourceSnapshotLoader(db, graph);
    const preparation = new PreparationRuleService(
      db,
      catalogs,
      outbox,
      {} as never,
      sourceSnapshot,
      activation,
      fixtureSourceAuthority,
    );
    const readModel = new ComplianceRuleSetReadModelLoader(db);
    const runtimePreparation = new AssessmentRuntimePreparation(
      {} as never,
      outbox,
      fixtureSourceAuthority,
    );
    const assessmentSupport = new AssessmentCaseSupport();
    const runTag = `r2-${randomUUID()}`;
    const makeSource = legalSourceFactory(prisma, runTag);
    let actorId: string;
    const correlationId = randomUUID();
    let customerId: string;
    let catalogId: string;
    let sourceVersionId: string;
    let chunkId: string;
    let citation: {
      chunkId: string;
      documentId: string;
      locator: string;
      contentSha256: string;
      content: string;
    };

    beforeAll(async () => {
      await prisma.$connect();
      const user = await prisma.user.create({
        data: {
          id: randomUUID(),
          email: `${randomUUID()}@test.invalid`,
          passwordHash: "test-only",
          emailVerified: true,
          failedLoginCount: 0,
          role: AuthUserRole.CUSTOMER,
        },
      });
      customerId = user.id;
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

      const reviewer = await prisma.user.create({
        data: {
          id: randomUUID(),
          email: `${randomUUID()}@test.invalid`,
          passwordHash: "test-only",
          emailVerified: true,
          failedLoginCount: 0,
          role: AuthUserRole.ADMIN,
        },
      });
      const source = await makeSource(false, "DRAFT");
      sourceVersionId = source.id;
      const content = "a) Keep complete records for the required period.";
      const contentSha256 = `sha256:${createHash("sha256")
        .update(content, "utf8")
        .digest("hex")}`;
      const chunk = await prisma.legalDocumentChunk.findFirstOrThrow({
        where: {
          legalSourceVersionId: source.id,
          // This fixture pins one citation; an article has no inherited ancestor pins.
          locator: "art-5",
        },
      });
      const updatedChunk = await prisma.legalDocumentChunk.update({
        where: { id: chunk.id },
        data: { content, contentSha256 },
      });
      await prisma.legalSourceVersion.update({
        where: { id: source.id },
        data: { status: "ACTIVE" },
      });
      // Synthetic active fixtures bypass ingestion, so build the graph that selected Preparation reads.
      await graph.materialize(source.id);
      chunkId = updatedChunk.id;
      citation = {
        chunkId,
        documentId: updatedChunk.documentId,
        locator: updatedChunk.locator,
        contentSha256,
        content,
      };
      const index = await prisma.legalRetrievalIndex.findFirstOrThrow({
        where: { legalSourceVersionId: source.id },
      });

      const catalog = await prisma.legalRuleCatalogVersion.create({
        data: {
          version: `catalog-${runTag}`,
          legalSourceVersionId: source.id,
          createdBy: actorId,
          updatedBy: actorId,
        },
      });
      catalogId = catalog.id;

      const selection = await prisma.preparationRuleSelection.create({
        data: {
          catalogVersionId: catalog.id,
          catalogRevision: catalog.revision,
          createdBy: actorId,
          scope: { mode: LEGAL_RULE_SELECTION_MODES.ALL_MATCHING },
          inputs: [],
          fingerprint: "a".repeat(64),
        },
      });
      const batch = await prisma.preparationRuleBatch.create({
        data: {
          selectionId: selection.id,
          requestedBy: actorId,
          idempotencyKey: randomUUID(),
          requestHash: "b".repeat(64),
          items: [],
        },
      });

      const addResult = async (input: {
        name: string;
        assessmentRuleCount: number;
        executionState: AgentExecutionState;
        fingerprintState?: "CURRENT" | "STALE" | "FOREIGN";
      }) => {
        const legalRule = await prisma.legalRule.create({
          data: {
            id: randomUUID(),
            catalogVersionId: catalog.id,
            legalRuleId: `${input.name}-${randomUUID()}`,
            title: `Prepared source ${input.name}`,
            description: `Persisted ${input.name} result fixture.`,
            citationLocatorRefs: [
              {
                documentId: citation.documentId,
                locator: citation.locator,
              },
            ],
            authoredBy: actorId,
            updatedBy: actorId,
          },
        });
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
          // The source factory persists an empty hierarchy, which is still part of the source pin.
          citations: [{ ...citation, hierarchy: {} }],
        });
        const resultInput =
          input.fingerprintState === "FOREIGN"
            ? preparationRuleInputSchema.parse({
                ...inputSnapshot,
                legalSourceVersionId: randomUUID(),
                sourceVersion: "foreign-source",
              })
            : inputSnapshot;
        const run = await prisma.ruleSetPreparationRun.create({
          data: {
            id: randomUUID(),
            idempotencyKey: randomUUID(),
            legalSourceVersionId: source.id,
            requestedBy: actorId,
            correlationId: randomUUID(),
            executionContract: PreparationExecutionContract.SELECTED_RULE_V1,
            executionState: input.executionState,
            ...(input.executionState === AgentExecutionState.FAILED
              ? { failureReason: RuleSetPreparationFailureReason.RUNTIME_ERROR }
              : {}),
            ...(input.executionState === AgentExecutionState.RUNNING
              ? { startedAt: new Date() }
              : {}),
            ...(input.executionState === AgentExecutionState.SUCCEEDED ||
            input.executionState === AgentExecutionState.FAILED
              ? { startedAt: new Date(), completedAt: new Date() }
              : {}),
          },
        });
        const output =
          input.executionState === AgentExecutionState.SUCCEEDED
            ? outputFor(legalRule.id, input.assessmentRuleCount, {
                documentId: citation.documentId,
                locator: citation.locator,
                contentSha256: citation.contentSha256,
              })
            : null;
        const fingerprint =
          input.fingerprintState === "STALE"
            ? "c".repeat(64)
            : preparationInputFingerprint(inputSnapshot);
        const result = await prisma.preparationRuleResult.create({
          data: {
            preparationRuleId: preparationRule.id,
            preparationRunId: run.id,
            batchId: batch.id,
            revision: 1,
            inputSnapshot: resultInput,
            inputFingerprint: fingerprint,
            ...(output === null ? { output: Prisma.DbNull } : { output }),
            ...(input.executionState === AgentExecutionState.FAILED
              ? { failureCode: "RUNTIME_ERROR" }
              : {}),
          },
        });
        // Synthetic independent review fixture, not a legal opinion about an actual statute.
        if (
          output?.assessmentRules.length &&
          (!input.fingerprintState || input.fingerprintState === "CURRENT")
        ) {
          const review = await preparation.submitScopeAuthorization(
            catalog.id,
            {
              ruleId: legalRule.id,
              expectedCatalogRevision: catalog.revision,
              expectedReviewRevision: 0,
              output,
              decisions: output.legalRequirements.map((requirement) => ({
                legalRequirementId: requirement.legalRequirementId,
                stage: "DEVELOPMENT" as const,
                rationale: "Synthetic test control",
                technicalDeliverable: "Synthetic repository control",
                sourceSupport: [
                  {
                    chunkId: citation.chunkId,
                    startOffset: 0,
                    endOffset: citation.content.length,
                    contentSha256: citation.contentSha256.replace(
                      /^sha256:/u,
                      "",
                    ),
                  },
                ],
              })),
            },
            actorId,
            correlationId,
          );
          await preparation.approveScopeAuthorization(
            catalog.id,
            {
              ruleId: legalRule.id,
              expectedCatalogRevision: catalog.revision,
              expectedReviewRevision: review.revision,
              scopeKey: review.scopeKey,
              decisionDigest: review.decisionDigest,
              confirmsLegalReview: true,
            },
            reviewer.id,
            correlationId,
          );
        }
        return { legalRule, result };
      };

      // Two current successful results exercise replacement with 3 rules then 1 rule.
      positiveThree = await addResult({
        name: "positive-three",
        assessmentRuleCount: 3,
        executionState: AgentExecutionState.SUCCEEDED,
      });
      positiveOne = await addResult({
        name: "positive-one",
        assessmentRuleCount: 1,
        executionState: AgentExecutionState.SUCCEEDED,
      });
      zero = await addResult({
        name: "zero",
        assessmentRuleCount: 0,
        executionState: AgentExecutionState.SUCCEEDED,
      });
      stale = await addResult({
        name: "stale",
        assessmentRuleCount: 2,
        executionState: AgentExecutionState.SUCCEEDED,
        fingerprintState: "STALE",
      });
      await addResult({
        name: "failed",
        assessmentRuleCount: 0,
        executionState: AgentExecutionState.FAILED,
      });
      await addResult({
        name: "running",
        assessmentRuleCount: 0,
        executionState: AgentExecutionState.RUNNING,
      });
      foreign = await addResult({
        name: "foreign",
        assessmentRuleCount: 1,
        executionState: AgentExecutionState.SUCCEEDED,
        fingerprintState: "FOREIGN",
      });
    });

    afterAll(async () => {
      jest.restoreAllMocks();
      await prisma.$disconnect();
    });

    it("lets Admins prepare and inspect an indexed draft without publishing it", async () => {
      const draft = await makeSource(false, "DRAFT");
      try {
        const chunk = await prisma.legalDocumentChunk.findFirstOrThrow({
          where: { legalSourceVersionId: draft.id, locator: "art-1" },
        });
        const sourceRef = {
          documentId: chunk.documentId,
          locator: chunk.locator,
          contentSha256: `sha256:${createHash("sha256").update(chunk.content).digest("hex")}`,
        };
        // The factory's stand-in hash must match the actual bytes for selected-rule execution.
        await prisma.legalDocumentChunk.update({
          where: { id: chunk.id },
          data: { contentSha256: sourceRef.contentSha256 },
        });
        const catalog = await prisma.legalRuleCatalogVersion.create({
          data: {
            version: `draft-preview-${runTag}`,
            legalSourceVersionId: draft.id,
            createdBy: actorId,
            updatedBy: actorId,
          },
        });
        const legalRule = await prisma.legalRule.create({
          data: {
            legalRuleId: `draft-preview-${runTag}`,
            catalogVersionId: catalog.id,
            title: "Draft preview",
            description: "An internal preview from the draft source.",
            citationLocatorRefs: [
              { documentId: chunk.documentId, locator: chunk.locator },
            ],
            authoredBy: actorId,
            updatedBy: actorId,
          },
        });
        const query = { page: 1, limit: 10, search: "" };
        const selection = await catalogs.select(
          {
            catalogVersionId: catalog.id,
            expectedRevision: catalog.revision,
            mode: LEGAL_RULE_SELECTION_MODES.ALL_MATCHING,
            ruleIds: [],
            filters: { search: "" },
          },
          actorId,
          correlationId,
        );
        const batch = await preparation.submit(
          { selectionId: selection.selectionId, idempotencyKey: randomUUID() },
          actorId,
          correlationId,
        );
        const { preparationRunId, resultId } = batch.items[0];
        await expect(
          preparation.claim(preparationRunId, correlationId),
        ).resolves.toMatchObject({
          input: {
            legalSourceVersionId: draft.id,
            citations: [{ ...sourceRef, content: chunk.content }],
          },
        });
        await preparation.instructions(
          preparationRunId,
          { revision: "fixture", content: "Synthetic worker instructions" },
          correlationId,
        );
        const output = outputFor(legalRule.id, 1, sourceRef);
        const prepared = {
          ...output,
          semanticValidation: {
            status: SEMANTIC_VALIDATION_STATUSES.passed,
            verifier: "DEEP_AGENT_SEMANTIC_VALIDATOR" as const,
            checks: [
              {
                assessmentRuleId: output.assessmentRules[0].assessmentRuleId,
                legalRequirementId:
                  output.legalRequirements[0].legalRequirementId,
                verdict: SEMANTIC_VALIDATION_VERDICTS.grounded,
                rationale: "Synthetic worker verification for the cited rule.",
                sourceRefs: [sourceRef],
              },
            ],
          },
        };
        await preparation.complete(
          {
            preparationRunId,
            output: prepared,
            executionState: AgentExecutionState.SUCCEEDED,
            failureCode: null,
          },
          correlationId,
        );
        await expect(
          catalogs.list(catalog.id, query, correlationId),
        ).resolves.toMatchObject({
          eligibleTotal: 1,
          items: [
            {
              state: LEGAL_RULE_PREPARATION_STATES.PREPARED,
              lastResultId: resultId,
              assessmentRuleCount: 1,
            },
          ],
        });
        await expect(
          preparation.history(legalRule.id, correlationId),
        ).resolves.toMatchObject({
          currentResultId: resultId,
          results: [{ output: prepared }],
        });
        await expect(
          catalogs.list(
            catalog.id,
            { ...query, withAssessmentRules: true },
            correlationId,
          ),
        ).resolves.toMatchObject({ items: [] });
        await expect(
          preparation.activate(
            catalog.id,
            activationRequest({ legalRule, result: { id: resultId } }),
            actorId,
            correlationId,
          ),
        ).rejects.toMatchObject({ status: 422 });
        expect(
          await prisma.complianceRuleSetVersion.count({
            where: { legalSourceVersionId: draft.id },
          }),
        ).toBe(0);
      } finally {
        // Release the disposable database's single draft slot for future suite runs.
        await prisma.legalSourceVersion.update({
          where: { id: draft.id },
          data: { status: "INVALID" },
        });
      }
    });

    it("rejects new selected preparation, model-free import and publication on a historical unadmitted source", async () => {
      const strictCatalogs = new LegalRuleCatalogService(db, audit, graph);
      const strictPreparation = new PreparationRuleService(
        db,
        strictCatalogs,
        outbox,
        {} as never,
        sourceSnapshot,
        new ComplianceRuleSetActivation(outbox, audit),
      );
      const selection = await catalogs.select(
        {
          catalogVersionId: catalogId,
          expectedRevision: 1,
          mode: LEGAL_RULE_SELECTION_MODES.EXPLICIT,
          filters: { search: "" },
          ruleIds: [positiveThree.legalRule.id],
        },
        actorId,
        correlationId,
      );
      const output = preparationRuleOutputSchema.parse(
        (
          await prisma.preparationRuleResult.findUniqueOrThrow({
            where: { id: positiveThree.result.id },
          })
        ).output,
      );
      const document = assessmentRuleImportRequestSchema.parse({
        schemaVersion: ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
        catalogVersionId: catalogId,
        expectedCatalogRevision: 1,
        legalSourceVersionId: sourceVersionId,
        items: [
          {
            ruleId: positiveThree.legalRule.id,
            analysis: output.analysis,
            legalRequirements: output.legalRequirements,
            contextRelations: output.contextRelations,
            assessmentRules: output.assessmentRules.map((rule) => ({
              assessmentRuleId: rule.assessmentRuleId,
              legalRequirementIds: rule.legalRequirementIds,
              concept: rule.concept,
              mainGroup: RULE_CATALOG_GROUP_IDS.AI_RISK_MANAGEMENT_ASSURANCE,
              criteria: rule.criteria.map((criterion) => ({
                criterionId: criterion.criterionId,
                legalRequirementIds: criterion.legalRequirementIds,
                investigationFocus: criterion.investigationFocus,
              })),
              requiredEvidence: rule.requiredEvidence,
              sourceRefs: rule.sourceRefs,
            })),
          },
        ],
      });
      const expectedProblem = {
        response: {
          problem: { code: LEGAL_SOURCE_ERROR_CODES.legalSourceIngestInvalid },
        },
      };
      const before = {
        batches: await prisma.preparationRuleBatch.count(),
        runs: await prisma.ruleSetPreparationRun.count(),
        results: await prisma.preparationRuleResult.count(),
        outbox: await prisma.outboxMessage.count(),
        active: await prisma.complianceRuleSetVersion.findMany({
          where: { lifecycleState: "ACTIVE" },
        }),
      };
      await expect(
        strictPreparation.submit(
          { selectionId: selection.selectionId, idempotencyKey: randomUUID() },
          actorId,
          correlationId,
        ),
      ).rejects.toMatchObject(expectedProblem);
      for (const dryRun of [true, false]) {
        await expect(
          strictPreparation.importAssessmentRules(
            catalogId,
            { ...document, dryRun },
            actorId,
            correlationId,
          ),
        ).rejects.toMatchObject(expectedProblem);
      }
      await expect(
        strictPreparation.activate(
          catalogId,
          activationRequest(positiveThree),
          actorId,
          correlationId,
        ),
      ).rejects.toMatchObject(expectedProblem);
      expect({
        batches: await prisma.preparationRuleBatch.count(),
        runs: await prisma.ruleSetPreparationRun.count(),
        results: await prisma.preparationRuleResult.count(),
        outbox: await prisma.outboxMessage.count(),
        active: await prisma.complianceRuleSetVersion.findMany({
          where: { lifecycleState: "ACTIVE" },
        }),
      }).toEqual(before);
    });

    it("filters exact persisted results, atomically replaces ACTIVE, and serves pinned Assessments", async () => {
      const firstPage = await catalogs.list(
        catalogId,
        { search: "", withAssessmentRules: true, page: 1, limit: 1 },
        correlationId,
      );
      const secondPage = await catalogs.list(
        catalogId,
        { search: "", withAssessmentRules: true, page: 2, limit: 1 },
        correlationId,
      );
      expect(firstPage.total).toBe(2);
      expect(firstPage.items[0]?.assessmentRuleCount).toBeGreaterThan(0);
      expect(secondPage.items).toHaveLength(1);
      expect(
        new Set([firstPage.items[0]?.id, secondPage.items[0]?.id]),
      ).toEqual(
        new Set([positiveThree.legalRule.id, positiveOne.legalRule.id]),
      );

      const allMatching = await catalogs.select(
        {
          catalogVersionId: catalogId,
          expectedRevision: 1,
          mode: LEGAL_RULE_SELECTION_MODES.ALL_MATCHING,
          filters: { search: "", withAssessmentRules: true },
          ruleIds: [],
        },
        actorId,
        correlationId,
      );
      expect(allMatching.selectedCount).toBe(2);

      const firstOutput = preparationRuleOutputSchema.parse(
        (
          await prisma.preparationRuleResult.findUniqueOrThrow({
            where: { id: positiveThree.result.id },
          })
        ).output,
      );
      const firstPacket = complianceRuleSetPacketSchema.parse({
        legalRequirements: firstOutput.legalRequirements,
        assessmentRules: firstOutput.assessmentRules,
        contextRelations: firstOutput.contextRelations,
      });
      const sourceForValidation = await prisma.$transaction((tx) =>
        sourceSnapshot.loadSelected(tx, sourceVersionId, firstPacket),
      );
      expect(
        validateComplianceRuleSetPacket(
          firstPacket,
          sourceForValidation.snapshot,
          () => false,
          { requireSemanticGraph: false },
        ).failures,
      ).toEqual([]);

      const firstRequest = activationRequest(positiveThree);
      const first = await preparation.activate(
        catalogId,
        firstRequest,
        actorId,
        correlationId,
      );
      // Publication writes the pinned originals and groups without creating translation work.
      await expect(
        prisma.authoredLocalizationRequest.count({
          where: { scopeId: first.ruleSetVersionId },
        }),
      ).resolves.toBe(0);
      const persistedFirst =
        await prisma.complianceRuleSetVersion.findUniqueOrThrow({
          where: { id: first.ruleSetVersionId },
          include: {
            rules: { include: { provenance: true } },
            assessmentRules: { include: { legalRequirementLinks: true } },
            activation: true,
          },
        });
      expect(persistedFirst.lifecycleState).toBe("ACTIVE");
      // Activation self-approves one membership for every rule whose import declared a main group.
      const declaredGroups = persistedFirst.assessmentRules.filter(
        (rule) =>
          (rule.contract as { mainGroup?: string } | null)?.mainGroup !==
          undefined,
      ).length;
      expect(
        await prisma.ruleCatalogGroupMembership.count({
          where: {
            ruleSetVersionId: first.ruleSetVersionId,
            state: RuleCatalogReviewState.APPROVED,
          },
        }),
      ).toBe(declaredGroups);
      expect(persistedFirst.preparationRunId).toBeNull();
      expect(persistedFirst.selectedPreparationResults).toMatchObject([
        {
          ruleId: positiveThree.legalRule.id,
          resultId: positiveThree.result.id,
          revision: 1,
          scopeAuthorizationKey: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      ]);
      expect(persistedFirst.rules).toHaveLength(3);
      expect(persistedFirst.assessmentRules).toHaveLength(3);
      expect(
        persistedFirst.assessmentRules[0]?.legalRequirementLinks,
      ).toHaveLength(1);
      expect(persistedFirst.rules[0]?.provenance[0]).toMatchObject({
        chunkId,
        documentId: FIXTURE_DOCUMENT_ID,
        locator: citation.locator,
        contentSha256: citation.contentSha256,
        sourceEffectStatus: "IN_FORCE",
        legalEffectStatus: "EFFECTIVE",
      });
      expect(persistedFirst.activation?.selectedPreparationResults).toEqual(
        persistedFirst.selectedPreparationResults,
      );

      const firstRead = await readModel.load(
        { id: first.ruleSetVersionId },
        correlationId,
      );
      expect(firstRead.assessmentRules).toHaveLength(3);
      expect(firstRead.assessmentRules[0]?.legalRequirementIds).toHaveLength(1);
      expect(firstRead.assessmentRules[0]?.sources[0]).toMatchObject({
        chunkId,
        locator: citation.locator,
        contentSha256: citation.contentSha256,
      });
      expect(firstRead.legalRequirements[0]?.sources[0]?.chunkId).toBe(chunkId);

      const oldAssessmentId = randomUUID();
      await prisma.assessment.create({
        data: {
          id: oldAssessmentId,
          ownerId: customerId,
          name: "Pinned before replacement",
          lifecycleState: "PREPARING",
          lifecycleRevision: 0,
        },
      });
      await prisma.$transaction((tx) =>
        runtimePreparation.createCaseInTx(tx, oldAssessmentId),
      );
      const oldCase = await prisma.assessmentCase.findUniqueOrThrow({
        where: { assessmentId: oldAssessmentId },
      });
      expect(oldCase.ruleSetVersionId).toBe(first.ruleSetVersionId);

      const preview = await preparation.previewActivation(
        catalogId,
        activationRequest(positiveOne),
        actorId,
        correlationId,
      );
      expect(preview).toMatchObject({
        activeRuleSetVersionId: first.ruleSetVersionId,
        removedCount: 3,
        requiresAcknowledgement: true,
      });
      expect(preview.diff.candidateRuleSetVersionId).toBeNull();
      expect(
        await prisma.complianceRuleSetVersion.count({
          where: { legalSourceVersionId: sourceVersionId },
        }),
      ).toBe(1); // preview wrote nothing
      expect(
        await prisma.complianceRuleSetVersion.findMany({
          where: { lifecycleState: "ACTIVE" },
          select: { id: true },
        }),
      ).toEqual([{ id: first.ruleSetVersionId }]);

      const unacknowledgedReplacement = activationRequest(positiveOne);
      const rejectedRemoval = await preparation
        .activate(catalogId, unacknowledgedReplacement, actorId, correlationId)
        .catch((error: unknown) => error);
      expect(
        JSON.stringify(
          (rejectedRemoval as { getResponse(): unknown }).getResponse(),
        ),
      ).toContain("LEGAL_RULE_REMOVAL_ACKNOWLEDGEMENT_REQUIRED");
      expect(
        await prisma.complianceRuleSetVersion.findMany({
          where: { lifecycleState: "ACTIVE" },
          select: { id: true },
        }),
      ).toEqual([{ id: first.ruleSetVersionId }]);
      const replacementRequest = {
        ...activationRequest(positiveOne),
        acknowledgeRemovals: true,
        expectedActiveRuleSetVersionId: first.ruleSetVersionId,
      };
      const failingEnqueue = jest
        .spyOn(outbox, "enqueue")
        .mockRejectedValueOnce(
          new Error("simulated transactional outbox failure"),
        );
      await expect(
        preparation.activate(
          catalogId,
          replacementRequest,
          actorId,
          correlationId,
        ),
      ).rejects.toThrow("simulated transactional outbox failure");
      failingEnqueue.mockRestore();
      expect(
        await prisma.complianceRuleSetVersion.findMany({
          where: { lifecycleState: "ACTIVE" },
          select: { id: true },
        }),
      ).toEqual([{ id: first.ruleSetVersionId }]);
      expect(
        await prisma.complianceRuleSetVersion.count({
          where: { legalSourceVersionId: sourceVersionId },
        }),
      ).toBe(1);

      const replacement = await preparation.activate(
        catalogId,
        replacementRequest,
        actorId,
        correlationId,
      );
      expect(replacement.previousActiveRuleSetVersionId).toBe(
        first.ruleSetVersionId,
      );
      // Parity: the digests the preview promised are the digests the real activation stored.
      const storedDigests = new Map(
        (
          await prisma.assessmentRule.findMany({
            where: { ruleSetVersionId: replacement.ruleSetVersionId },
            select: { assessmentRuleId: true, contentDigest: true },
          })
        ).map((row) => [row.assessmentRuleId, row.contentDigest]),
      );
      const previewedAdds = preview.diff.entries.filter(
        (entry) => entry.kind === RULE_SET_DIFF_CHANGE_KINDS.ADDED,
      );
      expect(storedDigests.size).toBeGreaterThan(0);
      expect(previewedAdds.length).toBe(storedDigests.size);
      for (const entry of previewedAdds) {
        expect(storedDigests.has(entry.assessmentRuleId)).toBe(true);
        expect(entry.candidateDigest).toMatch(/^[a-f0-9]{64}$/);
        expect(entry.candidateDigest).toBe(
          storedDigests.get(entry.assessmentRuleId),
        );
      }
      const activeVersions = await prisma.complianceRuleSetVersion.findMany({
        where: { lifecycleState: "ACTIVE" },
        select: { id: true },
      });
      expect(activeVersions).toEqual([{ id: replacement.ruleSetVersionId }]);
      expect(
        await prisma.complianceRuleSetVersion.findUniqueOrThrow({
          where: { id: first.ruleSetVersionId },
        }),
      ).toMatchObject({ lifecycleState: "SUPERSEDED" });
      expect(
        await prisma.assessmentCase.findUniqueOrThrow({
          where: { assessmentId: oldAssessmentId },
        }),
      ).toMatchObject({ ruleSetVersionId: first.ruleSetVersionId });
      expect(
        await prisma.assessmentRule.count({
          where: { ruleSetVersionId: first.ruleSetVersionId },
        }),
      ).toBe(3);
      expect(
        await prisma.assessmentRule.count({
          where: { ruleSetVersionId: replacement.ruleSetVersionId },
        }),
      ).toBe(1);

      const newAssessmentId = randomUUID();
      await prisma.assessment.create({
        data: {
          id: newAssessmentId,
          ownerId: customerId,
          name: "Pinned after replacement",
          lifecycleState: "PREPARING",
          lifecycleRevision: 0,
        },
      });
      await prisma.$transaction((tx) =>
        runtimePreparation.createCaseInTx(tx, newAssessmentId),
      );
      const newCase = await prisma.assessmentCase.findUniqueOrThrow({
        where: { assessmentId: newAssessmentId },
      });
      expect(newCase.ruleSetVersionId).toBe(replacement.ruleSetVersionId);
      const assessmentRules = await prisma.assessmentRule.findMany({
        where: { ruleSetVersionId: newCase.ruleSetVersionId! },
        include: {
          legalRequirementLinks: { include: { legalRequirement: true } },
        },
      });
      expect(assessmentRules).toHaveLength(1);
      expect(assessmentRules[0]?.legalRequirementLinks).toHaveLength(1);
      const selectedOutput = preparationRuleOutputSchema.parse(
        (
          await prisma.preparationRuleResult.findUniqueOrThrow({
            where: { id: positiveOne.result.id },
          })
        ).output,
      );
      expect(assessmentRules[0]?.assessmentRuleId).toBe(
        selectedOutput.assessmentRules[0]?.assessmentRuleId,
      );
      expect(
        assessmentRules[0]?.legalRequirementLinks[0]?.legalRequirement
          .legalRequirementId,
      ).toBe(selectedOutput.assessmentRules[0]?.legalRequirementIds[0]);
      expect(assessmentRules[0]?.criteria).toEqual(
        selectedOutput.assessmentRules[0]?.criteria,
      );
      expect(assessmentRules[0]?.contract).toMatchObject({
        sourceChunkIds: [chunkId],
      });
      const identifiers = await prisma.$transaction((tx) =>
        assessmentSupport.ruleSetIdentifiers(tx, newCase.ruleSetVersionId!),
      );
      expect(identifiers).toHaveLength(2);

      const replay = await preparation.activate(
        catalogId,
        replacementRequest,
        actorId,
        correlationId,
      );
      expect(replay).toMatchObject({
        ruleSetVersionId: replacement.ruleSetVersionId,
        replayed: true,
      });
      expect(
        await prisma.complianceRuleSetVersion.count({
          where: { legalSourceVersionId: sourceVersionId },
        }),
      ).toBe(2);
      expect(
        await prisma.complianceRuleSetActivationRecord.count({
          where: {
            ruleSetVersionId: {
              in: [first.ruleSetVersionId, replacement.ruleSetVersionId],
            },
          },
        }),
      ).toBe(2);

      await expect(
        preparation.activate(
          catalogId,
          {
            ...activationRequest(foreign),
            results: [
              {
                ruleId: foreign.legalRule.id,
                resultId: foreign.result.id,
                revision: 1,
              },
            ],
          },
          actorId,
          correlationId,
        ),
      ).rejects.toBeDefined();
      await expect(
        preparation.activate(
          catalogId,
          {
            ...activationRequest(positiveThree),
            results: [
              {
                ruleId: positiveThree.legalRule.id,
                resultId: positiveThree.result.id,
                revision: 2,
              },
            ],
          },
          actorId,
          correlationId,
        ),
      ).rejects.toBeDefined();
      await expect(
        preparation.activate(
          catalogId,
          {
            ...activationRequest(stale),
            results: [
              {
                ruleId: stale.legalRule.id,
                resultId: stale.result.id,
                revision: 1,
              },
            ],
          },
          actorId,
          correlationId,
        ),
      ).rejects.toBeDefined();
      await expect(
        preparation.activate(
          catalogId,
          activationRequest(zero),
          actorId,
          correlationId,
        ),
      ).rejects.toBeDefined();
      expect(
        await prisma.complianceRuleSetVersion.findMany({
          where: { lifecycleState: "ACTIVE" },
          select: { id: true },
        }),
      ).toEqual([{ id: replacement.ruleSetVersionId }]);
    });

    it("pins a removal acknowledgement to the reviewed ACTIVE version and keeps idempotent replay and retry sound", async () => {
      const rejectionCode = async (
        request: ReturnType<typeof activationRequest>,
      ) => {
        const rejected = await preparation
          .activate(catalogId, request, actorId, correlationId)
          .catch((error: unknown) => error);
        return JSON.stringify(
          (rejected as { getResponse(): unknown }).getResponse(),
        );
      };
      const activeIds = async () =>
        (
          await prisma.complianceRuleSetVersion.findMany({
            where: { lifecycleState: "ACTIVE" },
            select: { id: true },
          })
        ).map((row) => row.id);
      const versionCount = () =>
        prisma.complianceRuleSetVersion.count({
          where: { legalSourceVersionId: sourceVersionId },
        });
      const [reviewedActiveId] = await activeIds();
      expect(reviewedActiveId).toBeDefined();
      const supersededId = (
        await prisma.complianceRuleSetVersion.findFirstOrThrow({
          where: {
            legalSourceVersionId: sourceVersionId,
            lifecycleState: "SUPERSEDED",
          },
          select: { id: true },
        })
      ).id;
      const versionsBefore = await versionCount();

      // (A-a) An acknowledgement pinned to a version that is not ACTIVE is stale.
      const bare = activationRequest(positiveThree);
      const staleAck = {
        ...bare,
        acknowledgeRemovals: true,
        expectedActiveRuleSetVersionId: supersededId,
      };
      expect(await rejectionCode(staleAck)).toContain(
        "LEGAL_RULE_REMOVAL_ACKNOWLEDGEMENT_REQUIRED",
      );
      expect(await activeIds()).toEqual([reviewedActiveId]);
      expect(await versionCount()).toBe(versionsBefore);
      expect(
        await prisma.complianceRuleSetActivationRecord.count({
          where: { idempotencyKey: staleAck.idempotencyKey },
        }),
      ).toBe(0);

      // (A-b) The same request pinned to the reviewed ACTIVE version succeeds.
      const pinned = {
        ...staleAck,
        expectedActiveRuleSetVersionId: reviewedActiveId,
      };
      const published = await preparation.activate(
        catalogId,
        pinned,
        actorId,
        correlationId,
      );
      expect(published).toMatchObject({
        previousActiveRuleSetVersionId: reviewedActiveId,
        replayed: false,
      });
      expect(await activeIds()).toEqual([published.ruleSetVersionId]);
      expect(await versionCount()).toBe(versionsBefore + 1);

      // (D-a) Replaying the committed key without an acknowledgement returns the original result.
      const replayed = await preparation.activate(
        catalogId,
        bare,
        actorId,
        correlationId,
      );
      expect(replayed).toMatchObject({
        ruleSetVersionId: published.ruleSetVersionId,
        activationRecordId: published.activationRecordId,
        replayed: true,
      });
      expect(await versionCount()).toBe(versionsBefore + 1);
      expect(await activeIds()).toEqual([published.ruleSetVersionId]);

      // (D-b) A guard-rejected attempt leaves no record, so a retry with the same key and an acknowledgement succeeds.
      const retry = activationRequest(positiveOne);
      expect(await rejectionCode(retry)).toContain(
        "LEGAL_RULE_REMOVAL_ACKNOWLEDGEMENT_REQUIRED",
      );
      expect(
        await prisma.complianceRuleSetActivationRecord.count({
          where: { idempotencyKey: retry.idempotencyKey },
        }),
      ).toBe(0);
      expect(await versionCount()).toBe(versionsBefore + 1);
      const retried = await preparation.activate(
        catalogId,
        {
          ...retry,
          acknowledgeRemovals: true,
          expectedActiveRuleSetVersionId: published.ruleSetVersionId,
        },
        actorId,
        correlationId,
      );
      expect(retried).toMatchObject({
        previousActiveRuleSetVersionId: published.ruleSetVersionId,
        replayed: false,
      });
      expect(retried.ruleSetVersionId).not.toBe(published.ruleSetVersionId);
      expect(await versionCount()).toBe(versionsBefore + 2);
      expect(await activeIds()).toEqual([retried.ruleSetVersionId]);
      expect(
        await prisma.complianceRuleSetActivationRecord.count({
          where: { idempotencyKey: retry.idempotencyKey },
        }),
      ).toBe(1);
    });

    it("refuses to publish from a SUPERSEDED source unless the Admin pins the ACTIVE Rule Set they reviewed", async () => {
      // Why: Activating a newer source supersedes this one, yet its catalog stays publishable; an unpinned publish would silently replace the Rule Set built from the newer source.
      // How: Supersede the source, then publish with removals acknowledged so the only remaining guard is the source state.
      // Invariant: Historical-source publication needs an explicit ACTIVE pin; without it the ACTIVE pointer never moves.
      const activeIds = async () =>
        (
          await prisma.complianceRuleSetVersion.findMany({
            where: { lifecycleState: "ACTIVE" },
            select: { id: true },
          })
        ).map((row) => row.id);
      const [reviewedActiveId] = await activeIds();
      expect(reviewedActiveId).toBeDefined();
      await prisma.legalSourceVersion.update({
        where: { id: sourceVersionId },
        data: { status: "SUPERSEDED" },
      });
      try {
        const unpinned = {
          ...activationRequest(positiveThree),
          acknowledgeRemovals: true,
        };
        const versionsBefore = await prisma.complianceRuleSetVersion.count();
        const rejected = await preparation
          .activate(catalogId, unpinned, actorId, correlationId)
          .then(
            () => null,
            (error: unknown) => error,
          );
        expect(rejected).not.toBeNull();
        // The refusal must come from the source state, not from the removal guard already satisfied above.
        expect(
          JSON.stringify(
            (rejected as { getResponse(): unknown }).getResponse(),
          ),
        ).not.toContain("LEGAL_RULE_REMOVAL_ACKNOWLEDGEMENT_REQUIRED");
        expect(await activeIds()).toEqual([reviewedActiveId]);
        expect(await prisma.complianceRuleSetVersion.count()).toBe(
          versionsBefore,
        );
        expect(
          await prisma.complianceRuleSetActivationRecord.count({
            where: { idempotencyKey: unpinned.idempotencyKey },
          }),
        ).toBe(0);

        // Rolling back to a historical source stays possible when the Admin names the ACTIVE version they reviewed.
        const pinned = {
          ...activationRequest(positiveThree),
          acknowledgeRemovals: true,
          expectedActiveRuleSetVersionId: reviewedActiveId,
        };
        expect(
          await preparation.activate(catalogId, pinned, actorId, correlationId),
        ).toMatchObject({
          previousActiveRuleSetVersionId: reviewedActiveId,
          replayed: false,
        });
      } finally {
        await prisma.legalSourceVersion.update({
          where: { id: sourceVersionId },
          data: { status: "ACTIVE" },
        });
      }
    });

    it("serializes catalog deletion with a newly created unresolved selected-rule run", async () => {
      // Why: A delete check made before a concurrent submit commits can erase its selected rule.
      // How: Hold the catalog row lock while creating a cancellation-pending result, then release deletion.
      // Invariant: The delete transaction must observe the committed run and reject without removing its catalog.
      const raceCatalog = await prisma.legalRuleCatalogVersion.create({
        data: {
          version: `race-${randomUUID()}`,
          legalSourceVersionId: sourceVersionId,
          createdBy: actorId,
          updatedBy: actorId,
        },
      });
      const rule = await prisma.legalRule.create({
        data: {
          catalogVersionId: raceCatalog.id,
          legalRuleId: `race-rule-${randomUUID()}`,
          title: "Race fixture rule",
          description: "Selected rule used to verify catalog deletion locking.",
          citationLocatorRefs: [],
          authoredBy: actorId,
          updatedBy: actorId,
        },
      });
      const preparationRule = await prisma.preparationRule.create({
        data: { legalRuleId: rule.id },
      });
      const selection = await prisma.preparationRuleSelection.create({
        data: {
          catalogVersionId: raceCatalog.id,
          catalogRevision: raceCatalog.revision,
          createdBy: actorId,
          scope: { mode: LEGAL_RULE_SELECTION_MODES.ALL_MATCHING },
          inputs: [],
          fingerprint: "a".repeat(64),
        },
      });
      const batch = await prisma.preparationRuleBatch.create({
        data: {
          selectionId: selection.id,
          requestedBy: actorId,
          idempotencyKey: randomUUID(),
          requestHash: "b".repeat(64),
          items: [],
        },
      });
      let releaseCreator!: () => void;
      const creatorMayCommit = new Promise<void>((resolve) => {
        releaseCreator = resolve;
      });
      let notifyLocked!: () => void;
      const creatorLocked = new Promise<void>((resolve) => {
        notifyLocked = resolve;
      });
      const creator = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "LegalRuleCatalogVersion" WHERE "id" = ${raceCatalog.id} FOR UPDATE`;
        notifyLocked();
        await creatorMayCommit;
        const run = await tx.ruleSetPreparationRun.create({
          data: {
            idempotencyKey: randomUUID(),
            legalSourceVersionId: sourceVersionId,
            requestedBy: actorId,
            correlationId: randomUUID(),
            executionContract: PreparationExecutionContract.SELECTED_RULE_V1,
            executionState: AgentExecutionState.CANCEL_REQUESTED,
          },
        });
        await tx.preparationRuleResult.create({
          data: {
            preparationRuleId: preparationRule.id,
            preparationRunId: run.id,
            batchId: batch.id,
            revision: 1,
            inputSnapshot: {},
            inputFingerprint: "c".repeat(64),
          },
        });
      });
      await creatorLocked;
      const deletion = catalogs.deleteCatalog(
        raceCatalog.id,
        actorId,
        randomUUID(),
      );
      let deletionFinished = false;
      void deletion
        .finally(() => {
          deletionFinished = true;
        })
        .catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 30));
      // Why: A 409 after the creator commits alone would not prove the delete waited on its lock.
      // How: Assert the delete transaction remains pending while the creator holds the catalog row.
      // Invariant: Deletion cannot inspect or remove children before the earlier writer commits.
      const deletionWasBlocked = !deletionFinished;
      releaseCreator();
      await creator;
      await expect(deletion).rejects.toBeDefined();
      expect(deletionWasBlocked).toBe(true);
      expect(
        await prisma.legalRuleCatalogVersion.findUnique({
          where: { id: raceCatalog.id },
        }),
      ).not.toBeNull();
      expect(
        await prisma.preparationRuleResult.count({
          where: { preparationRuleId: preparationRule.id },
        }),
      ).toBe(1);
    });
  },
);

function activationRequest(result: {
  legalRule: { id: string };
  result: { id: string };
}) {
  return {
    expectedRevision: 1,
    idempotencyKey: randomUUID(),
    results: [
      {
        ruleId: result.legalRule.id,
        resultId: result.result.id,
        revision: 1,
      },
    ],
  };
}

function outputFor(
  ruleId: string,
  assessmentRuleCount: number,
  sourceRef: {
    documentId: string;
    locator: string;
    contentSha256: string;
  },
) {
  const legalRequirements = Array.from(
    { length: assessmentRuleCount },
    (_, index) => ({
      legalRequirementId: `${ruleId}:requirement-${index + 1}`,
      title: `Synthetic requirement ${index + 1}`,
      proposition: `The organization shall satisfy synthetic requirement ${index + 1}.`,
      operativePropositions: [
        {
          actor: "The organization",
          modality: LEGAL_OPERATIVE_MODALITIES.DUTY,
          action: `Satisfy synthetic requirement ${index + 1}`,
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
    }),
  );
  return preparationRuleOutputSchema.parse({
    analysis: "Synthetic previously persisted selected-rule output.",
    legalRequirements,
    assessmentRules: legalRequirements.map((requirement, index) => ({
      assessmentRuleId: `${ruleId}:assessment-${index + 1}`,
      legalRequirementIds: [requirement.legalRequirementId],
      concept: `Synthetic control ${index + 1}`,
      criteria: [
        {
          criterionId: `${ruleId}:criterion-${index + 1}`,
          legalRequirementIds: [requirement.legalRequirementId],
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
    })),
    contextRelations: [],
  });
}
