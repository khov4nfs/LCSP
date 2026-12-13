# Assessment History & Comparison (Phase 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a customer see which rule verdicts changed between two of their assessments, why the comparison is (or is not) like-for-like, and which factors *may* explain the change, with every result tied to the immutable report digests of both assessments.

**Architecture:** Comparison runs on the two published `FINAL_REPORT` artifacts (immutable, digest-pinned) plus a persisted, admin-reviewable rule lineage between Rule Set versions. Matching, verdict transition and change attribution are pure domain functions; a snapshot loader and a comparison service compose them; an owner-scoped controller exposes history/comparison/export; the web app adds a comparison page fed by BFF routes.

**Tech Stack:** NestJS + Prisma (Postgres) + Jest (`apps/api`), zod contracts (`packages/contracts`), Next.js App Router + TanStack Query + `@lcsp/i18n` (`apps/web`).

**Spec:** the Phase 2 brief (PHASE 2 — Assessment History & Comparison, pasted in the 2026-12-13 session). Where this plan differs from the brief, the "Reconciliation" section below is authoritative.

## Reconciliation: brief vs. what the code actually is

| Brief says | Reality (verified 2026-12-13) | Plan decision |
|---|---|---|
| "Assessment rule DB id changes between Rule Set versions" | The row PK `AssessmentRule.id` is a per-rule-set uuid, but the business key `AssessmentRule.assessmentRuleId` is authored (must start with the rule's catalog id or `legalRuleId`, `selected-output-validation.ts` `hasPrefix`) and carried forward unchanged for unchanged rules. `mapReassessmentRules` and `diffRuleSets` already match on it. | UNCHANGED/MODIFIED are matched **exactly** by `assessmentRuleId` (MODIFIED = `assessmentRuleVersion` or `contentDigest` differs). Lineage inference is only needed for **orphans** (id on one side only). |
| `AssessmentRuleLineage` with `relationship String`, `verificationState String` | `AGENTS.md`: closed DB value sets must be Prisma enums, SCREAMING_SNAKE_CASE; contract values are `as const` objects. A nullable composite FK to `AssessmentRule` is not expressible in Prisma. | Prisma enums; no FK to `AssessmentRule` (the pair of rule-set FKs + a raw CHECK enforce shape). One row per edge, nullable `edgeKey` replaced by a non-null `edgeKey` string for uniqueness (Postgres treats NULLs as distinct). |
| `verificationState` unspecified | Needs to distinguish exact-id (provable) from inferred (needs admin). | `AUTO_VERIFIED`, `PENDING_ADMIN_REVIEW`, `ADMIN_VERIFIED`, `ADMIN_REJECTED`. Only `AUTO_VERIFIED`/`ADMIN_VERIFIED` edges are trusted by the engine. |
| Transition set of 6 values + a table with 8 rows | "Evidence resolved", "Evidence gap", "Issue remains", "Applicability changed" are not values of the 6-value enum. | Keep the 6 `transition` values; add `detail` (`ISSUE_REMAINS`, `EVIDENCE_RESOLVED`, `EVIDENCE_GAP`), `applicabilityChange` and `notComparableReason`. |
| `changeSignals` as booleans | Booleans cannot say "unknown", which is exactly the case for model/instruction on older assessments. | Tri-state per factor: `CHANGED` / `UNCHANGED` / `UNKNOWN`. The system never states a cause as established; it lists *candidate* factors. |
| Signal sources for model/instruction/facts | Model: `ModelUsageReceipt.provider/model/effectiveRuntimeModel` rows keyed by `assessmentId` (billing telemetry, not a provenance snapshot). Instruction: only `AssessmentRuntime.rootAgentVersion` (coarse). Business facts: no digest, but the report `factIndex` carries `kind/authority/statement`. Repository/legal/rule set: report `pins` + `AssessmentArtifact.repositorySetDigest`. | Derive all six from existing data; model/instruction are `UNKNOWN` when the data is absent. No new provenance table in this phase (see "Out of scope"). |
| `GET /api/assessments/:id/reassessment-history` | `GET reassessments` already returns only *direct children*. | Keep it; add `reassessment-history` returning the whole connected chain (ancestors + descendants). |
| Dashboard "G1/L1…" group bars | The rule group is stored in `AssessmentRule.contract` (read with `declaredMainGroup`, `compliance-rule-set/domain/rule-group-memberships.ts`). | Group breakdown uses `declaredMainGroup`; rules without a group go in an "ungrouped" bucket. |
| "Comparison report linked to both report digests" | `AssessmentArtifact.contentSha256` / report loader `sourceArtifactSha256`. | `comparisonDigest = sha256(canonicalJson({schemaVersion, baseReportDigest, targetReportDigest, lineageDigest, engineVersion}))`. Comparison is computed on demand; only lineage is persisted. |

**Decisions the plan makes that the product owner may overrule** (each is isolated to one function/constant):
1. `NON_COMPLIANT ↔ INSUFFICIENT_EVIDENCE` is neither an improvement nor a regression → `NOT_COMPARABLE` with reason `UNCERTAIN_VERDICT_SHIFT` (Task 2).
2. A rule with no verdict in either assessment (not in scope / not run) is never treated as compliant → `NOT_COMPARABLE` (`NOT_RUN_BASE` / `NOT_RUN_TARGET`).
3. Orphan rules with **no** shared legal requirement/citation on the other side are auto-classified `REMOVED`/`NEW` (basis recorded); orphans **with** overlap become `PENDING_ADMIN_REVIEW` (Task 4).
4. Admin review is API-only in this phase; no admin screen (Out of scope).
5. Export is a canonical JSON file (no PDF).

## Global Constraints

- Tailwind v4.3: prefer canonical utilities over arbitrary values (`min-h-dvh`, `rounded-sm`); search changed TSX for `-[` before finishing (`CLAUDE.md`).
- Frontend Atomic Design: reusable pieces in `apps/web/src/components/{atoms,molecules,organisms}` (domain-neutral); feature composition in `apps/web/src/features/<feature>/components/{molecules,organisms}`; schemas/types/config in sibling `schemas/`, `types/`, `config/`; no hardcoded display strings — all copy via `@lcsp/i18n` keys.
- Contract value sets: no TS `enum`, no `type X = "A" | "B"`; use `as const` objects in `packages/contracts` and derive types. Values are `SCREAMING_SNAKE_CASE`. Prisma enums for closed DB sets; map only at persistence boundaries.
- API envelope: success `{ ok: true, data }`, failure via `problemException(code, correlationId, { status, ... })`; HTTP status must equal `problem.status`. Mirror `REASSESSMENT_ERROR_CODES.BASE_NOT_ELIGIBLE` usage in `reassessment-plan.service.ts`.
- Web BFF: route handlers use `proxyAssessmentJson` (`apps/web/src/lib/server/assessment-domain-proxy`); client calls go through `apiRequest`; TanStack Query only in `*-queries.ts`.
- Business-logic documentation (CI-enforced): every new/changed production business function gets a JSDoc with exactly the headings **Business purpose / Business rules / Execution flow / Failure cases / Side effects**, with real content. Code samples below show the full JSDoc for the first function of each kind; for later functions the JSDoc content is listed in the task's "JSDoc content" bullet and must be written out in the same five-heading form.
- Run `pnpm run check:business-logic-docs` and `pnpm run test:business-logic-docs` before the final task's PR; do not regenerate the baseline.
- Shell commands are prefixed with `rtk` (project `RTK.md`).
- API unit test command (from repo root): `rtk pnpm --dir apps/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts <path>`; after editing `packages/contracts` run `rtk pnpm run build:runtime-packages` first. DB specs (`*.postgres.spec.ts`) need the disposable Postgres on port 55435 + `prisma migrate deploy`; never run `migrate reset`.
- Tenant isolation: every read of an assessment is scoped `where: { id, ownerId }`; a missing and a foreign assessment are indistinguishable (`ASSESSMENT_ERROR_CODES.notFound`, 404).
- After code changes run `graphify update .` if installed (it was not on 2026-12-13; skip and say so if still missing).

---

## File Structure

**Contracts** — `packages/contracts/src/assessment-domain/`
- Create `comparison.ts` — constants, zod schemas, types for comparison, history, lineage admin review.
- Modify `index.ts` — `export * from "./comparison.ts"` (follow how `reassessment.ts` is exported).

**API domain (pure)** — `apps/api/src/modules/assessment/domain/assessment-comparison/`
- `types.ts` — `RuleSnapshot`, `ComparisonSnapshot`, `AttributionSide`, `LineageEdge`, `RuleMatch`, `RULE_MATCH_KINDS`.
- `rule-transition.ts` (+ `.spec.ts`) — `classifyVerdictTransition`.
- `change-attribution.ts` (+ spec) — `attributeChanges`.
- `rule-matching.ts` (+ spec) — `matchRules`.
- `rule-comparison.ts` (+ spec) — `compareMatchedRules`, `summarizeComparison`, `computeScopeDifference`.
- `comparison-digest.ts` (+ spec) — `computeComparisonDigest`, `COMPARISON_ENGINE_VERSION`.

**Lineage (compliance-rule-set module)** — `apps/api/src/modules/compliance-rule-set/`
- Modify `apps/api/prisma/schema.prisma` + new migration — `AssessmentRuleLineage`.
- `domain/assessment-rule-lineage.ts` (+ spec) — pure `buildRuleLineage`.
- `infrastructure/persistence/rule-set-rule-inputs.loader.ts` (+ spec) — rule inputs for a Rule Set.
- `application/services/assessment-rule-lineage.service.ts` (+ spec) — `ensure`, `listForPair`, `review`.
- Modify `presentation/http/compliance-rule-set-admin.controller.ts`, `compliance-rule-set.module.ts` — admin review endpoints + exports.

**Assessment module** — `apps/api/src/modules/assessment/`
- `infrastructure/persistence/assessment-comparison-snapshot.loader.ts` (+ spec).
- `application/services/assessment-comparison.service.ts` (+ spec) — `compare`, `exportComparison`.
- `application/services/assessment-reassessment-history.service.ts` (+ spec).
- `presentation/http/assessment-comparison.controller.ts` (+ spec).
- Modify `assessment.module.ts`.

**Web** — `apps/web/src/`
- `app/api/assessments/[id]/reassessment-history/route.ts`, `.../comparison/[targetId]/route.ts`, `.../comparison/[targetId]/export/route.ts`.
- `lib/api/assessment-comparison-queries.ts`.
- `features/assessment-comparison/{config,schemas,types,utils,components/{molecules,organisms}}/…`.
- `app/(workspace)/assessments/[id]/compare/[targetId]/page.tsx`.
- Modify `features/assessment-reassessment/components/molecules/reassessment-history-list.tsx` (add Compare action).
- i18n: `packages/i18n/src/locales/{en,vi}/assessment.ts`.

---

### Task 1: Comparison contracts

**Files:**
- Create: `packages/contracts/src/assessment-domain/comparison.ts`
- Modify: `packages/contracts/src/assessment-domain/index.ts`
- Test: `packages/contracts/src/assessment-domain/comparison.spec.ts` (use the same test runner/location convention as the other `assessment-domain` specs — `rtk ls packages/contracts/src/assessment-domain` and `rtk grep -rl "reassessmentLineageEntrySchema" packages/contracts` to find it)

**Interfaces:**
- Produces: constants `RULE_COMPARISON_VERDICTS`, `RULE_TRANSITIONS`, `RULE_TRANSITION_DETAILS`, `RULE_NOT_COMPARABLE_REASONS`, `RULE_APPLICABILITY_CHANGES`, `RULE_LINEAGE_RELATIONSHIPS`, `RULE_LINEAGE_VERIFICATION_STATES`, `RULE_CHANGE_SIGNALS`, `CHANGE_FACTORS`, `CHANGE_FACTOR_STATES`, `ASSESSMENT_COMPARISON_ERROR_CODES`, `ASSESSMENT_COMPARISON_SCHEMA_VERSION`; schemas `ruleComparisonSchema`, `assessmentComparisonSchema`, `assessmentHistorySchema`, `ruleLineageEntrySchema`, `ruleLineageReviewRequestSchema`; their inferred types.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "@jest/globals";
import {
  RULE_TRANSITIONS,
  ruleComparisonSchema,
  RULE_COMPARISON_VERDICTS,
  RULE_LINEAGE_RELATIONSHIPS,
} from "./comparison.ts";

describe("ruleComparisonSchema", () => {
  const base = {
    previousRuleId: "R1",
    currentRuleId: "R1",
    previousVerdict: RULE_COMPARISON_VERDICTS.NON_COMPLIANT,
    currentVerdict: RULE_COMPARISON_VERDICTS.COMPLIANT,
    transition: RULE_TRANSITIONS.IMPROVED,
    detail: null,
    applicabilityChange: null,
    notComparableReason: null,
    lineageRelationship: RULE_LINEAGE_RELATIONSHIPS.UNCHANGED,
    lineageGroupId: null,
    changeSignals: [],
    concept: "Audit logging",
    mainGroup: null,
  };
  it("accepts a one-to-one improved rule", () => {
    expect(ruleComparisonSchema.parse(base)).toEqual(base);
  });
  it("rejects an unknown transition", () => {
    expect(() => ruleComparisonSchema.parse({ ...base, transition: "BETTER" })).toThrow();
  });
  it("rejects extra keys", () => {
    expect(() => ruleComparisonSchema.parse({ ...base, extra: 1 })).toThrow();
  });
});
```

- [ ] **Step 2: Run it** — Expected: FAIL (module `./comparison.ts` not found).

- [ ] **Step 3: Implement `comparison.ts`**

```ts
import { z } from "zod";

export const ASSESSMENT_COMPARISON_SCHEMA_VERSION = "LCSP_ASSESSMENT_COMPARISON_V1" as const;

/** Verdict of one rule inside one assessment. NOT_RUN = no accepted decision (never read as compliant). */
export const RULE_COMPARISON_VERDICTS = {
  COMPLIANT: "COMPLIANT",
  NON_COMPLIANT: "NON_COMPLIANT",
  INSUFFICIENT_EVIDENCE: "INSUFFICIENT_EVIDENCE",
  NOT_APPLICABLE: "NOT_APPLICABLE",
  NOT_RUN: "NOT_RUN",
} as const;
export type RuleComparisonVerdict =
  (typeof RULE_COMPARISON_VERDICTS)[keyof typeof RULE_COMPARISON_VERDICTS];

export const RULE_TRANSITIONS = {
  IMPROVED: "IMPROVED",
  REGRESSED: "REGRESSED",
  UNCHANGED: "UNCHANGED",
  NEW_RULE: "NEW_RULE",
  REMOVED_RULE: "REMOVED_RULE",
  NOT_COMPARABLE: "NOT_COMPARABLE",
} as const;
export type RuleTransition = (typeof RULE_TRANSITIONS)[keyof typeof RULE_TRANSITIONS];

export const RULE_TRANSITION_DETAILS = {
  ISSUE_REMAINS: "ISSUE_REMAINS",
  EVIDENCE_RESOLVED: "EVIDENCE_RESOLVED",
  EVIDENCE_GAP: "EVIDENCE_GAP",
} as const;
export type RuleTransitionDetail =
  (typeof RULE_TRANSITION_DETAILS)[keyof typeof RULE_TRANSITION_DETAILS];

export const RULE_NOT_COMPARABLE_REASONS = {
  NOT_RUN_BASE: "NOT_RUN_BASE",
  NOT_RUN_TARGET: "NOT_RUN_TARGET",
  APPLICABILITY_CHANGED: "APPLICABILITY_CHANGED",
  UNCERTAIN_VERDICT_SHIFT: "UNCERTAIN_VERDICT_SHIFT",
  SPLIT_OR_MERGED: "SPLIT_OR_MERGED",
  LINEAGE_UNVERIFIED: "LINEAGE_UNVERIFIED",
} as const;
export type RuleNotComparableReason =
  (typeof RULE_NOT_COMPARABLE_REASONS)[keyof typeof RULE_NOT_COMPARABLE_REASONS];

export const RULE_APPLICABILITY_CHANGES = {
  BECAME_APPLICABLE: "BECAME_APPLICABLE",
  BECAME_NOT_APPLICABLE: "BECAME_NOT_APPLICABLE",
} as const;
export type RuleApplicabilityChange =
  (typeof RULE_APPLICABILITY_CHANGES)[keyof typeof RULE_APPLICABILITY_CHANGES];

export const RULE_LINEAGE_RELATIONSHIPS = {
  UNCHANGED: "UNCHANGED",
  MODIFIED: "MODIFIED",
  REPLACED: "REPLACED",
  SPLIT: "SPLIT",
  MERGED: "MERGED",
  REMOVED: "REMOVED",
  NEW: "NEW",
} as const;
export type RuleLineageRelationship =
  (typeof RULE_LINEAGE_RELATIONSHIPS)[keyof typeof RULE_LINEAGE_RELATIONSHIPS];

export const RULE_LINEAGE_VERIFICATION_STATES = {
  AUTO_VERIFIED: "AUTO_VERIFIED",
  PENDING_ADMIN_REVIEW: "PENDING_ADMIN_REVIEW",
  ADMIN_VERIFIED: "ADMIN_VERIFIED",
  ADMIN_REJECTED: "ADMIN_REJECTED",
} as const;
export type RuleLineageVerificationState =
  (typeof RULE_LINEAGE_VERIFICATION_STATES)[keyof typeof RULE_LINEAGE_VERIFICATION_STATES];

/** Per-rule differences that are *proven* by stored rule data (not causal claims). */
export const RULE_CHANGE_SIGNALS = {
  RULE_VERSION_CHANGED: "RULE_VERSION_CHANGED",
  RULE_CONTENT_CHANGED: "RULE_CONTENT_CHANGED",
  LEGAL_REQUIREMENTS_CHANGED: "LEGAL_REQUIREMENTS_CHANGED",
  LEGAL_CITATIONS_CHANGED: "LEGAL_CITATIONS_CHANGED",
  REPLACED_VIA_LINEAGE: "REPLACED_VIA_LINEAGE",
} as const;
export type RuleChangeSignal = (typeof RULE_CHANGE_SIGNALS)[keyof typeof RULE_CHANGE_SIGNALS];

export const CHANGE_FACTORS = {
  REPOSITORY: "REPOSITORY",
  LEGAL_SOURCE: "LEGAL_SOURCE",
  RULE_SET: "RULE_SET",
  BUSINESS_FACTS: "BUSINESS_FACTS",
  MODEL: "MODEL",
  INSTRUCTION: "INSTRUCTION",
} as const;
export type ChangeFactor = (typeof CHANGE_FACTORS)[keyof typeof CHANGE_FACTORS];

export const CHANGE_FACTOR_STATES = {
  CHANGED: "CHANGED",
  UNCHANGED: "UNCHANGED",
  UNKNOWN: "UNKNOWN",
} as const;
export type ChangeFactorState = (typeof CHANGE_FACTOR_STATES)[keyof typeof CHANGE_FACTOR_STATES];

export const ASSESSMENT_COMPARISON_ERROR_CODES = {
  REPORT_UNAVAILABLE: "ASSESSMENT_COMPARISON_REPORT_UNAVAILABLE",
  SAME_ASSESSMENT: "ASSESSMENT_COMPARISON_SAME_ASSESSMENT",
  LINEAGE_REVIEW_NOT_FOUND: "ASSESSMENT_RULE_LINEAGE_REVIEW_NOT_FOUND",
} as const;
export type AssessmentComparisonErrorCode =
  (typeof ASSESSMENT_COMPARISON_ERROR_CODES)[keyof typeof ASSESSMENT_COMPARISON_ERROR_CODES];

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const idSchema = z.string().min(1);

export const ruleComparisonSchema = z.strictObject({
  previousRuleId: idSchema.nullable(),
  currentRuleId: idSchema.nullable(),
  previousVerdict: z.enum(RULE_COMPARISON_VERDICTS).nullable(),
  currentVerdict: z.enum(RULE_COMPARISON_VERDICTS).nullable(),
  transition: z.enum(RULE_TRANSITIONS),
  detail: z.enum(RULE_TRANSITION_DETAILS).nullable(),
  applicabilityChange: z.enum(RULE_APPLICABILITY_CHANGES).nullable(),
  notComparableReason: z.enum(RULE_NOT_COMPARABLE_REASONS).nullable(),
  lineageRelationship: z.enum(RULE_LINEAGE_RELATIONSHIPS),
  lineageGroupId: z.string().nullable(),
  changeSignals: z.array(z.enum(RULE_CHANGE_SIGNALS)),
  concept: z.string(),
  mainGroup: z.string().nullable(),
});
export type RuleComparison = z.infer<typeof ruleComparisonSchema>;

const comparisonSideSchema = z.strictObject({
  assessmentId: idSchema,
  name: z.string(),
  createdAt: z.string(),
  reportArtifactId: z.string().uuid(),
  reportDigest: sha256Schema,
  ruleSetVersionId: idSchema,
  ruleSetVersion: z.string(),
  ruleSetDigest: z.string(),
  legalSourceVersionId: idSchema,
  repositoryCommit: z.string(),
  repositorySetDigest: z.string().nullable(),
  scopeMode: z.string(),
  scopeRuleCount: z.number().int().nonnegative(),
});

const verdictCountsSchema = z.strictObject({
  compliant: z.number().int().nonnegative(),
  nonCompliant: z.number().int().nonnegative(),
  insufficientEvidence: z.number().int().nonnegative(),
});

export const assessmentComparisonSchema = z.strictObject({
  schemaVersion: z.literal(ASSESSMENT_COMPARISON_SCHEMA_VERSION),
  base: comparisonSideSchema,
  target: comparisonSideSchema,
  scope: z.strictObject({
    equivalent: z.boolean(),
    sameRuleSet: z.boolean(),
    onlyInBaseScope: z.array(idSchema),
    onlyInTargetScope: z.array(idSchema),
  }),
  summary: z.strictObject({
    /** Rules applicable and decided in BOTH assessments: the only basis for a percentage. */
    commonRuleCount: z.number().int().nonnegative(),
    base: verdictCountsSchema,
    target: verdictCountsSchema,
    improved: z.number().int().nonnegative(),
    regressed: z.number().int().nonnegative(),
    issueRemains: z.number().int().nonnegative(),
    newRules: z.number().int().nonnegative(),
    removedRules: z.number().int().nonnegative(),
    notComparable: z.number().int().nonnegative(),
  }),
  attribution: z.strictObject({
    factors: z.record(z.enum(CHANGE_FACTORS), z.enum(CHANGE_FACTOR_STATES)),
    changedFactors: z.array(z.enum(CHANGE_FACTORS)),
    unknownFactors: z.array(z.enum(CHANGE_FACTORS)),
    /** Only set when exactly one factor changed and none is unknown. Still a candidate, never a proof. */
    soleCandidate: z.enum(CHANGE_FACTORS).nullable(),
    causeEstablished: z.literal(false),
  }),
  lineage: z.strictObject({
    digest: sha256Schema,
    pendingReviewCount: z.number().int().nonnegative(),
  }),
  rules: z.array(ruleComparisonSchema),
  comparisonDigest: sha256Schema,
});
export type AssessmentComparison = z.infer<typeof assessmentComparisonSchema>;

export const assessmentHistorySchema = z.strictObject({
  rootAssessmentId: idSchema,
  nodes: z.array(
    z.strictObject({
      assessmentId: idSchema,
      name: z.string(),
      createdAt: z.string(),
      lifecycleState: z.string().nullable(),
      ruleSetVersion: z.string().nullable(),
      reportDigest: sha256Schema.nullable(),
    }),
  ),
  edges: z.array(
    z.strictObject({
      reassessmentId: idSchema,
      baseAssessmentId: idSchema,
      targetAssessmentId: idSchema,
      triggerType: z.string(),
      createdAt: z.string(),
    }),
  ),
});
export type AssessmentHistory = z.infer<typeof assessmentHistorySchema>;

export const ruleLineageEntrySchema = z.strictObject({
  sourceRuleId: z.string().nullable(),
  targetRuleId: z.string().nullable(),
  groupId: z.string().nullable(),
  relationship: z.enum(RULE_LINEAGE_RELATIONSHIPS),
  verificationState: z.enum(RULE_LINEAGE_VERIFICATION_STATES),
  evidence: z.record(z.string(), z.unknown()).nullable(),
});
export type RuleLineageEntry = z.infer<typeof ruleLineageEntrySchema>;

export const REVIEW_DECISIONS = { VERIFY: "VERIFY", REJECT: "REJECT" } as const;
export const ruleLineageReviewRequestSchema = z.strictObject({
  baseRuleSetVersionId: idSchema,
  /** Review applies to every pending edge of one group (or the single edge when groupId is null). */
  groupId: z.string().nullable(),
  edgeKey: z.string().nullable(),
  decision: z.enum(REVIEW_DECISIONS),
});
export type RuleLineageReviewRequest = z.infer<typeof ruleLineageReviewRequestSchema>;
```

Also export from `index.ts`.

- [ ] **Step 4: Run test, expect PASS; then `rtk pnpm run build:runtime-packages`.**
- [ ] **Step 5: Commit** — `git add packages/contracts && git commit -m "feat(contracts): assessment comparison and rule lineage contracts"`

---

### Task 2: Verdict transition (pure domain)

**Files:**
- Create: `apps/api/src/modules/assessment/domain/assessment-comparison/types.ts`, `rule-transition.ts`
- Test: `apps/api/src/modules/assessment/domain/assessment-comparison/rule-transition.spec.ts`

**Interfaces:**
- Consumes: Task 1 constants.
- Produces: `classifyVerdictTransition(previous: RuleComparisonVerdict, current: RuleComparisonVerdict): VerdictTransition` where `VerdictTransition = { transition: RuleTransition; detail: RuleTransitionDetail | null; applicabilityChange: RuleApplicabilityChange | null; notComparableReason: RuleNotComparableReason | null }`.

- [ ] **Step 1: Write `types.ts`** (shared by Tasks 2–8):

```ts
import type {
  ChangeFactor, RuleComparisonVerdict, RuleLineageRelationship, RuleLineageVerificationState,
} from "@lcsp/contracts/assessment-domain";

export interface RuleSnapshot {
  assessmentRuleId: string;
  assessmentRuleVersion: string;
  contentDigest: string;
  concept: string;
  mainGroup: string | null;
  /** Sorted. */
  legalRequirementIds: readonly string[];
  /** Sorted `documentId\u0000locator\u0000contentSha256` keys. */
  legalCitationKeys: readonly string[];
  inScope: boolean;
  /** NOT_RUN when the assessment holds no accepted decision for the rule. */
  verdict: RuleComparisonVerdict;
}

export interface AttributionSide {
  repositoryPin: string;               // repositorySetDigest ?? repositoryCommit
  legalSourceVersionId: string;
  ruleSetVersionId: string;
  ruleSetDigest: string;
  businessFactsDigest: string;
  models: readonly string[] | null;    // sorted "provider/model"; null = unknown
  rootAgentVersion: string | null;     // null = unknown
}

export interface ComparisonSnapshot {
  assessmentId: string;
  name: string;
  createdAt: string;
  reportArtifactId: string;
  reportDigest: string;
  ruleSetVersionId: string;
  ruleSetVersion: string;
  ruleSetDigest: string;
  legalSourceVersionId: string;
  repositoryCommit: string;
  repositorySetDigest: string | null;
  scopeMode: string;
  attribution: AttributionSide;
  rules: readonly RuleSnapshot[];
}

export interface LineageEdge {
  sourceRuleId: string | null;
  targetRuleId: string | null;
  groupId: string | null;
  relationship: RuleLineageRelationship;
  verificationState: RuleLineageVerificationState;
}

export const RULE_MATCH_KINDS = {
  PAIR: "PAIR",
  BASE_ONLY: "BASE_ONLY",
  TARGET_ONLY: "TARGET_ONLY",
  GROUP: "GROUP",
} as const;
export type RuleMatchKind = (typeof RULE_MATCH_KINDS)[keyof typeof RULE_MATCH_KINDS];

export type RuleMatch =
  | { kind: typeof RULE_MATCH_KINDS.PAIR; base: RuleSnapshot; target: RuleSnapshot; relationship: RuleLineageRelationship }
  | { kind: typeof RULE_MATCH_KINDS.BASE_ONLY; base: RuleSnapshot; relationship: RuleLineageRelationship }
  | { kind: typeof RULE_MATCH_KINDS.TARGET_ONLY; target: RuleSnapshot; relationship: RuleLineageRelationship }
  | {
      kind: typeof RULE_MATCH_KINDS.GROUP;
      groupId: string;
      base: readonly RuleSnapshot[];
      target: readonly RuleSnapshot[];
      relationship: RuleLineageRelationship;
      /** True when the group's edges are not admin/auto verified. */
      unverified: boolean;
    };

export type { ChangeFactor };
```

- [ ] **Step 2: Write the failing test** (`rule-transition.spec.ts`)

```ts
import { describe, expect, it } from "@jest/globals";
import {
  RULE_APPLICABILITY_CHANGES as AC, RULE_COMPARISON_VERDICTS as V,
  RULE_NOT_COMPARABLE_REASONS as NR, RULE_TRANSITIONS as T, RULE_TRANSITION_DETAILS as D,
} from "@lcsp/contracts/assessment-domain";
import { classifyVerdictTransition } from "./rule-transition.js";

const r = (transition: string, detail: string | null = null, applicabilityChange: string | null = null, notComparableReason: string | null = null) =>
  ({ transition, detail, applicabilityChange, notComparableReason });

describe("classifyVerdictTransition", () => {
  it.each([
    [V.NON_COMPLIANT, V.COMPLIANT, r(T.IMPROVED)],
    [V.COMPLIANT, V.NON_COMPLIANT, r(T.REGRESSED)],
    [V.NON_COMPLIANT, V.NON_COMPLIANT, r(T.UNCHANGED, D.ISSUE_REMAINS)],
    [V.COMPLIANT, V.COMPLIANT, r(T.UNCHANGED)],
    [V.INSUFFICIENT_EVIDENCE, V.COMPLIANT, r(T.IMPROVED, D.EVIDENCE_RESOLVED)],
    [V.COMPLIANT, V.INSUFFICIENT_EVIDENCE, r(T.REGRESSED, D.EVIDENCE_GAP)],
    [V.INSUFFICIENT_EVIDENCE, V.INSUFFICIENT_EVIDENCE, r(T.UNCHANGED)],
    [V.NOT_APPLICABLE, V.NOT_APPLICABLE, r(T.UNCHANGED)],
    [V.NOT_APPLICABLE, V.NON_COMPLIANT, r(T.NOT_COMPARABLE, null, AC.BECAME_APPLICABLE, NR.APPLICABILITY_CHANGED)],
    [V.COMPLIANT, V.NOT_APPLICABLE, r(T.NOT_COMPARABLE, null, AC.BECAME_NOT_APPLICABLE, NR.APPLICABILITY_CHANGED)],
    [V.NON_COMPLIANT, V.INSUFFICIENT_EVIDENCE, r(T.NOT_COMPARABLE, null, null, NR.UNCERTAIN_VERDICT_SHIFT)],
    [V.INSUFFICIENT_EVIDENCE, V.NON_COMPLIANT, r(T.NOT_COMPARABLE, null, null, NR.UNCERTAIN_VERDICT_SHIFT)],
    [V.NOT_RUN, V.COMPLIANT, r(T.NOT_COMPARABLE, null, null, NR.NOT_RUN_BASE)],
    [V.COMPLIANT, V.NOT_RUN, r(T.NOT_COMPARABLE, null, null, NR.NOT_RUN_TARGET)],
    [V.NOT_RUN, V.NOT_RUN, r(T.NOT_COMPARABLE, null, null, NR.NOT_RUN_BASE)],
  ])("%s -> %s", (previous, current, expected) => {
    expect(classifyVerdictTransition(previous, current)).toEqual(expected);
  });
});
```

- [ ] **Step 3: Run, expect FAIL** (module missing).
- [ ] **Step 4: Implement `rule-transition.ts`** (full JSDoc shown — this is the template for later functions):

```ts
import {
  RULE_APPLICABILITY_CHANGES as AC, RULE_COMPARISON_VERDICTS as V,
  RULE_NOT_COMPARABLE_REASONS as NR, RULE_TRANSITIONS as T, RULE_TRANSITION_DETAILS as D,
  type RuleApplicabilityChange, type RuleComparisonVerdict, type RuleNotComparableReason,
  type RuleTransition, type RuleTransitionDetail,
} from "@lcsp/contracts/assessment-domain";

export interface VerdictTransition {
  transition: RuleTransition;
  detail: RuleTransitionDetail | null;
  applicabilityChange: RuleApplicabilityChange | null;
  notComparableReason: RuleNotComparableReason | null;
}

const result = (
  transition: RuleTransition,
  extra: Partial<Omit<VerdictTransition, "transition">> = {},
): VerdictTransition => ({
  transition, detail: null, applicabilityChange: null, notComparableReason: null, ...extra,
});

/**
 * Business purpose: Say whether one rule got better, worse or stayed the same between two assessments,
 * without ever turning "not checked" or "no longer applies" into a compliance claim.
 * Business rules:
 * - A rule with no accepted decision (NOT_RUN) on either side is never compared.
 * - A change between NOT_APPLICABLE and an applicable verdict is an applicability change, reported separately;
 *   it is neither an improvement nor a regression.
 * - NON_COMPLIANT <-> INSUFFICIENT_EVIDENCE is uncertain: the finding moved from "known bad" to "unknown" or back.
 * - Only COMPLIANT/NON_COMPLIANT/INSUFFICIENT_EVIDENCE pairs yield IMPROVED, REGRESSED or UNCHANGED.
 * Execution flow:
 * 1. Reject NOT_RUN sides. 2. Handle applicability changes. 3. Same verdict -> UNCHANGED (flag a remaining issue).
 * 4. Apply the improvement/regression table; anything else is an uncertain shift.
 * Failure cases:
 * - None thrown; unmatched combinations return NOT_COMPARABLE with a reason.
 * Side effects:
 * - Pure calculation; reads and writes nothing.
 */
export function classifyVerdictTransition(
  previous: RuleComparisonVerdict,
  current: RuleComparisonVerdict,
): VerdictTransition {
  if (previous === V.NOT_RUN) return result(T.NOT_COMPARABLE, { notComparableReason: NR.NOT_RUN_BASE });
  if (current === V.NOT_RUN) return result(T.NOT_COMPARABLE, { notComparableReason: NR.NOT_RUN_TARGET });
  if (previous === V.NOT_APPLICABLE && current === V.NOT_APPLICABLE) return result(T.UNCHANGED);
  if (previous === V.NOT_APPLICABLE) {
    return result(T.NOT_COMPARABLE, { applicabilityChange: AC.BECAME_APPLICABLE, notComparableReason: NR.APPLICABILITY_CHANGED });
  }
  if (current === V.NOT_APPLICABLE) {
    return result(T.NOT_COMPARABLE, { applicabilityChange: AC.BECAME_NOT_APPLICABLE, notComparableReason: NR.APPLICABILITY_CHANGED });
  }
  if (previous === current) {
    return result(T.UNCHANGED, previous === V.NON_COMPLIANT ? { detail: D.ISSUE_REMAINS } : {});
  }
  if (current === V.COMPLIANT) {
    return result(T.IMPROVED, previous === V.INSUFFICIENT_EVIDENCE ? { detail: D.EVIDENCE_RESOLVED } : {});
  }
  if (previous === V.COMPLIANT) {
    return result(T.REGRESSED, current === V.INSUFFICIENT_EVIDENCE ? { detail: D.EVIDENCE_GAP } : {});
  }
  return result(T.NOT_COMPARABLE, { notComparableReason: NR.UNCERTAIN_VERDICT_SHIFT });
}
```

- [ ] **Step 5: Run, expect PASS. Commit** — `feat(assessment): classify rule verdict transitions`

---

### Task 3: Change attribution (pure domain)

**Files:**
- Create: `apps/api/src/modules/assessment/domain/assessment-comparison/change-attribution.ts`
- Test: `.../change-attribution.spec.ts`

**Interfaces:**
- Consumes: `AttributionSide` (Task 2 `types.ts`).
- Produces: `attributeChanges(base: AttributionSide, target: AttributionSide): ChangeAttribution` with `ChangeAttribution = { factors: Record<ChangeFactor, ChangeFactorState>; changedFactors: ChangeFactor[]; unknownFactors: ChangeFactor[]; soleCandidate: ChangeFactor | null; causeEstablished: false }`.

- [ ] **Step 1: Failing test**

```ts
import { describe, expect, it } from "@jest/globals";
import { CHANGE_FACTORS as F, CHANGE_FACTOR_STATES as S } from "@lcsp/contracts/assessment-domain";
import { attributeChanges } from "./change-attribution.js";
import type { AttributionSide } from "./types.js";

const side = (over: Partial<AttributionSide> = {}): AttributionSide => ({
  repositoryPin: "c1", legalSourceVersionId: "ls1", ruleSetVersionId: "rs1", ruleSetDigest: "d1",
  businessFactsDigest: "f1", models: ["p/m1"], rootAgentVersion: "v1", ...over,
});

describe("attributeChanges", () => {
  it("names a sole candidate only when exactly one factor changed and none is unknown", () => {
    const a = attributeChanges(side(), side({ repositoryPin: "c2" }));
    expect(a.factors[F.REPOSITORY]).toBe(S.CHANGED);
    expect(a.soleCandidate).toBe(F.REPOSITORY);
    expect(a.changedFactors).toEqual([F.REPOSITORY]);
    expect(a.causeEstablished).toBe(false);
  });
  it("names no sole candidate when repository and model both changed", () => {
    const a = attributeChanges(side(), side({ repositoryPin: "c2", models: ["p/m2"] }));
    expect(a.changedFactors).toEqual([F.REPOSITORY, F.MODEL]);
    expect(a.soleCandidate).toBeNull();
  });
  it("marks model and instruction UNKNOWN when either side lacks data, and withholds a sole candidate", () => {
    const a = attributeChanges(side({ models: null, rootAgentVersion: null }), side({ repositoryPin: "c2" }));
    expect(a.factors[F.MODEL]).toBe(S.UNKNOWN);
    expect(a.factors[F.INSTRUCTION]).toBe(S.UNKNOWN);
    expect(a.unknownFactors).toEqual([F.MODEL, F.INSTRUCTION]);
    expect(a.soleCandidate).toBeNull();
  });
  it("treats rule set as changed when version or digest differs", () => {
    expect(attributeChanges(side(), side({ ruleSetDigest: "d2" })).factors[F.RULE_SET]).toBe(S.CHANGED);
    expect(attributeChanges(side(), side({ ruleSetVersionId: "rs2" })).factors[F.RULE_SET]).toBe(S.CHANGED);
  });
  it("reports all UNCHANGED when nothing differs", () => {
    const a = attributeChanges(side(), side());
    expect(a.changedFactors).toEqual([]);
    expect(a.soleCandidate).toBeNull();
  });
});
```

- [ ] **Step 2: Run, FAIL. Step 3: Implement**

```ts
import {
  CHANGE_FACTORS as F, CHANGE_FACTOR_STATES as S,
  type ChangeFactor, type ChangeFactorState,
} from "@lcsp/contracts/assessment-domain";
import type { AttributionSide } from "./types.js";

export interface ChangeAttribution {
  factors: Record<ChangeFactor, ChangeFactorState>;
  changedFactors: ChangeFactor[];
  unknownFactors: ChangeFactor[];
  soleCandidate: ChangeFactor | null;
  causeEstablished: false;
}

const same = (a: string, b: string): ChangeFactorState => (a === b ? S.UNCHANGED : S.CHANGED);
const sameKnown = (a: string | null, b: string | null): ChangeFactorState =>
  a === null || b === null ? S.UNKNOWN : same(a, b);

/**
 * Business purpose: List the factors that differ between two assessments and may explain a changed result,
 * without claiming that any of them caused it.
 * Business rules:
 * - Only observed differences are listed; the system never reports a cause as established.
 * - Model and instruction are UNKNOWN when either side has no recorded value (older assessments).
 * - A single candidate is named only when exactly one factor changed and no factor is UNKNOWN, because an
 *   unknown factor could equally explain the change.
 * Execution flow:
 * 1. Compare each factor's recorded value. 2. Collect changed and unknown factors in a fixed order.
 * 3. Name a sole candidate only under the rule above.
 * Failure cases:
 * - None thrown.
 * Side effects:
 * - Pure calculation.
 */
export function attributeChanges(base: AttributionSide, target: AttributionSide): ChangeAttribution {
  const factors: Record<ChangeFactor, ChangeFactorState> = {
    [F.REPOSITORY]: same(base.repositoryPin, target.repositoryPin),
    [F.LEGAL_SOURCE]: same(base.legalSourceVersionId, target.legalSourceVersionId),
    [F.RULE_SET]:
      base.ruleSetVersionId === target.ruleSetVersionId && base.ruleSetDigest === target.ruleSetDigest
        ? S.UNCHANGED : S.CHANGED,
    [F.BUSINESS_FACTS]: same(base.businessFactsDigest, target.businessFactsDigest),
    [F.MODEL]: sameKnown(base.models?.join("|") ?? null, target.models?.join("|") ?? null),
    [F.INSTRUCTION]: sameKnown(base.rootAgentVersion, target.rootAgentVersion),
  };
  const order = Object.values(F);
  const changedFactors = order.filter((f) => factors[f] === S.CHANGED);
  const unknownFactors = order.filter((f) => factors[f] === S.UNKNOWN);
  const soleCandidate = changedFactors.length === 1 && unknownFactors.length === 0 ? changedFactors[0]! : null;
  return { factors, changedFactors, unknownFactors, soleCandidate, causeEstablished: false };
}
```

- [ ] **Step 4: PASS. Step 5: Commit** — `feat(assessment): attribute comparison changes to candidate factors`

---

### Task 4: Rule lineage derivation (pure domain, compliance-rule-set)

**Files:**
- Create: `apps/api/src/modules/compliance-rule-set/domain/assessment-rule-lineage.ts`
- Test: `apps/api/src/modules/compliance-rule-set/domain/assessment-rule-lineage.spec.ts`

**Interfaces:**
- Consumes: Task 1 constants.
- Produces:
  - `interface RuleLineageInput { assessmentRuleId: string; assessmentRuleVersion: string; contentDigest: string; legalRequirementIds: readonly string[]; citationKeys: readonly string[] }` (citation key = `documentId\u0000locator`, wording-independent so amended text still overlaps)
  - `interface RuleLineageDraft { sourceRuleId: string | null; targetRuleId: string | null; edgeKey: string; groupId: string | null; relationship: RuleLineageRelationship; verificationState: RuleLineageVerificationState; evidence: Record<string, unknown> }`
  - `buildRuleLineage(source: readonly RuleLineageInput[], target: readonly RuleLineageInput[]): RuleLineageDraft[]`
  - `edgeKeyOf(sourceRuleId: string | null, targetRuleId: string | null): string` (`"<s>→<t>"`, empty string for null)

- [ ] **Step 1: Failing test**

```ts
import { describe, expect, it } from "@jest/globals";
import { RULE_LINEAGE_RELATIONSHIPS as REL, RULE_LINEAGE_VERIFICATION_STATES as VS } from "@lcsp/contracts/assessment-domain";
import { buildRuleLineage, type RuleLineageInput } from "./assessment-rule-lineage.js";

const rule = (id: string, over: Partial<RuleLineageInput> = {}): RuleLineageInput => ({
  assessmentRuleId: id, assessmentRuleVersion: "1", contentDigest: `d-${id}`,
  legalRequirementIds: [`req-${id}`], citationKeys: [`doc\u0000${id}`], ...over,
});
const by = (drafts: ReturnType<typeof buildRuleLineage>, s: string | null, t: string | null) =>
  drafts.find((d) => d.sourceRuleId === s && d.targetRuleId === t);

describe("buildRuleLineage", () => {
  it("links identical ids as UNCHANGED and AUTO_VERIFIED", () => {
    const d = buildRuleLineage([rule("A")], [rule("A")]);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ relationship: REL.UNCHANGED, verificationState: VS.AUTO_VERIFIED });
  });
  it("flags a same-id rule whose version or digest differs as MODIFIED", () => {
    const d = buildRuleLineage([rule("A")], [rule("A", { contentDigest: "other" })]);
    expect(d[0]!.relationship).toBe(REL.MODIFIED);
  });
  it("proposes REPLACED (pending review) for one orphan on each side sharing a legal requirement", () => {
    const d = buildRuleLineage(
      [rule("OLD", { legalRequirementIds: ["q1"] })],
      [rule("NEW", { legalRequirementIds: ["q1"] })],
    );
    expect(by(d, "OLD", "NEW")).toMatchObject({ relationship: REL.REPLACED, verificationState: VS.PENDING_ADMIN_REVIEW });
  });
  it("proposes SPLIT for one source overlapping two targets, one shared groupId", () => {
    const d = buildRuleLineage(
      [rule("S", { legalRequirementIds: ["q1", "q2"] })],
      [rule("T1", { legalRequirementIds: ["q1"] }), rule("T2", { legalRequirementIds: ["q2"] })],
    );
    expect(d.every((x) => x.relationship === REL.SPLIT && x.verificationState === VS.PENDING_ADMIN_REVIEW)).toBe(true);
    expect(new Set(d.map((x) => x.groupId)).size).toBe(1);
    expect(d).toHaveLength(2);
  });
  it("proposes MERGED for two sources overlapping one target", () => {
    const d = buildRuleLineage(
      [rule("S1", { legalRequirementIds: ["q1"] }), rule("S2", { legalRequirementIds: ["q2"] })],
      [rule("T", { legalRequirementIds: ["q1", "q2"] })],
    );
    expect(d.every((x) => x.relationship === REL.MERGED)).toBe(true);
  });
  it("marks an orphan with no shared requirement or citation REMOVED/NEW, auto-verified with its basis", () => {
    const d = buildRuleLineage([rule("GONE")], [rule("FRESH")]);
    expect(by(d, "GONE", null)).toMatchObject({ relationship: REL.REMOVED, verificationState: VS.AUTO_VERIFIED });
    expect(by(d, null, "FRESH")).toMatchObject({ relationship: REL.NEW, verificationState: VS.AUTO_VERIFIED });
    expect(by(d, "GONE", null)!.evidence).toMatchObject({ basis: "NO_SHARED_LEGAL_REQUIREMENT" });
  });
  it("overlaps through a shared citation even when requirement ids differ", () => {
    const d = buildRuleLineage(
      [rule("OLD", { legalRequirementIds: ["a"], citationKeys: ["doc\u0000Art5"] })],
      [rule("NEW", { legalRequirementIds: ["b"], citationKeys: ["doc\u0000Art5"] })],
    );
    expect(by(d, "OLD", "NEW")!.relationship).toBe(REL.REPLACED);
  });
  it("never matches by concept text or position", () => {
    const d = buildRuleLineage(
      [rule("A", { legalRequirementIds: ["x"], citationKeys: ["c1"] })],
      [rule("B", { legalRequirementIds: ["y"], citationKeys: ["c2"] })],
    );
    expect(d.map((x) => x.relationship).sort()).toEqual([REL.NEW, REL.REMOVED].sort());
  });
  it("is deterministic regardless of input order", () => {
    const s = [rule("S1", { legalRequirementIds: ["q1"] }), rule("S2", { legalRequirementIds: ["q2"] })];
    const t = [rule("T", { legalRequirementIds: ["q1", "q2"] })];
    expect(buildRuleLineage(s, t)).toEqual(buildRuleLineage([...s].reverse(), t));
  });
});
```

- [ ] **Step 2: FAIL. Step 3: Implement**

```ts
import { createHash } from "node:crypto";
import {
  RULE_LINEAGE_RELATIONSHIPS as REL, RULE_LINEAGE_VERIFICATION_STATES as VS,
  type RuleLineageRelationship, type RuleLineageVerificationState,
} from "@lcsp/contracts/assessment-domain";

