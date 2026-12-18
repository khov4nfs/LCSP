import { describe, expect, it } from "@jest/globals";
import {
  CODE_RULE_VERDICTS as CV,
  LEGAL_DEPENDENCY_COMPLETENESS as C,
  REASSESSMENT_PLAN_REASONS as R,
  REASSESSMENT_RULE_ACTIONS as A,
  RULE_LINEAGE_RELATIONSHIPS as L,
  RULE_LINEAGE_VERIFICATION_STATES as V,
  type LegalDependencyManifest,
  type RuleCodeVerdict,
} from "@lcsp/contracts/assessment-domain";
import { computeLegalDependencyDigest } from "../../compliance-rule-set/domain/legal-dependency-manifest.js";
import {
  planReassessmentRules,
  projectReassessmentLaw,
} from "./reassessment-planner.js";

const base = {
  assessmentRuleId: "rule-a",
  primaryProvisions: [
    { documentId: "law", locator: "Art. 1", contentSha256: "first" },
  ],
  definitions: [],
  exceptions: [],
  exceptionTextDigests: [],
  applicabilityConditions: [],
  semanticClaimIds: [],
  effectDependencies: [],
  incomingRelations: [],
  effectiveDate: "2026-12-14",
  effectPolicyRevision: "legal-effect-v1",
  semanticClosureDigest: "closure",
  effectiveContentDigest: "wording",
  incomingRelationsDigest: "relations",
  ruleContentDigest: "packet",
  completeness: C.COMPLETE,
  incompleteReasons: [],
} satisfies Omit<LegalDependencyManifest, "dependencyDigest">;

function manifest(
  changes: Partial<typeof base> | Partial<LegalDependencyManifest> = {},
): LegalDependencyManifest {
  const data = { ...base, ...changes };
  return { ...data, dependencyDigest: computeLegalDependencyDigest(data) };
}

const exact = { relationship: L.UNCHANGED, verificationState: V.AUTO_VERIFIED };
const planned = {
  assessmentRuleId: base.assessmentRuleId,
  lineage: exact,
  baseManifest: manifest(),
  targetManifest: manifest(),
  baseDecisionId: null,
  codeVerdict: null,
};

it.each([
  [{}, A.REVALIDATE, R.NO_LEGAL_CHANGE, false],
  [
    { effectiveContentDigest: "threshold" },
    A.REEVALUATE,
    R.PROVISIONS_CHANGED,
    false,
  ],
  [
    {
      definitions: [
        { documentId: "law", locator: "Art. 2", contentSha256: "def" },
      ],
    },
    A.REINVESTIGATE,
    R.DEFINITIONS_CHANGED,
    false,
  ],
  [
    { incomingRelationsDigest: "exception" },
    A.REEVALUATE,
    R.INCOMING_RELATION_CHANGED,
    true,
  ],
  [
    { completeness: C.UNRESOLVED },
    A.REQUIRES_REVIEW,
    R.EFFECT_UNRESOLVED,
    true,
  ],
] as const)("classifies legal inputs %j", (change, action, reason, review) => {
  const [result] = planReassessmentRules({
    rules: [
      {
        ...planned,
        targetManifest: manifest(change as Partial<LegalDependencyManifest>),
      },
    ],
    removed: [],
    codeImpact: null,
  });
  expect(result).toMatchObject({
    action,
    reasons: [reason],
    needsHumanReview: review,
  });
});

it("classifies legacy, newly published and removed rules and returns stable order", () => {
  const rules = [
    { ...planned, baseManifest: null },
    {
      ...planned,
      assessmentRuleId: "rule-b",
      lineage: { ...exact, relationship: L.NEW },
    },
  ];
  const run = () =>
    planReassessmentRules({ rules, removed: ["rule-c"], codeImpact: null });
  const result = run();
  expect(result.map(({ action, reasons }) => [action, reasons])).toEqual([
    [A.REINVESTIGATE, [R.BASE_MANIFEST_MISSING]],
    [A.NEW_RULE, [R.NEW_OBLIGATION]],
    [A.REMOVED_RULE, [R.OBLIGATION_REMOVED]],
  ]);
  rules.reverse();
  expect(run()).toEqual(result);
});

it("preserves the legal classification but records changed code as a reuse obstacle", () => {
  expect(
    planReassessmentRules({
      rules: [planned],
      removed: [],
      codeImpact: { analyzed: false },
    })[0],
  ).toMatchObject({
    action: A.REVALIDATE,
    reasons: [R.NO_LEGAL_CHANGE, R.CODE_CHANGED],
  });
});

