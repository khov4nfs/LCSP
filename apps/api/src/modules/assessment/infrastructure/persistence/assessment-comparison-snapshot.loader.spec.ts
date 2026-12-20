import { describe, expect, it, jest } from "@jest/globals";
import { readFileSync } from "node:fs";
import { assessmentFinalReportV3Schema } from "@lcsp/contracts/assessment-report";
import { ASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_COMPARISON_ERROR_CODES,
  ASSESSMENT_EVIDENCE_TYPES,
  COMPARISON_SNAPSHOT_SOURCES,
  RULE_COMPARISON_VERDICTS as V,
} from "@lcsp/contracts/assessment-domain";
import {
  AssessmentDecisionRecordState,
  AssessmentRecordState,
  RuleDecisionApplicability,
  RuleDecisionComplianceOutcome,
} from "@prisma/client";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type { RuleSetRuleInputsLoader } from "../../../compliance-rule-set/infrastructure/persistence/rule-set-rule-inputs.loader.js";
import { AssessmentComparisonSnapshotLoader } from "./assessment-comparison-snapshot.loader.js";
import type { AssessmentReportLoader } from "./assessment-report.loader.js";

const request = {
  assessmentId: "base",
  ownerId: "owner",
  correlationId: "trace",
};
const decisionId = "00000000-0000-4000-8000-000000000041";
const artifact = {
  artifactId: "report",
  repositorySetDigest: "repositories",
  createdAt: new Date(),
};
const report = {
  sourceArtifactSha256: "a".repeat(64),
  contentSha256: "b".repeat(64),
  comparisonReport: {
    ruleSetVersionId: "set",
    ruleSetVersion: "2",
    ruleSetDigest: "set-digest",
    legalSourceVersionId: "law",
    repositoryCommit: "commit",
    businessFactsDigest: "facts",
    verdicts: new Map([["r1", V.NOT_APPLICABLE]]),
  },
};

function fixture() {
  const findFirst = jest
    .fn<(...input: unknown[]) => Promise<unknown>>()
    .mockResolvedValue({ id: "base", name: "Case", createdAt: new Date(0) });
  const findArtifact = jest
    .fn<() => Promise<unknown>>()
    .mockResolvedValue(artifact);
  const load = jest.fn<() => Promise<unknown>>().mockResolvedValue(report);
  const findCase = jest.fn<() => Promise<unknown>>().mockResolvedValue(null);
  const findCoverage = jest
    .fn<() => Promise<unknown>>()
    .mockResolvedValue([{ assessmentRuleId: "r1" }]);
  const findDecision = jest.fn<(query: unknown) => Promise<unknown>>();
  const prisma = {
    assessment: { findFirst },
    assessmentCase: { findFirst: findCase },
    assessmentArtifact: { findFirst: findArtifact },
    assessmentDecisionCoverage: {
      findMany: findCoverage,
    },
    assessmentRuleDecision: { findFirst: findDecision },
    assessmentRuleAuditRequest: { findFirst: () => Promise.resolve(null) },
    modelUsageReceipt: {
      findMany: () => Promise.resolve([{ provider: "p", model: "fallback" }]),
    },
    assessmentRuntime: {
      findFirst: () => Promise.resolve({ rootAgentVersion: "v1" }),
    },
  };
  const inputs = ["r1", "r2"].map((assessmentRuleId) => ({
    assessmentRuleId,
    assessmentRuleVersion: "1",
    contentDigest: "digest",
    concept: assessmentRuleId,
    mainGroup: null,
    legalRequirementIds: [],
    legalCitationKeys: [],
  }));
  const loader = new AssessmentComparisonSnapshotLoader(
    prisma as unknown as PrismaService,
    { load } as unknown as AssessmentReportLoader,
    {
      load: () => Promise.resolve(inputs),
    } as unknown as RuleSetRuleInputsLoader,
  );
  return {
    loader,
    findFirst,
    findArtifact,
    findCase,
    findCoverage,
    findDecision,
    load,
  };
}

