import { ASSESSMENT_LIFECYCLE_STATES } from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_ROOT_COMMAND_TYPES,
  CITATION_ROLES,
  RULE_CATALOG_GROUP_IDS,
  type AssessmentDetail,
} from "@lcsp/contracts/assessment-domain";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  LEGAL_OPERATIVE_MODALITIES,
  LEGAL_REQUIREMENT_COVERAGE_STATES,
} from "@lcsp/contracts/compliance-rule-set";
import * as C from "@lcsp/contracts/legal-rule-catalog";
import {
  LEGAL_DOCUMENT_GRAPH,
  LEGAL_SOURCE_LIFECYCLE_STATUSES,
  LEGAL_SOURCE_TRUST_POLICIES,
} from "@lcsp/contracts/legal-source";
import type { INestApplication } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  LegalDocumentNodeType,
  LegalEffectStatus,
  LegalSourceDocumentCorpusRole,
  PreparationScopeReviewState,
  PrismaClient,
} from "@prisma/client";
import { execFile, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, resolve } from "node:path";
import { promisify } from "node:util";
import "reflect-metadata";
import {
  assertDedicatedTestDatabaseUrl,
  pushPrismaSchema,
  resetAuthWorkspaceDatabase,
  seedAuthWorkspaceFixture,
} from "../../../../../test/support/auth-workspace-test-helpers.js";
import { httpRequest, successBody } from "../../../../../test/support/http.js";
import { AppModule } from "../../../../app.module.js";
import type { SignInSuccess } from "../../../auth/application/contracts/auth/sign-in.contract.js";
import { sha256Ref } from "../../../legal-source/application/services/legal-source-structure.js";
import { OFFICIAL_LEGAL_CORPUS } from "../../../legal-source/domain/official-legal-authority.js";

const rawUrl = process.env.DATABASE_URL ?? "";
const isP10Postgres = (() => {
  try {
    const url = new URL(rawUrl);
    return url.hostname === "127.0.0.1" && url.pathname === "/lcsp_p10_test";
  } catch {
    return false;
  }
})();

const describePostgres = isP10Postgres ? describe : describe.skip;

const sha256Hex = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");