export interface RuleLineageInput {
  assessmentRuleId: string;
  assessmentRuleVersion: string;
  contentDigest: string;
  legalRequirementIds: readonly string[];
  citationKeys: readonly string[];
}
export interface RuleLineageDraft {
  sourceRuleId: string | null;
  targetRuleId: string | null;
  edgeKey: string;
  groupId: string | null;
  relationship: RuleLineageRelationship;
  verificationState: RuleLineageVerificationState;
  evidence: Record<string, unknown>;
}

export const edgeKeyOf = (s: string | null, t: string | null) => `${s ?? ""}→${t ?? ""}`;
const groupIdOf = (ids: readonly string[]) =>
  createHash("sha256").update([...ids].sort().join("\u0000")).digest("hex").slice(0, 16);
const overlaps = (a: RuleLineageInput, b: RuleLineageInput) => ({
  requirements: a.legalRequirementIds.filter((x) => b.legalRequirementIds.includes(x)),
  citations: a.citationKeys.filter((x) => b.citationKeys.includes(x)),
});

/**
 * Business purpose: Work out how each Assessment Rule of one Rule Set version relates to the next version's rules,
 * so an obligation can be followed across legal updates even when its rule id changed.
 * Business rules:
 * - Rules with the same assessmentRuleId are the same obligation (carry-forward keeps the id): UNCHANGED, or
 *   MODIFIED when the version or content digest differs. These are provable and AUTO_VERIFIED.
 * - Rules whose id exists on one side only are matched ONLY through shared legal requirement ids or shared
 *   source citations (document + locator). Never by concept text, name or position.
 * - Any such inferred match (REPLACED, SPLIT, MERGED) is PENDING_ADMIN_REVIEW; an orphan with no shared
 *   requirement or citation is REMOVED/NEW and AUTO_VERIFIED, with the basis recorded.
 * - Output depends only on the two inputs, never on their order.
 * Execution flow:
 * 1. Match identical ids. 2. Build an overlap graph over the remaining source/target rules.
 * 3. For each connected component: 1:1 -> REPLACED, 1:n -> SPLIT, n:1 or n:m -> MERGED, source-only -> REMOVED,
 *    target-only -> NEW. 4. Emit one draft per edge with a stable group id for multi-rule components.
 * Failure cases:
 * - None thrown; duplicate ids within one side are the caller's integrity defect (the loader rejects them).
 * Side effects:
 * - Pure calculation.
 */
