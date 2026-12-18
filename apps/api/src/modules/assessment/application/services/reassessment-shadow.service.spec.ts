import { describe, expect, it, jest } from "@jest/globals";
import { randomUUID } from "node:crypto";
import {
  ASSESSMENT_LIFECYCLE_STATES,
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
  RULE_DECISION_REFERENCE_TYPES,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DECISION_SCOPE,
  CODE_RULE_VERDICTS,
  DECISION_EXECUTION_METHODS,
  REASSESSMENT_RULE_ACTIONS,
  SHADOW_COMPARED_FIELDS,
  SHADOW_OUTCOMES,
} from "@lcsp/contracts/assessment-domain";
import {
  CodeRuleVerdict as PrismaCodeRuleVerdict,
  ReassessmentRuleAction as PrismaReassessmentRuleAction,
  ShadowOutcome as PrismaShadowOutcome,
} from "@prisma/client";
import { ReassessmentShadowService } from "./reassessment-shadow.service.js";

const OWNER = "owner-1";
const REASSESSMENT = randomUUID();
const BASE_ASSESSMENT = "base-assessment";
const TARGET_ASSESSMENT = "target-assessment";

function decisionJson(
  overrides: {
    compliance?: string;
    criteria?: Array<{ criterionId: string; outcome: string }>;
  } = {},
) {
  const ref = {
    type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
    evidenceId: randomUUID(),
  };
  return {
    assessmentRuleId: "rule-1",
    assessmentRuleVersion: "1",
    scopeId: ASSESSMENT_DECISION_SCOPE,
    ruleSetVersionId: randomUUID(),
    repositorySnapshotId: randomUUID(),
    repositoryCommit: "a".repeat(40),
    caseRevision: 0,
    applicability: RULE_DECISION_APPLICABILITIES.APPLICABLE,
    compliance:
      overrides.compliance ?? RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT,
    legalContextRefs: [{ legalContextId: "LR-1" }],
    rationale: "The source verifies this obligation.",
    references: [ref],
    criteria: (
      overrides.criteria ?? [
        { criterionId: "C-1", outcome: RULE_DECISION_CRITERION_OUTCOMES.MET },
      ]
    ).map((criterion) => ({
      ...criterion,
      rationale: "Evidence supports the result.",
      references: [ref],
    })),
  };
}

interface Row {
  id: string;
  reassessmentId: string;
  assessmentRuleId: string;
  baseDecisionId: string;
  wouldReuse: boolean;
  codeVerdict: string;
  legalAction: string;
  shadowOutcome: string | null;
  comparedDecisionId: string | null;
  mismatchFields: unknown;
}

