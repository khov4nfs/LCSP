import { describe, expect, it, jest } from "@jest/globals";
import { ASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_COMPARISON_ERROR_CODES,
  RULE_COMPARISON_VERDICTS as V,
} from "@lcsp/contracts/assessment-domain";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type { RuleSetRuleInputsLoader } from "../../../compliance-rule-set/infrastructure/persistence/rule-set-rule-inputs.loader.js";
import { AssessmentComparisonSnapshotLoader } from "./assessment-comparison-snapshot.loader.js";
import type { AssessmentReportLoader } from "./assessment-report.loader.js";

const request = {
  assessmentId: "base",
  ownerId: "owner",
  correlationId: "trace",
};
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
  const prisma = {
    assessment: { findFirst },
    assessmentArtifact: { findFirst: findArtifact },
    assessmentDecisionCoverage: {
      findMany: () => Promise.resolve([{ assessmentRuleId: "r1" }]),
    },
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
  return { loader, findFirst, findArtifact, load };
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

  it("requires a supported active artifact", async () => {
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