export function buildRuleLineage(
  source: readonly RuleLineageInput[],
  target: readonly RuleLineageInput[],
): RuleLineageDraft[] {
  const drafts: RuleLineageDraft[] = [];
  const targetById = new Map(target.map((r) => [r.assessmentRuleId, r]));
  const sourceById = new Map(source.map((r) => [r.assessmentRuleId, r]));
  for (const s of [...source].sort((a, b) => a.assessmentRuleId.localeCompare(b.assessmentRuleId))) {
    const t = targetById.get(s.assessmentRuleId);
    if (!t) continue;
    const changed = s.assessmentRuleVersion !== t.assessmentRuleVersion || s.contentDigest !== t.contentDigest;
    drafts.push({
      sourceRuleId: s.assessmentRuleId, targetRuleId: t.assessmentRuleId,
      edgeKey: edgeKeyOf(s.assessmentRuleId, t.assessmentRuleId), groupId: null,
      relationship: changed ? REL.MODIFIED : REL.UNCHANGED, verificationState: VS.AUTO_VERIFIED,
      evidence: {
        basis: "EXACT_RULE_ID",
        versionChanged: s.assessmentRuleVersion !== t.assessmentRuleVersion,
        contentDigestChanged: s.contentDigest !== t.contentDigest,
      },
    });
  }
  const sOrphans = source.filter((r) => !targetById.has(r.assessmentRuleId))
    .sort((a, b) => a.assessmentRuleId.localeCompare(b.assessmentRuleId));
  const tOrphans = target.filter((r) => !sourceById.has(r.assessmentRuleId))
    .sort((a, b) => a.assessmentRuleId.localeCompare(b.assessmentRuleId));

  // Union-find over `s:<id>` / `t:<id>` nodes.
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    if (!parent.has(x)) parent.set(x, x);
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(x, root);
    return root;
  };
  const union = (a: string, b: string) => parent.set(find(a), find(b));
  for (const s of sOrphans) find(`s:${s.assessmentRuleId}`);
  for (const t of tOrphans) find(`t:${t.assessmentRuleId}`);
  const edges: Array<{ s: RuleLineageInput; t: RuleLineageInput; ov: ReturnType<typeof overlaps> }> = [];
  for (const s of sOrphans) {
    for (const t of tOrphans) {
      const ov = overlaps(s, t);
      if (ov.requirements.length > 0 || ov.citations.length > 0) {
        edges.push({ s, t, ov });
        union(`s:${s.assessmentRuleId}`, `t:${t.assessmentRuleId}`);
      }
    }
  }
  const components = new Map<string, { s: RuleLineageInput[]; t: RuleLineageInput[] }>();
  for (const s of sOrphans) {
    const c = components.get(find(`s:${s.assessmentRuleId}`)) ?? { s: [], t: [] };
    c.s.push(s); components.set(find(`s:${s.assessmentRuleId}`), c);
  }
  for (const t of tOrphans) {
    const c = components.get(find(`t:${t.assessmentRuleId}`)) ?? { s: [], t: [] };
    c.t.push(t); components.set(find(`t:${t.assessmentRuleId}`), c);
  }
  for (const c of components.values()) {
    if (c.t.length === 0) {
      for (const s of c.s) drafts.push(orphan(s.assessmentRuleId, null, REL.REMOVED));
    } else if (c.s.length === 0) {
      for (const t of c.t) drafts.push(orphan(null, t.assessmentRuleId, REL.NEW));
    } else {
      const relationship =
        c.s.length === 1 && c.t.length === 1 ? REL.REPLACED : c.s.length === 1 ? REL.SPLIT : REL.MERGED;
      const groupId = groupIdOf([...c.s.map((r) => `s:${r.assessmentRuleId}`), ...c.t.map((r) => `t:${r.assessmentRuleId}`)]);
      for (const e of edges.filter((x) => c.s.includes(x.s) && c.t.includes(x.t))) {
        drafts.push({
          sourceRuleId: e.s.assessmentRuleId, targetRuleId: e.t.assessmentRuleId,
          edgeKey: edgeKeyOf(e.s.assessmentRuleId, e.t.assessmentRuleId),
          groupId: relationship === REL.REPLACED ? null : groupId, relationship,
          verificationState: VS.PENDING_ADMIN_REVIEW,
          evidence: {
            basis: "SHARED_LEGAL_BASIS", sharedLegalRequirementIds: e.ov.requirements,
            sharedCitationCount: e.ov.citations.length, manyToMany: c.s.length > 1 && c.t.length > 1,
          },
        });
      }
    }
  }
  return drafts.sort((a, b) => a.edgeKey.localeCompare(b.edgeKey));
}