describe("merging per-rule code verdicts (D4)", () => {
  const code = (
    verdict: RuleCodeVerdict["verdict"],
    reasons: RuleCodeVerdict["reasons"] = [],
  ): RuleCodeVerdict => ({
    assessmentRuleId: base.assessmentRuleId,
    verdict,
    reasons,
    rebindRequired: verdict === CV.REBIND_REQUIRED,
    repositoryKeys: ["backend"],
  });
  const plan = (
    change: Partial<LegalDependencyManifest>,
    codeVerdict: RuleCodeVerdict | null,
    rule: Partial<typeof planned> = {},
  ) =>
    planReassessmentRules({
      rules: [
        {
          ...planned,
          ...rule,
          targetManifest: manifest(change),
          codeVerdict,
        },
      ],
      removed: [],
      codeImpact: { analyzed: true },
    })[0];

  it("escalates legal revalidation to reinvestigation for impacted code, with reasons from both", () => {
    expect(plan({}, code(CV.IMPACTED, [R.CODE_IMPACT_UNSCOPED]))).toMatchObject(
      {
        action: A.REINVESTIGATE,
        reasons: [R.NO_LEGAL_CHANGE, R.CODE_IMPACT_UNSCOPED],
        codeVerdict: CV.IMPACTED,
        codeReasons: [R.CODE_IMPACT_UNSCOPED],
        rebindRequired: false,
        needsHumanReview: false,
      },
    );
  });

  it("treats UNKNOWN code like an impact", () => {
    expect(
      plan({}, code(CV.UNKNOWN, [R.CODE_CHANGE_SET_INCOMPLETE])),
    ).toMatchObject({
      action: A.REINVESTIGATE,
      codeVerdict: CV.UNKNOWN,
    });
  });

  it("keeps legal re-evaluation when the code is clean and drops the bare CODE_CHANGED reason", () => {
    const entry = plan({ effectiveContentDigest: "threshold" }, code(CV.CLEAN));
    expect(entry).toMatchObject({
      action: A.REEVALUATE,
      reasons: [R.PROVISIONS_CHANGED],
      codeVerdict: CV.CLEAN,
      codeReasons: [],
      rebindRequired: false,
    });
    expect(plan({}, code(CV.CLEAN))).toMatchObject({
      action: A.REVALIDATE,
      reasons: [R.NO_LEGAL_CHANGE],
    });
  });

  it("never softens a legal review requirement with clean code", () => {
    expect(plan({ completeness: C.UNRESOLVED }, code(CV.CLEAN))).toMatchObject({
      action: A.REQUIRES_REVIEW,
      needsHumanReview: true,
    });
    expect(
      plan(
        { completeness: C.UNRESOLVED },
        code(CV.IMPACTED, [R.CODE_IMPACT_UNSCOPED]),
      ),
    ).toMatchObject({ action: A.REQUIRES_REVIEW, needsHumanReview: true });
  });

  it("keeps revalidation and flags rebinding for cosmetic-only code", () => {
    expect(
      plan({}, code(CV.REBIND_REQUIRED, [R.CODE_COSMETIC_ONLY])),
    ).toMatchObject({
      action: A.REVALIDATE,
      reasons: [R.NO_LEGAL_CHANGE, R.CODE_COSMETIC_ONLY],
      rebindRequired: true,
      codeVerdict: CV.REBIND_REQUIRED,
    });
  });

  it("treats a rule without a verdict as UNKNOWN once code was analysed", () => {
    expect(plan({}, null)).toMatchObject({
      action: A.REINVESTIGATE,
      codeVerdict: CV.UNKNOWN,
      codeReasons: [R.CODE_IMPACT_UNKNOWN],
    });
  });

  it("leaves new and removed obligations to legal lineage", () => {
    const [created, removed] = planReassessmentRules({
      rules: [
        {
          ...planned,
          lineage: { ...exact, relationship: L.NEW },
          codeVerdict: code(CV.IMPACTED, [R.CODE_IMPACT_UNSCOPED]),
        },
      ],
      removed: ["rule-z"],
      codeImpact: { analyzed: true },
    });
    expect(created).toEqual({
      assessmentRuleId: "rule-a",
      action: A.NEW_RULE,
      reasons: [R.NEW_OBLIGATION],
      changedComponents: [],
      needsHumanReview: false,
      targetDependencyDigest: manifest().dependencyDigest,
      baseDecisionId: null,
    });
    expect(removed).toMatchObject({
      action: A.REMOVED_RULE,
      reasons: [R.OBLIGATION_REMOVED],
    });
    expect(removed).not.toHaveProperty("codeVerdict");
  });

  it("adds no code fields when code did not change or was not analysed", () => {
    for (const codeImpact of [null, { analyzed: false }]) {
      const [entry] = planReassessmentRules({
        rules: [
          {
            ...planned,
            codeVerdict: code(CV.IMPACTED, [R.CODE_IMPACT_UNSCOPED]),
          },
        ],
        removed: [],
        codeImpact,
      });
      expect(entry).not.toHaveProperty("codeVerdict");
      expect(entry).not.toHaveProperty("rebindRequired");
      expect(entry?.action).toBe(A.REVALIDATE);
    }
  });
});

it("pins the day, completeness and all target rules independently of read order", () => {
  const at = new Date("2026-12-14T00:00:00.000Z");
  const x = ["a", manifest()] as const;
  const y = ["b", manifest({ assessmentRuleId: "b" })] as const;
  const original = projectReassessmentLaw(at, new Map([x, y]));
  expect(projectReassessmentLaw(at, new Map([y, x]))).toBe(original);
  expect(projectReassessmentLaw(at, new Map([x]))).not.toBe(original);
  expect(
    projectReassessmentLaw(
      new Date("2026-12-15T00:00:00.000Z"),
      new Map([x, y]),
    ),
  ).not.toBe(original);
  expect(
    projectReassessmentLaw(
      at,
      new Map([x, ["b", manifest({ completeness: C.UNRESOLVED })]]),
    ),
  ).not.toBe(original);
});