// Rationale ("Why"): P10 acceptance requires an end-to-end real PostgreSQL + HTTP verification
// using the tracked official Vietnamese corpus (91-2025-QH15), real ingestion/activation,
// multiple verified citations preserving conditions/exceptions, historical v1 access after v2
// activation, wrong-owner 404 denial, public active-only isolation, and tamper fail-closed.
// Mechanism ("How"): Boots the real NestJS AppModule against a disposable lcsp_p10_test DB,
// runs the full HTTP corpus admission -> rule activation -> assessment creation -> v2 activation
// lifecycle, and exercises HTTP endpoints for HITL, Findings, historical chunks, and original PDF.
// Invariants & Constraints: Scoped strictly to 127.0.0.1/lcsp_p10_test with assertDedicatedTestDatabaseUrl
// so non-test databases are never touched.
describePostgres(
  "P10 COREQQA PostgreSQL & HTTP E2E Acceptance (VN Corpus -> HITL + Findings + Historical Access)",
  () => {
    const WORKER_KEY = "worker-api-key-for-p10-corpus-e2e";
    const originalWorkerApiKey = process.env.WORKER_API_KEY;
    let app: INestApplication;
    let prisma: PrismaClient;

    beforeAll(async () => {
      assertDedicatedTestDatabaseUrl(rawUrl);
      process.env.DATABASE_URL = rawUrl;
      process.env.WORKER_API_KEY = WORKER_KEY;
      pushPrismaSchema();

      prisma = new PrismaClient({ adapter: new PrismaPg(rawUrl) });
      await prisma.$connect();

      const moduleFixture: TestingModule = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();

      app = moduleFixture.createNestApplication();
      await app.init();
    }, 60_000);

    afterAll(async () => {
      if (originalWorkerApiKey === undefined) {
        delete process.env.WORKER_API_KEY;
      } else {
        process.env.WORKER_API_KEY = originalWorkerApiKey;
      }
      await app?.close();
      await prisma?.$disconnect();
    });

    it("verifies official VN corpus end-to-end across HTTP HITL, Findings, multiple citations, historical v1 chunks/original after v2 activation, wrong-owner 404, and tamper fail-closed", async () => {
      await prisma.assessmentHumanRequest.deleteMany();
      await prisma.assessmentRuntime.deleteMany();
      await prisma.assessment.deleteMany();
      await prisma.complianceRuleSetVersion.deleteMany();
      await prisma.legalRuleCatalogVersion.deleteMany();
      await prisma.selectedRuleScopeAuthorization.deleteMany();
      await prisma.legalSourceVersion.deleteMany();
      await prisma.legalSourceDocumentBlob.deleteMany();
      await resetAuthWorkspaceDatabase(prisma);
      await seedAuthWorkspaceFixture(prisma);

      const seededAdmin = await prisma.user.findUniqueOrThrow({
        where: { id: "user-3" },
        select: { passwordHash: true },
      });
      await prisma.user.create({
        data: {
          id: "admin-reviewer-p10-e2e",
          email: "reviewer-p10@acme.test",
          displayName: "P10 Reviewer Admin",
          passwordHash: seededAdmin.passwordHash,
          emailVerified: true,
          failedLoginCount: 0,
          role: AUTH_USER_ROLES.admin,
        },
      });
      await prisma.user.create({
        data: {
          id: "other-customer-p10-e2e",
          email: "other-customer-p10@acme.test",
          displayName: "Other Customer",
          passwordHash: seededAdmin.passwordHash,
          emailVerified: true,
          failedLoginCount: 0,
          role: AUTH_USER_ROLES.customer,
        },
      });

      const authorSignIn = await httpRequest(app).post("/auth/sign-in").send({
        email: "nomembership@acme.test",
        password: "NoMembership123!",
      });
      const reviewerSignIn = await httpRequest(app).post("/auth/sign-in").send({
        email: "reviewer-p10@acme.test",
        password: "NoMembership123!",
      });
      const authorToken =
        successBody<SignInSuccess>(authorSignIn)?.session_token ?? "";
      const reviewerToken =
        successBody<SignInSuccess>(reviewerSignIn)?.session_token ?? "";
      expect(authorToken).toBeTruthy();
      expect(reviewerToken).toBeTruthy();

      // 1. Load tracked official Vietnamese corpus PDF (91-2025-QH15) and verify against manifest + authority.
      const officialDoc = OFFICIAL_LEGAL_CORPUS.find(
        (entry) => entry.number === "91-2025-QH15",
      );
      expect(officialDoc).toBeDefined();
      if (!officialDoc) throw new Error("91-2025-QH15 missing from corpus");

      const corpusDir = resolve(
        process.cwd(),
        "../../deepagents/evals/corpora/lcsp-402-vn-cong-bao-v1",
      );
      const manifestRaw = readFileSync(
        resolve(corpusDir, "manifest.json"),
        "utf8",
      );
      const manifest = JSON.parse(manifestRaw) as {
        documents: Array<{
          number: string;
          sha256: string;
          bytes: number;
          file: string;
        }>;
      };
      const manifestEntry = manifest.documents.find(
        (doc) => doc.number === "91-2025-QH15",
      );
      expect(manifestEntry).toBeDefined();

      const pdfPath = resolve(corpusDir, manifestEntry!.file);
      const pdfBytes = readFileSync(pdfPath);
      const pdfDigest = sha256Hex(pdfBytes);
      expect(pdfDigest).toBe(officialDoc.sha256);
      expect(pdfDigest).toBe(manifestEntry?.sha256);
      expect(pdfBytes.byteLength).toBe(manifestEntry?.bytes);

      const extractedPdfText = execFileSync("pdftotext", [pdfPath, "-"], {
        encoding: "utf8",
      });
      const extractSlice = (startMarker: string, endMarker: string): string => {
        const start = extractedPdfText.indexOf(startMarker);
        expect(start).toBeGreaterThanOrEqual(0);
        const end = extractedPdfText.indexOf(endMarker, start);
        expect(end).toBeGreaterThanOrEqual(start);
        return extractedPdfText.slice(start, end + endMarker.length);
      };

      const art1Text = extractSlice(
        "Điều 1. Phạm vi điều chỉnh",
        "cơ quan, tổ chức, cá nhân có liên quan.",
      );
      const art20Cl2Text = extractSlice(
        "2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới thực hiện",
        "trừ trường hợp quy định tại khoản 6 Điều này.",
      );
      const art20Cl6Text = extractSlice(
        "6. Các trường hợp không phải thực hiện quy định về đánh giá tác động chuyển",
        "d) Các trường hợp khác theo quy định của Chính phủ.",
      );

      await prisma.legalSourceDocumentBlob.create({
        data: {
          sha256: pdfDigest,
          byteLength: pdfBytes.byteLength,
          bytes: pdfBytes,
        },
      });

      const art1ChunkId = "vn-91-2025-art1-cl1";
      const art20Cl2ChunkId = "vn-91-2025-art20-cl2";
      const art20Cl6ChunkId = "vn-91-2025-art20-cl6";

      // 2. Admit, bind blob, index, and activate v1 via real HTTP endpoints.
      const v1DraftRes = await httpRequest(app)
        .post("/internal/legal-sources/validated-draft")
        .set("x-worker-api-key", WORKER_KEY)
        .send({
          version: `vn-91-2025-v1-${randomUUID().slice(0, 8)}`,
          sourceManifest: {
            reviewRequired: false,
            trustPolicy: LEGAL_SOURCE_TRUST_POLICIES.officialSourceAutoTrusted,
            normalizationWarnings: [],
            sourceArtifacts: [],
          },
          documents: [
            {
              documentId: "91-2025-QH15",
              title: "Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15",
              sourceUrl: officialDoc.downloadUrl,
              sourceSha256: sha256Ref(pdfBytes),
              sourceEffectStatus: "ACTIVE",
              chunks: [
                {
                  id: art1ChunkId,
                  locator: "art-1::cl-1",
                  content: art1Text,
                  contentSha256: sha256Ref(art1Text),
                  hierarchy: { article: "Điều 1", clause: "Khoản 1" },
                  legalStatus: "ACTIVE",
                },
                {
                  id: art20Cl2ChunkId,
                  locator: "art-20::cl-2",
                  content: art20Cl2Text,
                  contentSha256: sha256Ref(art20Cl2Text),
                  hierarchy: { article: "Điều 20", clause: "Khoản 2" },
                  legalStatus: "ACTIVE",
                },
                {
                  id: art20Cl6ChunkId,
                  locator: "art-20::cl-6",
                  content: art20Cl6Text,
                  contentSha256: sha256Ref(art20Cl6Text),
                  hierarchy: { article: "Điều 20", clause: "Khoản 6" },
                  legalStatus: "ACTIVE",
                },
              ],
            },
          ],
        });
      expect(v1DraftRes.status).toBe(201);
      const v1Source = successBody<{ id: string; status: string }>(v1DraftRes);
      expect(v1Source.status).toBe(LEGAL_SOURCE_LIFECYCLE_STATUSES.draft);

      await prisma.legalSourceDocument.updateMany({
        where: { legalSourceVersionId: v1Source.id },
        data: {
          blobSha256: pdfDigest,
          originalFileName: "07-91-2025-QH15.pdf",
          mediaType: "application/pdf",
          corpusRole: LegalSourceDocumentCorpusRole.OPERATIVE,
        },
      });
      await prisma.legalDocumentChunk.updateMany({
        where: { legalSourceVersionId: v1Source.id },
        data: {
          legalEffectStatus: LegalEffectStatus.EFFECTIVE,
          legalStatusSourceRef: officialDoc.sourcePage,
        },
      });
      // Why: `POST /admin/legal-rule-catalog/selections` hydrates referenceContext via
      // `LegalDocumentGraphService.referenceEvidence`, which requires a materialized graph & chunk mappings.
      const v1Materialization =
        await prisma.legalDocumentMaterialization.create({
          data: {
            id: createHash("sha256").update(randomUUID()).digest("hex"),
            legalSourceVersionId: v1Source.id,
            parserRevision: LEGAL_DOCUMENT_GRAPH.parserRevision,
            materializationRevision:
              LEGAL_DOCUMENT_GRAPH.materializationRevision,
            sourceDigest: pdfDigest,
            graphDigest: pdfDigest,
            inputModes: [],
          },
        });
      const v1ChunksForGraph = [
        { chunkId: art1ChunkId, locator: "art-1::cl-1", content: art1Text },
        {
          chunkId: art20Cl2ChunkId,
          locator: "art-20::cl-2",
          content: art20Cl2Text,
        },
        {
          chunkId: art20Cl6ChunkId,
          locator: "art-20::cl-6",
          content: art20Cl6Text,
        },
      ];
      for (const [ordinal, entry] of v1ChunksForGraph.entries()) {
        const nodeId = `p10-v1-node-${ordinal}-${randomUUID()}`;
        await prisma.legalDocumentNode.create({
          data: {
            nodeId,
            materializationId: v1Materialization.id,
            legalSourceVersionId: v1Source.id,
            documentId: "91-2025-QH15",
            nodeType: LegalDocumentNodeType.CLAUSE,
            ordinal,
            label: entry.locator,
            title: entry.locator,
            structuralPath: `/${entry.locator}`,
            sourcePath: `/91-2025-QH15/${entry.locator}`,
            content: entry.content,
            contentFingerprint: sha256Ref(entry.content),
            legalEffectStatus: LegalEffectStatus.EFFECTIVE,
            legalStatusSourceRefs: [],
          },
        });
        await prisma.legalDocumentChunkNode.create({
          data: {
            materializationId: v1Materialization.id,
            legalSourceVersionId: v1Source.id,
            chunkId: entry.chunkId,
            legalDocumentNodeId: nodeId,
          },
        });
      }
      const v1Doc = await prisma.legalSourceDocument.findFirstOrThrow({
        where: {
          legalSourceVersionId: v1Source.id,
          documentId: "91-2025-QH15",
        },
        select: { id: true },
      });

      const v1IdxRes = await httpRequest(app)
        .post(
          `/internal/legal-sources/${v1Source.id}/retrieval-indexes/validated`,
        )
        .set("x-worker-api-key", WORKER_KEY)
        .send({
          version: `vn-91-2025-v1-idx-${randomUUID().slice(0, 8)}`,
          configHash: sha256Ref("vn-91-2025-v1-config"),
          contentHash: sha256Ref(
            `${art1Text}\n${art20Cl2Text}\n${art20Cl6Text}`,
          ),
          validationManifestRef: "retrieval-validation:vn-91-2025-v1",
          validatedAt: new Date().toISOString(),
        });
      expect(v1IdxRes.status).toBe(201);

      const v1ActivateRes = await httpRequest(app)
        .post(`/internal/legal-sources/${v1Source.id}/activate-validated`)
        .set("x-worker-api-key", WORKER_KEY)
        .send({
          integrityManifestRef: "integrity-manifest:vn-91-2025-v1",
          retrievalValidationRef: "retrieval-validation:vn-91-2025-v1",
          idempotencyKey: randomUUID(),
          scopeDescription: "Official Vietnamese Law 91/2025/QH15 v1",
        });
      expect(v1ActivateRes.status).toBe(200);

      // 3. Keep both duty and exception provisions in the selected Preparation input;
      // the native worker submits the scripted control and its persisted result is activated.
      const catalogRes = await httpRequest(app)
        .post("/admin/legal-rule-catalog")
        .set("Authorization", `Bearer ${authorToken}`)
        .send({
          version: `vn-91-2025-catalog-${randomUUID().slice(0, 8)}`,
          legalSourceVersionId: v1Source.id,
        });
      expect(catalogRes.status).toBe(201);
      const catalog = successBody<{ id: string; revision: number }>(catalogRes);

      const saveRuleRes = await httpRequest(app)
        .post(`/admin/legal-rule-catalog/${catalog.id}/rules`)
        .set("Authorization", `Bearer ${authorToken}`)
        .send({
          legalRuleId: "VN-91-2025-ART20-CROSS-BORDER",
          expectedRevision: catalog.revision,
          title: "Đánh giá tác động chuyển dữ liệu cá nhân xuyên biên giới",
          description: `${art20Cl2Text}\n${art20Cl6Text}`,
          citationLocatorRefs: [
            { documentId: "91-2025-QH15", locator: "art-20::cl-2" },
            { documentId: "91-2025-QH15", locator: "art-20::cl-6" },
          ],
        });
      expect(saveRuleRes.status).toBe(200);
      const savedRule = successBody<{
        rule: { id: string };
        catalogRevision: number;
      }>(saveRuleRes);

      const cl2Ref = {
        documentId: "91-2025-QH15",
        locator: "art-20::cl-2",
        contentSha256: sha256Ref(art20Cl2Text),
      };
      const cl6Ref = {
        documentId: "91-2025-QH15",
        locator: "art-20::cl-6",
        contentSha256: sha256Ref(art20Cl6Text),
      };

      const ruleId = savedRule.rule.id;
      const importItem: C.AssessmentRuleImportItem = {
        ruleId,
        legalRequirements: [
          {
            legalRequirementId: `${ruleId}:req-1`,
            title:
              "Lập và gửi hồ sơ đánh giá tác động chuyển dữ liệu xuyên biên giới",
            proposition: art20Cl2Text,
            operativePropositions: [
              {
                actor:
                  "Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới",
                modality: LEGAL_OPERATIVE_MODALITIES.DUTY,
                action:
                  "Lập hồ sơ đánh giá tác động chuyển dữ liệu cá nhân xuyên biên giới và gửi 01 bản chính trong 60 ngày (trừ các trường hợp miễn trừ tại khoản 6)",
                sourceRefs: [cl2Ref, cl6Ref],
              },
            ],
            applicabilityConditions: [
              "Thực hiện hoạt động chuyển dữ liệu cá nhân xuyên biên giới theo khoản 1 Điều 20",
            ],
            qualifiers: [
              "Trong thời gian 60 ngày kể từ ngày đầu tiên chuyển dữ liệu",
            ],
            exceptions: [
              "Trừ trường hợp quy định tại khoản 6 Điều 20 (cơ quan nhà nước, lưu trữ dữ liệu người lao động trên đám mây, chủ thể tự chuyển)",
            ],
            nonRepositoryDuty: false,
            coverage: {
              state:
                LEGAL_REQUIREMENT_COVERAGE_STATES.COVERED_BY_ASSESSMENT_RULES,
              nonAssessableReason: null,
            },
            sourceRefs: [cl2Ref, cl6Ref],
          },
        ],
        contextRelations: [],
        assessmentRules: [
          {
            assessmentRuleId: `${ruleId}:ar-1`,
            concept:
              "Kiểm tra hồ sơ đánh giá tác động chuyển dữ liệu xuyên biên giới và ngoại lệ khoản 6",
            mainGroup: RULE_CATALOG_GROUP_IDS.DATA_SHARING_AND_TRANSFER,
            legalRequirementIds: [`${ruleId}:req-1`],
            criteria: [
              {
                criterionId: "crit-tia-1",
                legalRequirementIds: [`${ruleId}:req-1`],
              },
            ],
            evidenceBindings: [{ criterionId: "crit-tia-1", kind: "REQUIRED" }],
            requiredEvidence: [
              "Hồ sơ đánh giá tác động chuyển dữ liệu cá nhân xuyên biên giới hoặc căn cứ miễn trừ khoản 6",
            ],
            sourceRefs: [cl2Ref, cl6Ref],
          },
        ],
      };

      const ruleOutput = C.preparationRuleOutputSchema.parse({
        analysis: C.ASSESSMENT_RULE_IMPORT_DEFAULT_ANALYSIS,
        legalRequirements: importItem.legalRequirements,
        contextRelations: [],
        // The provider-free model exercises the required worker output contract.
        // This scripted check supplies no legal gold or independent semantic approval.
        semanticValidation: {
          status: C.SEMANTIC_VALIDATION_STATUSES.passed,
          verifier: "DEEP_AGENT_SEMANTIC_VALIDATOR",
          checks: [
            {
              assessmentRuleId: `${ruleId}:ar-1`,
              legalRequirementId: `${ruleId}:req-1`,
              verdict: C.SEMANTIC_VALIDATION_VERDICTS.grounded,
              rationale:
                "Scripted integration control for the pinned duty and exception citations.",
              sourceRefs: [cl2Ref, cl6Ref],
            },
          ],
        },
        assessmentRules: importItem.assessmentRules.map((rule) => ({
          // Why: selected_rule._drop_rules_without_investigation_goals drops any AssessmentRule
          // with empty investigationGoals and marks its LegalRequirement NON_ASSESSABLE, which
          // would mismatch the approved scope key and fail with LEGAL_RULE_SCOPE_REVIEW_REQUIRED.
          investigationGoals: [
            "Inspect cross-border personal data transfer flows and clause 6 exemption evidence",
          ],
          startingNodeTypes: [],
          targetNodeTypes: [],
          edgeStrategies: [],
          graphQueries: [],
          keywords: [],
          commonApis: [],
          commonLibraries: [],
          patterns: [],
          supportingEvidence: [],
          negativeEvidence: [],
          ...rule,
        })),
      });

      const submitScopeRes = await httpRequest(app)
        .post(
          `/admin/legal-rule-catalog/${catalog.id}/scope-authorizations/submit`,
        )
        .set("Authorization", `Bearer ${authorToken}`)
        .send({
          ruleId,
          expectedCatalogRevision: savedRule.catalogRevision,
          expectedReviewRevision: 0,
          output: ruleOutput,
          decisions: [
            {
              legalRequirementId: `${ruleId}:req-1`,
              stage: "DEVELOPMENT",
              technicalDeliverable:
                "Cross-border data transfer impact assessment & exception classification",
              rationale:
                "Applies to repositories/services transferring VN personal data cross-border",
              sourceSupport: [
                {
                  chunkId: art20Cl2ChunkId,
                  startOffset: 0,
                  endOffset: art20Cl2Text.length,
                  contentSha256: sha256Hex(art20Cl2Text),
                },
                {
                  chunkId: art20Cl6ChunkId,
                  startOffset: 0,
                  endOffset: art20Cl6Text.length,
                  contentSha256: sha256Hex(art20Cl6Text),
                },
              ],
            },
          ],
        });
      expect(submitScopeRes.status).toBe(200);
      const submittedScope = successBody<{
        scopeKey: string;
        decisionDigest: string;
        revision: number;
      }>(submitScopeRes);

      const approveScopeRes = await httpRequest(app)
        .post(
          `/admin/legal-rule-catalog/${catalog.id}/scope-authorizations/approve`,
        )
        .set("Authorization", `Bearer ${reviewerToken}`)
        .send({
          ruleId,
          expectedCatalogRevision: savedRule.catalogRevision,
          scopeKey: submittedScope.scopeKey,
          expectedReviewRevision: submittedScope.revision,
          decisionDigest: submittedScope.decisionDigest,
          confirmsLegalReview: true,
        });
      expect(approveScopeRes.status).toBe(200);
      expect(successBody<{ state: string }>(approveScopeRes).state).toBe(
        PreparationScopeReviewState.APPROVED,
      );

      const selectionInput = C.legalRuleSelectionSchema.parse({
        catalogVersionId: catalog.id,
        expectedRevision: savedRule.catalogRevision,
        mode: C.LEGAL_RULE_SELECTION_MODES.EXPLICIT,
        filters: { search: "" },
        ruleIds: [ruleId],
      });
      const selectionRes = await httpRequest(app)
        .post("/admin/legal-rule-catalog/selections")
        .set("Authorization", `Bearer ${authorToken}`)
        .send(selectionInput);
      // Report the serialized HTTP response when the pinned selection cannot be created.
      if (selectionRes.status !== 201) {
        throw new Error(
          `Official-source selection rejected (${selectionRes.status}): ${selectionRes.text}`,
        );
      }
      const selection = C.legalRuleSelectionResultSchema.parse(
        successBody(selectionRes),
      );
      const startRes = await httpRequest(app)
        .post("/admin/legal-rule-catalog/preparations")
        .set("Authorization", `Bearer ${authorToken}`)
        .send({
          selectionId: selection.selectionId,
          idempotencyKey: randomUUID(),
        });
      // The dispatch failure needs the same HTTP-level diagnostic as selection.
      if (startRes.status !== 202) {
        throw new Error(
          `Native Preparation dispatch rejected (${startRes.status}): ${startRes.text}`,
        );
      }
      const batch = C.preparationRuleBatchSchema.parse(successBody(startRes));
      expect(batch.items).toHaveLength(1);
      const candidate = batch.items[0];

      // A loopback listener lets the provider-free native worker claim and complete via real HTTP.
      // Keep the source-bound packet ephemeral and ambient provider settings outside the fixture.
      await app.listen(0, "127.0.0.1");
      const deepagentsDir = resolve(process.cwd(), "../../deepagents");
      const fixtureDir = await mkdtemp(resolve(tmpdir(), "lcsp-p10-"));
      try {
        const packetPath = resolve(fixtureDir, "scripted-output.json");
        await writeFile(packetPath, JSON.stringify(ruleOutput), {
          mode: 0o600,
        });
        await promisify(execFile)(
          resolve(deepagentsDir, ".venv/bin/python"),
          [
            resolve(deepagentsDir, "tests/vertical/selected_preparation.py"),
            await app.getUrl(),
            WORKER_KEY,
            candidate.preparationRunId,
            "official-p10",
            "SUCCEEDED",
            packetPath,
          ],
          {
            cwd: dirname(deepagentsDir),
            env: {
              PATH: process.env.PATH,
              PYTHONUTF8: "1",
              PYTHONPATH: [deepagentsDir, resolve(deepagentsDir, "tests")].join(
                delimiter,
              ),
            },
            timeout: 45000,
          },
        );
      } finally {
        await rm(fixtureDir, { recursive: true, force: true });
      }
      const historyRes = await httpRequest(app)
        .get(`/admin/legal-rule-catalog/rules/${ruleId}/results`)
        .set("Authorization", `Bearer ${authorToken}`);
      expect(historyRes.status).toBe(200);
      const history = C.preparationRuleHistorySchema.parse(
        successBody(historyRes),
      );
      expect(history.currentResultId).toBe(candidate.resultId);
      const prepared = history.results[0];
      // The persisted worker result supplies the activation input and both exact legal references.
      expect(prepared.preparationRunId).toBe(candidate.preparationRunId);
      expect(prepared.input.legalSourceVersionId).toBe(v1Source.id);
      expect(
        prepared.input.citations.map(({ contentSha256 }) => contentSha256),
      ).toEqual([cl2Ref.contentSha256, cl6Ref.contentSha256]);
      expect(prepared.output?.legalRequirements[0]?.exceptions).toEqual(
        importItem.legalRequirements[0]?.exceptions,
      );

      const activateRuleSetRes = await httpRequest(app)
        .post(
          `/admin/legal-rule-catalog/${catalog.id}/assessment-rules/activate`,
        )
        .set("Authorization", `Bearer ${reviewerToken}`)
        .send({
          expectedRevision: savedRule.catalogRevision,
          idempotencyKey: randomUUID(),
          results: [
            {
              ruleId,
              resultId: candidate.resultId,
              revision: candidate.revision,
            },
          ],
        });
      if (activateRuleSetRes.status !== 200) {
        throw new Error(
          `activateRuleSetRes failed (${activateRuleSetRes.status}): ${JSON.stringify(activateRuleSetRes.body)}`,
        );
      }
      const activatedRuleSet =
        successBody<C.LegalRuleActivationResult>(activateRuleSetRes);

      // 4. Sign in as owner & other customer, create Assessment pinned to v1.
      const ownerSignIn = await httpRequest(app).post("/auth/sign-in").send({
        email: "manager@acme.test",
        password: "CorrectHorseBatteryStaple!",
      });
      const ownerToken =
        successBody<SignInSuccess>(ownerSignIn)?.session_token ?? "";
      expect(ownerToken).toBeTruthy();

      const otherSignIn = await httpRequest(app).post("/auth/sign-in").send({
        email: "other-customer-p10@acme.test",
        password: "NoMembership123!",
      });
      const otherToken =
        successBody<SignInSuccess>(otherSignIn)?.session_token ?? "";
      expect(otherToken).toBeTruthy();

      const createAssessmentRes = await httpRequest(app)
        .post("/assessments")
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({ name: "P10 Official VN Corpus Assessment" });
      expect(createAssessmentRes.status).toBe(201);
      const createdAssessment =
        successBody<AssessmentDetail>(createAssessmentRes);
      expect(createdAssessment.lifecycle?.state).toBe(
        ASSESSMENT_LIFECYCLE_STATES.PREPARING,
      );
      const assessmentId = createdAssessment.assessment_id;

      const persistedAssessment = await prisma.assessment.findUniqueOrThrow({
        where: { id: assessmentId },
        include: { domainCase: true },
      });
      expect(persistedAssessment.domainCase?.ruleSetVersionId).toBe(
        activatedRuleSet.ruleSetVersionId,
      );

      const connection = await prisma.repositoryConnection.create({
        data: {
          id: randomUUID(),
          assessmentId,
          userId: persistedAssessment.ownerId,
          installationId: `inst-p10-${randomUUID().slice(0, 8)}`,
          repositoryId: "repo-p10-vn",
          repositoryName: "p10-vn-repo",
          repositoryFullName: "acme/p10-vn-repo",
          defaultBranch: "main",
          permissions: { contents: "READ" },
          status: "ACTIVE" as never,
        },
      });
      const seededSnapshot = await prisma.repositorySnapshot.create({
        data: {
          id: randomUUID(),
          assessmentId,
          connectionId: connection.id,
          repositoryId: "repo-p10-vn",
          repositoryFullName: "acme/p10-vn-repo",
          branch: "main",
          ref: "refs/heads/main",
          commitSha: "0123456789abcdef0123456789abcdef01234567",
          providerMetadata: { source: "p10-e2e" },
          actorId: persistedAssessment.ownerId,
          status: "READY" as never,
        },
      });
      const scanJob = await prisma.repositoryScanJob.create({
        data: {
          id: randomUUID(),
          assessmentId,
          snapshotId: seededSnapshot.id,
          idempotencyKey: `scan-p10-${randomUUID()}`,
          triggerSource: "TRUSTED" as never,
          status: "COMPLETED" as never,
          correlationId: randomUUID(),
        },
      });
      await prisma.assessmentCase.update({
        where: { assessmentId },
        data: {
          repositorySnapshotId: seededSnapshot.id,
          repositoryScanJobId: scanJob.id,
          repositoryCommit: seededSnapshot.commitSha,
        },
      });

      // 5. Activate v2 so v1 becomes SUPERSEDED and v2 is ACTIVE in the public library.
      const v2DraftRes = await httpRequest(app)
        .post("/internal/legal-sources/validated-draft")
        .set("x-worker-api-key", WORKER_KEY)
        .send({
          version: `vn-91-2025-v2-${randomUUID().slice(0, 8)}`,
          sourceManifest: {
            reviewRequired: false,
            trustPolicy: LEGAL_SOURCE_TRUST_POLICIES.officialSourceAutoTrusted,
            normalizationWarnings: [],
            sourceArtifacts: [],
          },
          documents: [
            {
              documentId: "91-2025-QH15",
              title: "Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15",
              sourceUrl: officialDoc.downloadUrl,
              sourceSha256: sha256Ref(pdfBytes),
              sourceEffectStatus: "ACTIVE",
              chunks: [
                {
                  id: "vn-91-2025-v2-art20-cl2",
                  locator: "art-20::cl-2",
                  content: art20Cl2Text,
                  contentSha256: sha256Ref(art20Cl2Text),
                  hierarchy: { article: "Điều 20", clause: "Khoản 2" },
                  legalStatus: "ACTIVE",
                },
              ],
            },
          ],
        });
      expect(v2DraftRes.status).toBe(201);
      const v2Source = successBody<{ id: string }>(v2DraftRes);
      await prisma.legalSourceDocument.updateMany({
        where: { legalSourceVersionId: v2Source.id },
        data: {
          blobSha256: pdfDigest,
          corpusRole: LegalSourceDocumentCorpusRole.OPERATIVE,
        },
      });
      await prisma.legalDocumentChunk.updateMany({
        where: { legalSourceVersionId: v2Source.id },
        data: {
          legalEffectStatus: LegalEffectStatus.EFFECTIVE,
          legalStatusSourceRef: officialDoc.sourcePage,
        },
      });
      const v2Doc = await prisma.legalSourceDocument.findFirstOrThrow({
        where: {
          legalSourceVersionId: v2Source.id,
          documentId: "91-2025-QH15",
        },
        select: { id: true },
      });

      const v2IdxRes = await httpRequest(app)
        .post(
          `/internal/legal-sources/${v2Source.id}/retrieval-indexes/validated`,
        )
        .set("x-worker-api-key", WORKER_KEY)
        .send({
          version: `vn-91-2025-v2-idx-${randomUUID().slice(0, 8)}`,
          configHash: sha256Ref("vn-91-2025-v2-config"),
          contentHash: sha256Ref(art20Cl2Text),
          validationManifestRef: "retrieval-validation:vn-91-2025-v2",
          validatedAt: new Date().toISOString(),
        });
      expect(v2IdxRes.status).toBe(201);

      const v2ActivateRes = await httpRequest(app)
        .post(`/internal/legal-sources/${v2Source.id}/activate-validated`)
        .set("x-worker-api-key", WORKER_KEY)
        .send({
          integrityManifestRef: "integrity-manifest:vn-91-2025-v2",
          retrievalValidationRef: "retrieval-validation:vn-91-2025-v2",
          idempotencyKey: randomUUID(),
          scopeDescription: "Official Vietnamese Law 91/2025/QH15 v2",
        });
      expect(v2ActivateRes.status).toBe(200);

      // 6. Seed an immutable tampered provenance on a separate requirement + rule, plus an OPEN HITL request
      //    referencing the valid rule (multiple verified citations: art-20::cl-2 + art-20::cl-6).
      const tamperedReqId = `${ruleId}:req-tampered`;
      const createdTamperedReq = await prisma.legalRequirement.create({
        data: {
          ruleSetVersionId: activatedRuleSet.ruleSetVersionId,
          legalRequirementId: tamperedReqId,
          title: "Tampered provenance negative control",
          proposition: art20Cl2Text,
          applicabilityConditions: [],
          qualifiers: [],
          exceptions: [],
          nonRepositoryDuty: false,
          coverageState: "COVERED_BY_ASSESSMENT_RULES",
          contentDigest: sha256Ref("tampered-req-digest"),
          ordinal: 99,
        },
      });
      await prisma.legalRequirementProvenance.create({
        data: {
          ruleSetVersionId: activatedRuleSet.ruleSetVersionId,
          legalRequirementRowId: createdTamperedReq.id,
          legalSourceVersionId: v1Source.id,
          documentId: "91-2025-QH15",
          locator: "art-20::cl-2",
          chunkId: art20Cl2ChunkId,
          contentSha256: sha256Ref("tampered-content-mismatch"),
          sourceEffectStatus: "ACTIVE",
          ordinal: 1,
        },
      });
      const createdTamperedRule = await prisma.assessmentRule.create({
        data: {
          ruleSetVersionId: activatedRuleSet.ruleSetVersionId,
          assessmentRuleId: `${ruleId}:ar-tampered`,
          assessmentRuleVersion: "1.0.0",
          concept: "Tampered rule negative control",
          legalIntent: "Tampered legal intent",
          applicabilityGuidance: "Tampered guidance",
          criteria: [{ criterionId: "crit-tampered" }],
          contract: { requiredEvidence: ["Tampered evidence"] },
          sourceFingerprint: sha256Ref("tampered-fp"),
          contentDigest: sha256Ref("tampered-ar-digest"),
          ordinal: 99,
        },
      });
      await prisma.assessmentRuleLegalRequirement.create({
        data: {
          ruleSetVersionId: activatedRuleSet.ruleSetVersionId,
          assessmentRuleRowId: createdTamperedRule.id,
          legalRequirementRowId: createdTamperedReq.id,
        },
      });
      const ar1Row = await prisma.assessmentRule.findFirstOrThrow({
        where: {
          ruleSetVersionId: activatedRuleSet.ruleSetVersionId,
          assessmentRuleId: `${ruleId}:ar-1`,
        },
        select: { assessmentRuleVersion: true },
      });
      const existingMembership =
        await prisma.ruleCatalogGroupMembership.findFirst({
          where: { ruleSetVersionId: activatedRuleSet.ruleSetVersionId },
        });
      const baseGroup = existingMembership ?? {
        groupId: "DATA_MODEL_LIFECYCLE" as never,
        taxonomyVersion: "1.0.0",
        nameEn: "Cross-border Data Transfer",
        nameVi: "Chuyển dữ liệu xuyên biên giới",
        descriptionEn: "Cross-border transfer rules",
        descriptionVi: "Quy tắc chuyển dữ liệu xuyên biên giới",
        rationaleEn: "Law 91/2025/QH15 Art. 20",
        rationaleVi: "Luật 91/2025/QH15 Điều 20",
        actor: "ORGANIZATION",
        lifecycleStage: "DEVELOPMENT",
        sourceReferences: [
          { documentId: "91-2025-QH15", locator: "art-20::cl-2" },
        ],
        submittedBy: "user-3",
      };
      if (!existingMembership) {
        await prisma.ruleCatalogGroupMembership.create({
          data: {
            ruleSetVersionId: activatedRuleSet.ruleSetVersionId,
            assessmentRuleId: `${ruleId}:ar-1`,
            assessmentRuleVersion: ar1Row.assessmentRuleVersion,
            groupId: baseGroup.groupId,
            taxonomyVersion: baseGroup.taxonomyVersion,
            nameEn: baseGroup.nameEn,
            nameVi: baseGroup.nameVi,
            descriptionEn: baseGroup.descriptionEn,
            descriptionVi: baseGroup.descriptionVi,
            rationaleEn: baseGroup.rationaleEn,
            rationaleVi: baseGroup.rationaleVi,
            actor: baseGroup.actor,
            lifecycleStage: baseGroup.lifecycleStage,
            sourceReferences: baseGroup.sourceReferences as never,
            ordinal: 1,
            submittedBy: baseGroup.submittedBy,
            state: "APPROVED" as never,
          },
        });
      }
      await prisma.ruleCatalogGroupMembership.create({
        data: {
          ruleSetVersionId: activatedRuleSet.ruleSetVersionId,
          assessmentRuleId: `${ruleId}:ar-tampered`,
          assessmentRuleVersion: "1.0.0",
          groupId: baseGroup.groupId,
          taxonomyVersion: baseGroup.taxonomyVersion,
          nameEn: baseGroup.nameEn,
          nameVi: baseGroup.nameVi,
          descriptionEn: baseGroup.descriptionEn,
          descriptionVi: baseGroup.descriptionVi,
          rationaleEn: baseGroup.rationaleEn,
          rationaleVi: baseGroup.rationaleVi,
          actor: baseGroup.actor,
          lifecycleStage: baseGroup.lifecycleStage,
          sourceReferences: baseGroup.sourceReferences as never,
          ordinal: 99,
          submittedBy: baseGroup.submittedBy,
          state: "APPROVED" as never,
        },
      });

      const checkpointId = randomUUID();
      const runtime = await prisma.assessmentRuntime.upsert({
        where: { assessmentId },
        update: {
          executionState: "INTERRUPTED" as never,
          checkpointId,
        },
        create: {
          assessmentId,
          threadId: randomUUID(),
          executionState: "INTERRUPTED" as never,
          checkpointId,
          rootAgentVersion: "1.0.0",
          checkpointNamespace: "assessment-root",
        },
      });
      const threadId = runtime.threadId;

      const validFactNeedId = randomUUID();
      const tamperedFactNeedId = randomUUID();
      await prisma.assessmentFactNeed.create({
        data: {
          factNeedId: validFactNeedId,
          assessmentId,
          tenantOwnerId: persistedAssessment.ownerId,
          identityDigest: sha256Ref(`fact-valid-${assessmentId}`),
          subjectKind: "AI_SYSTEM" as never,
          subjectKey: "cross-border-transfer",
          predicate: "transfers_personal_data_cross_border",
          operationalScope: "production",
          environment: "PRODUCTION" as never,
          timeframeKind: "CURRENT" as never,
          valueKind: "BOOLEAN" as never,
          valueSchemaVersion: "1.0.0",
          allowedValues: [],
          sourceInvestigationAttempts: ["Đã kiểm tra cấu hình dịch vụ API."],
          acceptedEvidenceIds: [],
          investigatedRangeIds: [],
        },
      });
      await prisma.assessmentFactNeed.create({
        data: {
          factNeedId: tamperedFactNeedId,
          assessmentId,
          tenantOwnerId: persistedAssessment.ownerId,
          identityDigest: sha256Ref(`fact-tampered-${assessmentId}`),
          subjectKind: "AI_SYSTEM" as never,
          subjectKey: "tampered-transfer",
          predicate: "tampered_predicate",
          operationalScope: "production",
          environment: "PRODUCTION" as never,
          timeframeKind: "CURRENT" as never,
          valueKind: "BOOLEAN" as never,
          valueSchemaVersion: "1.0.0",
          allowedValues: [],
          sourceInvestigationAttempts: ["Đã kiểm tra cấu hình dịch vụ API."],
          acceptedEvidenceIds: [],
          investigatedRangeIds: [],
        },
      });

      const validRequestId = randomUUID();
      const tamperedRequestId = randomUUID();

      await prisma.assessmentHumanRequest.create({
        data: {
          requestId: validRequestId,
          assessmentId,
          threadId,
          checkpointId,
          requestRevision: 0,
          caseRevision: 1,
          status: "OPEN" as never,
          assessmentRuleId: `${ruleId}:ar-1`,
          criterionIds: ["crit-tia-1"],
          factNeedId: validFactNeedId,
          question:
            "Hệ thống có thực hiện chuyển dữ liệu cá nhân xuyên biên giới không?",
          unresolvedFact:
            "Chưa xác định luồng chuyển dữ liệu cá nhân xuyên biên giới.",
          decisionImpact: [
            "Xác định nghĩa vụ lập hồ sơ đánh giá tác động theo Khoản 2 Điều 20 Luật 91/2025/QH15.",
          ],
          resolutionAttempts: ["Đã kiểm tra cấu hình dịch vụ API."],
          controlType: "BOOLEAN",
          choices: [],
        },
      });
      await prisma.assessmentHumanRequest.create({
        data: {
          requestId: tamperedRequestId,
          assessmentId,
          threadId,
          checkpointId,
          requestRevision: 0,
          caseRevision: 1,
          status: "OPEN" as never,
          assessmentRuleId: `${ruleId}:ar-tampered`,
          criterionIds: ["crit-tampered"],
          factNeedId: tamperedFactNeedId,
          question: "Tampered provenance request",
          unresolvedFact: "Tampered fact",
          decisionImpact: ["Tampered impact"],
          resolutionAttempts: ["Đã kiểm tra cấu hình dịch vụ API."],
          controlType: "BOOLEAN",
          choices: [],
        },
      });

      // 7. HTTP E2E: HITL human-requests returns BOTH verified citations (art-20::cl-2 + art-20::cl-6)
      //    and fails closed on the tampered provenance request.
      const hitlHttpRes = await httpRequest(app)
        .get(`/assessments/${assessmentId}/human-requests`)
        .set("Authorization", `Bearer ${ownerToken}`);
      expect(hitlHttpRes.status).toBe(200);
      const hitlData = successBody<{
        caseRevision: number;
        requests: Array<{
          assessmentRuleId: string;
          legalCitations: Array<{
            locator: string;
            documentId: string;
            documentRowId: string | null;
            legalSourceVersionId: string;
            contentSha256: string | null;
            rawContent: string | null;
            sourceUrl: string | null;
            provenanceVerified: boolean;
            provenanceStatus: string;
            citationRole: string;
          }>;
          citationBindings: Array<{
            locator: string;
            citationRole: string;
            criterionIds: string[];
          }>;
        }>;
      }>(hitlHttpRes);

      const validHitl = hitlData.requests.find(
        (r) => r.assessmentRuleId === `${ruleId}:ar-1`,
      );
      expect(validHitl).toBeDefined();
      expect(validHitl!.legalCitations).toHaveLength(2);
      const cl2Hitl = validHitl!.legalCitations.find(
        (c) => c.locator === "art-20::cl-2",
      );
      const cl6Hitl = validHitl!.legalCitations.find(
        (c) => c.locator === "art-20::cl-6",
      );
      expect(cl2Hitl).toMatchObject({
        documentId: "91-2025-QH15",
        documentRowId: v1Doc.id,
        legalSourceVersionId: v1Source.id,
        contentSha256: sha256Ref(art20Cl2Text),
        rawContent: art20Cl2Text,
        sourceUrl: officialDoc.downloadUrl,
        provenanceVerified: true,
        citationRole: CITATION_ROLES.RULE_CONTEXT,
        criterionIds: [],
      });
      expect(cl6Hitl).toMatchObject({
        documentId: "91-2025-QH15",
        documentRowId: v1Doc.id,
        legalSourceVersionId: v1Source.id,
        contentSha256: sha256Ref(art20Cl6Text),
        rawContent: art20Cl6Text,
        sourceUrl: officialDoc.downloadUrl,
        provenanceVerified: true,
        citationRole: CITATION_ROLES.RULE_CONTEXT,
        criterionIds: [],
      });

      const tamperedHitl = hitlData.requests.find(
        (r) => r.assessmentRuleId === `${ruleId}:ar-tampered`,
      );
      expect(tamperedHitl?.legalCitations[0]).toMatchObject({
        provenanceVerified: false,
        rawContent: null,
        sourceUrl: null,
      });

      // 8. HTTP E2E: Findings catalog (/assessments/:id/rules) projects BOTH verified v1 citations,
      //    preserves applicabilityConditions/exceptions, and fails closed on tampered rule.
      const findingsHttpRes = await httpRequest(app)
        .get(`/assessments/${assessmentId}/rules`)
        .set("Authorization", `Bearer ${ownerToken}`);
      expect(findingsHttpRes.status).toBe(200);
      const findingsData = successBody<{
        rules: Array<{
          assessmentRuleId: string;
          legalRequirements: Array<{
            sources: Array<{
              locator: string;
              rawContent: string | null;
              sourceUrl: string | null;
              provenanceVerified: boolean;
              legalSourceVersionId: string;
            }>;
          }>;
        }>;
      }>(findingsHttpRes);

      const persistedValidReq = await prisma.legalRequirement.findFirstOrThrow({
        where: {
          ruleSetVersionId: activatedRuleSet.ruleSetVersionId,
          legalRequirementId: `${ruleId}:req-1`,
        },
        select: { applicabilityConditions: true, exceptions: true },
      });
      expect(
        Array.isArray(persistedValidReq.applicabilityConditions) &&
          persistedValidReq.applicabilityConditions.length > 0,
      ).toBe(true);
      expect(
        Array.isArray(persistedValidReq.exceptions) &&
          persistedValidReq.exceptions.length > 0,
      ).toBe(true);

      const validFindingRule = findingsData.rules.find(
        (r) => r.assessmentRuleId === `${ruleId}:ar-1`,
      );
      if (!validFindingRule) {
        throw new Error(
          `Expected ${ruleId}:ar-1 in findingsData.rules, got: ${JSON.stringify(findingsData.rules.map((r) => r.assessmentRuleId))}`,
        );
      }
      const validReq = validFindingRule.legalRequirements[0];
      expect(validReq?.sources).toHaveLength(2);
      expect(
        validReq?.sources.find((c) => c.locator === "art-20::cl-2"),
      ).toMatchObject({
        rawContent: art20Cl2Text,
        sourceUrl: officialDoc.downloadUrl,
        provenanceVerified: true,
        legalSourceVersionId: v1Source.id,
      });
      expect(
        validReq?.sources.find((c) => c.locator === "art-20::cl-6"),
      ).toMatchObject({
        rawContent: art20Cl6Text,
        sourceUrl: officialDoc.downloadUrl,
        provenanceVerified: true,
        legalSourceVersionId: v1Source.id,
      });

      const tamperedFindingRule = findingsData.rules.find(
        (r) => r.assessmentRuleId === `${ruleId}:ar-tampered`,
      );
      expect(
        tamperedFindingRule?.legalRequirements[0]?.sources[0],
      ).toMatchObject({
        provenanceVerified: false,
        rawContent: null,
        sourceUrl: null,
      });

      // 9. HTTP E2E: Historical v1 chunks + original PDF bytes vs manifest + missing locator.
      const v1ChunksRes = await httpRequest(app)
        .get(
          `/assessments/${assessmentId}/legal-sources/${v1Doc.id}/chunks?locator=art-20::cl-2&pageSize=1`,
        )
        .set("Authorization", `Bearer ${ownerToken}`);
      expect(v1ChunksRes.status).toBe(200);
      const v1ChunksData = successBody<{
        legalSourceVersionId: string;
        matchedLocator: string | null;
        chunks: {
          items: Array<{ locator: string; content: string }>;
          total: number;
          page: number;
        };
      }>(v1ChunksRes);
      expect(v1ChunksData.legalSourceVersionId).toBe(v1Source.id);
      expect(v1ChunksData.matchedLocator).toBe("art-20::cl-2");
      expect(v1ChunksData.chunks.total).toBe(3);
      expect(v1ChunksData.chunks.items[0]?.content).toBe(art20Cl2Text);

      const missingLocatorRes = await httpRequest(app)
        .get(
          `/assessments/${assessmentId}/legal-sources/${v1Doc.id}/chunks?locator=art-999::cl-99`,
        )
        .set("Authorization", `Bearer ${ownerToken}`);
      expect(missingLocatorRes.status).toBe(200);
      expect(
        successBody<{ matchedLocator: string | null }>(missingLocatorRes)
          .matchedLocator,
      ).toBeNull();

      const v1OriginalRes = await httpRequest(app)
        .get(`/assessments/${assessmentId}/legal-sources/${v1Doc.id}/original`)
        .set("Authorization", `Bearer ${ownerToken}`);
      expect(v1OriginalRes.status).toBe(200);
      const downloadedBuf = Buffer.isBuffer(v1OriginalRes.body)
        ? v1OriginalRes.body
        : Buffer.from(v1OriginalRes.text ?? "", "binary");
      expect(downloadedBuf.byteLength).toBe(pdfBytes.byteLength);
      expect(sha256Hex(downloadedBuf)).toBe(pdfDigest);

      // 10. HTTP E2E: Wrong-owner 404 denial (chunks, original, human-requests, rules).
      const wrongOwnerChunks = await httpRequest(app)
        .get(`/assessments/${assessmentId}/legal-sources/${v1Doc.id}/chunks`)
        .set("Authorization", `Bearer ${otherToken}`);
      expect(wrongOwnerChunks.status).toBe(404);

      const wrongOwnerOriginal = await httpRequest(app)
        .get(`/assessments/${assessmentId}/legal-sources/${v1Doc.id}/original`)
        .set("Authorization", `Bearer ${otherToken}`);
      expect(wrongOwnerOriginal.status).toBe(404);

      const wrongOwnerHitl = await httpRequest(app)
        .get(`/assessments/${assessmentId}/human-requests`)
        .set("Authorization", `Bearer ${otherToken}`);
      expect(wrongOwnerHitl.status).toBe(404);

      const wrongOwnerRules = await httpRequest(app)
        .get(`/assessments/${assessmentId}/rules`)
        .set("Authorization", `Bearer ${otherToken}`);
      expect(wrongOwnerRules.status).toBe(404);

      // 11. HTTP E2E: Public LegalLibraryController enforces activeOnly: true (rejects v1, serves v2).
      const publicV1Chunks = await httpRequest(app)
        .get(`/legal-library/documents/${v1Doc.id}/chunks`)
        .set("Authorization", `Bearer ${ownerToken}`);
      expect(publicV1Chunks.status).toBe(404);

      const publicV1Original = await httpRequest(app)
        .get(`/legal-library/documents/${v1Doc.id}/original`)
        .set("Authorization", `Bearer ${ownerToken}`);
      expect(publicV1Original.status).toBe(404);

      const publicV2Chunks = await httpRequest(app)
        .get(`/legal-library/documents/${v2Doc.id}/chunks`)
        .set("Authorization", `Bearer ${ownerToken}`);
      expect(publicV2Chunks.status).toBe(200);

      // 12. HTTP E2E: Answer HITL request (concrete answer + doesNotKnow path) and verify persistence.
      await prisma.assessment.update({
        where: { id: assessmentId },
        data: { lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE as never },
      });

      const answerRes = await httpRequest(app)
        .post(
          `/assessments/${assessmentId}/human-requests/${validRequestId}/answers`,
        )
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          expectedCaseRevision: hitlData.caseRevision,
          expectedRequestRevision: 0,
          idempotencyKey: randomUUID(),
          doesNotKnow: false,
          answer: "true",
        });
      if (answerRes.status !== 200) {
        throw new Error(
          `answerRes failed (${answerRes.status}): ${JSON.stringify(answerRes.body)}`,
        );
      }
      const answerBody = successBody<{ resumed: boolean }>(answerRes);
      expect(answerBody.resumed).toBe(false);

      const afterFirstAnswer = await httpRequest(app)
        .get(`/assessments/${assessmentId}/human-requests`)
        .set("Authorization", `Bearer ${ownerToken}`);
      expect(afterFirstAnswer.status).toBe(200);
      const afterFirstBody = successBody<{
        caseRevision: number;
        requests: Array<{
          requestId: string;
          status: string;
          answers: Array<{ doesNotKnow: boolean; answer?: string | null }>;
        }>;
      }>(afterFirstAnswer);
      const answeredValid = afterFirstBody.requests.find(
        (r) => r.requestId === validRequestId,
      );
      expect(answeredValid?.status).toBe("RESOLVED");
      expect(answeredValid?.answers[0]?.doesNotKnow).toBe(false);
      expect(answeredValid?.answers[0]?.answer).toBe("true");
      const persistedFact = await prisma.assessmentCaseFact.findFirst({
        where: {
          assessmentId,
          resolvedFactNeeds: { some: { factNeedId: validFactNeedId } },
        },
      });
      expect(persistedFact).toBeTruthy();
      expect(persistedFact?.state).toBe("ACCEPTED");
      expect(persistedFact?.authority).toBe("HUMAN_PROVIDED");
      expect(persistedFact?.statement.toLowerCase()).toContain("true");
      const resolvedValidNeed = await prisma.assessmentFactNeed.findUnique({
        where: { factNeedId: validFactNeedId },
      });
      expect(resolvedValidNeed?.status).toBe("RESOLVED");
      expect(resolvedValidNeed?.resolvedFactId).toBe(persistedFact?.factId);

      const unknownRes = await httpRequest(app)
        .post(
          `/assessments/${assessmentId}/human-requests/${tamperedRequestId}/answers`,
        )
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          expectedCaseRevision: afterFirstBody.caseRevision,
          expectedRequestRevision: 0,
          idempotencyKey: randomUUID(),
          doesNotKnow: true,
        });
      expect(unknownRes.status).toBe(200);
      const unknownBody = successBody<{ resumed: boolean }>(unknownRes);
      expect(unknownBody.resumed).toBe(false);

      const afterUnknown = await httpRequest(app)
        .get(`/assessments/${assessmentId}/human-requests`)
        .set("Authorization", `Bearer ${ownerToken}`);
      expect(afterUnknown.status).toBe(200);
      const afterUnknownBody = successBody<{
        caseRevision: number;
        requests: Array<{
          requestId: string;
          status: string;
          answers: Array<{ doesNotKnow: boolean }>;
        }>;
      }>(afterUnknown);
      const answeredUnknown = afterUnknownBody.requests.find(
        (r) => r.requestId === tamperedRequestId,
      );
      expect(answeredUnknown?.status).toBe("OPEN");
      expect(answeredUnknown?.answers[0]?.doesNotKnow).toBe(true);
      const unresolvedUnknownNeed = await prisma.assessmentFactNeed.findUnique({
        where: { factNeedId: tamperedFactNeedId },
      });
      expect(unresolvedUnknownNeed?.resolvedFactId).toBeNull();

      // Verify case revision advance on fact answer + unchanged revision on doesNotKnow + outbox emission
      expect(afterFirstBody.caseRevision).toBeGreaterThan(
        hitlData.caseRevision,
      );
      expect(afterUnknownBody.caseRevision).toBe(afterFirstBody.caseRevision);
      const updatedCase = await prisma.assessmentCase.findUnique({
        where: { assessmentId },
      });
      expect(updatedCase?.caseRevision).toBe(afterUnknownBody.caseRevision);
      // Verify expected NO-RESUME while lifecycle is ACTIVE (zero ROOT_REQUESTED outbox messages).
      const rootOutboxInActive = await prisma.outboxMessage.findMany({
        where: {
          aggregateId: assessmentId,
          eventType: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
        },
      });
      expect(rootOutboxInActive).toHaveLength(0);

      // 13. Exercise real WAITING_FOR_HUMAN -> ACTIVE resume transition on the remaining open request.
      await prisma.assessment.update({
        where: { id: assessmentId },
        data: {
          lifecycleState:
            ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN as never,
        },
      });

      const resumeAnswerRes = await httpRequest(app)
        .post(
          `/assessments/${assessmentId}/human-requests/${tamperedRequestId}/answers`,
        )
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          expectedCaseRevision: afterUnknownBody.caseRevision,
          expectedRequestRevision: 1,
          idempotencyKey: randomUUID(),
          doesNotKnow: false,
          answer: "false",
        });
      if (resumeAnswerRes.status !== 200) {
        throw new Error(
          `resumeAnswerRes failed (${resumeAnswerRes.status}): ${JSON.stringify(resumeAnswerRes.body)}`,
        );
      }
      const resumeBody = successBody<{ resumed: boolean }>(resumeAnswerRes);
      expect(resumeBody.resumed).toBe(true);

      const resumedAssessment = await prisma.assessment.findUnique({
        where: { id: assessmentId },
      });
      expect(resumedAssessment?.lifecycleState).toBe(
        ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
      );

      const rootOutboxAfterResume = await prisma.outboxMessage.findMany({
        where: {
          aggregateId: assessmentId,
          eventType: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
        },
      });
      expect(rootOutboxAfterResume).toHaveLength(1);
      expect(
        (rootOutboxAfterResume[0]?.payload as { assessmentId?: string })
          ?.assessmentId,
      ).toBe(assessmentId);
      // Emit test-owned identities only so subsequent verification can correlate the source, worker result, and assessment pins.
      console.info(
        "LCSP_P10_OFFICIAL_NATIVE",
        JSON.stringify({
          sourceVersionId: v1Source.id,
          sourceSha256: pdfDigest,
          preparationRunId: prepared.preparationRunId,
          preparationResultId: prepared.id,
          ruleSetVersionId: activatedRuleSet.ruleSetVersionId,
          assessmentId,
          repositorySnapshotId: seededSnapshot.id,
          repositoryCommit: seededSnapshot.commitSha,
        }),
      );
    }, 60_000);
  },
);