function orphan(s: string | null, t: string | null, relationship: RuleLineageRelationship): RuleLineageDraft {
  return {
    sourceRuleId: s, targetRuleId: t, edgeKey: edgeKeyOf(s, t), groupId: null, relationship,
    verificationState: VS.AUTO_VERIFIED, evidence: { basis: "NO_SHARED_LEGAL_REQUIREMENT" },
  };
}
```

- [ ] **Step 4: PASS. Step 5: Commit** — `feat(compliance-rule-set): derive assessment rule lineage between rule sets`

---

### Task 5: Rule matching and per-rule comparison (pure domain)

**Files:**
- Create: `.../domain/assessment-comparison/rule-matching.ts`, `rule-comparison.ts`, `comparison-digest.ts`
- Test: `rule-matching.spec.ts`, `rule-comparison.spec.ts`, `comparison-digest.spec.ts`

**Interfaces:**
- Consumes: `RuleSnapshot`, `LineageEdge`, `RuleMatch`, `RULE_MATCH_KINDS`, `ComparisonSnapshot` (Task 2), `classifyVerdictTransition` (Task 2).
- Produces:
  - `matchRules(input: { base: readonly RuleSnapshot[]; target: readonly RuleSnapshot[]; edges: readonly LineageEdge[] }): RuleMatch[]`
  - `compareMatchedRules(matches: readonly RuleMatch[]): RuleComparison[]`
  - `summarizeComparison(rules: readonly RuleComparison[]): AssessmentComparison["summary"]`
  - `computeScopeDifference(matches: readonly RuleMatch[], baseScopeMode: string, targetScopeMode: string, sameRuleSet: boolean): AssessmentComparison["scope"]`
  - `computeComparisonDigest(input: { baseReportDigest: string; targetReportDigest: string; lineageDigest: string }): string`, `COMPARISON_ENGINE_VERSION`
  - `computeLineageDigest(edges: readonly LineageEdge[]): string`

- [ ] **Step 1: Failing `rule-matching.spec.ts`**

```ts
import { describe, expect, it } from "@jest/globals";
import {
  RULE_COMPARISON_VERDICTS as V, RULE_LINEAGE_RELATIONSHIPS as REL, RULE_LINEAGE_VERIFICATION_STATES as VS,
} from "@lcsp/contracts/assessment-domain";
import { matchRules } from "./rule-matching.js";
import { RULE_MATCH_KINDS as K, type LineageEdge, type RuleSnapshot } from "./types.js";

const snap = (id: string, over: Partial<RuleSnapshot> = {}): RuleSnapshot => ({
  assessmentRuleId: id, assessmentRuleVersion: "1", contentDigest: `d-${id}`, concept: id, mainGroup: null,
  legalRequirementIds: [], legalCitationKeys: [], inScope: true, verdict: V.COMPLIANT, ...over,
});
const edge = (s: string | null, t: string | null, relationship: LineageEdge["relationship"],
  verificationState: LineageEdge["verificationState"], groupId: string | null = null): LineageEdge =>
  ({ sourceRuleId: s, targetRuleId: t, relationship, verificationState, groupId });

describe("matchRules", () => {
  it("matches identical ids exactly with no lineage needed (same rule set)", () => {
    const m = matchRules({ base: [snap("A"), snap("B")], target: [snap("A"), snap("B")], edges: [] });
    expect(m.map((x) => x.kind)).toEqual([K.PAIR, K.PAIR]);
    expect(m.every((x) => x.relationship === REL.UNCHANGED)).toBe(true);
  });
  it("marks a same-id rule with a changed digest MODIFIED", () => {
    const m = matchRules({ base: [snap("A")], target: [snap("A", { contentDigest: "x" })], edges: [] });
    expect(m[0]).toMatchObject({ kind: K.PAIR, relationship: REL.MODIFIED });
  });
  it("pairs a renamed rule only through a VERIFIED lineage edge", () => {
    const m = matchRules({
      base: [snap("OLD")], target: [snap("NEW")],
      edges: [edge("OLD", "NEW", REL.REPLACED, VS.ADMIN_VERIFIED)],
    });
    expect(m).toEqual([expect.objectContaining({ kind: K.PAIR, relationship: REL.REPLACED })]);
  });
  it("does NOT pair a renamed rule through a PENDING edge; it becomes an unverified group", () => {
    const m = matchRules({
      base: [snap("OLD")], target: [snap("NEW")],
      edges: [edge("OLD", "NEW", REL.REPLACED, VS.PENDING_ADMIN_REVIEW)],
    });
    expect(m).toEqual([expect.objectContaining({ kind: K.GROUP, unverified: true })]);
  });
  it("ignores ADMIN_REJECTED edges and falls back to REMOVED + NEW", () => {
    const m = matchRules({
      base: [snap("OLD")], target: [snap("NEW")],
      edges: [edge("OLD", "NEW", REL.REPLACED, VS.ADMIN_REJECTED)],
    });
    expect(m.map((x) => x.kind).sort()).toEqual([K.BASE_ONLY, K.TARGET_ONLY].sort());
  });
  it("returns a SPLIT as one GROUP, never a 1:1 pair", () => {
    const m = matchRules({
      base: [snap("S")], target: [snap("T1"), snap("T2")],
      edges: [
        edge("S", "T1", REL.SPLIT, VS.ADMIN_VERIFIED, "g"),
        edge("S", "T2", REL.SPLIT, VS.ADMIN_VERIFIED, "g"),
      ],
    });
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ kind: K.GROUP, relationship: REL.SPLIT, unverified: false });
  });
  it("falls back to REMOVED and NEW for orphans with no edges", () => {
    const m = matchRules({ base: [snap("A")], target: [snap("B")], edges: [] });
    expect(m).toEqual([
      expect.objectContaining({ kind: K.BASE_ONLY, relationship: REL.REMOVED }),
      expect.objectContaining({ kind: K.TARGET_ONLY, relationship: REL.NEW }),
    ]);
  });
});
```

- [ ] **Step 2: FAIL. Step 3: Implement `rule-matching.ts`**

```ts
import {
  RULE_LINEAGE_RELATIONSHIPS as REL, RULE_LINEAGE_VERIFICATION_STATES as VS,
} from "@lcsp/contracts/assessment-domain";
import { RULE_MATCH_KINDS as K, type LineageEdge, type RuleMatch, type RuleSnapshot } from "./types.js";

const TRUSTED: ReadonlySet<string> = new Set([VS.AUTO_VERIFIED, VS.ADMIN_VERIFIED]);

/**
 * Business purpose: Decide which rule in the earlier assessment is the same obligation as which rule in the later
 * one, so a verdict is only ever compared with its true counterpart.
 * Business rules:
 * - Identical assessmentRuleId is the same obligation (UNCHANGED, or MODIFIED when version/content differ).
 * - A renamed rule pairs only through a trusted lineage edge (AUTO_VERIFIED or ADMIN_VERIFIED).
 * - SPLIT, MERGED and unverified (PENDING) lineage are returned as groups and never as one-to-one pairs.
 * - ADMIN_REJECTED edges are ignored. Unmatched rules are REMOVED (base only) or NEW (target only).
 * - Matching never uses rule text, names or order.
 * Execution flow:
 * 1. Pair exact ids. 2. Resolve the remaining rules through lineage edges: trusted 1:1 -> pair; trusted group or
 *    any pending edge -> group; trusted REMOVED/NEW -> single-sided. 3. Everything left is REMOVED/NEW.
 * Failure cases:
 * - None thrown.
 * Side effects:
 * - Pure calculation.
 */
