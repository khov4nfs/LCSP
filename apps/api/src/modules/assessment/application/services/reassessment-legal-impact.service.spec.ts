import { jest } from "@jest/globals";
import {
  LEGAL_DEPENDENCY_COMPLETENESS as C,
  REASSESSMENT_NEW_RULE_SCOPES as N,
  REASSESSMENT_RULE_ACTIONS as A,
  RULE_LINEAGE_RELATIONSHIPS as L,
  RULE_LINEAGE_VERIFICATION_STATES as V,
  CODE_IMPACT_REASONS as CR,
  CODE_RULE_VERDICTS as CV,
  type LegalDependencyManifest,
  type RuleCodeVerdict,
} from "@lcsp/contracts/assessment-domain";
import { ReassessmentLegalImpactService } from "./reassessment-legal-impact.service.js";

const identity = (id: string) => ({
  assessmentRuleId: id,
  assessmentRuleVersion: "v1",
});
const manifest = (
  id: string,
  completeness: LegalDependencyManifest["completeness"] = C.COMPLETE,
) => ({
  ...identity(id),
  completeness,
  dependencyDigest: id,
  incompleteReasons: [],
});

function harness() {
  const edge = (
    sourceRuleId: string | null,
    targetRuleId: string | null,
    relationship: string,
  ) => ({
    sourceRuleId,
    targetRuleId,
    relationship,
    verificationState: V.AUTO_VERIFIED,
    edgeKey: `${sourceRuleId ?? ""}→${targetRuleId ?? ""}`,
  });
  const lineage = {
    ensure: jest.fn(async () => [
      edge("kept", "kept", L.UNCHANGED),
      edge("blocked", "blocked", L.UNCHANGED),
      edge(null, "new", L.NEW),
      edge("removed", null, L.REMOVED),
    ]),
  };
  const manifests = {
    build: jest.fn(
      async () =>
        new Map([
          ["kept", manifest("kept")],
          ["new", manifest("new")],
          ["blocked", manifest("blocked", C.UNRESOLVED)],
        ]),
    ),
  };
  const analyzer = {
    analyze: jest.fn(async () => ({
      changes: [],
      uncoveredNewProvisions: [],
    })),
  };
  const tx = {
    assessmentRule: {
      findMany: jest.fn(async () =>
        ["kept", "removed", "blocked"].map(identity),
      ),
    },
    assessmentRuleAuditRequest: { findFirst: jest.fn(async () => null) },
    assessmentDecisionCoverage: { findMany: jest.fn(async () => []) },
  };
  const service = new ReassessmentLegalImpactService(
    lineage as never,
    manifests as never,
    analyzer as never,
  );
  return { service, tx };
}

const compute = (
  newRuleScope: (typeof N)[keyof typeof N],
  code: { codeChanged: boolean; verdicts: Map<string, RuleCodeVerdict> | null },
) => {
  const { service, tx } = harness();
  return service.compute(tx as never, {
    baseAssessmentId: "base",
    ownerId: "owner",
    baseRuleSetVersionId: "base-rules",
    targetRuleSetVersionId: "target-rules",
    selectedRules: ["kept", "blocked"].map(identity),
    targetCatalog: ["kept", "new", "blocked"].map(identity),
    evaluatedAt: new Date("2026-12-14T00:00:00.000Z"),
    newRuleScope,
    code,
  });
};

it.each([
  [N.NOTIFY_ONLY, ["kept"]],
  [N.INCLUDE, ["kept", "new"]],
] as const)(
  "applies %s while keeping unresolved and removed rules visible",
  async (newRuleScope, selected) => {
    const result = await compute(newRuleScope, {
      codeChanged: false,
      verdicts: null,
    });
    expect(result.selectedRules.map((rule) => rule.assessmentRuleId)).toEqual(
      selected,
    );
    expect(result.legalImpact.newRules).toEqual([identity("new")]);
    expect(result.legalImpact.removedRules).toEqual([identity("removed")]);
    expect(result.legalImpact.reviewRules).toEqual([identity("blocked")]);
    expect(result.legalImpact.rulePlan).toContainEqual(
      expect.objectContaining({
        assessmentRuleId: "blocked",
        action: A.REQUIRES_REVIEW,
      }),
    );
  },
);

it("passes per-rule code verdicts to the planner and keeps the legacy reason without analysis", async () => {
  const verdict: RuleCodeVerdict = {
    assessmentRuleId: "kept",
    verdict: CV.IMPACTED,
    reasons: [CR.CODE_IMPACT_UNSCOPED],
    rebindRequired: false,
    repositoryKeys: ["backend"],
  };
  const analysed = await compute(N.NOTIFY_ONLY, {
    codeChanged: true,
    verdicts: new Map([["kept", verdict]]),
  });
  const entry = (result: typeof analysed, id: string) =>
    result.legalImpact.rulePlan.find((item) => item.assessmentRuleId === id);
  expect(entry(analysed, "kept")).toMatchObject({
    action: A.REINVESTIGATE,
    codeVerdict: CV.IMPACTED,
    codeReasons: [CR.CODE_IMPACT_UNSCOPED],
  });
  // Rules without a verdict are UNKNOWN once code was analysed; NEW_RULE stays legal-only.
  expect(entry(analysed, "blocked")).toMatchObject({
    action: A.REQUIRES_REVIEW,
    codeVerdict: CV.UNKNOWN,
  });
  expect(entry(analysed, "new")).not.toHaveProperty("codeVerdict");
  const legacy = await compute(N.NOTIFY_ONLY, {
    codeChanged: true,
    verdicts: null,
  });
  expect(entry(legacy, "kept")).not.toHaveProperty("codeVerdict");
});
