import { describe, expect, it, jest } from "@jest/globals";
import {
  LEGAL_OPERATIVE_MODALITIES,
  LEGAL_REQUIREMENT_COVERAGE_STATES,
  PREPARATION_SCOPE_REVIEW_REQUIRED_REASON_PREFIX,
} from "@lcsp/contracts/compliance-rule-set";
import {
  ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS,
  ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
  ASSESSMENT_RULE_IMPORT_UNMATCHED_REASONS,
  LEGAL_RULE_CATALOG_ERRORS,
  LEGAL_RULE_CATALOG_EVENTS,
  LEGAL_RULE_VALIDATION_ISSUES,
  assessmentRuleImportRequestSchema,
  preparationRuleOutputSchema,
  type AssessmentRuleImportRequest,
} from "@lcsp/contracts/legal-rule-catalog";
import {
  AgentExecutionState,
  LegalEffectStatus,
  LegalSourceDocumentCorpusRole,
  PreparationScopeAttestation,
  PreparationScopeReviewState,
} from "@prisma/client";
import { fixtureSourceAuthority } from "../../../../../test/support/fixture-source-authority.js";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import {
  canonicalJson,
  sha256Hex,
} from "../../../assessment/domain/domain-ids.js";
import {
  selectedScopeKey,
  validateSelectedScopeDecisions,
} from "../../../compliance-rule-set/infrastructure/persistence/selected-scope-authority.js";
import { preparationInputFingerprint } from "./legal-rule-catalog.service.js";
import { PreparationRuleService } from "./preparation-rule.service.js";
import { normalizedLegalTextSha256 } from "./portable-import-resolution.js";
import {
  isIdenticalCurrentResult,
  normalizeImportItem,
} from "./selected-output-validation.js";
import { RULE_CATALOG_GROUP_IDS } from "@lcsp/contracts/assessment-domain";