export function matchRules(input: {
  base: readonly RuleSnapshot[];
  target: readonly RuleSnapshot[];
  edges: readonly LineageEdge[];
}): RuleMatch[] {
  const matches: RuleMatch[] = [];
  const baseById = new Map(input.base.map((r) => [r.assessmentRuleId, r]));
  const targetById = new Map(input.target.map((r) => [r.assessmentRuleId, r]));
  const usedBase = new Set<string>();
  const usedTarget = new Set<string>();

  for (const b of input.base) {
    const t = targetById.get(b.assessmentRuleId);
    if (!t) continue;
    usedBase.add(b.assessmentRuleId); usedTarget.add(t.assessmentRuleId);
    const modified = b.assessmentRuleVersion !== t.assessmentRuleVersion || b.contentDigest !== t.contentDigest;
    matches.push({ kind: K.PAIR, base: b, target: t, relationship: modified ? REL.MODIFIED : REL.UNCHANGED });
  }

  const live = input.edges.filter(
    (e) => e.verificationState !== VS.ADMIN_REJECTED && e.relationship !== REL.UNCHANGED && e.relationship !== REL.MODIFIED,
  );
  const grouped = new Map<string, LineageEdge[]>();
  const singles: LineageEdge[] = [];
  for (const e of live) {
    if (e.groupId) grouped.set(e.groupId, [...(grouped.get(e.groupId) ?? []), e]);
    else singles.push(e);
  }
  const consume = (ids: Array<string | null>, side: Set<string>) => ids.forEach((id) => id && side.add(id));

  for (const [groupId, edges] of [...grouped].sort(([a], [b]) => a.localeCompare(b))) {
    const baseIds = [...new Set(edges.map((e) => e.sourceRuleId).filter((x): x is string => !!x))];
    const targetIds = [...new Set(edges.map((e) => e.targetRuleId).filter((x): x is string => !!x))];
    if (baseIds.some((id) => usedBase.has(id) || !baseById.has(id)) || targetIds.some((id) => usedTarget.has(id) || !targetById.has(id))) continue;
    consume(baseIds, usedBase); consume(targetIds, usedTarget);
    matches.push({
      kind: K.GROUP, groupId, relationship: edges[0]!.relationship,
      base: baseIds.map((id) => baseById.get(id)!), target: targetIds.map((id) => targetById.get(id)!),
      unverified: !edges.every((e) => TRUSTED.has(e.verificationState)),
    });
  }
  for (const e of singles) {
    const b = e.sourceRuleId ? baseById.get(e.sourceRuleId) : undefined;
    const t = e.targetRuleId ? targetById.get(e.targetRuleId) : undefined;
    if ((e.sourceRuleId && (!b || usedBase.has(e.sourceRuleId))) || (e.targetRuleId && (!t || usedTarget.has(e.targetRuleId)))) continue;
    const trusted = TRUSTED.has(e.verificationState);
    if (b && t) {
      usedBase.add(b.assessmentRuleId); usedTarget.add(t.assessmentRuleId);
      matches.push(
        trusted
          ? { kind: K.PAIR, base: b, target: t, relationship: e.relationship }
          : { kind: K.GROUP, groupId: `${b.assessmentRuleId}→${t.assessmentRuleId}`, relationship: e.relationship, base: [b], target: [t], unverified: true },
      );
    } else if (b && trusted) {
      usedBase.add(b.assessmentRuleId); matches.push({ kind: K.BASE_ONLY, base: b, relationship: REL.REMOVED });
    } else if (t && trusted) {
      usedTarget.add(t.assessmentRuleId); matches.push({ kind: K.TARGET_ONLY, target: t, relationship: REL.NEW });
    }
  }
  for (const b of input.base) if (!usedBase.has(b.assessmentRuleId)) matches.push({ kind: K.BASE_ONLY, base: b, relationship: REL.REMOVED });
  for (const t of input.target) if (!usedTarget.has(t.assessmentRuleId)) matches.push({ kind: K.TARGET_ONLY, target: t, relationship: REL.NEW });
  return matches;
}
```

- [ ] **Step 4: PASS.** Run `rtk pnpm --dir apps/api exec ... rule-matching.spec.ts`.

- [ ] **Step 5: Failing `rule-comparison.spec.ts`**

```ts
import { describe, expect, it } from "@jest/globals";
import {
  RULE_CHANGE_SIGNALS as SIG, RULE_COMPARISON_VERDICTS as V, RULE_LINEAGE_RELATIONSHIPS as REL,
  RULE_NOT_COMPARABLE_REASONS as NR, RULE_TRANSITIONS as T,
} from "@lcsp/contracts/assessment-domain";
import { compareMatchedRules, computeScopeDifference, summarizeComparison } from "./rule-comparison.js";
import { RULE_MATCH_KINDS as K, type RuleMatch, type RuleSnapshot } from "./types.js";

const snap = (id: string, verdict: RuleSnapshot["verdict"], over: Partial<RuleSnapshot> = {}): RuleSnapshot => ({
  assessmentRuleId: id, assessmentRuleVersion: "1", contentDigest: `d-${id}`, concept: id, mainGroup: "G1",
  legalRequirementIds: ["q"], legalCitationKeys: ["c"], inScope: true, verdict, ...over,
});
const pair = (b: RuleSnapshot, t: RuleSnapshot, relationship: RuleMatch["relationship"] = REL.UNCHANGED): RuleMatch =>
  ({ kind: K.PAIR, base: b, target: t, relationship });

describe("compareMatchedRules", () => {
  it("classifies pairs and carries ids, verdicts and concept", () => {
    const [r] = compareMatchedRules([pair(snap("A", V.NON_COMPLIANT), snap("A", V.COMPLIANT))]);
    expect(r).toMatchObject({ previousRuleId: "A", currentRuleId: "A", transition: T.IMPROVED, concept: "A" });
  });
  it("emits per-rule proven signals for a modified rule", () => {
    const [r] = compareMatchedRules([pair(
      snap("A", V.COMPLIANT),
      snap("A", V.COMPLIANT, { assessmentRuleVersion: "2", contentDigest: "z", legalRequirementIds: ["q2"], legalCitationKeys: ["c2"] }),
      REL.MODIFIED,
    )]);
    expect(r!.changeSignals).toEqual([
      SIG.RULE_VERSION_CHANGED, SIG.RULE_CONTENT_CHANGED, SIG.LEGAL_REQUIREMENTS_CHANGED, SIG.LEGAL_CITATIONS_CHANGED,
    ]);
  });
  it("flags REPLACED_VIA_LINEAGE on a renamed pair", () => {
    const [r] = compareMatchedRules([pair(snap("OLD", V.COMPLIANT), snap("NEW", V.COMPLIANT), REL.REPLACED)]);
    expect(r!.changeSignals).toContain(SIG.REPLACED_VIA_LINEAGE);
  });
  it("never one-to-one compares a split: every member is NOT_COMPARABLE with the group id", () => {
    const rows = compareMatchedRules([{
      kind: K.GROUP, groupId: "g", relationship: REL.SPLIT, unverified: false,
      base: [snap("S", V.COMPLIANT)], target: [snap("T1", V.COMPLIANT), snap("T2", V.NON_COMPLIANT)],
    }]);
    expect(rows).toHaveLength(3);
    expect(rows.every((x) => x.transition === T.NOT_COMPARABLE && x.lineageGroupId === "g" && x.notComparableReason === NR.SPLIT_OR_MERGED)).toBe(true);
  });
  it("uses LINEAGE_UNVERIFIED for an unverified group", () => {
    const rows = compareMatchedRules([{
      kind: K.GROUP, groupId: "g", relationship: REL.REPLACED, unverified: true,
      base: [snap("O", V.COMPLIANT)], target: [snap("N", V.COMPLIANT)],
    }]);
    expect(rows.every((x) => x.notComparableReason === NR.LINEAGE_UNVERIFIED)).toBe(true);
  });
  it("reports NEW_RULE and REMOVED_RULE with a null counterpart", () => {
    const rows = compareMatchedRules([
      { kind: K.BASE_ONLY, base: snap("A", V.COMPLIANT), relationship: REL.REMOVED },
      { kind: K.TARGET_ONLY, target: snap("B", V.COMPLIANT), relationship: REL.NEW },
    ]);
    expect(rows[0]).toMatchObject({ transition: T.REMOVED_RULE, currentRuleId: null, currentVerdict: null });
    expect(rows[1]).toMatchObject({ transition: T.NEW_RULE, previousRuleId: null, previousVerdict: null });
  });
  it("does not treat a rule that was not run as compliant", () => {
    const [r] = compareMatchedRules([pair(snap("A", V.NOT_RUN, { inScope: false }), snap("A", V.COMPLIANT))]);
    expect(r).toMatchObject({ transition: T.NOT_COMPARABLE, notComparableReason: NR.NOT_RUN_BASE });
  });
});

describe("summarizeComparison", () => {
  it("counts only rules applicable and decided on both sides in the common set", () => {
    const rows = compareMatchedRules([
      pair(snap("A", V.NON_COMPLIANT), snap("A", V.COMPLIANT)),
      pair(snap("B", V.NON_COMPLIANT), snap("B", V.NON_COMPLIANT)),
      pair(snap("C", V.NOT_APPLICABLE), snap("C", V.COMPLIANT)),
      pair(snap("D", V.NOT_RUN, { inScope: false }), snap("D", V.COMPLIANT)),
    ]);
    const s = summarizeComparison(rows);
    expect(s.commonRuleCount).toBe(2);
    expect(s.base).toEqual({ compliant: 0, nonCompliant: 2, insufficientEvidence: 0 });
    expect(s.target).toEqual({ compliant: 1, nonCompliant: 1, insufficientEvidence: 0 });
    expect(s).toMatchObject({ improved: 1, regressed: 0, issueRemains: 1, notComparable: 2 });
  });
});

describe("computeScopeDifference", () => {
  it("lists rules in scope on one side only and says the scopes are not equivalent", () => {
    const d = computeScopeDifference(
      [pair(snap("A", V.COMPLIANT), snap("A", V.NOT_RUN, { inScope: false })), pair(snap("B", V.COMPLIANT), snap("B", V.COMPLIANT))],
      "SELECTED_RULES", "SELECTED_RULES", true,
    );
    expect(d).toEqual({ equivalent: false, sameRuleSet: true, onlyInBaseScope: ["A"], onlyInTargetScope: [] });
  });
  it("is not equivalent when the rule set differs even with identical scope", () => {
    expect(computeScopeDifference([], "FULL_RULE_SET", "FULL_RULE_SET", false).equivalent).toBe(false);
  });
});
```

- [ ] **Step 6: FAIL. Step 7: Implement `rule-comparison.ts`**

```ts
import {
  RULE_CHANGE_SIGNALS as SIG, RULE_COMPARISON_VERDICTS as V, RULE_LINEAGE_RELATIONSHIPS as REL,
  RULE_NOT_COMPARABLE_REASONS as NR, RULE_TRANSITIONS as T,
  type AssessmentComparison, type RuleChangeSignal, type RuleComparison,
} from "@lcsp/contracts/assessment-domain";
import { classifyVerdictTransition } from "./rule-transition.js";
import { RULE_MATCH_KINDS as K, type RuleMatch, type RuleSnapshot } from "./types.js";

const sameList = (a: readonly string[], b: readonly string[]) => a.join("\u0001") === b.join("\u0001");

function pairSignals(b: RuleSnapshot, t: RuleSnapshot, relationship: RuleMatch["relationship"]): RuleChangeSignal[] {
  const s: RuleChangeSignal[] = [];
  if (b.assessmentRuleVersion !== t.assessmentRuleVersion) s.push(SIG.RULE_VERSION_CHANGED);
  if (b.contentDigest !== t.contentDigest) s.push(SIG.RULE_CONTENT_CHANGED);
  if (!sameList(b.legalRequirementIds, t.legalRequirementIds)) s.push(SIG.LEGAL_REQUIREMENTS_CHANGED);
  if (!sameList(b.legalCitationKeys, t.legalCitationKeys)) s.push(SIG.LEGAL_CITATIONS_CHANGED);
  if (relationship === REL.REPLACED) s.push(SIG.REPLACED_VIA_LINEAGE);
  return s;
}

const row = (over: Partial<RuleComparison> & Pick<RuleComparison, "transition" | "lineageRelationship" | "concept">): RuleComparison => ({
  previousRuleId: null, currentRuleId: null, previousVerdict: null, currentVerdict: null, detail: null,
  applicabilityChange: null, notComparableReason: null, lineageGroupId: null, changeSignals: [], mainGroup: null, ...over,
});

/**
 * Business purpose: Turn matched rules into the per-rule comparison rows a customer reads, so every row states what
 * changed and why it can or cannot be compared.
 * Business rules:
 * - One-to-one pairs are classified by verdict; NEW/REMOVED rules have no counterpart verdict.
 * - Split, merged and unverified-lineage rules are never one-to-one compared: each member is NOT_COMPARABLE and
 *   shares a group id.
 * - Change signals list only differences proven by stored rule data, never causes.
 * Execution flow:
 * 1. For each match build the row(s). 2. Sort rows by group, concept and ids for a stable report.
 * Failure cases:
 * - None thrown.
 * Side effects:
 * - Pure calculation.
 */
export function compareMatchedRules(matches: readonly RuleMatch[]): RuleComparison[] {
  const rows: RuleComparison[] = [];
  for (const m of matches) {
    if (m.kind === K.PAIR) {
      const tr = classifyVerdictTransition(m.base.verdict, m.target.verdict);
      rows.push(row({
        ...tr, previousRuleId: m.base.assessmentRuleId, currentRuleId: m.target.assessmentRuleId,
        previousVerdict: m.base.verdict, currentVerdict: m.target.verdict, lineageRelationship: m.relationship,
        changeSignals: pairSignals(m.base, m.target, m.relationship), concept: m.target.concept, mainGroup: m.target.mainGroup,
      }));
    } else if (m.kind === K.BASE_ONLY) {
      rows.push(row({
        transition: T.REMOVED_RULE, previousRuleId: m.base.assessmentRuleId, previousVerdict: m.base.verdict,
        lineageRelationship: m.relationship, concept: m.base.concept, mainGroup: m.base.mainGroup,
      }));
    } else if (m.kind === K.TARGET_ONLY) {
      rows.push(row({
        transition: T.NEW_RULE, currentRuleId: m.target.assessmentRuleId, currentVerdict: m.target.verdict,
        lineageRelationship: m.relationship, concept: m.target.concept, mainGroup: m.target.mainGroup,
      }));
    } else {
      const reason = m.unverified ? NR.LINEAGE_UNVERIFIED : NR.SPLIT_OR_MERGED;
      const common = { transition: T.NOT_COMPARABLE, notComparableReason: reason, lineageRelationship: m.relationship, lineageGroupId: m.groupId } as const;
      for (const b of m.base) rows.push(row({ ...common, previousRuleId: b.assessmentRuleId, previousVerdict: b.verdict, concept: b.concept, mainGroup: b.mainGroup }));
      for (const t of m.target) rows.push(row({ ...common, currentRuleId: t.assessmentRuleId, currentVerdict: t.verdict, concept: t.concept, mainGroup: t.mainGroup }));
    }
  }
  return rows.sort((a, b) =>
    `${a.lineageGroupId ?? ""}|${a.concept}|${a.previousRuleId ?? ""}|${a.currentRuleId ?? ""}`.localeCompare(
      `${b.lineageGroupId ?? ""}|${b.concept}|${b.previousRuleId ?? ""}|${b.currentRuleId ?? ""}`));
}

const DECIDED: ReadonlySet<string> = new Set([V.COMPLIANT, V.NON_COMPLIANT, V.INSUFFICIENT_EVIDENCE]);
const tally = (verdicts: string[]) => ({
  compliant: verdicts.filter((v) => v === V.COMPLIANT).length,
  nonCompliant: verdicts.filter((v) => v === V.NON_COMPLIANT).length,
  insufficientEvidence: verdicts.filter((v) => v === V.INSUFFICIENT_EVIDENCE).length,
});