function harness(
  input: {
    lifecycleState?: string;
    reuseFails?: boolean;
    reuseEntries?: Array<{
      assessmentRuleId: string;
      codeVerdict: "CLEAN" | "REBIND_REQUIRED";
      legalAction: "REVALIDATE";
      baseDecisionId: string;
    }>;
  } = {},
) {
  const rows: Row[] = [];
  const baseDecisions = new Map<string, unknown>();
  const targetDecisions = new Map<
    string,
    { decisionId: string; decision: unknown; executionMethod: string } | null
  >();
  const dryRunCodeReuse = jest.fn((..._args: unknown[]) => {
    void _args;
    return input.reuseFails
      ? Promise.reject(new Error("db down"))
      : Promise.resolve(input.reuseEntries ?? []);
  });
  const updateMany = jest.fn(
    (args: {
      where: { id: string; shadowOutcome: null };
      data: Partial<Row>;
    }) => {
      const row = rows.find(
        (candidate) =>
          candidate.id === args.where.id && candidate.shadowOutcome === null,
      );
      if (!row) return Promise.resolve({ count: 0 });
      Object.assign(row, args.data);
      return Promise.resolve({ count: 1 });
    },
  );
  const createMany = jest.fn(
    (args: {
      data: Array<
        Omit<
          Row,
          "id" | "shadowOutcome" | "comparedDecisionId" | "mismatchFields"
        >
      >;
      skipDuplicates: boolean;
    }) => {
      let count = 0;
      for (const data of args.data) {
        if (
          rows.some(
            (row) =>
              row.reassessmentId === data.reassessmentId &&
              row.assessmentRuleId === data.assessmentRuleId,
          )
        ) {
          continue;
        }
        rows.push({
          ...data,
          id: randomUUID(),
          shadowOutcome: null,
          comparedDecisionId: null,
          mismatchFields: null,
        });
        count += 1;
      }
      return Promise.resolve({ count });
    },
  );
  const prisma = {
    assessmentReassessment: {
      findUnique: jest.fn((..._args: unknown[]) => {
        void _args;
        return Promise.resolve({
          baseAssessmentId: BASE_ASSESSMENT,
          targetAssessmentId: TARGET_ASSESSMENT,
          targetAssessment: {
            lifecycleState:
              input.lifecycleState ?? ASSESSMENT_LIFECYCLE_STATES.COMPLETE,
          },
        });
      }),
    },
    reassessmentShadowVerdict: {
      createMany,
      updateMany,
      findMany: jest.fn((args: { where: { shadowOutcome?: null } }) =>
        Promise.resolve(
          rows.filter(
            (row) =>
              args.where.shadowOutcome === undefined ||
              row.shadowOutcome === null,
          ),
        ),
      ),
      groupBy: jest.fn(() => Promise.resolve([])),
    },
    assessmentRuleDecision: {
      findMany: jest.fn(() =>
        Promise.resolve(
          [...baseDecisions].map(([decisionId, decision]) => ({
            decisionId,
            decision,
          })),
        ),
      ),
    },
    assessmentDecisionCoverage: {
      findMany: jest.fn(() =>
        Promise.resolve(
          [...targetDecisions]
            .filter(([, currentDecision]) => currentDecision !== null)
            .map(([assessmentRuleId, currentDecision]) => ({
              assessmentRuleId,
              currentDecision,
            })),
        ),
      ),
    },
    $queryRaw: jest.fn((..._args: unknown[]) => {
      void _args;
      return Promise.resolve([{ reassessments: 0, rules: 0 }]);
    }),
  };
  const service = new ReassessmentShadowService(
    prisma as never,
    {
      dryRunCodeReuse,
    } as never,
  );
  const seedRow = (ruleId: string, baseDecision: unknown) => {
    const baseDecisionId = randomUUID();
    baseDecisions.set(baseDecisionId, baseDecision);
    rows.push({
      id: randomUUID(),
      reassessmentId: REASSESSMENT,
      assessmentRuleId: ruleId,
      baseDecisionId,
      wouldReuse: true,
      codeVerdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
      legalAction: REASSESSMENT_RULE_ACTIONS.REVALIDATE,
      shadowOutcome: null,
      comparedDecisionId: null,
      mismatchFields: null,
    });
    return baseDecisionId;
  };
  const realDecision = (
    ruleId: string,
    decision: unknown,
    executionMethod: string = DECISION_EXECUTION_METHODS.AGENT_INVESTIGATION,
  ) => {
    const decisionId = randomUUID();
    targetDecisions.set(ruleId, { decisionId, decision, executionMethod });
    return decisionId;
  };
  return {
    service,
    prisma,
    rows,
    dryRunCodeReuse,
    createMany,
    updateMany,
    seedRow,
    realDecision,
    targetDecisions,
  };
}

const request = {
  reassessmentId: REASSESSMENT,
  ownerId: OWNER,
  correlationId: "cid-1",
};

describe("ReassessmentShadowService.recordWouldReuse", () => {
  it("writes one row per rule the dry run says would be reused, with Prisma enum values", async () => {
    const baseDecisionId = randomUUID();
    const { service, rows, createMany } = harness({
      reuseEntries: [
        {
          assessmentRuleId: "rule-1",
          codeVerdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
          legalAction: REASSESSMENT_RULE_ACTIONS.REVALIDATE,
          baseDecisionId,
        },
      ],
    });

    await expect(service.recordWouldReuse(request)).resolves.toBe(1);

    expect(createMany).toHaveBeenCalledWith({
      data: [
        {
          reassessmentId: REASSESSMENT,
          assessmentRuleId: "rule-1",
          wouldReuse: true,
          codeVerdict: PrismaCodeRuleVerdict.REBIND_REQUIRED,
          legalAction: PrismaReassessmentRuleAction.REVALIDATE,
          baseDecisionId,
        },
      ],
      skipDuplicates: true,
    });
    expect(rows).toHaveLength(1);
  });

  it("writes nothing when the dry run reports nothing (ENFORCED, OFF or no eligible rule)", async () => {
    const { service, createMany } = harness({ reuseEntries: [] });
    await expect(service.recordWouldReuse(request)).resolves.toBe(0);
    expect(createMany).not.toHaveBeenCalled();
  });

  it("is a no-op when confirm is replayed", async () => {
    const { service, rows } = harness({
      reuseEntries: [
        {
          assessmentRuleId: "rule-1",
          codeVerdict: CODE_RULE_VERDICTS.CLEAN,
          legalAction: REASSESSMENT_RULE_ACTIONS.REVALIDATE,
          baseDecisionId: randomUUID(),
        },
      ],
    });
    await service.recordWouldReuse(request);
    await expect(service.recordWouldReuse(request)).resolves.toBe(0);
    expect(rows).toHaveLength(1);
  });

  it("never blocks the audit start when the dry run fails", async () => {
    const { service, createMany } = harness({ reuseFails: true });
    await expect(service.recordWouldReuse(request)).resolves.toBe(0);
    expect(createMany).not.toHaveBeenCalled();
  });
});