const uuid = (n: number) =>
  `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const catalogId = uuid(3);
const sourceId = uuid(4);
const ruleId = uuid(2);
const excludedRuleId = uuid(8);
// Synthetic unit source; real corpus byte identity has its own regression.
const legalText = "Legal text";
const ref = {
  documentId: "LAW-134-2025-QH15",
  locator: "art-7::cl-5",
  contentSha256: `sha256:${sha256Hex(legalText)}`,
};
const input = {
  ruleId,
  legalRuleId: "rule-1",
  title: "Selected rule",
  description: "Selected rule description",
  catalogVersionId: catalogId,
  catalogVersion: "v1",
  catalogRevision: 3,
  legalSourceVersionId: sourceId,
  sourceVersion: "v1",
  indexId: uuid(5),
  indexContentHash: "sha256:index",
  citations: [{ ...ref, chunkId: "chunk-1", content: legalText }],
};
const requirementId = `${ruleId}:preserve-mark`;
const request = (
  override: Partial<AssessmentRuleImportRequest> = {},
): AssessmentRuleImportRequest =>
  assessmentRuleImportRequestSchema.parse({
    schemaVersion: ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
    catalogVersionId: catalogId,
    expectedCatalogRevision: 3,
    legalSourceVersionId: sourceId,
    items: [
      {
        ruleId,
        legalRequirements: [
          {
            legalRequirementId: requirementId,
            title: "Giữ nguyên dấu máy đọc",
            proposition: "Không tẩy xóa dấu máy đọc bắt buộc.",
            operativePropositions: [
              {
                actor: "Nhà cung cấp",
                modality: LEGAL_OPERATIVE_MODALITIES.PROHIBITION,
                action: "Tẩy xóa dấu máy đọc bắt buộc khi xuất nội dung.",
                sourceRefs: [ref],
              },
            ],
            applicabilityConditions: ["Nội dung do hệ thống AI tạo ra."],
            qualifiers: [],
            exceptions: [],
            nonRepositoryDuty: false,
            sourceRefs: [ref],
            coverage: {
              state:
                LEGAL_REQUIREMENT_COVERAGE_STATES.COVERED_BY_ASSESSMENT_RULES,
              nonAssessableReason: null,
            },
          },
        ],
        assessmentRules: [
          {
            assessmentRuleId: `${ruleId}:check-mark`,
            concept: "Kiểm tra dấu máy đọc",
            mainGroup: RULE_CATALOG_GROUP_IDS.AI_RISK_MANAGEMENT_ASSURANCE,
            legalRequirementIds: [requirementId],
            criteria: [
              {
                criterionId: "check-mark",
                legalRequirementIds: [requirementId],
              },
            ],
            evidenceBindings: [{ criterionId: "check-mark", kind: "REQUIRED" }],
            requiredEvidence: ["Mã hoặc test cho thấy dấu được giữ nguyên."],
            sourceRefs: [ref],
          },
        ],
      },
    ],
    excludedItems: [],
    ...override,
  });

function approvedScope() {
  const output = normalizeImportItem(request().items[0], 0, "fixture");
  const decisions = [
    {
      legalRequirementId: requirementId,
      stage: "DEVELOPMENT" as const,
      rationale: "Synthetic source-backed development control fixture",
      technicalDeliverable: "Preserve mandatory marking",
      sourceSupport: [
        {
          chunkId: input.citations[0].chunkId,
          startOffset: 0,
          endOffset: legalText.length,
          contentSha256: sha256Hex(legalText),
        },
      ],
    },
  ];
  const scopeKey = selectedScopeKey(input, output);
  return {
    scopeKey,
    legalSourceVersionId: sourceId,
    catalogId,
    ruleId,
    state: PreparationScopeReviewState.APPROVED,
    revision: 1,
    output,
    decisions,
    decisionDigest: validateSelectedScopeDecisions(
      input,
      output,
      decisions,
      "fixture",
    ),
    submittedBy: "author-fixture",
    approvedBy: "reviewer-fixture",
    approvedAt: new Date(0),
  };
}

function approvedExclusionScope() {
  const excludedInput = {
    ...input,
    ruleId: excludedRuleId,
    legalRuleId: `${excludedRuleId}:legal-rule`,
  };
  const excludedOutput = preparationRuleOutputSchema.parse({
    analysis: "Excluded as non-development obligation.",
    legalRequirements: [
      {
        ...request().items[0].legalRequirements[0],
        legalRequirementId: `${excludedRuleId}:req-1`,
        coverage: {
          state: LEGAL_REQUIREMENT_COVERAGE_STATES.NON_ASSESSABLE,
          nonAssessableReason: "OUT_OF_SCOPE_TARGET: Operator-only duty",
        },
      },
    ],
    contextRelations: [],
    assessmentRules: [],
  });
  const decisions = [
    {
      legalRequirementId: `${excludedRuleId}:req-1`,
      stage: "NON_DEVELOPMENT" as const,
      technicalDeliverable: null,
      rationale: "Operator-only duty outside repository code scope",
      sourceSupport: [
        {
          chunkId: "chunk-1",
          startOffset: 0,
          endOffset: legalText.length,
          contentSha256: sha256Hex(legalText),
        },
      ],
    },
  ];
  const scopeKey = selectedScopeKey(excludedInput, excludedOutput);
  return {
    scopeKey,
    legalSourceVersionId: sourceId,
    catalogId,
    ruleId: excludedRuleId,
    state: PreparationScopeReviewState.APPROVED,
    revision: 1,
    output: excludedOutput,
    decisions,
    decisionDigest: validateSelectedScopeDecisions(
      excludedInput,
      excludedOutput,
      decisions,
      "fixture",
    ),
    submittedBy: "author-fixture",
    approvedBy: "reviewer-fixture",
    approvedAt: new Date(0),
  };
}

type Call = (...args: unknown[]) => Promise<unknown>;
const resolves = (value: unknown) => jest.fn<Call>().mockResolvedValue(value);

function setup(
  last: unknown = null,
  catalog: { legalSourceVersionId: string } = {
    legalSourceVersionId: sourceId,
  },
) {
  const grant = approvedScope();
  const exclusionGrant = approvedExclusionScope();
  const tx = {
    selectedRuleScopeAuthorization: {
      findUnique: jest
        .fn<(args: { where: { scopeKey: string } }) => Promise<unknown>>()
        .mockImplementation((args) =>
          Promise.resolve(
            args.where.scopeKey === grant.scopeKey ? grant : null,
          ),
        ),
      findMany: resolves([exclusionGrant]),
      create: resolves(grant),
      update: resolves(grant),
    },
    legalDocumentChunk: {
      findMany: resolves([
        {
          id: input.citations[0].chunkId,
          ...ref,
          content: legalText,
          legalEffectStatus: LegalEffectStatus.EFFECTIVE,
          sourceDocument: {
            corpusRole: LegalSourceDocumentCorpusRole.OPERATIVE,
          },
        },
      ]),
    },
    preparationRule: {
      upsert: resolves({ id: uuid(6), legalRuleId: ruleId }),
      findUnique: resolves({ id: uuid(6), legalRuleId: ruleId }),
    },
    $queryRaw: resolves([]),
    preparationRuleResult: {
      findFirst: resolves(last),
      create: resolves({ id: uuid(7) }),
    },
    preparationRuleSelection: { create: resolves({ id: uuid(8) }) },
    preparationRuleBatch: {
      create: resolves({ id: uuid(9) }),
      update: resolves({}),
    },
    ruleSetPreparationRun: { create: resolves({ id: uuid(1) }) },
  };
  const catalogs = {
    lock: resolves(undefined),
    entries: resolves({
      catalog: { id: catalogId, revision: 3, ...catalog },
      items: [
        { id: ruleId, legalRuleId: input.legalRuleId, input },
        {
          id: excludedRuleId,
          legalRuleId: "excluded-rule",
          input: {
            ...input,
            ruleId: excludedRuleId,
            legalRuleId: "excluded-rule",
          },
        },
      ],
    }),
    hydrate: jest
      .fn<(tx: unknown, inputs: unknown[]) => Promise<unknown[]>>()
      .mockImplementation((_tx, inputs) => Promise.resolve(inputs)),
    record: resolves(undefined),
  };
  const enqueue = jest.fn<Call>();
  const transaction = jest
    .fn<
      (
        callback: (client: unknown) => Promise<unknown>,
        options?: unknown,
      ) => Promise<unknown>
    >()
    .mockImplementation((callback) => callback(tx));
  const prisma = { $transaction: transaction } as unknown as PrismaService;
  return {
    tx,
    transaction,
    catalogs,
    enqueue,
    subject: new PreparationRuleService(
      prisma,
      catalogs as never,
      { enqueue } as never,
      { execute: jest.fn<Call>() } as never,
      {} as never,
      {} as never,
      fixtureSourceAuthority,
    ),
  };
}

describe("PreparationRuleService.importAssessmentRules", () => {
  it("revokes an approved authorization to block new reuse while preserving audit history", async () => {
    const { subject, tx, catalogs } = setup();
    const grant = approvedScope();
    let currentState: PreparationScopeReviewState = grant.state;
    tx.selectedRuleScopeAuthorization.findUnique.mockImplementation(
      (args: { where: { scopeKey: string } }) =>
        Promise.resolve(
          args.where.scopeKey === grant.scopeKey
            ? { ...grant, state: currentState }
            : null,
        ),
    );
    tx.selectedRuleScopeAuthorization.update.mockImplementation(() => {
      currentState = PreparationScopeReviewState.REJECTED;
      return Promise.resolve({
        ...grant,
        state: currentState,
        revision: grant.revision + 1,
      });
    });

    await expect(
      subject.revokeScopeAuthorization(
        catalogId,
        {
          expectedCatalogRevision: 3,
          scopeKey: grant.scopeKey,
          expectedReviewRevision: grant.revision,
          reason: "Misinterpreted obligation scope",
          confirmsRevocation: true,
        },
        "reviewer-2",
        "cid-revoke",
      ),
    ).resolves.toMatchObject({
      scopeKey: grant.scopeKey,
      revision: 2,
      state: PreparationScopeReviewState.REJECTED,
    });

    expect(catalogs.record).toHaveBeenCalledWith(
      tx,
      LEGAL_RULE_CATALOG_EVENTS.SCOPE_AUTHORIZATION_REVOKED,
      grant.scopeKey,
      "reviewer-2",
      "cid-revoke",
      expect.objectContaining({
        scopeAuthorizationId: grant.scopeKey,
        previousRevision: 1,
        revision: 2,
        reason: "Misinterpreted obligation scope",
      }),
    );

    await expect(
      subject.importAssessmentRules(
        catalogId,
        request(),
        "admin-1",
        "cid-after",
      ),
    ).rejects.toMatchObject({
      response: {
        problem: { code: LEGAL_RULE_CATALOG_ERRORS.SCOPE_REVIEW_REQUIRED },
      },
    });
  });

  it.each([true, false])(
    "rejects import when scope authorization is REJECTED or DRAFT without any writes (dryRun=%s)",
    async (dryRun) => {
      const { subject, tx, catalogs, enqueue } = setup();
      const grant = approvedScope();
      tx.selectedRuleScopeAuthorization.findUnique.mockResolvedValue({
        ...grant,
        state: PreparationScopeReviewState.DRAFT,
        approvedBy: null,
        approvedAt: null,
      });
      await expect(
        subject.importAssessmentRules(
          catalogId,
          request({ dryRun }),
          "admin-1",
          "cid",
        ),
      ).rejects.toMatchObject({
        response: {
          problem: { code: LEGAL_RULE_CATALOG_ERRORS.SCOPE_REVIEW_REQUIRED },
        },
      });
      expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
      expect(tx.ruleSetPreparationRun.create).not.toHaveBeenCalled();
      expect(catalogs.record).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
    },
  );
  it("requires a separate reviewer and an unchanged source-backed decision", async () => {
    const { subject, tx, catalogs } = setup();
    const grant = approvedScope();
    tx.selectedRuleScopeAuthorization.findUnique.mockResolvedValue({
      ...grant,
      state: PreparationScopeReviewState.DRAFT,
      approvedBy: null,
      approvedAt: null,
    });
    const approval = {
      ruleId,
      expectedCatalogRevision: 3,
      scopeKey: grant.scopeKey,
      expectedReviewRevision: 1,
      decisionDigest: grant.decisionDigest,
      confirmsLegalReview: true as const,
    };
    await expect(
      subject.approveScopeAuthorization(
        catalogId,
        approval,
        grant.submittedBy,
        "cid",
      ),
    ).rejects.toMatchObject({
      response: { problem: { code: LEGAL_RULE_CATALOG_ERRORS.CONFLICT } },
    });
    expect(tx.selectedRuleScopeAuthorization.update).not.toHaveBeenCalled();
    await expect(
      subject.approveScopeAuthorization(
        catalogId,
        approval,
        "reviewer-fixture",
        "cid",
      ),
    ).resolves.toMatchObject({
      scopeKey: grant.scopeKey,
      state: PreparationScopeReviewState.APPROVED,
    });
    expect(tx.selectedRuleScopeAuthorization.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ approvedBy: "reviewer-fixture" }),
      }),
    );
    expect(catalogs.record).toHaveBeenCalled();
  });
  it("rejects an import carrying unresolved LEGAL_REVIEW_REQUIRED uncertainty without an approved review", async () => {
    const { subject, tx } = setup();
    const uncertain = request();
    uncertain.items[0].legalRequirements[0].coverage = {
      state: LEGAL_REQUIREMENT_COVERAGE_STATES.NON_ASSESSABLE,
      nonAssessableReason:
        PREPARATION_SCOPE_REVIEW_REQUIRED_REASON_PREFIX +
        " ambiguous obligation",
    };
    uncertain.items[0].assessmentRules = [];
    await expect(
      subject.importAssessmentRules(catalogId, uncertain, "admin-1", "cid"),
    ).rejects.toMatchObject({
      response: {
        problem: { code: LEGAL_RULE_CATALOG_ERRORS.SCOPE_REVIEW_REQUIRED },
      },
    });
    expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
  });

  it("rejects an unreviewed JSON import because model-free imports require approved legal review", async () => {
    const { subject, tx } = setup();
    tx.selectedRuleScopeAuthorization.findUnique.mockResolvedValue(null);
    const unreviewed = request();
    await expect(
      subject.importAssessmentRules(catalogId, unreviewed, "admin-1", "cid"),
    ).rejects.toMatchObject({
      response: {
        problem: { code: LEGAL_RULE_CATALOG_ERRORS.SCOPE_REVIEW_REQUIRED },
      },
    });
    expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
  });

  it("rejects a brand-new unreviewed import whose Assessment Rule references an unlinked requirement", async () => {
    const { subject, tx } = setup();
    tx.selectedRuleScopeAuthorization.findUnique.mockResolvedValue(null);
    const unlinked = request();
    unlinked.items[0].assessmentRules[0].legalRequirementIds = [
      `${ruleId}:nonexistent-req`,
    ];
    await expect(
      subject.importAssessmentRules(catalogId, unlinked, "admin-1", "cid"),
    ).rejects.toMatchObject({
      response: {
        problem: { code: LEGAL_RULE_CATALOG_ERRORS.RESULT_INVALID },
      },
    });
    expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
  });

  it("rejects an import above the bounded batch limit before opening a transaction", () => {
    const many = Array.from({ length: 101 }, (_, index) => ({
      ...request().items[0],
      ruleId: `${String(index + 1).padStart(8, "0")}-1111-4111-8111-111111111111`,
    }));
    // Why: A 101-item import can monopolize the interactive DB connection and row locks.
    // How: The transport contract must reject it before command dispatch or transaction start.
    // Invariant: The request maximum is shared by every caller, including dry runs.
    expect(
      assessmentRuleImportRequestSchema.safeParse({
        ...request(),
        items: many,
      }).success,
    ).toBe(false);
  });

  it("records a SUCCEEDED prepared revision without dispatching any agent work", async () => {
    const { subject, tx, catalogs, enqueue, transaction } = setup();
    const result = await subject.importAssessmentRules(
      catalogId,
      request(),
      "admin-1",
      "cid",
    );
    expect(result.imported).toEqual([
      {
        ruleId,
        title: input.title,
        resultId: uuid(7),
        revision: 1,
        assessmentRuleCount: 1,
        replayed: false,
      },
    ]);
    expect(tx.ruleSetPreparationRun.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        executionState: AgentExecutionState.SUCCEEDED,
        legalSourceVersionId: sourceId,
      }),
    });
    expect(tx.preparationRuleResult.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        revision: 1,
        inputFingerprint: preparationInputFingerprint(input),
      }),
    });
    expect(catalogs.record).toHaveBeenCalledWith(
      tx,
      LEGAL_RULE_CATALOG_EVENTS.RESULT_IMPORTED,
      uuid(7),
      "admin-1",
      "cid",
      expect.objectContaining({ revision: 1 }),
    );
    expect(enqueue).not.toHaveBeenCalled();
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 20000,
    });
  });

  it("acknowledges an identical current result as a replay without writing", async () => {
    const first = setup();
    await first.subject.importAssessmentRules(
      catalogId,
      request(),
      "admin-1",
      "cid",
    );
    const stored = (
      first.tx.preparationRuleResult.create.mock.calls[0][0] as {
        data: { output: unknown };
      }
    ).data.output;
    const { subject, tx } = setup({
      id: uuid(7),
      revision: 1,
      inputFingerprint: preparationInputFingerprint(input),
      output: JSON.parse(canonicalJson(stored)) as unknown,
      preparationRun: { executionState: AgentExecutionState.SUCCEEDED },
    });
    const result = await subject.importAssessmentRules(
      catalogId,
      request(),
      "admin-1",
      "cid",
    );
    expect(result.imported[0]).toMatchObject({ revision: 1, replayed: true });
    expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
    expect(tx.preparationRuleBatch.create).not.toHaveBeenCalled();
  });

  it.each([
    ["its own analysis", { analysis: "Agent analysis, not the import note." }],
    ["search keywords", { hints: { keywords: ["dấu máy đọc", "watermark"] } }],
  ])(
    "treats a result with the same legal material as a replay even when %s differ",
    async (_label, variation) => {
      const first = setup();
      await first.subject.importAssessmentRules(
        catalogId,
        request(),
        "admin-1",
        "cid",
      );
      const stored = preparationRuleOutputSchema.parse(
        (
          first.tx.preparationRuleResult.create.mock.calls[0][0] as {
            data: { output: unknown };
          }
        ).data.output,
      );
      // A Preparation run records its own analysis and search hints; neither is legal material.
      const fromPreparationRun = {
        ...stored,
        ...("analysis" in variation ? { analysis: variation.analysis } : {}),
        assessmentRules: stored.assessmentRules.map((rule) => ({
          ...rule,
          ...("hints" in variation ? variation.hints : {}),
        })),
      };
      expect(
        preparationRuleOutputSchema.safeParse(fromPreparationRun).success,
      ).toBe(true);
      const { subject, tx } = setup({
        id: uuid(7),
        revision: 1,
        inputFingerprint: preparationInputFingerprint(input),
        output: JSON.parse(canonicalJson(fromPreparationRun)) as unknown,
        preparationRun: { executionState: AgentExecutionState.SUCCEEDED },
      });
      const result = await subject.importAssessmentRules(
        catalogId,
        request(),
        "admin-1",
        "cid",
      );
      expect(result.imported[0]).toMatchObject({ revision: 1, replayed: true });
      expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
    },
  );

  it("records a new revision when the legal material changes", async () => {
    const first = setup();
    await first.subject.importAssessmentRules(
      catalogId,
      request(),
      "admin-1",
      "cid",
    );
    const stored = preparationRuleOutputSchema.parse(
      (
        first.tx.preparationRuleResult.create.mock.calls[0][0] as {
          data: { output: unknown };
        }
      ).data.output,
    );
    const changed = {
      ...stored,
      assessmentRules: stored.assessmentRules.map((rule) => ({
        ...rule,
        requiredEvidence: ["Một tiêu chuẩn bằng chứng khác."],
      })),
    };
    const { subject, tx } = setup({
      id: uuid(7),
      revision: 1,
      inputFingerprint: preparationInputFingerprint(input),
      output: JSON.parse(canonicalJson(changed)) as unknown,
      preparationRun: { executionState: AgentExecutionState.SUCCEEDED },
    });
    const result = await subject.importAssessmentRules(
      catalogId,
      request(),
      "admin-1",
      "cid",
    );
    expect(result.imported[0]).toMatchObject({ revision: 2, replayed: false });
    expect(tx.preparationRuleResult.create).toHaveBeenCalledTimes(1);
  });

  it("records a new revision when only the declared main group changes", async () => {
    const first = setup();
    await first.subject.importAssessmentRules(
      catalogId,
      request(),
      "admin-1",
      "cid",
    );
    const stored = preparationRuleOutputSchema.parse(
      (
        first.tx.preparationRuleResult.create.mock.calls[0][0] as {
          data: { output: unknown };
        }
      ).data.output,
    );
    expect(stored.assessmentRules[0].mainGroup).toBe(
      RULE_CATALOG_GROUP_IDS.AI_RISK_MANAGEMENT_ASSURANCE,
    );
    const regrouped = {
      ...stored,
      assessmentRules: stored.assessmentRules.map((rule) => ({
        ...rule,
        mainGroup: RULE_CATALOG_GROUP_IDS.HUMAN_OVERSIGHT_INTERVENTION,
      })),
    };
    const { subject, tx } = setup({
      id: uuid(7),
      revision: 1,
      inputFingerprint: preparationInputFingerprint(input),
      output: JSON.parse(canonicalJson(regrouped)) as unknown,
      preparationRun: { executionState: AgentExecutionState.SUCCEEDED },
    });
    const result = await subject.importAssessmentRules(
      catalogId,
      request(),
      "admin-1",
      "cid",
    );
    expect(result.imported[0]).toMatchObject({ revision: 2, replayed: false });
    expect(tx.preparationRuleResult.create).toHaveBeenCalledTimes(1);
  });

  it("does not treat an output without a declared group as a change to a stored grouped result", () => {
    const grouped = normalizeImportItem(request().items[0], 0, "fixture");
    const ungrouped = {
      ...grouped,
      assessmentRules: grouped.assessmentRules.map(
        ({ mainGroup: _group, ...rule }) => rule,
      ),
    };
    const last = {
      inputFingerprint: preparationInputFingerprint(input),
      inputSnapshot: input as never,
      output: JSON.parse(canonicalJson(grouped)) as never,
      preparationRun: { executionState: AgentExecutionState.SUCCEEDED },
    };
    expect(
      isIdenticalCurrentResult(
        last,
        preparationInputFingerprint(input),
        input as never,
        ungrouped as never,
      ),
    ).toBe(true);
  });

  it("treats declared investigation goals as a change but ignores undeclared ones", () => {
    const base = normalizeImportItem(request().items[0], 0, "fixture");
    const stored = {
      ...base,
      assessmentRules: base.assessmentRules.map((rule) => ({
        ...rule,
        investigationGoals: ["Tìm điểm vào cũ"],
      })),
    };
    const last = {
      inputFingerprint: preparationInputFingerprint(input),
      inputSnapshot: input as never,
      output: JSON.parse(canonicalJson(stored)) as never,
      preparationRun: { executionState: AgentExecutionState.SUCCEEDED },
    };
    const compare = (goals: string[]) =>
      isIdenticalCurrentResult(
        last,
        preparationInputFingerprint(input),
        input as never,
        {
          ...base,
          assessmentRules: base.assessmentRules.map((rule) => ({
            ...rule,
            investigationGoals: goals,
          })),
        } as never,
      );
    expect(compare(["Tìm điểm vào cũ"])).toBe(true);
    expect(compare([])).toBe(true);
    expect(compare(["Tìm điểm vào mới"])).toBe(false);
  });

  it("previews a dry run from reads alone and records nothing", async () => {
    const { subject, tx, catalogs, enqueue } = setup();
    const result = await subject.importAssessmentRules(
      catalogId,
      request({ dryRun: true }),
      "admin-1",
      "cid",
    );
    expect(result.dryRun).toBe(true);
    expect(result.imported).toEqual([
      {
        ruleId,
        title: input.title,
        resultId: null,
        revision: 1,
        assessmentRuleCount: 1,
        replayed: false,
        sourceContent: "Legal text",
        sourceHierarchy: {
          clause: "Legal text",
        },
        assessmentRules: [
          {
            assessmentRuleId: `${ruleId}:check-mark`,
            concept: "Kiểm tra dấu máy đọc",
            mainGroup: "AI_RISK_MANAGEMENT_ASSURANCE",
            qualifiers: [],
            investigationGoals: [],
          },
        ],
      },
    ]);
    expect(tx.preparationRule.upsert).not.toHaveBeenCalled();
    expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
    expect(tx.preparationRuleBatch.create).not.toHaveBeenCalled();
    expect(tx.ruleSetPreparationRun.create).not.toHaveBeenCalled();
    expect(catalogs.record).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("still rejects an invalid document in a dry run", async () => {
    const { subject } = setup();
    const foreign = { ...ref, contentSha256: `sha256:${"b".repeat(64)}` };
    const bad = request({ dryRun: true });
    bad.items[0].assessmentRules[0].sourceRefs = [foreign];
    await expect(
      subject.importAssessmentRules(catalogId, bad, "admin-1", "cid"),
    ).rejects.toMatchObject({
      response: {
        problem: { code: LEGAL_RULE_CATALOG_ERRORS.RESULT_INVALID },
      },
    });
  });

  it("rejects a citation that is not pinned for the rule and writes nothing", async () => {
    const { subject, tx } = setup();
    const foreign = { ...ref, contentSha256: `sha256:${"b".repeat(64)}` };
    const bad = request();
    bad.items[0].assessmentRules[0].sourceRefs = [foreign];
    const error = await subject
      .importAssessmentRules(catalogId, bad, "admin-1", "cid")
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      response: {
        problem: {
          code: LEGAL_RULE_CATALOG_ERRORS.RESULT_INVALID,
          status: 422,
          meta: {
            issueCode: LEGAL_RULE_VALIDATION_ISSUES.SOURCE_REFERENCE_INVALID,
          },
        },
      },
    });
    expect(
      (error as { response: { problem: { meta: object } } }).response.problem
        .meta,
    ).not.toHaveProperty("issues");
    expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
    expect(tx.ruleSetPreparationRun.create).not.toHaveBeenCalled();
  });

  it("rejects a document for another catalog, source or revision", async () => {
    await expect(
      setup().subject.importAssessmentRules(
        uuid(9),
        request(),
        "admin-1",
        "cid",
      ),
    ).rejects.toMatchObject({
      response: { problem: { code: LEGAL_RULE_CATALOG_ERRORS.INVALID } },
    });
    await expect(
      setup(null, {
        legalSourceVersionId: uuid(8),
      }).subject.importAssessmentRules(catalogId, request(), "admin-1", "cid"),
    ).rejects.toMatchObject({
      response: { problem: { code: LEGAL_RULE_CATALOG_ERRORS.STALE } },
    });
  });

  it("refuses to replace a rule whose Preparation run is still active", async () => {
    const { subject, tx } = setup({
      id: uuid(7),
      revision: 1,
      inputFingerprint: "x",
      output: null,
      preparationRun: { executionState: AgentExecutionState.RUNNING },
    });
    await expect(
      subject.importAssessmentRules(catalogId, request(), "admin-1", "cid"),
    ).rejects.toMatchObject({
      response: { problem: { code: LEGAL_RULE_CATALOG_ERRORS.CONFLICT } },
    });
    expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "rejects an explicitly unresolved exclusion without writing or dispatch (dryRun=%s)",
    async (dryRun) => {
      const { subject, tx, catalogs, enqueue } = setup();
      await expect(
        subject.importAssessmentRules(
          catalogId,
          request({
            dryRun,
            excludedItems: [
              {
                ruleId: excludedRuleId,
                reasonCode:
                  ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS.NEEDS_REVIEW,
                reason: "Actor and regulated activity require legal review",
              },
            ],
          }),
          "admin-1",
          "cid",
        ),
      ).rejects.toMatchObject({
        response: {
          problem: {
            code: LEGAL_RULE_CATALOG_ERRORS.SCOPE_REVIEW_REQUIRED,
            meta: { issues: "excludedItems.0.reasonCode" },
          },
        },
      });
      expect(tx.preparationRule.upsert).not.toHaveBeenCalled();
      expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
      expect(tx.ruleSetPreparationRun.create).not.toHaveBeenCalled();
      expect(catalogs.record).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
    },
  );

  it.each([true, false])(
    "rejects a mixed result with a declared unresolved scope (dryRun=%s)",
    async (dryRun) => {
      const { subject, tx, enqueue } = setup();
      const document = request({ dryRun });
      const first = document.items[0].legalRequirements[0];
      document.items[0].legalRequirements.push({
        ...first,
        legalRequirementId: `${ruleId}:unresolved-stage`,
        coverage: {
          state: LEGAL_REQUIREMENT_COVERAGE_STATES.NON_ASSESSABLE,
          nonAssessableReason:
            PREPARATION_SCOPE_REVIEW_REQUIRED_REASON_PREFIX +
            " actor unresolved",
        },
      });
      await expect(
        subject.importAssessmentRules(catalogId, document, "admin-1", "cid"),
      ).rejects.toMatchObject({
        response: {
          problem: {
            code: LEGAL_RULE_CATALOG_ERRORS.SCOPE_REVIEW_REQUIRED,
            meta: {
              issues: "output.legalRequirements.1.coverage.nonAssessableReason",
            },
          },
        },
      });
      expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
      expect(tx.ruleSetPreparationRun.create).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
    },
  );

  it("stores an approved exclusion as the same zero-rule result a Preparation run stores, with pinned exclusion evidence", async () => {
    const { subject, tx, catalogs, enqueue } = setup();
    const exclusion = {
      ruleId: excludedRuleId,
      reasonCode: ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS.OUT_OF_SCOPE,
      reason: "Operator-only activity",
    };
    const document = request({ items: [], excludedItems: [exclusion] });
    const result = await subject.importAssessmentRules(
      catalogId,
      document,
      "admin-1",
      "cid",
    );
    const approved = approvedExclusionScope();
    // The stored result is the reviewed output with no Assessment Rules, so the catalog
    // reports the rule as PREPARED with 0 rules exactly as after a Preparation run.
    expect(tx.preparationRuleResult.create).toHaveBeenCalledTimes(1);
    expect(tx.preparationRuleResult.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        revision: 1,
        output: approved.output,
      }),
    });
    expect(approved.output.assessmentRules).toEqual([]);
    expect(tx.ruleSetPreparationRun.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        executionState: AgentExecutionState.SUCCEEDED,
      }),
    });
    expect(result.imported).toEqual([
      expect.objectContaining({
        ruleId: excludedRuleId,
        revision: 1,
        assessmentRuleCount: 0,
        replayed: false,
      }),
    ]);
    const receipt = catalogs.record.mock.calls.find(
      (call) =>
        call[1] === LEGAL_RULE_CATALOG_EVENTS.IMPORT_EXCLUSIONS_RECORDED,
    );
    expect(receipt).toEqual([
      tx,
      LEGAL_RULE_CATALOG_EVENTS.IMPORT_EXCLUSIONS_RECORDED,
      catalogId,
      "admin-1",
      "cid",
      expect.objectContaining({
        catalogRevision: 3,
        legalSourceVersionId: sourceId,
        exclusions: [
          expect.objectContaining({
            ...exclusion,
            citations: [{ ...ref, chunkId: "chunk-1" }],
          }),
        ],
        imported: [
          expect.objectContaining({ ruleId: excludedRuleId, revision: 1 }),
        ],
      }),
      expect.any(String),
    ]);
    expect(enqueue).not.toHaveBeenCalled();

    // Re-importing the same exclusion is a replay: no new revision and the same receipt.
    const retry = setup({
      id: uuid(7),
      revision: 1,
      inputFingerprint: preparationInputFingerprint({
        ...input,
        ruleId: excludedRuleId,
        legalRuleId: "excluded-rule",
      }),
      output: JSON.parse(canonicalJson(approved.output)) as unknown,
      preparationRun: { executionState: AgentExecutionState.SUCCEEDED },
    });
    const replay = await retry.subject.importAssessmentRules(
      catalogId,
      document,
      "admin-1",
      "retry",
    );
    expect(replay.imported[0]).toMatchObject({ revision: 1, replayed: true });
    expect(retry.tx.preparationRuleResult.create).not.toHaveBeenCalled();
    expect(retry.tx.ruleSetPreparationRun.create).not.toHaveBeenCalled();
    const retryReceipt = retry.catalogs.record.mock.calls.find(
      (call) =>
        call[1] === LEGAL_RULE_CATALOG_EVENTS.IMPORT_EXCLUSIONS_RECORDED,
    );
    expect(retryReceipt?.[6]).toBe(receipt?.[6]);
  });

  it("previews exclusions without recording audit evidence", async () => {
    const { subject, tx, catalogs, enqueue } = setup();
    const excludedInput = {
      ...input,
      ruleId: excludedRuleId,
      legalRuleId: `${excludedRuleId}:legal-rule`,
    };
    const contextOutput = preparationRuleOutputSchema.parse({
      analysis: "Context framing only.",
      legalRequirements: [
        {
          ...request().items[0].legalRequirements[0],
          legalRequirementId: `${excludedRuleId}:req-1`,
          coverage: {
            state: LEGAL_REQUIREMENT_COVERAGE_STATES.NON_ASSESSABLE,
            nonAssessableReason: "CONTEXT_ONLY: Definitional framing only",
          },
        },
      ],
      contextRelations: [],
      assessmentRules: [],
    });
    const contextKey = selectedScopeKey(excludedInput, contextOutput);
    const contextDecisions = [
      {
        legalRequirementId: `${excludedRuleId}:req-1`,
        stage: "NON_DEVELOPMENT" as const,
        technicalDeliverable: null,
        rationale: "Context framing only",
        sourceSupport: [
          {
            chunkId: "chunk-1",
            startOffset: 0,
            endOffset: legalText.length,
            contentSha256: sha256Hex(legalText),
          },
        ],
      },
    ];
    tx.selectedRuleScopeAuthorization.findMany.mockResolvedValue([
      {
        scopeKey: contextKey,
        legalSourceVersionId: sourceId,
        catalogId,
        ruleId: excludedRuleId,
        revision: 1,
        state: PreparationScopeReviewState.APPROVED,
        output: contextOutput,
        decisions: contextDecisions,
        decisionDigest: validateSelectedScopeDecisions(
          excludedInput,
          contextOutput,
          contextDecisions,
          "cid-ctx",
        ),
        submittedBy: "author-1",
        approvedBy: "reviewer-1",
        approvedAt: new Date("2026-01-01T00:00:00Z"),
      },
    ]);
    await subject.importAssessmentRules(
      catalogId,
      request({
        dryRun: true,
        items: [],
        excludedItems: [
          {
            ruleId: excludedRuleId,
            reasonCode: ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS.CONTEXT_ONLY,
            reason: "Context only",
          },
        ],
      }),
      "admin-1",
      "cid",
    );
    expect(catalogs.record).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("refuses to overwrite a revoked (REJECTED) scope authorization in-place to preserve history", async () => {
    const { subject, tx } = setup();
    const baseItem = request().items[0];
    const baseOutput = preparationRuleOutputSchema.parse({
      analysis: "Development obligation.",
      legalRequirements: baseItem.legalRequirements,
      contextRelations: baseItem.contextRelations,
      assessmentRules: baseItem.assessmentRules.map((rule) => ({
        ...rule,
        investigationGoals: [],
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
      })),
    });
    const key = selectedScopeKey(input, baseOutput);
    tx.selectedRuleScopeAuthorization.findUnique.mockResolvedValue({
      scopeKey: key,
      revision: 1,
      state: PreparationScopeReviewState.REJECTED,
      approvedBy: "reviewer-1",
      approvedAt: new Date("2026-01-01T00:00:00Z"),
    });
    await expect(
      subject.submitScopeAuthorization(
        catalogId,
        {
          ruleId,
          expectedCatalogRevision: 3,
          expectedReviewRevision: 1,
          output: baseOutput,
          decisions: [
            {
              legalRequirementId: requirementId,
              stage: "DEVELOPMENT",
              technicalDeliverable: "Store training logs",
              rationale: "Applies directly",
              sourceSupport: [
                {
                  chunkId: "chunk-1",
                  startOffset: 0,
                  endOffset: legalText.length,
                  contentSha256: sha256Hex(legalText),
                },
              ],
            },
          ],
        },
        "author-1",
        "cid-immutable",
      ),
    ).rejects.toMatchObject({
      response: { problem: { code: LEGAL_RULE_CATALOG_ERRORS.CONFLICT } },
    });
    expect(tx.selectedRuleScopeAuthorization.update).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "rejects excluded items without approved NON_DEVELOPMENT semantic authority (dryRun=%s)",
    async (dryRun) => {
      const { subject, tx, catalogs, enqueue } = setup();
      tx.selectedRuleScopeAuthorization.findMany.mockResolvedValue([]);
      await expect(
        subject.importAssessmentRules(
          catalogId,
          request({
            dryRun,
            items: [],
            excludedItems: [
              {
                ruleId: excludedRuleId,
                reasonCode:
                  ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS.OUT_OF_SCOPE,
                reason: "Operator-only activity",
              },
            ],
          }),
          "admin-1",
          "cid",
        ),
      ).rejects.toMatchObject({
        response: {
          problem: { code: LEGAL_RULE_CATALOG_ERRORS.SCOPE_REVIEW_REQUIRED },
        },
      });
      expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
      expect(catalogs.record).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
    },
  );

  it("rejects a rule that is both included and excluded", async () => {
    const { subject, tx, catalogs } = setup();
    await expect(
      subject.importAssessmentRules(
        catalogId,
        request({
          excludedItems: [
            {
              ruleId,
              reasonCode: ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS.OUT_OF_SCOPE,
              reason: "Contradictory declaration",
            },
          ],
        }),
        "admin-1",
        "cid",
      ),
    ).rejects.toMatchObject({
      response: { problem: { code: LEGAL_RULE_CATALOG_ERRORS.INVALID } },
    });
    expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
    expect(catalogs.record).not.toHaveBeenCalled();
  });

  it("holds a selected-rule revision while native cancellation is pending", async () => {
    for (const dryRun of [true, false]) {
      const { subject, tx } = setup({
        id: uuid(7),
        revision: 1,
        inputFingerprint: "x",
        output: null,
        preparationRun: {
          executionState: AgentExecutionState.CANCEL_REQUESTED,
        },
      });
      await expect(
        subject.importAssessmentRules(
          catalogId,
          request({ dryRun }),
          "admin-1",
          "cancel-pending-test",
        ),
      ).rejects.toMatchObject({
        response: { problem: { code: LEGAL_RULE_CATALOG_ERRORS.CONFLICT } },
      });
      expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
    }
  });

  it("rejects an excluded item that is not in the catalog", async () => {
    await expect(
      setup().subject.importAssessmentRules(
        catalogId,
        request({
          excludedItems: [
            {
              ruleId: uuid(9),
              reasonCode:
                ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS.NON_ASSESSABLE,
              reason: "Ngoài repo",
            },
          ],
        }),
        "admin-1",
        "cid",
      ),
    ).rejects.toMatchObject({
      response: { problem: { code: LEGAL_RULE_CATALOG_ERRORS.INVALID } },
    });
  });
});

describe("self-attested and identity-flexible import", () => {
  const selfAttestation = {
    confirmsSelfAttestation: true as const,
    reason: "Admin đã tự rà soát nội dung file import này.",
  };
  // A store-backed mock so the row created during import is the one the later check reads.
  function unreviewedSetup() {
    const base = setup();
    let stored: Record<string, unknown> | null = null;
    base.tx.selectedRuleScopeAuthorization.findUnique.mockImplementation(
      (args: { where: { scopeKey: string } }) =>
        Promise.resolve(
          stored?.scopeKey === args.where.scopeKey ? stored : null,
        ),
    );
    base.tx.selectedRuleScopeAuthorization.create.mockImplementation(
      (args: unknown) => {
        stored = (args as { data: Record<string, unknown> }).data;
        return Promise.resolve(stored);
      },
    );
    base.tx.selectedRuleScopeAuthorization.findMany.mockResolvedValue([]);
    return base;
  }

  it("rejects an unreviewed import unless the Admin explicitly self-attests", async () => {
    const { subject, tx } = unreviewedSetup();
    await expect(
      subject.importAssessmentRules(catalogId, request(), "admin-1", "cid"),
    ).rejects.toMatchObject({
      response: {
        problem: { code: LEGAL_RULE_CATALOG_ERRORS.SCOPE_REVIEW_REQUIRED },
      },
    });
    expect(tx.selectedRuleScopeAuthorization.create).not.toHaveBeenCalled();
  });

  it("records a SELF_ATTESTED approval built from the import and then imports the rule", async () => {
    const { subject, tx, catalogs } = unreviewedSetup();
    const result = await subject.importAssessmentRules(
      catalogId,
      request({ selfAttestation }),
      "admin-1",
      "cid",
    );
    const output = normalizeImportItem(request().items[0], 0, "fixture");
    expect(tx.selectedRuleScopeAuthorization.create).toHaveBeenCalledTimes(1);
    expect(tx.selectedRuleScopeAuthorization.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        scopeKey: selectedScopeKey(input, output),
        ruleId,
        catalogId,
        state: PreparationScopeReviewState.APPROVED,
        attestation: PreparationScopeAttestation.SELF_ATTESTED,
        submittedBy: "admin-1",
        approvedBy: "admin-1",
        // Whole cited chunk is the supported span; nothing is invented.
        decisions: [
          expect.objectContaining({
            legalRequirementId: requirementId,
            stage: "DEVELOPMENT",
            sourceSupport: [
              {
                chunkId: input.citations[0].chunkId,
                startOffset: 0,
                endOffset: legalText.length,
                contentSha256: sha256Hex(legalText),
              },
            ],
          }),
        ],
      }),
    });
    expect(result.imported).toHaveLength(1);
    expect(tx.preparationRuleResult.create).toHaveBeenCalledTimes(1);
    // The self-attestation is audited with the Admin's stated reason.
    expect(catalogs.record).toHaveBeenCalledWith(
      tx,
      LEGAL_RULE_CATALOG_EVENTS.SCOPE_AUTHORIZATION_SELF_ATTESTED,
      expect.any(String),
      "admin-1",
      "cid",
      expect.objectContaining({ reason: selfAttestation.reason }),
    );
  });

  it("previews a self-attested dry run without writing any approval or result", async () => {
    const { subject, tx } = unreviewedSetup();
    const result = await subject.importAssessmentRules(
      catalogId,
      request({ dryRun: true, selfAttestation }),
      "admin-1",
      "cid",
    );
    expect(result.dryRun).toBe(true);
    expect(result.imported).toHaveLength(1);
    expect(tx.selectedRuleScopeAuthorization.create).not.toHaveBeenCalled();
    expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
  });

  it("does not create a second approval when the rule is already approved", async () => {
    const { subject, tx } = setup();
    await subject.importAssessmentRules(
      catalogId,
      request({ selfAttestation }),
      "admin-1",
      "cid",
    );
    expect(tx.selectedRuleScopeAuthorization.create).not.toHaveBeenCalled();
  });

  it("never overrides a revoked authorization, even with self-attestation", async () => {
    const { subject, tx } = setup();
    tx.selectedRuleScopeAuthorization.findUnique.mockResolvedValue({
      ...approvedScope(),
      state: PreparationScopeReviewState.REJECTED,
      approvedBy: null,
      approvedAt: null,
    });
    await expect(
      subject.importAssessmentRules(
        catalogId,
        request({ selfAttestation }),
        "admin-1",
        "cid",
      ),
    ).rejects.toMatchObject({
      response: {
        problem: { code: LEGAL_RULE_CATALOG_ERRORS.SCOPE_REVIEW_REQUIRED },
      },
    });
    expect(tx.selectedRuleScopeAuthorization.create).not.toHaveBeenCalled();
  });

  it("accepts a self-approved SELF_ATTESTED row but still rejects a self-approved independent one", async () => {
    const accepted = setup();
    accepted.tx.selectedRuleScopeAuthorization.findUnique.mockResolvedValue({
      ...approvedScope(),
      attestation: PreparationScopeAttestation.SELF_ATTESTED,
      approvedBy: "author-fixture",
    });
    await expect(
      accepted.subject.importAssessmentRules(
        catalogId,
        request(),
        "admin-1",
        "cid",
      ),
    ).resolves.toMatchObject({ imported: [expect.anything()] });

    const rejected = setup();
    rejected.tx.selectedRuleScopeAuthorization.findUnique.mockResolvedValue({
      ...approvedScope(),
      attestation: PreparationScopeAttestation.INDEPENDENT_REVIEW,
      approvedBy: "author-fixture",
    });
    await expect(
      rejected.subject.importAssessmentRules(
        catalogId,
        request(),
        "admin-1",
        "cid",
      ),
    ).rejects.toMatchObject({
      response: {
        problem: { code: LEGAL_RULE_CATALOG_ERRORS.SCOPE_REVIEW_REQUIRED },
      },
    });
  });

  it("imports without a catalog id, source id or revision and skips the revision check", async () => {
    const { subject, catalogs } = setup();
    const result = await subject.importAssessmentRules(
      catalogId,
      request({
        catalogVersionId: undefined,
        expectedCatalogRevision: undefined,
        legalSourceVersionId: undefined,
      }),
      "admin-1",
      "cid",
    );
    expect(result.imported).toHaveLength(1);
    expect(catalogs.lock).toHaveBeenCalledWith(
      expect.anything(),
      catalogId,
      undefined,
      "cid",
    );
  });

  it("still rejects a mismatching catalog or source when they are supplied", async () => {
    for (const override of [
      { catalogVersionId: uuid(9) },
      { legalSourceVersionId: uuid(9) },
    ]) {
      const { subject, tx } = setup();
      await expect(
        subject.importAssessmentRules(
          catalogId,
          request(override),
          "admin-1",
          "cid",
        ),
      ).rejects.toBeDefined();
      expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
    }
  });

  it("resolves an item by its stable legalRuleId and accepts requirement ids carrying that prefix", async () => {
    const { subject } = unreviewedSetup();
    const body = JSON.parse(
      JSON.stringify(request({ selfAttestation })).replaceAll(
        `${ruleId}:`,
        `${input.legalRuleId}:`,
      ),
    ) as { items: Array<Record<string, unknown>> };
    delete body.items[0].ruleId;
    body.items[0].legalRuleId = input.legalRuleId;
    const result = await subject.importAssessmentRules(
      catalogId,
      assessmentRuleImportRequestSchema.parse(body),
      "admin-1",
      "cid",
    );
    // The acknowledgement still reports the catalog row id the rule resolved to.
    expect(result.imported[0].ruleId).toBe(ruleId);
  });

  it("rejects a legalRuleId that is not in the catalog", async () => {
    const { subject, tx } = setup();
    const body = JSON.parse(JSON.stringify(request())) as {
      items: Array<Record<string, unknown>>;
    };
    delete body.items[0].ruleId;
    body.items[0].legalRuleId = "src-unknown";
    await expect(
      subject.importAssessmentRules(
        catalogId,
        assessmentRuleImportRequestSchema.parse(body),
        "admin-1",
        "cid",
      ),
    ).rejects.toMatchObject({
      response: {
        problem: { code: LEGAL_RULE_CATALOG_ERRORS.NOT_FOUND },
      },
    });
    expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
  });

  it("records a self-attested exclusion in the receipt without inventing a reviewed requirement", async () => {
    const { subject, tx, catalogs } = unreviewedSetup();
    await subject.importAssessmentRules(
      catalogId,
      request({
        items: [],
        excludedItems: [
          {
            ruleId: excludedRuleId,
            reasonCode: ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS.CONTEXT_ONLY,
            reason: "Điều khoản định nghĩa, không phải nghĩa vụ.",
          },
        ],
        selfAttestation,
      }),
      "admin-1",
      "cid",
    );
    expect(tx.selectedRuleScopeAuthorization.create).not.toHaveBeenCalled();
    expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
    expect(catalogs.record).toHaveBeenCalledWith(
      tx,
      LEGAL_RULE_CATALOG_EVENTS.IMPORT_EXCLUSIONS_RECORDED,
      expect.any(String),
      "admin-1",
      "cid",
      expect.objectContaining({
        selfAttested: true,
        exclusions: [
          expect.objectContaining({
            ruleId: excludedRuleId,
            reasonCode: ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS.CONTEXT_ONLY,
          }),
        ],
      }),
      expect.any(String),
    );
  });

  it("still requires an approved authorization for an exclusion without self-attestation", async () => {
    const { subject } = unreviewedSetup();
    await expect(
      subject.importAssessmentRules(
        catalogId,
        request({
          items: [],
          excludedItems: [
            {
              ruleId: excludedRuleId,
              reasonCode: ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS.CONTEXT_ONLY,
              reason: "Điều khoản định nghĩa, không phải nghĩa vụ.",
            },
          ],
        }),
        "admin-1",
        "cid",
      ),
    ).rejects.toMatchObject({
      response: {
        problem: { code: LEGAL_RULE_CATALOG_ERRORS.SCOPE_REVIEW_REQUIRED },
      },
    });
  });
});

describe("assessmentRuleImportRequestSchema identity and attestation", () => {
  const base = request();
  it("requires exactly one of ruleId or legalRuleId per item", () => {
    const item = base.items[0];
    const withoutRuleId: Record<string, unknown> = { ...item };
    delete withoutRuleId.ruleId;
    expect(
      assessmentRuleImportRequestSchema.safeParse({
        ...base,
        items: [{ ...withoutRuleId, legalRuleId: "src-1" }],
      }).success,
    ).toBe(true);
    expect(
      assessmentRuleImportRequestSchema.safeParse({
        ...base,
        items: [{ ...item, legalRuleId: "src-1" }],
      }).success,
    ).toBe(false);
    expect(
      assessmentRuleImportRequestSchema.safeParse({
        ...base,
        items: [withoutRuleId],
      }).success,
    ).toBe(false);
  });

  it("requires an explicit confirmation and reason for self-attestation", () => {
    for (const selfAttestation of [
      { confirmsSelfAttestation: false, reason: "đã rà soát" },
      { confirmsSelfAttestation: true },
      { confirmsSelfAttestation: true, reason: "" },
    ])
      expect(
        assessmentRuleImportRequestSchema.safeParse({
          ...base,
          selfAttestation,
        }).success,
      ).toBe(false);
  });
});

describe("assessmentRuleImportRequestSchema", () => {
  const base = request();
  it("stores investigation hints empty and passes through the shared output contract", () => {
    expect(
      preparationRuleOutputSchema.safeParse({
        analysis: "x",
        legalRequirements: base.items[0].legalRequirements,
        assessmentRules: base.items[0].assessmentRules.map((rule) => ({
          investigationGoals: [],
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
        contextRelations: [],
      }).success,
    ).toBe(true);
  });

  it("rejects server-derived fields and duplicate rule ids", () => {
    const withIntent = JSON.parse(JSON.stringify(base)) as {
      items: Array<{ assessmentRules: Array<Record<string, unknown>> }>;
    };
    withIntent.items[0].assessmentRules[0].legalIntent = "supplied";
    expect(
      assessmentRuleImportRequestSchema.safeParse(withIntent).success,
    ).toBe(false);
    const duplicate = {
      ...base,
      items: [base.items[0], base.items[0]],
    };
    expect(assessmentRuleImportRequestSchema.safeParse(duplicate).success).toBe(
      false,
    );
  });
});

describe("portable import across catalogs", () => {
  const selfAttestation = {
    confirmsSelfAttestation: true as const,
    reason: "Admin đã tự rà soát nội dung file import này.",
  };
  // The same provision as authored for another Legal Source Version: other document id, rule id and content hash.
  const foreignRef = {
    documentId: "2026-40-134-2025-qh15",
    locator: ref.locator,
    contentSha256: `sha256:${sha256Hex(`${legalText}\r\n`)}`,
  };
  function portableDocument(text: string) {
    const native = request().items[0];
    const rebrand = (value: unknown): unknown =>
      JSON.parse(
        JSON.stringify(value)
          .replaceAll(`${ruleId}:`, "src-old:")
          .replaceAll(
            JSON.stringify(ref.documentId),
            JSON.stringify(foreignRef.documentId),
          )
          .replaceAll(ref.contentSha256, foreignRef.contentSha256),
      );
    return assessmentRuleImportRequestSchema.parse({
      schemaVersion: ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
      selfAttestation,
      items: [
        {
          legalRuleId: "src-old",
          source: {
            provisionLocator: ref.locator,
            citations: [
              {
                documentId: foreignRef.documentId,
                locator: foreignRef.locator,
                normalizedContentSha256: normalizedLegalTextSha256(text),
              },
            ],
          },
          legalRequirements: rebrand(native.legalRequirements),
          contextRelations: [],
          assessmentRules: rebrand(native.assessmentRules),
        },
      ],
    });
  }
  function unreviewed() {
    const base = setup();
    let stored: Record<string, unknown> | null = null;
    base.tx.selectedRuleScopeAuthorization.findUnique.mockImplementation(
      (args: { where: { scopeKey: string } }) =>
        Promise.resolve(
          stored?.scopeKey === args.where.scopeKey ? stored : null,
        ),
    );
    base.tx.selectedRuleScopeAuthorization.create.mockImplementation(
      (args: unknown) => {
        stored = (args as { data: Record<string, unknown> }).data;
        return Promise.resolve(stored);
      },
    );
    base.tx.selectedRuleScopeAuthorization.findMany.mockResolvedValue([]);
    // Both fixture rules cite the same chunk, so only the provision in the title tells them apart.
    base.catalogs.entries.mockResolvedValue({
      catalog: { id: catalogId, revision: 3, legalSourceVersionId: sourceId },
      items: [
        {
          id: ruleId,
          legalRuleId: input.legalRuleId,
          title: `Law - ${ref.locator}`,
          input,
        },
        {
          id: excludedRuleId,
          legalRuleId: "excluded-rule",
          title: "Law - art-7",
          input: {
            ...input,
            ruleId: excludedRuleId,
            legalRuleId: "excluded-rule",
          },
        },
      ],
    });
    return base;
  }

  it("prepares this catalog's rule from a document authored for another catalog when the text is identical", async () => {
    const { subject, tx } = unreviewed();
    // Authored against text with a trailing line break; the target chunk has none.
    const result = await subject.importAssessmentRules(
      catalogId,
      portableDocument(`${legalText}\r\n`),
      "admin-1",
      "cid",
    );
    expect(result.unmatched).toEqual([]);
    expect(result.imported).toEqual([
      expect.objectContaining({
        ruleId,
        replayed: false,
        assessmentRuleCount: 1,
      }),
    ]);
    const stored = (
      tx.preparationRuleResult.create.mock.calls[0][0] as {
        data: {
          output: {
            legalRequirements: Array<{
              legalRequirementId: string;
              sourceRefs: unknown[];
            }>;
          };
        };
      }
    ).data.output;
    // Identities and source references now belong to the target catalog's rule and chunk.
    expect(stored.legalRequirements[0].legalRequirementId).toBe(
      `${input.legalRuleId}:preserve-mark`,
    );
    expect(stored.legalRequirements[0].sourceRefs).toEqual([ref]);
  });

  it("skips and reports a portable entry whose legal text changed instead of importing it", async () => {
    const { subject, tx } = unreviewed();
    const result = await subject.importAssessmentRules(
      catalogId,
      portableDocument("A different legal text"),
      "admin-1",
      "cid",
    );
    expect(result.imported).toEqual([]);
    expect(result.unmatched).toEqual([
      {
        legalRuleId: "src-old",
        excluded: false,
        reason: ASSESSMENT_RULE_IMPORT_UNMATCHED_REASONS.SOURCE_TEXT_CHANGED,
      },
    ]);
    expect(tx.preparationRuleResult.create).not.toHaveBeenCalled();
  });
});