/**
 * Business purpose: Give the dashboard honest headline numbers for the rules that can actually be compared.
 * Business rules:
 * - The common set contains only one-to-one pairs applicable and decided in BOTH assessments; percentages are
 *   computed over it, so "18/30 -> 24/30" always refers to the same 30 rules.
 * - Applicability changes, not-run rules, groups, NEW and REMOVED rules are counted separately, never as compliant.
 * Execution flow:
 * 1. Select common pairs. 2. Tally verdicts per side. 3. Count transitions.
 * Failure cases:
 * - None thrown.
 * Side effects:
 * - Pure calculation.
 */
export function summarizeComparison(rules: readonly RuleComparison[]): AssessmentComparison["summary"] {
  const common = rules.filter((r) =>
    r.previousVerdict && r.currentVerdict && r.previousRuleId && r.currentRuleId && r.lineageGroupId === null &&
    DECIDED.has(r.previousVerdict) && DECIDED.has(r.currentVerdict));
  const count = (t: string) => rules.filter((r) => r.transition === t).length;
  return {
    commonRuleCount: common.length,
    base: tally(common.map((r) => r.previousVerdict!)),
    target: tally(common.map((r) => r.currentVerdict!)),
    improved: count(T.IMPROVED),
    regressed: count(T.REGRESSED),
    issueRemains: rules.filter((r) => r.transition === T.UNCHANGED && r.detail === "ISSUE_REMAINS").length,
    newRules: count(T.NEW_RULE),
    removedRules: count(T.REMOVED_RULE),
    notComparable: count(T.NOT_COMPARABLE),
  };
}

/**
 * Business purpose: Tell the reader when two assessments did not cover the same rules or legal basis, so a
 * compliance percentage is not mistaken for like-for-like or for the statutory risk classification.
 * Business rules:
 * - Scopes are equivalent only when the same Rule Set was used and no matched rule was in scope on one side only.
 * - Rules are listed by their earlier/later id as they appear in the matched pair.
 * Execution flow:
 * 1. Scan matched pairs for in-scope mismatches. 2. Combine with the rule-set and scope-mode comparison.
 * Failure cases:
 * - None thrown.
 * Side effects:
 * - Pure calculation.
 */
export function computeScopeDifference(
  matches: readonly RuleMatch[],
  baseScopeMode: string,
  targetScopeMode: string,
  sameRuleSet: boolean,
): AssessmentComparison["scope"] {
  const onlyInBaseScope: string[] = [];
  const onlyInTargetScope: string[] = [];
  for (const m of matches) {
    if (m.kind !== K.PAIR) continue;
    if (m.base.inScope && !m.target.inScope) onlyInBaseScope.push(m.base.assessmentRuleId);
    if (!m.base.inScope && m.target.inScope) onlyInTargetScope.push(m.target.assessmentRuleId);
  }
  return {
    equivalent: sameRuleSet && baseScopeMode === targetScopeMode && onlyInBaseScope.length === 0 && onlyInTargetScope.length === 0,
    sameRuleSet,
    onlyInBaseScope: onlyInBaseScope.sort(),
    onlyInTargetScope: onlyInTargetScope.sort(),
  };
}
```

NOTE: the spec's second `computeScopeDifference` case uses `[]` matches with `"FULL_RULE_SET"` both and `sameRuleSet=false` → `equivalent` false: passes.

- [ ] **Step 8: `comparison-digest.spec.ts` + implementation**

```ts
import { describe, expect, it } from "@jest/globals";
import { computeComparisonDigest, computeLineageDigest } from "./comparison-digest.js";

describe("comparison digests", () => {
  const a = "a".repeat(64), b = "b".repeat(64);
  it("is deterministic and depends on both report digests and lineage", () => {
    const base = computeComparisonDigest({ baseReportDigest: a, targetReportDigest: b, lineageDigest: a });
    expect(base).toBe(computeComparisonDigest({ baseReportDigest: a, targetReportDigest: b, lineageDigest: a }));
    expect(base).not.toBe(computeComparisonDigest({ baseReportDigest: b, targetReportDigest: a, lineageDigest: a }));
    expect(base).not.toBe(computeComparisonDigest({ baseReportDigest: a, targetReportDigest: b, lineageDigest: b }));
    expect(base).toMatch(/^[a-f0-9]{64}$/);
  });
  it("lineage digest ignores edge order but reflects verification state", () => {
    const e1 = { sourceRuleId: "A", targetRuleId: "B", groupId: null, relationship: "REPLACED", verificationState: "PENDING_ADMIN_REVIEW" } as const;
    const e2 = { sourceRuleId: "C", targetRuleId: null, groupId: null, relationship: "REMOVED", verificationState: "AUTO_VERIFIED" } as const;
    expect(computeLineageDigest([e1, e2])).toBe(computeLineageDigest([e2, e1]));
    expect(computeLineageDigest([e1, e2])).not.toBe(computeLineageDigest([{ ...e1, verificationState: "ADMIN_VERIFIED" }, e2]));
  });
});
```

```ts
import { canonicalJson, sha256Hex } from "../domain-ids.js";
import type { LineageEdge } from "./types.js";

export const COMPARISON_ENGINE_VERSION = "1" as const;

/** Reproducibility pin: same two reports + same lineage + same engine = same digest. (Business-logic JSDoc required; see Global Constraints.) */
export function computeComparisonDigest(input: { baseReportDigest: string; targetReportDigest: string; lineageDigest: string }): string {
  return sha256Hex(canonicalJson({ engine: COMPARISON_ENGINE_VERSION, ...input }));
}

export function computeLineageDigest(edges: readonly LineageEdge[]): string {
  const sorted = [...edges]
    .map((e) => ({ s: e.sourceRuleId, t: e.targetRuleId, g: e.groupId, r: e.relationship, v: e.verificationState }))
    .sort((a, b) => `${a.s ?? ""}→${a.t ?? ""}`.localeCompare(`${b.s ?? ""}→${b.t ?? ""}`));
  return sha256Hex(canonicalJson(sorted));
}
```

(`domain-ids.ts` lives at `apps/api/src/modules/assessment/domain/domain-ids.ts`, so the relative import from `domain/assessment-comparison/` is `../domain-ids.js`.) JSDoc content for both: purpose = reproducible comparison identity; rules = digest depends only on the two report digests, lineage content (incl. verification state, so an admin decision changes it) and the engine version; flow = canonicalize, hash; failures = none; side effects = pure.

- [ ] **Step 9: Run all `assessment-comparison/*.spec.ts` — PASS. Commit** — `feat(assessment): match rules and compare assessments in the domain layer`

---

### Task 6: Lineage persistence, service and admin review API

**Files:**
- Modify: `apps/api/prisma/schema.prisma` (add enums + model near `ComplianceRuleSetVersion`; add the two back-relation lists on `ComplianceRuleSetVersion`: `lineageAsSource AssessmentRuleLineage[] @relation("LineageSourceRuleSet")`, `lineageAsTarget AssessmentRuleLineage[] @relation("LineageTargetRuleSet")`)
- Create: migration via `rtk pnpm --dir apps/api exec prisma migrate dev --create-only --name add_assessment_rule_lineage` against the disposable DB on 55435, then append the CHECK SQL below.
- Create: `compliance-rule-set/infrastructure/persistence/rule-set-rule-inputs.loader.ts`, `application/services/assessment-rule-lineage.service.ts`
- Modify: `presentation/http/compliance-rule-set-admin.controller.ts`, `compliance-rule-set.module.ts`
- Test: `assessment-rule-lineage.service.spec.ts`, `assessment-rule-lineage.postgres.spec.ts`

**Interfaces:**
- Consumes: `buildRuleLineage`, `RuleLineageInput`, `edgeKeyOf` (Task 4); `declaredMainGroup` (`compliance-rule-set/domain/rule-group-memberships.ts`).
- Produces:
  - `RuleSetRuleInputsLoader.load(ruleSetVersionId: string): Promise<RuleSetRuleInput[]>` where `RuleSetRuleInput extends RuleLineageInput { concept: string; mainGroup: string | null; legalCitationKeys: string[] /* documentId\0locator\0contentSha256 */ }`
  - `AssessmentRuleLineageService.ensure(sourceRuleSetVersionId: string, targetRuleSetVersionId: string): Promise<LineageEdge[]>` — returns `[]` when ids are equal; otherwise persists (idempotent) then returns every stored edge.
  - `AssessmentRuleLineageService.review(input: { targetRuleSetVersionId: string; request: RuleLineageReviewRequest; adminId: string; correlationId: string }): Promise<RuleLineageEntry[]>`
  - Admin routes: `GET admin/compliance-rule-sets/:ruleSetVersionId/lineage?baseRuleSetVersionId=` → `RuleLineageEntry[]`; `POST admin/compliance-rule-sets/:ruleSetVersionId/lineage/review` body `RuleLineageReviewRequest` → `RuleLineageEntry[]`.

- [ ] **Step 1: Schema**

```prisma
enum AssessmentRuleLineageRelationship {
  UNCHANGED
  MODIFIED
  REPLACED
  SPLIT
  MERGED
  REMOVED
  NEW
}

enum AssessmentRuleLineageVerificationState {
  AUTO_VERIFIED
  PENDING_ADMIN_REVIEW
  ADMIN_VERIFIED
  ADMIN_REJECTED
}

/// One edge of how a rule of one Rule Set version relates to the next version's rules. Rules are named by their
/// stable `assessmentRuleId` (NOT the per-version row id). Shape (REMOVED: no target; NEW: no source; others: both)
/// is enforced by the raw CHECK in migration `add_assessment_rule_lineage`.
model AssessmentRuleLineage {
  id                     String                                 @id @default(uuid()) @db.Uuid
  sourceRuleSetVersionId String
  targetRuleSetVersionId String
  sourceRuleId           String?
  targetRuleId           String?
  /// `<source>→<target>` with empty text for null; makes the edge unique despite NULLs.
  edgeKey                String
  groupId                String?
  relationship           AssessmentRuleLineageRelationship
  verificationState      AssessmentRuleLineageVerificationState
  evidence               Json?
  reviewedBy             String?
  reviewedAt             DateTime?                              @db.Timestamptz(3)
  createdAt              DateTime                               @default(now()) @db.Timestamptz(3)
  sourceRuleSet          ComplianceRuleSetVersion               @relation("LineageSourceRuleSet", fields: [sourceRuleSetVersionId], references: [id], onDelete: Restrict, onUpdate: Restrict)
  targetRuleSet          ComplianceRuleSetVersion               @relation("LineageTargetRuleSet", fields: [targetRuleSetVersionId], references: [id], onDelete: Restrict, onUpdate: Restrict)

  @@unique([sourceRuleSetVersionId, targetRuleSetVersionId, edgeKey])
  @@index([targetRuleSetVersionId, sourceRuleSetVersionId, verificationState])
}
```

Append to the generated migration:

```sql
ALTER TABLE "AssessmentRuleLineage" ADD CONSTRAINT "AssessmentRuleLineage_shape_check" CHECK (
  ("relationship" = 'REMOVED' AND "sourceRuleId" IS NOT NULL AND "targetRuleId" IS NULL) OR
  ("relationship" = 'NEW'     AND "sourceRuleId" IS NULL     AND "targetRuleId" IS NOT NULL) OR
  ("relationship" NOT IN ('REMOVED','NEW') AND "sourceRuleId" IS NOT NULL AND "targetRuleId" IS NOT NULL)
);
ALTER TABLE "AssessmentRuleLineage" ADD CONSTRAINT "AssessmentRuleLineage_distinct_sets_check"
  CHECK ("sourceRuleSetVersionId" <> "targetRuleSetVersionId");
```

- [ ] **Step 2: Rule-input loader** (`rule-set-rule-inputs.loader.ts`). Query `assessmentRule.findMany({ where: { ruleSetVersionId }, orderBy: { ordinal: "asc" }, select: { assessmentRuleId, assessmentRuleVersion, contentDigest, concept, contract, legalRequirementLinks: { select: { legalRequirement: { select: { id: true, legalRequirementId: true } } } } } })`; then one `legalRequirementProvenance.findMany({ where: { ruleSetVersionId, legalRequirementRowId: { in: rowIds } }, select: { legalRequirementRowId, documentId, locator, contentSha256 } })`. Map to `RuleSetRuleInput` with `mainGroup: declaredMainGroup(rule.contract) ?? null`, sorted `legalRequirementIds` (`legalRequirementId` text), `citationKeys` = sorted unique `${documentId}\u0000${locator}`, `legalCitationKeys` = sorted unique `${documentId}\u0000${locator}\u0000${contentSha256}`. Throw `Error("DUPLICATE_ASSESSMENT_RULE_ID")` if `assessmentRuleId` repeats (data defect, same as `diffRuleSets`). Spec (mocked Prisma): proves sorting, mainGroup, duplicate rejection.

- [ ] **Step 3: Failing service spec** — with an in-memory fake `PrismaService` (`assessmentRuleLineage.findMany/createMany/updateMany`, `$transaction`) and a fake loader: (a) `ensure(a, a)` returns `[]` and touches nothing; (b) first `ensure(a, b)` builds from loader output, calls `createMany({ skipDuplicates: true })` once, returns the stored edges; (c) second call does not call `createMany` again (rows exist); (d) `review` VERIFY on a group updates every PENDING row of that group to `ADMIN_VERIFIED` with `reviewedBy/reviewedAt`; (e) `review` on an edge that is not `PENDING_ADMIN_REVIEW` (or does not exist) throws `ASSESSMENT_COMPARISON_ERROR_CODES.LINEAGE_REVIEW_NOT_FOUND` with status 404; (f) review never touches `AUTO_VERIFIED` rows.

- [ ] **Step 4: Implement the service**

```ts
@Injectable()
export class AssessmentRuleLineageService {
  constructor(private readonly prisma: PrismaService, private readonly inputs: RuleSetRuleInputsLoader) {}