describe("ReassessmentShadowService.compareShadowVerdicts", () => {
  it("stores MATCH when the real decision reaches the same conclusion", async () => {
    const fixture = harness();
    fixture.seedRow("rule-1", decisionJson());
    const realId = fixture.realDecision("rule-1", decisionJson());

    await expect(
      fixture.service.compareShadowVerdicts(REASSESSMENT),
    ).resolves.toEqual({ compared: 1 });

    expect(fixture.rows[0]).toMatchObject({
      shadowOutcome: PrismaShadowOutcome.MATCH,
      comparedDecisionId: realId,
    });
  });

  it("stores MISMATCH with the differing fields and criteria", async () => {
    const fixture = harness();
    fixture.seedRow("rule-1", decisionJson());
    fixture.realDecision(
      "rule-1",
      decisionJson({
        compliance: RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT,
        criteria: [
          {
            criterionId: "C-1",
            outcome: RULE_DECISION_CRITERION_OUTCOMES.NOT_MET,
          },
        ],
      }),
    );

    await fixture.service.compareShadowVerdicts(REASSESSMENT);

    expect(fixture.rows[0]).toMatchObject({
      shadowOutcome: PrismaShadowOutcome.MISMATCH,
      mismatchFields: {
        fields: [
          SHADOW_COMPARED_FIELDS.COMPLIANCE,
          SHADOW_COMPARED_FIELDS.CRITERIA,
        ],
        criterionIds: ["C-1"],
      },
    });
  });

  it("stores NOT_COMPARABLE when the real run did not decide the rule", async () => {
    const fixture = harness();
    fixture.seedRow("rule-1", decisionJson());

    await fixture.service.compareShadowVerdicts(REASSESSMENT);

    expect(fixture.rows[0]).toMatchObject({
      shadowOutcome: PrismaShadowOutcome.NOT_COMPARABLE,
      comparedDecisionId: null,
    });
  });

  it("stores NOT_COMPARABLE when the real decision was itself carried by reuse", async () => {
    const fixture = harness();
    fixture.seedRow("rule-1", decisionJson());
    const realId = fixture.realDecision(
      "rule-1",
      decisionJson(),
      DECISION_EXECUTION_METHODS.REVALIDATED_REUSE,
    );

    await fixture.service.compareShadowVerdicts(REASSESSMENT);

    expect(fixture.rows[0]).toMatchObject({
      shadowOutcome: PrismaShadowOutcome.NOT_COMPARABLE,
      comparedDecisionId: realId,
    });
  });

  it("stores NOT_COMPARABLE when the base decision is missing or not a valid decision", async () => {
    const fixture = harness();
    fixture.seedRow("rule-1", { not: "a decision" });
    fixture.realDecision("rule-1", decisionJson());

    await fixture.service.compareShadowVerdicts(REASSESSMENT);

    expect(fixture.rows[0]?.shadowOutcome).toBe(
      PrismaShadowOutcome.NOT_COMPARABLE,
    );
  });

  it("does nothing while the real audit is still running", async () => {
    const fixture = harness({
      lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
    });
    fixture.seedRow("rule-1", decisionJson());
    fixture.realDecision("rule-1", decisionJson());

    await expect(
      fixture.service.compareShadowVerdicts(REASSESSMENT),
    ).resolves.toEqual({ compared: 0 });

    expect(fixture.rows[0]?.shadowOutcome).toBeNull();
    expect(fixture.updateMany).not.toHaveBeenCalled();
  });

  it("is idempotent: a compared row is never rewritten", async () => {
    const fixture = harness();
    fixture.seedRow("rule-1", decisionJson());
    fixture.realDecision("rule-1", decisionJson());
    await fixture.service.compareShadowVerdicts(REASSESSMENT);
    const first = { ...fixture.rows[0] };

    // The real decision changes afterwards (a later correction); the stored verdict must not move.
    fixture.realDecision(
      "rule-1",
      decisionJson({
        compliance: RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT,
      }),
    );
    await expect(
      fixture.service.compareShadowVerdicts(REASSESSMENT),
    ).resolves.toEqual({ compared: 0 });

    expect(fixture.rows[0]).toEqual(first);
    expect(fixture.updateMany).toHaveBeenCalledTimes(1);
  });

  it("only updates rows that are still unresolved even when another reader wins the race", async () => {
    const fixture = harness();
    fixture.seedRow("rule-1", decisionJson());
    fixture.realDecision("rule-1", decisionJson());
    // Another reconciler resolves the row between the read and the write.
    fixture.updateMany.mockImplementationOnce(() =>
      Promise.resolve({ count: 0 }),
    );

    await expect(
      fixture.service.compareShadowVerdicts(REASSESSMENT),
    ).resolves.toEqual({ compared: 0 });
  });
});