describe("comparison report snapshot", () => {
  it("checks the owner before reading any artifact", async () => {
    const { loader, findFirst, findArtifact } = fixture();
    findFirst.mockResolvedValueOnce(null);
    await expect(loader.load(request)).rejects.toMatchObject({
      response: {
        problem: { code: ASSESSMENT_ERROR_CODES.notFound, status: 404 },
      },
    });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "base", ownerId: "owner" } }),
    );
    expect(findArtifact).not.toHaveBeenCalled();
  });

  it("requires a supported active artifact or a pinned assessment case", async () => {
    const { loader, findArtifact, load } = fixture();
    const problem = {
      response: {
        problem: {
          code: ASSESSMENT_COMPARISON_ERROR_CODES.REPORT_UNAVAILABLE,
          status: 409,
        },
      },
    };
    findArtifact.mockResolvedValueOnce(null);
    await expect(loader.load(request)).rejects.toMatchObject(problem);
    load.mockResolvedValueOnce({ ...report, comparisonReport: null });
    await expect(loader.load(request)).rejects.toMatchObject(problem);
  });

  it("falls back to live accepted decisions when no final report exists yet", async () => {
    const { loader, findArtifact, findCase, findCoverage } = fixture();
    findArtifact.mockResolvedValueOnce(null);
    findCase.mockResolvedValueOnce({
      ruleSetVersionId: "set",
      repositoryCommit: "commit-live",
      repositorySetDigest: null,
      ruleSet: {
        version: "2",
        ruleSetDigest: "set-digest",
        legalSourceVersionId: "law",
      },
    });
    findCoverage.mockResolvedValueOnce([
      {
        assessmentRuleId: "r1",
        currentDecision: {
          decisionId,
          state: AssessmentDecisionRecordState.ACCEPTED,
          applicability: RuleDecisionApplicability.APPLICABLE,
          compliance: RuleDecisionComplianceOutcome.COMPLIANT,
        },
      },
      {
        assessmentRuleId: "r2",
        currentDecision: null,
      },
    ]);
    const snapshot = await loader.load(request);
    expect(snapshot).toMatchObject({
      snapshotSource: COMPARISON_SNAPSHOT_SOURCES.LIVE_DECISIONS,
      reportArtifactId: null,
      reportDigest: null,
      rules: [
        {
          assessmentRuleId: "r1",
          verdict: V.COMPLIANT,
          liveDecisionId: decisionId,
          inScope: true,
        },
        { assessmentRuleId: "r2", verdict: V.NOT_RUN, inScope: true },
      ],
    });
    expect(snapshot.snapshotDigest).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("projects an exact current decision and its safe evidence under the assessment owner", async () => {
    const { loader, findDecision } = fixture();
    const artifact = assessmentFinalReportV3Schema.parse(
      JSON.parse(
        readFileSync(
          new URL(
            "../../../../../../web/src/public/assets/mocks/assessment-comparison-report.json",
            import.meta.url,
          ),
          "utf8",
        ),
      ),
    );
    const rule = artifact.ruleDetails[0];
    const evidenceId = "00000000-0000-4000-8000-000000000042";
    findDecision.mockResolvedValueOnce({
      assessmentRuleId: rule.assessmentRuleId,
      assessmentRule: {
        ...rule,
        legalRequirementLinks: [
          {
            legalRequirement: {
              proposition: rule.legalIntent,
              provenance: [{ documentId: "law", locator: "art-1" }],
            },
          },
        ],
      },
      decision: rule.decision,
      evidenceDependencies: [
        {
          evidence: {
            evidenceId,
            type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
            state: AssessmentRecordState.ACCEPTED,
            repositoryCommit: "a".repeat(40),
            contentSha256: "sha256:" + "b".repeat(64),
            payload: { path: "src/retention.ts", startLine: 4, endLine: 9 },
            repositoryPin: { repositoryFullName: "owner/repository" },
          },
        },
      ],
      factDependencies: [],
    });
    const detail = await loader.loadDecisionDetail({ ...request, decisionId });
    expect(findDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          assessmentId: request.assessmentId,
          decisionId,
          state: AssessmentDecisionRecordState.ACCEPTED,
          currentFor: { some: { assessmentId: request.assessmentId } },
          assessmentCase: { assessment: { ownerId: request.ownerId } },
        },
      }),
    );
    expect(detail).toMatchObject({
      decisionId,
      rationale: rule.decision.rationale,
      // Compare the recorded outcomes as values, independently of the criterion wording.
      criteria: rule.decision.criteria.map(
        ({ criterionId, outcome, rationale }) => ({
          criterionId,
          outcome,
          rationale,
        }),
      ),
      applicabilityFindings: rule.decision.applicabilityBasis?.map(
        ({ finding, rationale }) => ({
          finding,
          rationale,
        }),
      ),
      evidence: [
        {
          evidenceId,
          safeLocator: "src/retention.ts:4-9",
          repository: "owner/repository",
        },
      ],
      legalReferences: [{ documentId: "law", locator: "art-1" }],
    });
    expect(detail.evidence[0]).not.toHaveProperty("payload");
    findDecision.mockResolvedValueOnce(null);
    await expect(
      loader.loadDecisionDetail({ ...request, decisionId }),
    ).rejects.toMatchObject({
      response: {
        problem: { code: ASSESSMENT_ERROR_CODES.notFound, status: 404 },
      },
    });
  });

  it("pins the original digest and never counts missing decisions as compliant", async () => {
    const { loader } = fixture();
    const snapshot = await loader.load(request);
    expect(snapshot).toMatchObject({
      reportDigest: report.sourceArtifactSha256,
      attribution: {
        repositoryPin: "repositories",
        models: ["p/fallback"],
        rootAgentVersion: "v1",
        businessFactsDigest: "facts",
      },
      rules: [
        { verdict: V.NOT_APPLICABLE, inScope: true },
        { verdict: V.NOT_RUN, inScope: false },
      ],
    });
  });
});