  /** (five-heading JSDoc) Purpose: make sure the lineage between two Rule Set versions exists and is the single
   *  source of rule identity for comparisons. Rules: same-version pair has no lineage; derivation is deterministic
   *  so concurrent first calls converge; admin decisions are never overwritten by a rebuild (skipDuplicates).
   *  Flow: read stored edges -> if none, load both rule sets, buildRuleLineage, createMany(skipDuplicates) -> reread.
   *  Failures: unknown rule set -> Prisma FK error surfaces as 500 (callers pass ids from owned assessments).
   *  Side effects: inserts lineage rows once per ordered pair. */
  async ensure(sourceId: string, targetId: string): Promise<LineageEdge[]> {
    if (sourceId === targetId) return [];
    let rows = await this.prisma.assessmentRuleLineage.findMany({
      where: { sourceRuleSetVersionId: sourceId, targetRuleSetVersionId: targetId },
    });
    if (rows.length === 0) {
      const [source, target] = await Promise.all([this.inputs.load(sourceId), this.inputs.load(targetId)]);
      const drafts = buildRuleLineage(source, target);
      if (drafts.length > 0) {
        await this.prisma.assessmentRuleLineage.createMany({
          skipDuplicates: true,
          data: drafts.map((d) => ({
            sourceRuleSetVersionId: sourceId, targetRuleSetVersionId: targetId,
            sourceRuleId: d.sourceRuleId, targetRuleId: d.targetRuleId, edgeKey: d.edgeKey, groupId: d.groupId,
            relationship: d.relationship, verificationState: d.verificationState, evidence: d.evidence as Prisma.InputJsonValue,
          })),
        });
        rows = await this.prisma.assessmentRuleLineage.findMany({
          where: { sourceRuleSetVersionId: sourceId, targetRuleSetVersionId: targetId },
        });
      }
    }
    return rows.map(toEdge);
  }
  // review(): in $transaction, find PENDING rows where (groupId === request.groupId) or (edgeKey === request.edgeKey);
  // zero rows -> problemException(LINEAGE_REVIEW_NOT_FOUND, correlationId, { status: 404 });
  // updateMany -> verificationState ADMIN_VERIFIED | ADMIN_REJECTED, reviewedBy, reviewedAt: new Date();
  // return the updated rows mapped through `ruleLineageEntrySchema.parse`.
}
```

`toEdge` maps a row to `LineageEdge` (`sourceRuleId`, `targetRuleId`, `groupId`, `relationship`, `verificationState` — Prisma enum values equal contract constants by design; map through a record per the "translate at persistence boundary" rule if the repo has a mapper helper, otherwise cast via `satisfies`-checked lookup).

- [ ] **Step 5: Admin endpoints** in `compliance-rule-set-admin.controller.ts`, mirroring the `:ruleSetVersionId/diff` handler's guards/decorators (`@RequireRoles(AUTH_USER_ROLES.admin)`): `GET :ruleSetVersionId/lineage` (query `baseRuleSetVersionId`) → `ensure(base, ruleSetVersionId)` then map to `ruleLineageEntrySchema`; `POST :ruleSetVersionId/lineage/review` → validate with `ruleLineageReviewRequestSchema`, call `review`. Register providers/exports in `compliance-rule-set.module.ts` (`exports: [AssessmentRuleLineageService]`). Controller spec: customer role → 403; admin → envelope; invalid body → 400 problem.

- [ ] **Step 6: Postgres spec** (`assessment-rule-lineage.postgres.spec.ts`, follow `reassessment-schema.postgres.spec.ts` for fixtures): CHECK rejects a `NEW` row with a source id; unique `(source,target,edgeKey)` rejects duplicates; `ensure` against two real rule sets yields UNCHANGED + REPLACED(pending) + NEW; a second `ensure` leaves counts unchanged; `review` flips the group.

- [ ] **Step 7: Run unit + postgres specs; `rtk pnpm --dir apps/api exec prisma validate`. Commit** — `feat(compliance-rule-set): persist and review assessment rule lineage`

---

### Task 7: Comparison snapshot loader

**Files:**
- Create: `apps/api/src/modules/assessment/infrastructure/persistence/assessment-comparison-snapshot.loader.ts`
- Test: `.../assessment-comparison-snapshot.loader.spec.ts`

**Interfaces:**
- Consumes: `AssessmentReportLoader.load` (returns `{ artifactId, content: Buffer, sourceArtifactSha256, ... }`), `assessmentFinalReportV3Schema` (`@lcsp/contracts/assessment-report`), `RuleSetRuleInputsLoader` (Task 6), `ComparisonSnapshot`/`RuleSnapshot` (Task 2).
- Produces: `AssessmentComparisonSnapshotLoader.load(input: { assessmentId: string; ownerId: string; correlationId: string }): Promise<ComparisonSnapshot>`.

- [ ] **Step 1: Failing spec** (mock `PrismaService`, `AssessmentReportLoader`, `RuleSetRuleInputsLoader`) covering:
  1. foreign/missing assessment → `ASSESSMENT_ERROR_CODES.notFound` 404 (`prisma.assessment.findFirst({ where: { id, ownerId } })` is the first call and its `where` includes `ownerId`);
  2. no ACTIVE `FINAL_REPORT` artifact → `ASSESSMENT_COMPARISON_ERROR_CODES.REPORT_UNAVAILABLE` 409;
  3. report content that fails `assessmentFinalReportV3Schema` → same `REPORT_UNAVAILABLE`;
  4. verdict mapping: report rule with `applicability NOT_APPLICABLE` → `NOT_APPLICABLE`; `APPLICABLE` + `compliance` → that verdict; rule-set rule with no `ruleDetails` entry → `NOT_RUN`;
  5. `inScope` true for every `assessmentDecisionCoverage` row of the assessment, false otherwise;
  6. `reportDigest === sourceArtifactSha256` (never the redacted `contentSha256`);
  7. `businessFactsDigest` is identical for two reports whose `factIndex` have different `factId`/`caseRevision` but equal `kind/authority/statement`, and differs when a statement differs;
  8. `models` = sorted unique `provider/model` of `modelUsageReceipt` rows (preferring `effectiveRuntimeModel.model` when present), `null` when there are none; `rootAgentVersion` from `assessmentRuntime`, `null` when absent;
  9. `repositoryPin = artifact.repositorySetDigest ?? report.pins.repositoryCommit`.

- [ ] **Step 2: Implement.** Sequence (all Prisma reads in `Promise.all` after the ownership check):
  1. `assessment.findFirst({ where: { id, ownerId }, select: { id, name, createdAt } })`.
  2. `assessmentArtifact.findFirst({ where: { assessmentId, kind: "FINAL_REPORT", lifecycleState: "ACTIVE" }, select: { artifactId, repositorySetDigest } })` — use the Prisma enum members at this persistence boundary.
  3. `reportLoader.load({ assessmentId, artifactId, sessionUserId: ownerId, subjectRole: AUTH_USER_ROLES.customer, correlationId })`; `assessmentFinalReportV3Schema.safeParse(JSON.parse(content.toString("utf8")))`; failure → `REPORT_UNAVAILABLE`. A 404/409/403 thrown by the report loader propagates unchanged.
  4. Rule-set rules: `ruleInputs.load(report.pins.ruleSetVersionId)`; scope: `assessmentDecisionCoverage.findMany({ where: { assessmentId }, select: { assessmentRuleId } })` and latest `assessmentRuleAuditRequest.findFirst({ where: { assessmentId }, orderBy: { requestRevision: "desc" }, select: { scopeMode } })` (fallback mode `"UNKNOWN"` when none).
  5. Facts digest: `sha256Hex(canonicalJson(report.factIndex.map(({ kind, authority, statement }) => ({ kind, authority, statement })).sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b)))))`.
  6. Models: `modelUsageReceipt.findMany({ where: { assessmentId }, select: { provider: true, model: true, effectiveRuntimeModel: true } })`; label = `effectiveRuntimeModel?.model ?? model`; skip rows with neither; `null` if the set is empty.
  7. `assessmentRuntime.findUnique({ where: { assessmentId }, select: { rootAgentVersion: true } })`.
  8. Verdict: `const detail = new Map(report.ruleDetails.map((r) => [r.assessmentRuleId, r.decision]))`; `decision.applicability === "NOT_APPLICABLE"` → `NOT_APPLICABLE`, else `decision.compliance`; absent → `NOT_RUN`. Use `RULE_DECISION_APPLICABILITIES` from `@lcsp/contracts/assessment` rather than the raw literal.
  9. Assemble `ComparisonSnapshot` (`scopeMode` as read, `reportDigest: sourceArtifactSha256`).
  JSDoc content: purpose = freeze everything needed to compare one assessment from its immutable report and pinned rule set; rules = owner-scoped, ACTIVE report only, report must validate, no decision means NOT_RUN, digest is the original artifact digest; flow = steps 1–9; failures = 404 not found, 409 `REPORT_UNAVAILABLE`, 403 capability disabled (from report loader); side effects = read-only DB/storage.

- [ ] **Step 3: Run spec — PASS. Commit** — `feat(assessment): load immutable comparison snapshots from final reports`

---

### Task 8: Comparison service, export and reassessment history

**Files:**
- Create: `application/services/assessment-comparison.service.ts`, `application/services/assessment-reassessment-history.service.ts` (+ specs)

**Interfaces:**
- Consumes: Tasks 3, 5, 6, 7 outputs; `assessmentComparisonSchema`, `assessmentHistorySchema`.
- Produces:
  - `AssessmentComparisonService.compare(input: { baseAssessmentId: string; targetAssessmentId: string; ownerId: string; correlationId: string }): Promise<AssessmentComparison>`
  - `AssessmentComparisonService.exportComparison(input: same): Promise<{ filename: string; content: Buffer; contentSha256: string }>`
  - `AssessmentReassessmentHistoryService.getHistory(input: { assessmentId: string; ownerId: string; correlationId: string }): Promise<AssessmentHistory>`

- [ ] **Step 1: Failing comparison-service spec** (fake loader/lineage service returning crafted snapshots/edges). One test per brief acceptance row:
  1. *Same rule set* — two snapshots, same rule-set id, no lineage call (`lineage.ensure` returns `[]`): every rule PAIR with exact ids; `scope.sameRuleSet === true`.
  2. *Rule id changed* — verified `REPLACED` edge → one row with both ids and `REPLACED_VIA_LINEAGE`.
  3. *Split/merge* — verified SPLIT edges → rows all `NOT_COMPARABLE` with the same `lineageGroupId`; no row pairs `S` with a single target.
  4. *Different scope* — base scope excludes rule `X`, target includes it: `scope.equivalent === false`, `onlyInTargetScope` contains `X`, row for `X` is `NOT_COMPARABLE/NOT_RUN_BASE`.
  5. *Not run* — a rule with `NOT_RUN` never contributes to `summary.base.compliant`.
  6. *Several factors changed* — repository and model differ: `attribution.soleCandidate === null`, `changedFactors` lists both, `causeEstablished === false`.
  7. *Digest* — `comparison.base.reportDigest` / `target.reportDigest` equal the snapshots' digests; calling `compare` twice yields identical `comparisonDigest`; the snapshot objects are not mutated (deep-equal before/after).
  8. *Cross-tenant* — loader throws 404 for the foreign id → `compare` rejects with the same 404 and never calls `lineage.ensure`.
  9. Same id for base and target → `ASSESSMENT_COMPARISON_ERROR_CODES.SAME_ASSESSMENT` 400.
  10. `exportComparison` returns canonical JSON whose parsed form passes `assessmentComparisonSchema`, `filename` = `assessment-comparison-<baseId>-<targetId>.json`, `contentSha256 === sha256Hex(content)`.

- [ ] **Step 2: Implement `compare`:**
  1. Reject equal ids (400).
  2. `const [base, target] = await Promise.all([snapshots.load({assessmentId: baseId, ownerId, correlationId}), snapshots.load({... targetId})])` (either 404 aborts — ownership of **both** proven before any lineage read).
  3. `const edges = await lineage.ensure(base.ruleSetVersionId, target.ruleSetVersionId)`; `const sameRuleSet = base.ruleSetVersionId === target.ruleSetVersionId`.
  4. `const matches = matchRules({ base: base.rules, target: target.rules, edges })`; `const rules = compareMatchedRules(matches)`.
  5. Build the response: `base/target` sides from snapshots (`scopeRuleCount = rules.filter(r => r.inScope).length`), `scope = computeScopeDifference(matches, base.scopeMode, target.scopeMode, sameRuleSet)`, `summary = summarizeComparison(rules)`, `attribution = attributeChanges(base.attribution, target.attribution)`, `lineage = { digest: computeLineageDigest(edges), pendingReviewCount: edges.filter(e => e.verificationState === PENDING_ADMIN_REVIEW).length }`, `comparisonDigest = computeComparisonDigest({...})`.
  6. `assessmentComparisonSchema.parse(...)` before returning (fail closed on contract drift).
  `exportComparison` = `compare` → `canonicalJson` → Buffer + sha256. JSDoc content: purpose = tell the owner exactly what changed between two of their assessments and what cannot be compared; rules = both assessments must be the caller's, both need an ACTIVE report, no causal claims, digests pin the result; flow = steps 1–6; failures = 400 same assessment, 404 not found/foreign, 409 report unavailable; side effects = may create lineage rows for a new Rule Set pair (idempotent), otherwise read-only.

- [ ] **Step 3: Failing history-service spec + implementation.** `getHistory`: verify owner of `assessmentId` (404 otherwise); walk **up** with `assessmentReassessment.findUnique({ where: { targetAssessmentId }, select: { id, baseAssessmentId } })` until none (cap 200 hops; throw an integrity `Error` on a repeated id), then BFS **down** with `assessmentReassessment.findMany({ where: { baseAssessmentId: { in: frontier }, targetAssessmentId: { not: null } }, select: { id, baseAssessmentId, targetAssessmentId, triggerType, createdAt } })` (visited-set guard, cap 200 nodes); every node must satisfy `assessment.ownerId === ownerId` (filter the node query by owner and drop edges to non-owned nodes). Nodes: `assessment.findMany({ where: { id: { in: ids }, ownerId }, select: { id, name, createdAt, lifecycleState } })` + `assessmentArtifact.findMany({ where: { assessmentId: { in: ids }, kind: FINAL_REPORT, lifecycleState: ACTIVE }, select: { assessmentId, contentSha256, ruleSetVersionId } })` + rule-set `version` lookup; `reportDigest` is `contentSha256` without the `sha256:` prefix or `null`. Sort nodes by `createdAt`. Spec cases: linear chain from a middle node returns all nodes; branching (two children) returns both; a child owned by someone else is dropped; unknown assessment → 404; a cycle → rejects.

- [ ] **Step 4: Run both specs — PASS. Commit** — `feat(assessment): compare assessments and expose reassessment history`

---

### Task 9: HTTP controller, module wiring, problem keys

**Files:**
- Create: `presentation/http/assessment-comparison.controller.ts` (+ spec)
- Modify: `assessment.module.ts`; i18n problem keys if the problem factory requires `titleKey/detailKey` entries for new codes (follow how `REASSESSMENT_ERROR_CODES` are registered — `rtk grep -rn "REASSESSMENT_BASE_NOT_ELIGIBLE" apps packages` and mirror every hit for the two new codes).

**Interfaces:**
- Consumes: Task 8 services.
- Produces: `GET assessments/:assessmentId/reassessment-history`, `GET assessments/:assessmentId/comparison/:targetId`, `GET assessments/:assessmentId/comparison/:targetId/export`.

- [ ] **Step 1: Failing controller spec** (pattern: `assessment-reassessment.controller.spec.ts`): customer → success envelope; admin → 403 `rbacDenied`; another tenant's id → 404 problem with `problem.status === 404`; same id → 400; export sets `Content-Type: application/json`, `Content-Disposition: attachment; filename="…"`, `X-Content-SHA256` and returns bytes **without** the `{ok,data}` wrapper (stream/download endpoint, per the envelope rules).

- [ ] **Step 2: Implement**

```ts
@Controller("assessments/:assessmentId")
@UseGuards(RbacGuard)
export class AssessmentComparisonController {
  constructor(
    private readonly comparisons: AssessmentComparisonService,
    private readonly history: AssessmentReassessmentHistoryService,
  ) {}

  @Get("reassessment-history")
  @RequireRoles(AUTH_USER_ROLES.customer)
  getHistory(@Param("assessmentId") assessmentId: string, @Req() req: RbacRequest) {
    return this.history.getHistory({ assessmentId, ownerId: req.rbacContext.userId, correlationId: req.correlationId });
  }

  @Get("comparison/:targetId")
  @RequireRoles(AUTH_USER_ROLES.customer)
  compare(@Param("assessmentId") baseAssessmentId: string, @Param("targetId") targetAssessmentId: string, @Req() req: RbacRequest) {
    return this.comparisons.compare({ baseAssessmentId, targetAssessmentId, ownerId: req.rbacContext.userId, correlationId: req.correlationId });
  }