describe("ReassessmentShadowService.getMetrics", () => {
  it("returns zeros and nulls, not an error, when nothing was recorded", async () => {
    const { service } = harness();
    const metrics = await service.getMetrics(new Date("2026-12-18T00:00:00Z"));
    expect(metrics).toMatchObject({
      shadowComparisons: 0,
      wouldReuseRules: 0,
      incorrectReuseCount: 0,
      decisionAccuracy: null,
      conservativeFallbackRate: null,
      rulesWouldReuseFraction: null,
      byCodeVerdict: [],
    });
  });

  it("compares finished audits first, then reports counts, accuracy and plan ratios", async () => {
    const fixture = harness();
    fixture.prisma.reassessmentShadowVerdict.groupBy.mockImplementation(() =>
      Promise.resolve([
        {
          codeVerdict: PrismaCodeRuleVerdict.CLEAN,
          shadowOutcome: PrismaShadowOutcome.MATCH,
          _count: { _all: 3 },
        },
        {
          codeVerdict: PrismaCodeRuleVerdict.CLEAN,
          shadowOutcome: PrismaShadowOutcome.MISMATCH,
          _count: { _all: 1 },
        },
      ] as never),
    );
    fixture.prisma.$queryRaw.mockImplementation(() =>
      Promise.resolve([{ reassessments: 2, rules: 8 }]),
    );
    fixture.prisma.reassessmentShadowVerdict.findMany.mockImplementationOnce(
      () => Promise.resolve([{ reassessmentId: REASSESSMENT }] as never),
    );
    const compare = jest.spyOn(fixture.service, "compareShadowVerdicts");

    const metrics = await fixture.service.getMetrics();

    expect(compare).toHaveBeenCalledWith(REASSESSMENT);
    expect(metrics).toMatchObject({
      shadowComparisons: 4,
      incorrectReuseCount: 1,
      decisionAccuracy: 0.75,
      rulesWouldReuseFraction: 0.5,
      conservativeFallbackRate: 0.5,
      observedReassessments: 2,
      observedPlanRules: 8,
    });
    expect(metrics.byCodeVerdict).toEqual([
      expect.objectContaining({
        codeVerdict: CODE_RULE_VERDICTS.CLEAN,
        wouldReuseRules: 4,
      }),
    ]);
  });
});

describe("Prisma shadow enums", () => {
  it("keep the contract value set", () => {
    expect(Object.values(PrismaShadowOutcome).sort()).toEqual(
      Object.values(SHADOW_OUTCOMES).sort(),
    );
    expect(Object.values(PrismaCodeRuleVerdict).sort()).toEqual(
      Object.values(CODE_RULE_VERDICTS).sort(),
    );
    expect(Object.values(PrismaReassessmentRuleAction).sort()).toEqual(
      Object.values(REASSESSMENT_RULE_ACTIONS).sort(),
    );
  });
});
