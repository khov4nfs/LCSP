import {
  LEGAL_DEPENDENCY_COMPLETENESS as C,
  REASSESSMENT_PLAN_REASONS as R,
  REASSESSMENT_RULE_ACTIONS as A,
  RULE_LINEAGE_RELATIONSHIPS as L,
  RULE_LINEAGE_VERIFICATION_STATES as V,
  type LegalDependencyManifest,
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
    codeChanged: false,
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
    planReassessmentRules({ rules, removed: ["rule-c"], codeChanged: false });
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
      codeChanged: true,
    })[0],
  ).toMatchObject({
    action: A.REVALIDATE,
    reasons: [R.NO_LEGAL_CHANGE, R.CODE_CHANGED],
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