  @Get("comparison/:targetId/export")
  @RequireRoles(AUTH_USER_ROLES.customer)
  async exportComparison(/* @Res({ passthrough: true }) res, same params */) { /* set headers, return new StreamableFile(content) */ }
}
```

Copy the exact request type, `correlationId` source and success-envelope mechanism from `assessment-reassessment.controller.ts` (lines 36–125) rather than inventing them. Register the controller and the four new providers (`AssessmentComparisonService`, `AssessmentReassessmentHistoryService`, `AssessmentComparisonSnapshotLoader`, plus import of `ComplianceRuleSetModule` for `AssessmentRuleLineageService`/`RuleSetRuleInputsLoader`). **Before** importing the module run `rtk grep -n "AssessmentModule" apps/api/src/modules/compliance-rule-set` — if it imports `AssessmentModule`, use `forwardRef` in both directions (or move the two exported providers into a small shared module instead).

- [ ] **Step 3: Run controller spec, then `rtk pnpm --dir apps/api exec tsc --noEmit -p tsconfig.json` and the API lint. Commit** — `feat(assessment): expose history and comparison endpoints`

---

### Task 10: Web BFF routes, query hooks and copy

**Files:**
- Create: `apps/web/src/app/api/assessments/[id]/reassessment-history/route.ts`, `.../comparison/[targetId]/route.ts`, `.../comparison/[targetId]/export/route.ts`, `apps/web/src/lib/api/assessment-comparison-queries.ts`
- Modify: `packages/i18n/src/locales/{en,vi}/assessment.ts`
- Test: `apps/web/tests/assessment-comparison-bff.test.ts` (run with `rtk pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test --experimental-test-module-mocks <file>`)

**Interfaces:**
- Produces: `useAssessmentHistoryQuery(id: string)`, `useAssessmentComparisonQuery(baseId: string, targetId: string)`, `assessmentComparisonExportHref(baseId: string, targetId: string): string`.

- [ ] **Step 1: BFF routes** — copy `reassessment-origin/route.ts` verbatim and change: path `"/reassessment-history"` + `responseSchema: assessmentHistorySchema`; `` `/comparison/${encodeURIComponent((await params).targetId)}` `` + `assessmentComparisonSchema` with `params: Promise<{ id: string; targetId: string }>`. The export route proxies bytes: look at `apps/web/src/app/api/assessments/[id]/artifacts/` for the existing download-proxy pattern and reuse its helper (no JSON envelope parsing).
- [ ] **Step 2: Test** — mock `proxyAssessmentJson`; assert correct upstream path suffix, that `targetId` is URL-encoded, and that an invalid upstream payload yields a problem response (mirror the existing reassessment BFF test if one exists: `rtk ls apps/web/tests | rtk grep reassess`).
- [ ] **Step 3: Query hooks** following `reassessment-queries.ts` (`useQuery`, `apiRequest`, schema-validated, query keys `["assessment-comparison", baseId, targetId]` and `["assessment-history", id]`, `staleTime` long because comparisons are immutable per digest).
- [ ] **Step 4: Copy** — add under `assessment.comparison` (en + vi), every key resolved through `reassessmentCopy`-style helper, no hardcoded text. Required keys: `title`, `subtitle`, `previousLabel`, `currentLabel`, `compliantOf` (`{compliant}/{total} compliant`), `commit` (`Commit {commit}`), `progressHeading`, `groupHeading`, `improved`, `regressed`, `issueRemains`, `newRules`, `removedRules`, `notComparable`, `rulesHeading`, `transition.{IMPROVED,REGRESSED,UNCHANGED,NEW_RULE,REMOVED_RULE,NOT_COMPARABLE}`, `detail.{ISSUE_REMAINS,EVIDENCE_RESOLVED,EVIDENCE_GAP}`, `reason.{NOT_RUN_BASE,NOT_RUN_TARGET,APPLICABILITY_CHANGED,UNCERTAIN_VERDICT_SHIFT,SPLIT_OR_MERGED,LINEAGE_UNVERIFIED}`, `applicability.{BECAME_APPLICABLE,BECAME_NOT_APPLICABLE}`, `verdict.{COMPLIANT,NON_COMPLIANT,INSUFFICIENT_EVIDENCE,NOT_APPLICABLE,NOT_RUN}`, `signal.{RULE_VERSION_CHANGED,RULE_CONTENT_CHANGED,LEGAL_REQUIREMENTS_CHANGED,LEGAL_CITATIONS_CHANGED,REPLACED_VIA_LINEAGE}`, `factor.{REPOSITORY,LEGAL_SOURCE,RULE_SET,BUSINESS_FACTS,MODEL,INSTRUCTION}`, `factorState.{CHANGED,UNCHANGED,UNKNOWN}`, `attribution.heading`, `attribution.noCause` ("These are factors that differ; they are not a proven cause."), `attribution.sole`, `scope.heading`, `scope.notEquivalent`, `scope.onlyBase`, `scope.onlyTarget`, `scope.differentRuleSet`, `statutoryNotice` ("Compliance percentage does not replace the statutory risk classification."), `lineage.pending` ("{count} rule links await administrator review."), `digest.label`, `export`, `compareAction`, `loadError`, `unavailable`. Run the i18n package's key-parity test (`rtk grep -rn "parity\|missing keys" packages/i18n --include=*.test.* -l`) to confirm en/vi match.
- [ ] **Step 5: Commit** — `feat(web): comparison BFF routes, queries and copy`

---

### Task 11: Comparison dashboard UI

**Files (all under `apps/web/src/features/assessment-comparison/`):**
- `config/comparison.config.ts` — `COMPARISON_TRANSITION_MESSAGE_KEYS`, `COMPARISON_VERDICT_MESSAGE_KEYS`, `COMPARISON_TRANSITION_TONES` (`Record<RuleTransition, "positive" | "negative" | "neutral" | "warning">`), key maps for detail/reason/signal/factor — all typed by the contract constants.
- `types/comparison.types.ts`, `schemas/` (none needed: schemas come from `@lcsp/contracts`).
- `utils/comparison-view.ts` (+ `apps/web/tests/assessment-comparison-view.test.ts`) — pure `percentOf(part: number, total: number): number` (0 when total 0, rounded), `groupRulesByMainGroup(rules): Array<{ group: string | null; improved: number; regressed: number; ... }>`, `splitGroupedRows(rules): { rows: RuleComparison[]; groups: Array<{ groupId: string; rules: RuleComparison[] }> }`.
- `components/molecules/`: `comparison-progress-card.tsx` (one side: `%`, `{compliant}/{total}`, commit, date, stacked bar compliant/non-compliant/other via `<div role="img" aria-label=…>` with inline `style={{ width: \`${pct}%\` }}` — dynamic width is not a Tailwind class), `comparison-summary-strip.tsx` (Improved / Regressed / Issue remains / New / Removed / Not comparable counters), `comparison-rule-row.tsx` (concept, base→target verdict badges, transition + detail, applicability change shown on its own line with the current compliance verdict, change-signal chips), `comparison-group-card.tsx` (split/merged/unverified group: lists member rules on both sides + reason), `comparison-attribution-panel.tsx` (six factors with tri-state, always shows `attribution.noCause`; shows `attribution.sole` only when `soleCandidate` is set), `comparison-scope-notice.tsx` (shown when `!scope.equivalent`: lists `onlyInBaseScope/onlyInTargetScope`, different-rule-set warning and `statutoryNotice`), `comparison-digest-footer.tsx` (both report digests, lineage digest, comparison digest, pending-review count, Export link).
- `components/organisms/assessment-comparison-view.tsx` — composes the above from `useAssessmentComparisonQuery`; loading/error/`unavailable` states (409 `REPORT_UNAVAILABLE`) render localized messages.
- Page: `apps/web/src/app/(workspace)/assessments/[id]/compare/[targetId]/page.tsx` (async server component like `reassess/page.tsx`, wrapped with the same full-width self-scrolling frame as `ReassessmentPageFrame` — reuse it if it is domain-neutral enough, otherwise extract to `components/organisms` as a neutral `WorkspacePageFrame` in this task).
- Modify `reassessment-history-list.tsx`: add a "Compare" link per child → `/assessments/${base}/compare/${target}`; optionally render the full chain from `useAssessmentHistoryQuery` when it has >1 edge.

- [ ] **Step 1: Failing util tests** for `percentOf` (0/0 → 0; 18/30 → 60; 24/30 → 80), `groupRulesByMainGroup` (null group bucketed, counts per transition), `splitGroupedRows` (rows with `lineageGroupId` collected per group, others untouched).
- [ ] **Step 2: Implement utils; PASS.**
- [ ] **Step 3: Component test** (`apps/web/tests/assessment-comparison-view.test.tsx`, JSX in `.tsx`, `renderToStaticMarkup` like `reassessment-lineage-ui.test.tsx`): given a comparison fixture built from contract constants, assert (a) both progress cards show `60%`/`80%` text and the `18/30`/`24/30` counts, (b) `Improved +6`, `Regressed 0`, `Issue remains 3` counters, (c) a NOT_COMPARABLE/APPLICABILITY_CHANGED row renders the applicability line, not an "improved/regressed" label, (d) the scope notice and statutory notice render only when `scope.equivalent === false`, (e) the attribution panel always renders the no-cause sentence and renders the sole-candidate sentence only when set, (f) a SPLIT group renders as one card with all member rules and no row pairing one base rule with one target, (g) no raw English literals: the test imports the copy resolver and asserts every rendered label equals `resolveMessage(locale, key)` for the keys it expects.
- [ ] **Step 4: Implement components and page** with canonical Tailwind utilities only; then `rtk grep -rn "\-\[" apps/web/src/features/assessment-comparison` must return only justified arbitrary values (the dynamic width uses `style`, so expect none).
- [ ] **Step 5: Gates:** `rtk pnpm --dir apps/web exec tsc --noEmit`, web eslint, `rtk pnpm --dir apps/web exec next build` is deferred to Task 12. Commit — `feat(web): assessment comparison dashboard`

---

### Task 12: Acceptance suite, gates and handoff

**Files:**
- Create: `apps/api/src/modules/assessment/application/services/assessment-comparison.acceptance.postgres.spec.ts`
- Modify: `docs/superpowers/plans/2026-12-13-assessment-history-comparison-phase2.md` (status table at the end), memory entry.

- [ ] **Step 1: Postgres acceptance spec** — real DB, two owners. Fixtures: use the helpers of `reassessment-schema.postgres.spec.ts` (remember: supersede any ACTIVE rule set before walking fixtures through ACTIVE; single-ACTIVE index). Map the brief's table 1:1, each its own `it`:

| Brief row | Assertion |
|---|---|
| Two assessments, same rule set | every rule row has equal ids, `lineage.digest` stable, no `AssessmentRuleLineage` row created |
| Rule id changed between versions | seeded verified `REPLACED` edge → single paired row; with the edge `PENDING` → `NOT_COMPARABLE/LINEAGE_UNVERIFIED`; admin `review` VERIFY then re-compare → paired |
| Rule split or merged | rows share `lineageGroupId`, all `NOT_COMPARABLE/SPLIT_OR_MERGED`, none has both `previousRuleId` and `currentRuleId` |
| Different scope | `scope.equivalent === false`, differing rule ids listed |
| Rule not run | verdict `NOT_RUN`, excluded from `summary.*.compliant` |
| Several factors changed | `soleCandidate === null`, `causeEstablished === false` |
| Historical report | `AssessmentArtifact.contentSha256` of both reports identical before and after `compare` + `export`; `comparison.base.reportDigest` equals it |
| Cross-tenant | owner B comparing A's assessment → 404 `ASSESSMENT_NOT_FOUND`, no lineage rows created; mixed pair (A's base, B's target) → 404 |

- [ ] **Step 2: Full gates** (heavy, once): `rtk pnpm run check:business-logic-docs`, `rtk pnpm run test:business-logic-docs`, the `rg 'type [A-Za-z0-9_]+\s*=\s*"[^"]+"\s*\||^\s*\|\s*"[^"]+"|\benum\b'` search over changed TS (only the two Prisma enums may match, in `.prisma`), API `tsc` + lint + `test:unit`, DB specs (`test:db` for the new specs), web `tsc` + eslint + the new web tests + `next build`, contracts build.
- [ ] **Step 3: Browser check** — start the app (`run` skill), open a comparison between two real assessments of one Rule Set and between two different Rule Sets; confirm the full-width/self-scrolling frame, scope notice, pending-lineage notice and export download. If no pair of finished assessments exists locally, say so instead of claiming it was verified.
- [ ] **Step 4: `graphify update .`** if installed; otherwise state it was skipped.
- [ ] **Step 5: Update the plan's status table, commit** — `docs: phase 2 plan status`. Open the PR from a fresh branch off `develop` (`git pull --rebase` before pushing; the CI auto-fix bot pushes to the branch).

---

## Out of scope (explicit gaps, not silent omissions)

- Admin UI for lineage review (API exists; until reviewed, such rules show `LINEAGE_UNVERIFIED`).
- A durable per-assessment provenance snapshot for model/instruction/business facts. This phase derives them from `ModelUsageReceipt`, `AssessmentRuntime.rootAgentVersion` and the report `factIndex`; older assessments therefore report `UNKNOWN`. Promote to a real snapshot only if research use needs proof rather than candidates.
- PDF export, comparison persistence/caching, comparing assessments of different owners (always rejected), comparing assessments without an ACTIVE `FINAL_REPORT`.
- Phase 1 leftovers that do not block Phase 2: acceptance matrix (Task 10 of Phase 1), "New commit detected" feed rendering, browser verification of the Phase 1 layout fix.

## Self-review

- **Brief coverage:** 2.1 → Tasks 4, 6 (+ Reconciliation); 2.2 → Tasks 2, 5, 8; 2.3 → Tasks 3, 7, 8; 2.4 → Tasks 8, 9 (history, comparison, export, digests); 2.5 → Tasks 10, 11 (progress bars, counters, rule changes, scope + statutory notice); 2.7 acceptance table → Task 12 (each row), with unit-level coverage in Tasks 2–8; Definition of Done (what changed, what improved, which legal basis differs, what is not comparable) → `changeSignals` incl. `LEGAL_REQUIREMENTS_CHANGED`/`LEGAL_CITATIONS_CHANGED`, `scope`, `notComparableReason`.
- **Placeholders:** none intended; the only "mirror existing file" instructions point at named files/line ranges and exist because the exact wiring (request type, success envelope) must match the current controller rather than be re-invented.
- **Type consistency:** `RuleSnapshot`, `ComparisonSnapshot`, `AttributionSide`, `LineageEdge`, `RuleMatch`/`RULE_MATCH_KINDS` defined once in Task 2 and used unchanged in Tasks 3, 5, 7, 8; `matchRules`, `compareMatchedRules`, `summarizeComparison`, `computeScopeDifference`, `computeComparisonDigest`, `computeLineageDigest`, `attributeChanges`, `classifyVerdictTransition`, `buildRuleLineage`, `edgeKeyOf` keep their names across tasks; contract constant names are defined once in Task 1.

## Local implementation status

| Checkpoint | Status | Evidence |
|---|---|---|
| 1–5 · Contracts and comparison engine | Implemented and verified | Strict shared contracts, verdicts and candidate factors, provenance-based rule matching, scope differences, and digest tests. |
| 6 · Rule lineage persistence and review | Implemented and verified | Migration deployed to disposable PostgreSQL. Tests cover edge constraints, idempotence, atomic group decisions, and HTTP admin authorization and validation. |
| 7–9 · Report snapshots, history, comparison, and export | Implemented and verified | The verified report loader projects both V3 and V4 without exporting source fact text. Tests cover ownership, original artifact digests, history traversal, and the committed route allowlist. |
| 10–11 · BFF and dashboard | Implemented and verified | English and Vietnamese copy, common-rule percentages, scope and lineage notices, paginated verdicts, and JSON download. Chromium passed at 360 px and at the desktop viewport using fixture data. |
| 12 · Acceptance and self-review | Local feature checks passed | 119 targeted API tests including 9 PostgreSQL acceptance cases, 14 web tests, 2 Chromium tests, and API/Web TypeScript checks. The production Next.js build, scoped lint/import checks, business documentation gate, and contract checks passed. |

Self-review found that one-sided and grouped rules were absent from the scope difference lists. A regression test now covers additions, removals, and split members. The export browser test uses the real BFF with an upstream fixture and verifies both the attachment filename and the downloaded JSON. The local LCSP development PostgreSQL database contained zero ACTIVE V3/V4 final reports, so browser verification used fixtures.

The broad API unit run reported existing artifact-storage failures on Windows and two integration failures during implementation. Both the admin-controller and route-allowlist suites passed after the fixes. Repository-wide lint still reports unrelated findings and generated web build output. Graphify was unavailable. Changes were kept local under the repository's explicit commit and PR authorization policy.
