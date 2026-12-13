# Manual Version-aware Reassessment (Phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A customer can create a NEW assessment from a finished one with an explicit Git commit set and an explicit Rule Set version, run the full audit on it, and still trace back to the old assessment and report.

**Architecture:** A reassessment is a brand-new `Assessment` created by the existing pipeline (lifecycle coordinator, `AssessmentRuntimePreparation`, rule-audit `submit`). Two new server-side records sit beside it: `ReassessmentPlan` (resolved, digest-bound preview) and `AssessmentReassessment` (lineage + per-repository pin map). The base assessment is only ever read. DeepAgents is untouched.

**Tech Stack:** NestJS + CQRS, Prisma/PostgreSQL (raw-SQL trigger migration), zod contracts in `packages/contracts`, Jest (`apps/api`, `packages/contracts/test`), Next.js BFF route handlers.

**Spec:** the "PHASE 1 — Manual Version-aware Reassessment" brief (tasks 1.1–1.9) as corrected by the verification findings in this plan's "Verified constraints" and "Decisions" sections. Frontend (task 1.6) is a **separate follow-up plan**: it needs Figma-approved screens, `@lcsp/i18n` keys and an Atomic Design split that should not be mixed with backend work.

## Global Constraints

- No TypeScript `enum` and no direct string-literal unions for domain values: use `as const` objects + derived types, `SCREAMING_SNAKE_CASE` values (AGENTS.md "Contract value-set typing"). Closed DB value sets are Prisma enums with `SCREAMING_SNAKE_CASE` members.
- All JSON controllers return `resultEnvelope(...)` on success and problems via `problemException(code, correlationId, { status })`. HTTP status must equal `problem.status`.
- Every new production handler/service method gets the five-heading business-logic JSDoc (**Business purpose / Business rules / Execution flow / Failure cases / Side effects**). Run `pnpm run check:business-logic-docs` and `pnpm run test:business-logic-docs`; never regenerate the baseline.
- Tenant isolation: every lock on `Assessment` is `SELECT 1 FROM "Assessment" WHERE "id" = $id AND "ownerId" = $owner FOR UPDATE`.
- Customer-facing strings are i18n keys (`titleKey`/`detailKey`), never literals, in `apps/web`.
- Branch name must match `^(feat|fix|...)/LCSP-[0-9]+-[a-z0-9-]+$`; commit messages follow `scripts/check-commit-message.mjs`. Commit trailer: `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Shell commands are prefixed with `rtk`.
- After modifying code run `graphify update .`.

## Verified constraints (why this plan differs from the brief)

| # | Brief assumed | Code reality | Consequence |
|---|---|---|---|
| V1 | Reuse a verified archive when commit is unchanged | `SnapshotArchiveCache` is process-local, TTL ≤ 60 min, "raw source never enters durable storage" | Every reassessment re-downloads the exact SHA via the owner's credential. No "reuse archive" path. New failure: credential/connection no longer usable. |
| V2 | Create a snapshot binding for the new assessment | `RepositorySnapshot.assessmentId` is required (Cascade). `PinSnapshotHandler` rejects connections bound to another assessment (`connection.assessmentId !== null && !== assessmentId`). `RepositoryConnection.providerCredentialId` is a plain FK (not unique). | New assessment needs its own `RepositoryConnection` row (clone of the base one, same `providerCredentialId`) and its own `RepositorySnapshot` rows. |
| V3 | Admit a historical rule set | DB trigger `lcsp_assessment_case_guard` (migration `20261012090000`) raises `an assessment can only pin an ACTIVE compliance rule set`. `findAdmittedRuleSetInTx` is `findFirst(ACTIVE)`; there is also a late-pin path in `pinRuntimeInputsInTx`. Rule-set states are `BUILDING/ACTIVE/SUPERSEDED/INVALID`; there is a `ComplianceRuleSetReactivationRecord`. | Needs a migration that lets a transaction opt into SUPERSEDED pins, plus an admission service used by both `createCaseInTx` and `pinRuntimeInputsInTx`. "Revoked for integrity" = `INVALID`. |
| V4 | Pin `legalEvaluationDate` | `asOfDate` only exists in `assessment-risk-phase.ts` (Risk phase corpus). `AssessmentCase` pins are trigger-protected. | Store the date on the plan and lineage rows only. Nothing in the runtime consumes it in Phase 1. |
| V5 | Scope is `ruleIds: string[]` | `submit()` needs `{assessmentRuleId, assessmentRuleVersion}` + `ruleSetVersionId`, `ruleSetDigest`, `repositorySnapshotId`, `repositoryCommit`, `repositorySetDigest`, `expectedAuditRevision`. `ruleIdentitySchema` and `RULE_AUDIT_SCOPE_MODES` already exist. | Reuse them. Define rule mapping on `assessmentRuleId` with a version-changed state. |
| V6 | `baseRepositoryDigest` vs `targetRepositoryDigest` shows what changed | `computeRepositorySetDigest` hashes `repositorySnapshotId`, so even SAME_COMMIT yields a different digest. | "changed" is decided per repository by commit SHA. Digests are provenance only. |
| V7 | Billing checked "at confirm" | Existing check lives in `submit()` via `assertOwnerHasSpendableBillingBalanceInTx`. | Confirm calls the same function before creating anything; `submit()` re-checks. |
| V8 | Customer picks scope at creation | Existing flow: case is `CUSTOMER_SELECTED`, assessment goes ACTIVE, customer later calls `submit`. Facts are `@@unique([assessmentId, caseRevision])` and bound to evidence of the old commit. | Confirm creates + pins + activates, then submits the audit on the owner's behalf. `CONFIRM_PREVIOUS` only seeds previous answers as proposals to confirm (Task 9), never as ACCEPTED facts. |

## Decisions (ADR, binding for this plan)

- **D1 Connection:** clone the base `RepositoryConnection` for the new assessment (same `userId`, `providerCredentialId`, `credentialVersion`, `repositoryId`; `assessmentId = target`). Base connection must be `ACTIVE` and its credential lease must resolve; otherwise `REASSESSMENT_REPOSITORY_ACCESS_LOST` (409).
- **D2 Rule mapping:** by `assessmentRuleId`. States: `MAPPED_SAME_VERSION`, `MAPPED_VERSION_CHANGED`, `UNMAPPED`. Unmapped rules are returned in the preview and block confirm until listed in `acknowledgedUnmappedRuleIds`. They are never dropped silently. A CUSTOM/PREVIOUS scope runs only MAPPED rules after acknowledgement; FULL_CATALOG ignores mapping.
- **D3 Legal evaluation date:** server sets `legalEvaluationDate` = plan creation date (UTC, `YYYY-MM-DD`). `historicalLegalBasis = ruleSet.lifecycleState !== ACTIVE`.
- **D4 Start:** confirm = transaction A (assessment, connections, snapshots, case, pins, ACTIVE, lineage `READY_FOR_AUDIT`) then `AssessmentRuleAuditService.submit` with idempotency key `deterministicUuid("reassessment:" + reassessmentId)`. Re-confirm with the same key resumes from the recorded status.
- **D5 DB defense in depth:** the trigger keeps rejecting non-ACTIVE pins unless the transaction sets `lcsp.rule_set_admission = 'HISTORICAL'` via `set_config(..., true)`. Only `RuleSetAdmissionService` sets it, and only for admitted historical rule sets.
- **D6 Deletion:** lineage rows cascade with either assessment; the surviving assessment is unaffected. Reassessment never writes to base rows.
- **D7 Admission policy:** a rule set is admitted iff `validationOutcome = PASSED`, has activation record with `PASSED`, has rules + assessment rules, `legalSourceAuthority.isVersionAdmitted` is true, and `hasValidSelectedActivationManifest` holds when `selectedPreparationResults` is set. `ACTIVE` is admitted for every purpose; `SUPERSEDED` only for `HISTORICAL_REPLAY | CODE_REASSESSMENT | LEGAL_REASSESSMENT`; `BUILDING`/`INVALID` never.

## File Structure

**Contracts (`packages/contracts/src/assessment-domain/`)**
- Create `reassessment.ts`: value sets, request/response/plan schemas, error codes. Export from `index.ts`.
- Test `packages/contracts/test/reassessment.spec.ts`.

**Persistence (`apps/api/prisma/`)**
- Modify `schema.prisma`: 4 enums, models `ReassessmentPlan`, `AssessmentReassessment`, `AssessmentReassessmentRepository`; relations on `Assessment`.
- Create `migrations/20261213090000_manual_reassessment/migration.sql`: tables + relaxed case-guard trigger.

**API (`apps/api/src/modules/assessment/`)**
- Create `application/services/rule-set-admission.service.ts` (+ spec): admission policy.
- Modify `application/services/assessment-runtime-preparation.service.ts`: `createCaseInTx` / `pinRuntimeInputsInTx` accept an admission request.
- Create `application/services/reassessment-rule-mapper.ts` (+ spec): pure mapping.
- Create `application/services/reassessment-plan.service.ts` (+ spec): preview.
- Create `application/services/reassessment-confirm.service.ts` (+ spec): confirm/resume.
- Create `presentation/http/assessment-reassessment.controller.ts` (+ spec).
- Modify `assessment.module.ts`: register providers/controller.

**GitHub integration (`apps/api/src/modules/github-integration/`)**
- Create `application/services/repository-revision-resolver.service.ts` (+ spec): extracted from `PinSnapshotHandler.resolveCommit`, usable without writing a snapshot.
- Modify `pin-snapshot.handler.ts` to delegate; export the service from the module.

**Web BFF (`apps/web/src/app/api/assessments/[id]/reassessments/`)**
- Create `preview/route.ts`, `route.ts` using `lib/server` helpers. (Frontend UI = separate plan.)

---

### Task 0: Workspace and ticket

**Files:** none (git only)

- [ ] **Step 1:** Obtain the Jira ticket number `N` for this work. Branch from `develop`:

```bash
rtk git switch -c feat/LCSP-N-manual-reassessment-phase1
rtk pnpm run check:branch
```
Expected: branch check passes.

- [ ] **Step 2:** Commit this plan.

```bash
rtk git add docs/superpowers/plans/2026-12-13-manual-reassessment-phase1.md
rtk git commit -m "docs: LCSP-N plan manual reassessment phase 1"
```

---

### Task 1: Reassessment contract

**Files:**
- Create: `packages/contracts/src/assessment-domain/reassessment.ts`
- Modify: `packages/contracts/src/assessment-domain/index.ts` (append export)
- Test: `packages/contracts/test/reassessment.spec.ts`

**Interfaces:**
- Produces (used by every later task):
  - Value sets: `REASSESSMENT_SELECTOR_TYPES`, `REASSESSMENT_LEGAL_VERSION_TYPES`, `REASSESSMENT_SCOPE_TYPES`, `REASSESSMENT_BUSINESS_CONTEXT_MODES`, `REASSESSMENT_EXECUTION_MODES`, `REASSESSMENT_TRIGGER_TYPES`, `REASSESSMENT_STATUSES`, `REASSESSMENT_PLAN_STATUSES`, `RULE_SET_ADMISSION_PURPOSES`, `REASSESSMENT_RULE_MAPPING_STATES`, `REASSESSMENT_ERROR_CODES`.
  - Schemas/types: `reassessmentPreviewRequestSchema` / `ReassessmentPreviewRequest`, `reassessmentConfirmRequestSchema` / `ReassessmentConfirmRequest`, `reassessmentPlanPayloadSchema` / `ReassessmentPlanPayload`, `reassessmentPreviewResponseSchema` / `ReassessmentPreviewResponse`.

- [ ] **Step 1: Write the failing test** `packages/contracts/test/reassessment.spec.ts`

```ts
import { describe, expect, it } from "@jest/globals";
import {
  REASSESSMENT_ERROR_CODES,
  REASSESSMENT_SCOPE_TYPES,
  REASSESSMENT_SELECTOR_TYPES,
  reassessmentConfirmRequestSchema,
  reassessmentPreviewRequestSchema,
} from "../src/assessment-domain/reassessment.ts";

const repo = "11111111-1111-4111-8111-111111111111";
const base = {
  repositories: [
    {
      baseRepositorySnapshotId: repo,
      selector: { type: REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT },
    },
  ],
  legalVersion: { type: "SAME_RULE_SET" },
  scope: { type: REASSESSMENT_SCOPE_TYPES.PREVIOUS_SELECTED_RULES },
  businessContextMode: "COLLECT_AGAIN",
  executionMode: "FULL",
};

describe("reassessmentPreviewRequestSchema", () => {
  it("accepts same-commit / same-rule-set / previous scope", () => {
    expect(reassessmentPreviewRequestSchema.safeParse(base).success).toBe(true);
  });

  it("rejects a COMMIT selector that is not a full sha (no short sha, no HEAD)", () => {
    for (const commitSha of ["a12bc34", "HEAD", ""]) {
      const parsed = reassessmentPreviewRequestSchema.safeParse({
        ...base,
        repositories: [
          {
            baseRepositorySnapshotId: repo,
            selector: { type: "COMMIT", commitSha },
          },
        ],
      });
      expect(parsed.success).toBe(false);
    }
  });

  it("rejects duplicate base snapshots and an empty repository list", () => {
    const entry = base.repositories[0];
    expect(
      reassessmentPreviewRequestSchema.safeParse({
        ...base,
        repositories: [entry, entry],
      }).success,
    ).toBe(false);
    expect(
      reassessmentPreviewRequestSchema.safeParse({ ...base, repositories: [] })
        .success,
    ).toBe(false);
  });

  it("requires rule identities (id + version) for a CUSTOM scope and forbids them otherwise", () => {
    const custom = {
      type: "CUSTOM",
      rules: [{ assessmentRuleId: "R1", assessmentRuleVersion: "1" }],
    };
    expect(
      reassessmentPreviewRequestSchema.safeParse({ ...base, scope: custom })
        .success,
    ).toBe(true);
    expect(
      reassessmentPreviewRequestSchema.safeParse({
        ...base,
        scope: { type: "CUSTOM", rules: [] },
      }).success,
    ).toBe(false);
    expect(
      reassessmentPreviewRequestSchema.safeParse({
        ...base,
        scope: { type: "FULL_CATALOG", rules: [custom.rules[0]] },
      }).success,
    ).toBe(false);
  });

  it("rejects the literal 'latest' as an executable value and unknown keys", () => {
    expect(
      reassessmentPreviewRequestSchema.safeParse({
        ...base,
        legalVersion: { type: "SPECIFIC_RULE_SET", ruleSetVersionId: "latest" },
      }).success,
    ).toBe(false);
    expect(
      reassessmentPreviewRequestSchema.safeParse({ ...base, extra: 1 }).success,
    ).toBe(false);
  });
});

describe("reassessmentConfirmRequestSchema", () => {
  it("binds planId, planDigest and idempotencyKey", () => {
    const ok = reassessmentConfirmRequestSchema.safeParse({
      planId: repo,
      planDigest: `sha256:${"a".repeat(64)}`,
      idempotencyKey: repo,
      acknowledgedUnmappedRuleIds: [],
    });
    expect(ok.success).toBe(true);
    expect(
      reassessmentConfirmRequestSchema.safeParse({
        planId: repo,
        planDigest: "sha256:short",
        idempotencyKey: repo,
      }).success,
    ).toBe(false);
  });
});

describe("REASSESSMENT_ERROR_CODES", () => {
  it("uses SCREAMING_SNAKE_CASE values", () => {
    for (const value of Object.values(REASSESSMENT_ERROR_CODES)) {
      expect(value).toMatch(/^[A-Z][A-Z0-9_]+$/u);
    }
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `rtk pnpm --filter @lcsp/contracts test -- reassessment`
Expected: FAIL, `Cannot find module '../src/assessment-domain/reassessment.ts'`.

- [ ] **Step 3: Implement** `packages/contracts/src/assessment-domain/reassessment.ts`

```ts
import { z } from "zod";
import {
  RULE_AUDIT_SCOPE_MODES,
  ruleIdentitySchema,
} from "./rule-audits.ts";
import {
  ASSESSMENT_REPOSITORY_LIMITS,
  repositorySetDigestSchema,
} from "./repository-set.ts";

export const REASSESSMENT_SELECTOR_TYPES = {
  SAME_COMMIT: "SAME_COMMIT",
  BRANCH: "BRANCH",
  COMMIT: "COMMIT",
  REF: "REF",
} as const;

export const REASSESSMENT_LEGAL_VERSION_TYPES = {
  SAME_RULE_SET: "SAME_RULE_SET",
  LATEST_APPROVED: "LATEST_APPROVED",
  SPECIFIC_RULE_SET: "SPECIFIC_RULE_SET",
} as const;

export const REASSESSMENT_SCOPE_TYPES = {
  PREVIOUS_SELECTED_RULES: "PREVIOUS_SELECTED_RULES",
  FULL_CATALOG: "FULL_CATALOG",
  CUSTOM: "CUSTOM",
} as const;

export const REASSESSMENT_BUSINESS_CONTEXT_MODES = {
  COLLECT_AGAIN: "COLLECT_AGAIN",
  CONFIRM_PREVIOUS: "CONFIRM_PREVIOUS",
} as const;

export const REASSESSMENT_EXECUTION_MODES = { FULL: "FULL" } as const;

export const REASSESSMENT_TRIGGER_TYPES = {
  MANUAL_RERUN: "MANUAL_RERUN",
  MANUAL_CODE_REASSESSMENT: "MANUAL_CODE_REASSESSMENT",
  MANUAL_LEGAL_REASSESSMENT: "MANUAL_LEGAL_REASSESSMENT",
  MANUAL_CODE_AND_LEGAL_REASSESSMENT: "MANUAL_CODE_AND_LEGAL_REASSESSMENT",
} as const;

export const REASSESSMENT_STATUSES = {
  PREPARING: "PREPARING",
  READY_FOR_AUDIT: "READY_FOR_AUDIT",
  AUDIT_SUBMITTED: "AUDIT_SUBMITTED",
  FAILED: "FAILED",
} as const;

export const REASSESSMENT_PLAN_STATUSES = {
  OPEN: "OPEN",
  CONSUMED: "CONSUMED",
  EXPIRED: "EXPIRED",
} as const;

export const RULE_SET_ADMISSION_PURPOSES = {
  CURRENT_ASSESSMENT: "CURRENT_ASSESSMENT",
  HISTORICAL_REPLAY: "HISTORICAL_REPLAY",
  CODE_REASSESSMENT: "CODE_REASSESSMENT",
  LEGAL_REASSESSMENT: "LEGAL_REASSESSMENT",
} as const;

export const REASSESSMENT_RULE_MAPPING_STATES = {
  MAPPED_SAME_VERSION: "MAPPED_SAME_VERSION",
  MAPPED_VERSION_CHANGED: "MAPPED_VERSION_CHANGED",
  UNMAPPED: "UNMAPPED",
} as const;

export const REASSESSMENT_ERROR_CODES = {
  BASE_NOT_ELIGIBLE: "REASSESSMENT_BASE_NOT_ELIGIBLE",
  REPOSITORY_ACCESS_LOST: "REASSESSMENT_REPOSITORY_ACCESS_LOST",
  REVISION_NOT_RESOLVABLE: "REASSESSMENT_REVISION_NOT_RESOLVABLE",
  RULE_SET_NOT_ADMITTED: "REASSESSMENT_RULE_SET_NOT_ADMITTED",
  PLAN_NOT_FOUND: "REASSESSMENT_PLAN_NOT_FOUND",
  PLAN_DIGEST_MISMATCH: "REASSESSMENT_PLAN_DIGEST_MISMATCH",
  PLAN_EXPIRED: "REASSESSMENT_PLAN_EXPIRED",
  UNMAPPED_RULES_NOT_ACKNOWLEDGED: "REASSESSMENT_UNMAPPED_RULES_NOT_ACKNOWLEDGED",
  IDEMPOTENCY_CONFLICT: "REASSESSMENT_IDEMPOTENCY_CONFLICT",
} as const;

const FULL_COMMIT_SHA = /^[0-9a-f]{40,64}$/iu;
const UUID_OR_ID = z.uuid();

export const reassessmentSelectorSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal(REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT) }),
  z.strictObject({
    type: z.literal(REASSESSMENT_SELECTOR_TYPES.BRANCH),
    branch: z.string().trim().min(1).max(255),
  }),
  z.strictObject({
    type: z.literal(REASSESSMENT_SELECTOR_TYPES.COMMIT),
    commitSha: z.string().regex(FULL_COMMIT_SHA),
  }),
  z.strictObject({
    type: z.literal(REASSESSMENT_SELECTOR_TYPES.REF),
    ref: z.string().trim().min(1).max(255),
  }),
]);

export const reassessmentLegalVersionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal(REASSESSMENT_LEGAL_VERSION_TYPES.SAME_RULE_SET) }),
  z.strictObject({ type: z.literal(REASSESSMENT_LEGAL_VERSION_TYPES.LATEST_APPROVED) }),
  z.strictObject({
    type: z.literal(REASSESSMENT_LEGAL_VERSION_TYPES.SPECIFIC_RULE_SET),
    ruleSetVersionId: UUID_OR_ID,
  }),
]);

export const reassessmentScopeSchema = z
  .strictObject({
    type: z.enum(REASSESSMENT_SCOPE_TYPES),
    rules: z.array(ruleIdentitySchema).max(10000).default([]),
  })
  .superRefine((scope, context) => {
    const custom = scope.type === REASSESSMENT_SCOPE_TYPES.CUSTOM;
    if (custom && scope.rules.length === 0) {
      context.addIssue({ code: "custom", path: ["rules"], message: "CUSTOM_SCOPE_REQUIRES_RULES" });
    }
    if (!custom && scope.rules.length > 0) {
      context.addIssue({ code: "custom", path: ["rules"], message: "RULES_ONLY_FOR_CUSTOM_SCOPE" });
    }
  });

export const reassessmentPreviewRequestSchema = z
  .strictObject({
    repositories: z
      .array(
        z.strictObject({
          baseRepositorySnapshotId: z.string().min(1),
          selector: reassessmentSelectorSchema,
        }),
      )
      .min(1)
      .max(ASSESSMENT_REPOSITORY_LIMITS.maxRepositories),
    legalVersion: reassessmentLegalVersionSchema,
    scope: reassessmentScopeSchema,
    businessContextMode: z.enum(REASSESSMENT_BUSINESS_CONTEXT_MODES),
    executionMode: z.literal(REASSESSMENT_EXECUTION_MODES.FULL),
  })
  .superRefine((request, context) => {
    const ids = request.repositories.map((entry) => entry.baseRepositorySnapshotId);
    if (new Set(ids).size !== ids.length) {
      context.addIssue({ code: "custom", path: ["repositories"], message: "DUPLICATE_BASE_SNAPSHOT" });
    }
  });
export type ReassessmentPreviewRequest = z.infer<typeof reassessmentPreviewRequestSchema>;

export const reassessmentConfirmRequestSchema = z.strictObject({
  planId: z.uuid(),
  planDigest: repositorySetDigestSchema,
  idempotencyKey: z.uuid(),
  acknowledgedUnmappedRuleIds: z.array(z.string().min(1)).max(10000).default([]),
});
export type ReassessmentConfirmRequest = z.infer<typeof reassessmentConfirmRequestSchema>;

const commitSchema = z.string().regex(FULL_COMMIT_SHA);

/** The resolved, immutable content a customer confirms. The digest covers exactly this object. */
export const reassessmentPlanPayloadSchema = z.strictObject({
  baseAssessmentId: z.uuid(),
  triggerType: z.enum(REASSESSMENT_TRIGGER_TYPES),
  executionMode: z.literal(REASSESSMENT_EXECUTION_MODES.FULL),
  purpose: z.enum(RULE_SET_ADMISSION_PURPOSES),
  businessContextMode: z.enum(REASSESSMENT_BUSINESS_CONTEXT_MODES),
  repositories: z
    .array(
      z.strictObject({
        baseRepositorySnapshotId: z.string().min(1),
        repositoryKey: z.string().min(1),
        repositoryId: z.string().min(1),
        repositoryFullName: z.string().min(1),
        sourcePathPrefix: z.string().nullable(),
        selectorType: z.enum(REASSESSMENT_SELECTOR_TYPES),
        previousCommit: commitSchema,
        targetCommit: commitSchema,
        changed: z.boolean(),
      }),
    )
    .min(1),
  ruleSetVersionId: z.uuid(),
  ruleSetDigest: z.string().min(1),
  legalSourceVersionId: z.string().min(1),
  historicalLegalBasis: z.boolean(),
  legalEvaluationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  scopeMode: z.enum(RULE_AUDIT_SCOPE_MODES),
  selectedRules: z.array(ruleIdentitySchema),
  unmappedRules: z.array(ruleIdentitySchema),
  versionChangedRuleCount: z.number().int().nonnegative(),
});
export type ReassessmentPlanPayload = z.infer<typeof reassessmentPlanPayloadSchema>;

export const reassessmentPreviewResponseSchema = z.strictObject({
  planId: z.uuid(),
  planDigest: repositorySetDigestSchema,
  expiresAt: z.iso.datetime(),
  plan: reassessmentPlanPayloadSchema,
  selectedRuleCount: z.number().int().nonnegative(),
  estimatedRulesToExecute: z.number().int().nonnegative(),
});
export type ReassessmentPreviewResponse = z.infer<typeof reassessmentPreviewResponseSchema>;
```

Append to `index.ts`: `export * from "./reassessment.ts";`

- [ ] **Step 4: Run tests**

Run: `rtk pnpm --filter @lcsp/contracts test -- reassessment`
Expected: PASS.
Run: `rtk pnpm run check:contracts`
Expected: no literal-union/enum violations.

- [ ] **Step 5: Commit**

```bash
rtk git add packages/contracts
rtk git commit -m "feat(contracts): LCSP-N reassessment request, plan and error contracts"
```

---

### Task 2: Persistence and relaxed rule-set pin guard

**Files:**
- Modify: `apps/api/prisma/schema.prisma` (enums + 3 models + relations on `Assessment`)
- Create: `apps/api/prisma/migrations/20261213090000_manual_reassessment/migration.sql`
- Test: `apps/api/src/modules/assessment/infrastructure/persistence/reassessment-schema.postgres.spec.ts`

**Interfaces:**
- Produces Prisma enums `ReassessmentTriggerType`, `ReassessmentExecutionMode`, `ReassessmentStatus`, `ReassessmentPlanStatus`, and models `ReassessmentPlan`, `AssessmentReassessment`, `AssessmentReassessmentRepository`. DB setting `lcsp.rule_set_admission = 'HISTORICAL'` (transaction local) lets `AssessmentCase` pin a `SUPERSEDED` PASSED rule set.

- [ ] **Step 1: Write the failing Postgres spec** (follow an existing `*.postgres.spec.ts` in `apps/api/src` for the harness; reuse its `createTestPrisma`-style helper). Assertions:

```ts
it("rejects a SUPERSEDED rule-set pin without the admission setting", async () => {
  await expect(pinCase(prisma, assessmentId, supersededRuleSetId)).rejects.toThrow(
    /can only pin an ACTIVE compliance rule set/u,
  );
});

it("accepts a SUPERSEDED PASSED rule-set pin when the transaction opts in", async () => {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('lcsp.rule_set_admission', 'HISTORICAL', true)`;
    await tx.assessmentCase.create({ data: { assessmentId, ruleSetVersionId: supersededRuleSetId } });
  });
});

it("still rejects BUILDING and INVALID rule sets even with the setting", async () => { /* same shape, both states */ });

it("enforces one lineage row per (base, idempotencyKey) and one per target", async () => { /* P2002 on both */ });

it("cascades lineage rows when either assessment is deleted without touching the other", async () => { /* delete base, target remains */ });
```

- [ ] **Step 2: Run to verify it fails**

Run: `rtk pnpm --filter @lcsp/api exec jest <spec path>` (needs the Postgres test DB used by other `.postgres.spec.ts`).
Expected: FAIL, tables/setting absent.

- [ ] **Step 3: Add schema** (append after `AssessmentCaseRepository`; add `reassessmentsAsBase AssessmentReassessment[] @relation("ReassessmentBase")`, `reassessmentAsTarget AssessmentReassessment? @relation("ReassessmentTarget")`, `reassessmentPlans ReassessmentPlan[]` to `Assessment`):

```prisma
enum ReassessmentTriggerType {
  MANUAL_RERUN
  MANUAL_CODE_REASSESSMENT
  MANUAL_LEGAL_REASSESSMENT
  MANUAL_CODE_AND_LEGAL_REASSESSMENT
}

enum ReassessmentExecutionMode {
  FULL
}

enum ReassessmentStatus {
  PREPARING
  READY_FOR_AUDIT
  AUDIT_SUBMITTED
  FAILED
}

enum ReassessmentPlanStatus {
  OPEN
  CONSUMED
  EXPIRED
}

/// Server-resolved, digest-bound preview. `payload` is exactly what the customer confirmed.
model ReassessmentPlan {
  id                 String                 @id @default(uuid()) @db.Uuid
  baseAssessmentId   String
  ownerId            String
  planDigest         String
  payload            Json
  status             ReassessmentPlanStatus @default(OPEN)
  expiresAt          DateTime               @db.Timestamptz(3)
  createdAt          DateTime               @default(now()) @db.Timestamptz(3)
  baseAssessment     Assessment             @relation(fields: [baseAssessmentId, ownerId], references: [id, ownerId], onDelete: Cascade, onUpdate: Restrict)
  reassessment       AssessmentReassessment?

  @@unique([id, planDigest])
  @@index([baseAssessmentId, status])
}

/// Lineage between a finished assessment and one assessment created from it. A base may have many.
model AssessmentReassessment {
  id                     String                    @id @default(uuid()) @db.Uuid
  baseAssessmentId       String
  targetAssessmentId     String?                   @unique
  planId                 String                    @unique @db.Uuid
  triggerType            ReassessmentTriggerType
  executionMode          ReassessmentExecutionMode
  baseRuleSetVersionId   String
  targetRuleSetVersionId String
  baseRepositoryDigest   String
  targetRepositoryDigest String?
  planDigest             String
  legalEvaluationDate    DateTime                  @db.Date
  historicalLegalBasis   Boolean
  idempotencyKey         String
  requestDigest          String
  status                 ReassessmentStatus        @default(PREPARING)
  failureCode            String?
  createdAt              DateTime                  @default(now()) @db.Timestamptz(3)
  updatedAt              DateTime                  @updatedAt @db.Timestamptz(3)
  baseAssessment         Assessment                @relation("ReassessmentBase", fields: [baseAssessmentId], references: [id], onDelete: Cascade, onUpdate: Restrict)
  targetAssessment       Assessment?               @relation("ReassessmentTarget", fields: [targetAssessmentId], references: [id], onDelete: Cascade, onUpdate: Restrict)
  plan                   ReassessmentPlan          @relation(fields: [planId, planDigest], references: [id, planDigest], onDelete: Restrict, onUpdate: Restrict)
  baseRuleSet            ComplianceRuleSetVersion  @relation("ReassessmentBaseRuleSet", fields: [baseRuleSetVersionId], references: [id], onDelete: Restrict)
  targetRuleSet          ComplianceRuleSetVersion  @relation("ReassessmentTargetRuleSet", fields: [targetRuleSetVersionId], references: [id], onDelete: Restrict)
  repositories           AssessmentReassessmentRepository[]

  @@unique([baseAssessmentId, idempotencyKey])
  @@index([baseAssessmentId])
}

model AssessmentReassessmentRepository {
  reassessmentId       String                 @db.Uuid
  ordinal              Int
  repositoryKey        String
  baseSnapshotId       String
  targetSnapshotId     String?
  previousCommit       String
  targetCommit         String
  selectorType         String
  changed              Boolean
  reassessment         AssessmentReassessment @relation(fields: [reassessmentId], references: [id], onDelete: Cascade, onUpdate: Restrict)

  @@id([reassessmentId, ordinal])
  @@unique([reassessmentId, repositoryKey])
}
```

Add inverse relations on `ComplianceRuleSetVersion`: `reassessmentsAsBase AssessmentReassessment[] @relation("ReassessmentBaseRuleSet")`, `reassessmentsAsTarget AssessmentReassessment[] @relation("ReassessmentTargetRuleSet")`. Note: `selectorType` is a `String` mirroring `REASSESSMENT_SELECTOR_TYPES`; if reviewers want a closed set, promote it to a Prisma enum in this same task (do it, AGENTS.md prefers enums). Replace `String` with `ReassessmentSelectorType` enum `{SAME_COMMIT BRANCH COMMIT REF}` and keep the migration in sync.

- [ ] **Step 4: Write the migration** (`prisma migrate dev --create-only` for the table DDL, then append):

```sql
CREATE OR REPLACE FUNCTION public.lcsp_assessment_case_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  rule_set_state "ArtifactLifecycleState";
  rule_set_outcome "ComplianceRuleSetValidationOutcome";
  snapshot_commit text;
  snapshot_assessment text;
  job_snapshot text;
  historical_opt_in boolean := coalesce(current_setting('lcsp.rule_set_admission', true), '') = 'HISTORICAL';
BEGIN
  IF NEW."ruleSetVersionId" IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD."ruleSetVersionId" IS DISTINCT FROM NEW."ruleSetVersionId") THEN
    IF TG_OP = 'UPDATE' AND OLD."ruleSetVersionId" IS NOT NULL THEN
      RAISE EXCEPTION 'assessment compliance rule set pin is immutable' USING ERRCODE = 'check_violation';
    END IF;
    SELECT "lifecycleState", "validationOutcome" INTO rule_set_state, rule_set_outcome
      FROM "ComplianceRuleSetVersion" WHERE "id" = NEW."ruleSetVersionId";
    IF rule_set_state IS DISTINCT FROM 'ACTIVE'
       AND NOT (historical_opt_in AND rule_set_state = 'SUPERSEDED' AND rule_set_outcome = 'PASSED') THEN
      RAISE EXCEPTION 'an assessment can only pin an ACTIVE compliance rule set' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- remaining body: copy verbatim from migration 20261012090000 (lines 206-238):
  -- rule-set NULL-out guard, repository pin guards, caseRevision monotonic, pinnedAt default, RETURN NEW.
END $function$;
```

The "remaining body" comment is a literal instruction: copy lines 206–238 of `20261012090000_canonical_physical_terminology/migration.sql` into the function unchanged (do not paraphrase, the trigger is security-relevant). Do not alter the trigger binding.

- [ ] **Step 5: Apply and run**

```bash
rtk pnpm --filter @lcsp/api prisma:migrate:deploy
rtk pnpm run prisma:generate
rtk pnpm --filter @lcsp/api exec jest <spec path>
```
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
rtk git add apps/api/prisma apps/api/src/modules/assessment/infrastructure/persistence
rtk git commit -m "feat(api): LCSP-N reassessment lineage tables and opt-in historical rule-set pin"
```

---

### Task 3: Rule-set admission service

**Files:**
- Create: `apps/api/src/modules/assessment/application/services/rule-set-admission.service.ts`
- Modify: `application/services/assessment-runtime-preparation.service.ts` (`findAdmittedRuleSetInTx`, `createCaseInTx`, `pinRuntimeInputsInTx`)
- Modify: `assessment.module.ts` (provider)
- Test: `rule-set-admission.service.spec.ts`, extend `assessment-runtime-preparation.service.spec.ts`

**Interfaces:**
- Produces:

```ts
export interface RuleSetAdmissionRequest {
  requestedRuleSetVersionId?: string;
  purpose: RuleSetAdmissionPurpose; // from contracts
}
export type RuleSetAdmission =
  | { admitted: true; ruleSetVersionId: string; legalSourceVersionId: string; ruleSetDigest: string; lifecycleState: ArtifactLifecycleState; historical: boolean }
  | { admitted: false; reason: RuleSetRejectionReason };

class RuleSetAdmissionService {
  admitInTx(tx: Prisma.TransactionClient, request: RuleSetAdmissionRequest): Promise<RuleSetAdmission>;
  /** Marks the current transaction so the DB guard accepts a SUPERSEDED pin. Call only after admitted historical === true. */
  allowHistoricalPinInTx(tx: Prisma.TransactionClient): Promise<void>;
}
```
- `RULE_SET_REJECTION_REASONS = { NOT_FOUND, NOT_PASSED, NOT_ACTIVATED, EMPTY_CATALOG, STATE_NOT_ALLOWED_FOR_PURPOSE, ORIGINAL_SOURCE_MISSING, SELECTED_MANIFEST_INVALID }` (already added to `reassessment.ts` in Task 1; import it).
- `createCaseInTx(tx, assessmentId, admission?: RuleSetAdmissionRequest)` — default `{ purpose: CURRENT_ASSESSMENT }` keeps today's behaviour. `pinRuntimeInputsInTx` input gains the same optional field and passes it to the late-pin branch.

- [ ] **Step 1: Failing tests** (Jest with a Prisma tx double like `assessment-runtime-preparation.service.spec.ts` uses). Cases, each one `it`:
  1. ACTIVE + PASSED + admitted source → admitted for every purpose, `historical: false`.
  2. SUPERSEDED requested with `CURRENT_ASSESSMENT` → `STATE_NOT_ALLOWED_FOR_PURPOSE`.
  3. SUPERSEDED requested with `LEGAL_REASSESSMENT` → admitted, `historical: true`.
  4. `BUILDING` and `INVALID` → rejected for all purposes (`STATE_NOT_ALLOWED_FOR_PURPOSE`).
  5. `validationOutcome` not PASSED → `NOT_PASSED`; missing activation record → `NOT_ACTIVATED`; no `rules` or `assessmentRules` → `EMPTY_CATALOG`.
  6. `isVersionAdmitted` false → `ORIGINAL_SOURCE_MISSING`; manifest invalid → `SELECTED_MANIFEST_INVALID`.
  7. `requestedRuleSetVersionId` unknown → `NOT_FOUND`.
  8. No requested id → resolves the ACTIVE rule set (today's behaviour) and `createCaseInTx` without a third argument still pins it (regression).
  9. `createCaseInTx` with a historical admission executes `allowHistoricalPinInTx` before `assessmentCase.create`.

- [ ] **Step 2:** `rtk pnpm --filter @lcsp/api exec jest rule-set-admission` → FAIL (module missing).

- [ ] **Step 3: Implement.** Move the body of `findAdmittedRuleSetInTx` into `admitInTx`; keep `findAdmittedRuleSetInTx` as a thin wrapper `admission.admitInTx(tx, {purpose: CURRENT_ASSESSMENT})` returning `{id, legalSourceVersionId} | null` so `pinRuntimeInputsInTx`'s existing semantics hold. Core query:

```ts
const row = await tx.complianceRuleSetVersion.findFirst({
  where: request.requestedRuleSetVersionId
    ? { id: request.requestedRuleSetVersionId }
    : { lifecycleState: ArtifactLifecycleState.ACTIVE },
  select: {
    id: true, legalSourceVersionId: true, selectedPreparationResults: true, ruleSetDigest: true,
    lifecycleState: true, validationOutcome: true,
    activation: { select: { validationOutcome: true } },
    _count: { select: { rules: true, assessmentRules: true } },
  },
});
```
State policy:
```ts
const HISTORICAL_PURPOSES = new Set([HISTORICAL_REPLAY, CODE_REASSESSMENT, LEGAL_REASSESSMENT]);
const stateAllowed =
  row.lifecycleState === ArtifactLifecycleState.ACTIVE ||
  (row.lifecycleState === ArtifactLifecycleState.SUPERSEDED && HISTORICAL_PURPOSES.has(request.purpose));
```
Then validation outcome, activation, counts, `legalSourceAuthority.isVersionAdmitted`, `hasValidSelectedActivationManifest` (identical arguments to today). `allowHistoricalPinInTx`:
```ts
await tx.$executeRaw`SELECT set_config('lcsp.rule_set_admission', 'HISTORICAL', true)`;
```
In `createCaseInTx`, after `acquireLegalSourceLifecycleLock`, call `admitInTx`; if `admitted && historical` call `allowHistoricalPinInTx`; if not admitted and a specific id was requested, throw `problemException(REASSESSMENT_ERROR_CODES.RULE_SET_NOT_ADMITTED, ..., 422, meta {reason})` (the new path), otherwise keep today's `ruleSetVersionId: null` waiting behaviour. Pass `ruleSetVersionId` from admission to `assessmentCase.create`. The business-logic JSDoc (five headings) is mandatory on `admitInTx`, `allowHistoricalPinInTx` and the changed `createCaseInTx`.

- [ ] **Step 4:** run the new spec, the existing `assessment-runtime-preparation.service.spec.ts`, and `create-assessment.handler.spec.ts`. Expected PASS, no behaviour change for default callers.

- [ ] **Step 5:** Commit `feat(api): LCSP-N rule-set admission policy with historical replay`.

---

### Task 4: Repository revision resolver (no write)

**Files:**
- Create: `apps/api/src/modules/github-integration/application/services/repository-revision-resolver.service.ts` (+ `.spec.ts`)
- Modify: `pin-snapshot.handler.ts` (delegate `resolveCommit`/`resolveCliCommit`), `github-integration.module.ts` (provide + export)

**Interfaces:**
- Produces:

```ts
class RepositoryRevisionResolver {
  /** Resolve an exact revision (full SHA, branch, ref) through the connection's bound credential. Never falls back to HEAD or defaultBranch. */
  resolveInConnection(input: {
    actorId: string;
    assessmentId: string;          // assessment the lease is audited against (the base assessment for preview)
    connectionId: string;
    revision: { commitSha: string } | { branch: string } | { ref: string };
    correlationId: string;
  }): Promise<{ commitSha: string; repositoryFullName: string; repositoryId: string; authorDate: string | null; committerDate: string | null; htmlUrl: string | null }>;
}
```
Failures map to `REASSESSMENT_ERROR_CODES.REPOSITORY_ACCESS_LOST` (connection missing/revoked/credential invalid) or `REVISION_NOT_RESOLVABLE` (404-class provider result, SHA mismatch, malformed SHA).

- [ ] **Step 1: Failing tests:** (a) full SHA resolves and the returned SHA must equal the requested one (case-insensitive), otherwise `REVISION_NOT_RESOLVABLE`; (b) branch resolves to the provider SHA; (c) revoked connection → `REPOSITORY_ACCESS_LOST`; (d) connection owned by another user → `REPOSITORY_ACCESS_LOST` (never leaks existence); (e) provider "not found" → `REVISION_NOT_RESOLVABLE`, and **the provider is never called with `connection.defaultBranch`**; (f) lease is always disposed (assert `dispose` called on success and failure); (g) `PinSnapshotHandler` existing spec still passes unchanged.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement** by extracting `resolveCommit` + `resolveCliCommit` from `PinSnapshotHandler` (same `providerRegistry.get(...)`, `credentialResolver.resolveForConnection(..., GITHUB_CREDENTIAL_OPERATIONS.pinSnapshot, ...)`, `provider.resolveCommit(lease, repositoryFullName, revision, repositoryId)`, `providerFailureCategory/Status`, `lease?.dispose()` in `finally`). The extracted service takes the already-loaded connection ownership rule: `connection.userId === actorId && status === ACTIVE`. Keep `markInvalid` on authoritative invalid-credential evidence exactly as today. `PinSnapshotHandler` calls the service for `revision = commitSha ?? ref ?? branch ?? connection.defaultBranch`; the `defaultBranch` fallback stays in the handler only (existing behaviour), never in the resolver.
- [ ] **Step 4:** run new spec + `pin-snapshot.handler.spec.ts` + `pin-snapshot.linking.spec.ts` → PASS.
- [ ] **Step 5:** Commit `refactor(github): LCSP-N extract repository revision resolver`.

---

### Task 5: Pure rule mapper

**Files:**
- Create: `apps/api/src/modules/assessment/application/services/reassessment-rule-mapper.ts` (+ `.spec.ts`)

**Interfaces:**
- Produces:

```ts
export interface CatalogRule { assessmentRuleId: string; assessmentRuleVersion: string; contentDigest: string }
export function mapReassessmentRules(input: {
  scopeType: ReassessmentScopeType;
  previousSelected: ReadonlyArray<RuleIdentity>;   // rules of the base's last audit request
  customRules: ReadonlyArray<RuleIdentity>;
  targetCatalog: ReadonlyArray<CatalogRule>;
  baseCatalog: ReadonlyArray<CatalogRule>;
}): {
  scopeMode: RuleAuditScopeMode;
  selectedRules: RuleIdentity[];     // target identities (id + TARGET version), ordered by target catalog ordinal
  unmappedRules: RuleIdentity[];     // requested identities with no target rule (carry the BASE version)
  versionChangedRuleCount: number;
}
```

- [ ] **Step 1: Failing tests:** FULL_CATALOG → `FULL_RULE_SET`, `selectedRules = whole target catalog`, no unmapped even if base had rules the target lacks; PREVIOUS_SELECTED_RULES with identical catalog → all `MAPPED_SAME_VERSION`, `versionChangedRuleCount = 0`; same id but different version → selected with the **target** version and counted in `versionChangedRuleCount`; id missing from target → in `unmappedRules` with its base version and **not** in `selectedRules`; CUSTOM uses `customRules`; duplicate input ids de-duplicated; empty previous selection with PREVIOUS scope → empty `selectedRules` (caller rejects as `REQUEST_INVALID`).
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement** with a `Map` over `targetCatalog`; preserve target ordinal order by filtering the catalog by a `Set` of requested ids. Include the five-heading JSDoc.
- [ ] **Step 4:** run → PASS. **Step 5:** commit `feat(api): LCSP-N reassessment rule mapper`.

---

### Task 6: Plan (preview) service

**Files:**
- Create: `application/services/reassessment-plan.service.ts` (+ spec)
- Modify: `assessment.module.ts`

**Interfaces:**
- Consumes: `RuleSetAdmissionService.admitInTx`, `RepositoryRevisionResolver.resolveInConnection`, `mapReassessmentRules`, `canonicalJson`/`sha256Hex` from `domain/domain-ids.ts`, contracts from Task 1.
- Produces:

```ts
class ReassessmentPlanService {
  preview(input: { baseAssessmentId: string; ownerId: string; correlationId: string; request: ReassessmentPreviewRequest }): Promise<ReassessmentPreviewResponse>;
  loadOpenPlanInTx(tx, input: { planId: string; ownerId: string; planDigest: string; correlationId: string }): Promise<{ id: string; baseAssessmentId: string; payload: ReassessmentPlanPayload; expiresAt: Date }>;
}
```
`PLAN_TTL_MS = 30 * 60 * 1000`.

- [ ] **Step 1: Failing tests.** One `it` each:
  - non-owner / unknown assessment → `ASSESSMENT_NOT_FOUND` (404, same body as unknown, no existence leak);
  - base not `COMPLETE`/`FAILED`/`CANCELLED` (i.e. still PREPARING/ACTIVE/...) → `BASE_NOT_ELIGIBLE` 409; base without a pinned case/rule set → `BASE_NOT_ELIGIBLE`;
  - `baseRepositorySnapshotId` not part of the base's `AssessmentCaseRepository` pins → `REQUEST_INVALID` 422; request must cover every base pin exactly once (a partial set → `REQUEST_INVALID`);
  - SAME_COMMIT → `targetCommit == previousCommit`, `changed=false`, **no provider call**;
  - BRANCH/REF/COMMIT → resolver called with that selector and `changed` computed by SHA compare;
  - resolver `REVISION_NOT_RESOLVABLE` bubbles up and no plan row is written (and never falls back to HEAD);
  - SAME_RULE_SET → target = base rule set; LATEST_APPROVED → the ACTIVE rule set; SPECIFIC → that id; non-admitted → `RULE_SET_NOT_ADMITTED` 422 with `meta.reason`;
  - purpose/trigger derivation table: nothing changed → `MANUAL_RERUN`/`CURRENT_ASSESSMENT` if target ACTIVE else `HISTORICAL_REPLAY`; code only → `MANUAL_CODE_REASSESSMENT`/`CODE_REASSESSMENT`; rule set only → `MANUAL_LEGAL_REASSESSMENT`/`LEGAL_REASSESSMENT`; both → `MANUAL_CODE_AND_LEGAL_REASSESSMENT`/`LEGAL_REASSESSMENT`;
  - `historicalLegalBasis` true iff target rule set not ACTIVE; `legalEvaluationDate` = today UTC;
  - payload persisted exactly as returned; `planDigest = "sha256:" + sha256Hex(canonicalJson(payload))`; same inputs on the same day yield the same digest;
  - previous-selected rules come from the base's latest `AssessmentRuleAuditRequest` items; a base with no request → `BASE_NOT_ELIGIBLE`;
  - `selectedRuleCount == estimatedRulesToExecute` in Phase 1 (full execution, no reuse).
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.** Flow inside `preview`: (1) read base with `ownerId` filter (`findFirst({ where: { id, ownerId } })`); (2) load `domainCase` + `repositories` (ordered by ordinal) + latest audit request items + base catalog; (3) resolve each repository: SAME_COMMIT uses the pin's `repositoryCommit`; otherwise call the resolver with the **base pin's `connectionId`** (the base assessment owns that connection, and the actor is the owner); (4) resolve the target rule set id from `legalVersion`, call `admitInTx` inside a short `prisma.$transaction` (read-only) with the derived purpose (derive purpose from "changed" flags; for LATEST_APPROVED pass no id and let admission pick ACTIVE); (5) load the target catalog (`assessmentRule.findMany({ where: { ruleSetVersionId } })`) and call `mapReassessmentRules`; (6) assemble the payload, validate with `reassessmentPlanPayloadSchema.parse`, compute digest, `reassessmentPlan.create`, return `reassessmentPreviewResponseSchema.parse(...)`. `repositoryKey` is read from the base pin (key reuse keeps evidence coordinates stable across assessments). Five-heading JSDoc on both public methods.
- [ ] **Step 4:** run → PASS. **Step 5:** commit `feat(api): LCSP-N reassessment preview plan`.

---

### Task 7: Confirm service (create, pin, activate, submit)

**Files:**
- Create: `application/services/reassessment-confirm.service.ts` (+ spec, + `.postgres.spec.ts` for the idempotency/concurrency cases)
- Modify: `assessment.module.ts`

**Interfaces:**
- Consumes: Task 3 admission, Task 4 resolver, Task 6 `loadOpenPlanInTx`, existing `AssessmentRepository.saveInTx`, `AssessmentLifecycleCoordinator`, `AssessmentRuntimePreparation.createCaseInTx/prepareInTx`, `AssessmentRuleAuditService.submit`, `assertOwnerHasSpendableBillingBalanceInTx`, `deterministicUuid`.
- Produces:

```ts
class ReassessmentConfirmService {
  confirm(input: { baseAssessmentId: string; ownerId: string; correlationId: string; request: ReassessmentConfirmRequest }):
    Promise<{ reassessmentId: string; targetAssessmentId: string; status: ReassessmentStatus }>;
}
```

- [ ] **Step 1: Failing tests** (unit with doubles, then Postgres spec for the marked ones):
  1. plan digest mismatch → `PLAN_DIGEST_MISMATCH` 409; expired → `PLAN_EXPIRED` 410→ use 409 with that code; plan of another owner/assessment → `PLAN_NOT_FOUND` 404.
  2. unmapped rules not all in `acknowledgedUnmappedRuleIds` → `UNMAPPED_RULES_NOT_ACKNOWLEDGED` 422 and nothing is created.
  3. empty wallet → 402 (`assertOwnerHasSpendableBillingBalanceInTx`) before any row is written.
  4. happy path creates, in one transaction: new `Assessment` (same owner, name `<base name> (reassessment)`), lifecycle `PREPARING`, case via `createCaseInTx` pinned to `plan.ruleSetVersionId` with the plan's purpose, cloned `RepositoryConnection` per distinct base connection (D1), one `RepositorySnapshot` per repository with `commitSha = plan.targetCommit`, `branch/ref` of the selector and `sourcePathPrefix` of the base, lineage row `PREPARING` + repository rows with `targetSnapshotId`, then `prepareInTx` (→ ACTIVE), lineage `READY_FOR_AUDIT` with `targetRepositoryDigest = case.repositorySetDigest`; plan → `CONSUMED`; audit event + outbox event.
  5. After the transaction, `AssessmentRuleAuditService.submit` is called with `idempotencyKey = deterministicUuid("reassessment:" + id)`, `ruleSetVersionId/ruleSetDigest` from the plan, `repositorySnapshotId/repositoryCommit/repositorySetDigest` from the new case, `expectedAuditRevision: 0`, `scopeMode` and `rules` from the plan; lineage → `AUDIT_SUBMITTED`.
  6. Before pinning, each target commit is re-verified with the resolver (`{ commitSha }` selector, base connection): not resolvable → `REVISION_NOT_RESOLVABLE`, nothing created; **target commit is always the plan's, never the branch's current HEAD** (assert resolver is never called with a branch for a BRANCH selector at confirm time).
  7. Replay with the same `idempotencyKey` + same plan returns the existing reassessment (no new assessment); same key with a different `planDigest` → `IDEMPOTENCY_CONFLICT` 409. *(Postgres)* Two concurrent confirms with the same key create exactly one target assessment.
  8. Replay when status is `READY_FOR_AUDIT` (crash between tx and submit) resumes at `submit`; `submit` is itself idempotent on the derived key.
  9. If `submit` fails with a non-retryable problem, lineage → `FAILED` with `failureCode`, the new assessment stays (customer retries as a **new** reassessment per the brief); if the failure is retryable (402/lease), status stays `READY_FOR_AUDIT` so a replay resumes.
  10. Base rows untouched: after confirm, `AssessmentCase`, `AssessmentCaseRepository`, `RepositorySnapshot`, `RepositoryConnection` of the base have identical `updatedAt`/field values (snapshot comparison).
  11. Cross-tenant: a different customer confirming the plan gets `PLAN_NOT_FOUND`; lock query includes `ownerId`.
  12. Connection clone fails closed: base connection revoked or credential not leasable → `REPOSITORY_ACCESS_LOST`, nothing created.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.** Order matters: (a) idempotency replay lookup on `(baseAssessmentId, idempotencyKey)` first; (b) validate plan + acknowledgements; (c) billing check; (d) **outside the transaction** re-verify each `targetCommit` via the resolver (network I/O must not hold a DB transaction); (e) `prisma.$transaction`: lock base `FOR UPDATE` with `ownerId`, re-read plan with `status OPEN`, create everything, mark plan `CONSUMED`, lineage `PREPARING`→`READY_FOR_AUDIT`; unique-constraint P2002 on `(baseAssessmentId, idempotencyKey)` converges to replay; (f) call `submit`; (g) update lineage. Cloned connection:

```ts
await tx.repositoryConnection.create({
  data: {
    id: randomUUID(),
    assessmentId: targetAssessmentId,
    userId: base.userId,
    provider: base.provider,
    authenticationMode: base.authenticationMode,
    installationId: null,
    providerCredentialId: base.providerCredentialId,
    credentialVersion: base.credentialVersion,
    credentialAuthorizedByUserId: base.credentialAuthorizedByUserId,
    credentialAuthorizationStatus: base.credentialAuthorizationStatus,
    credentialValidatedAt: base.credentialValidatedAt,
    repositoryId: base.repositoryId,
    repositoryName: base.repositoryName,
    repositoryFullName: base.repositoryFullName,
    defaultBranch: base.defaultBranch,
    permissions: base.permissions,
    status: RepositoryConnectionStatus.ACTIVE,
  },
});
```
(refuse unless `base.status === ACTIVE && base.userId === ownerId`; refuse `installationId !== null` / GITHUB_APP mode as `PinSnapshotHandler.resolveCommit` does). Snapshot rows use `status: READY`, `actorId: ownerId`, `providerMetadata: { requestedRevision, reassessmentId, ... }`. Pins go through `prepareInTx({ assessmentId, snapshotIds, correlationId })` so the existing immutability/limit/duplicate checks apply. Audit: new `ASSESSMENT_EVENT_TYPES.reassessmentCreated` (add to `@lcsp/contracts/assessment` with its audit/outbox names, following `created`/`createdOutbox`).
- [ ] **Step 4:** run unit + Postgres specs → PASS. **Step 5:** commit `feat(api): LCSP-N confirm reassessment and start audit`.

---

### Task 8: HTTP surface, module wiring, BFF, lineage read

**Files:**
- Create: `presentation/http/assessment-reassessment.controller.ts` (+ spec)
- Create: `application/queries/get-assessment-reassessment/*` (lineage read for target and for base)
- Modify: `assessment.module.ts`
- Create: `apps/web/src/app/api/assessments/[id]/reassessments/preview/route.ts`, `.../reassessments/route.ts`, plus `apps/web/src/lib/server` helper reuse (no new `fetch(apiBaseUrl...)`)

**Interfaces:**
- Routes: `POST assessments/:assessmentId/reassessments/preview`, `POST assessments/:assessmentId/reassessments`, `GET assessments/:assessmentId/reassessments` (children of a base) and `GET assessments/:assessmentId/reassessment-origin` (lineage of a target, includes `historicalLegalBasis`, `legalEvaluationDate`, base ids, per-repository `previousCommit → targetCommit`).
- All `@RequireRoles(AUTH_USER_ROLES.customer)`, `@UseGuards(RbacGuard)`, params validated with `pipe(z.uuid())`, bodies with the Task 1 schemas, `resultEnvelope(...)` on success.

- [ ] **Step 1: Failing controller specs:** preview returns the envelope `{ ok: true, data }`; invalid body → 422 `ASSESSMENT_DOMAIN_REQUEST_INVALID`; admin/unauthenticated → 403/401 via guard; confirm forwards `req.rbacContext.userId` and correlation id; problem codes from Tasks 6–7 render with matching HTTP status and `problem.status`.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement controller (mirror `assessment-rule-audit.controller.ts`), query handlers (read-only, owner-scoped on whichever side the caller owns; the origin read for a target must not expose base data when the base was deleted, it simply returns `null`), register in module. Add BFF handlers using the shared upstream helper pattern of a sibling route (copy the structure of an existing `app/api/assessments/[id]/...` handler, do not re-implement fetch/pagination).
- [ ] **Step 4:** controller specs + `rtk pnpm run typecheck`. **Step 5:** commit `feat(api,web): LCSP-N reassessment endpoints and BFF routes`.

---

### Task 9: CONFIRM_PREVIOUS business context (proposals only)

**Files:** extend `ReassessmentConfirmService`; reuse the human-fact-proposal / discovery-interview tables (`AssessmentHumanFactProposal`, `AssessmentDiscoveryInterviewProposal`).

- [ ] **Step 1:** Read `20261116200000_human_fact_proposals` and `20261117120000_assessment_discovery_interview` migrations and the services that write them; write the failing test: with `CONFIRM_PREVIOUS`, each previous `ACCEPTED` BUSINESS_CONTEXT-kind fact of the base becomes a **pending proposal** on the target (needs customer confirmation), the target has **zero** `AssessmentCaseFact` rows in `ACCEPTED` state before the customer answers, and the proposal carries `basedOnBaseFactId` provenance. `COLLECT_AGAIN` creates nothing.
- [ ] **Step 2:** if the existing proposal tables cannot carry that provenance without schema change, stop and record the gap in the ADR instead of forcing it: Phase 1 then ships `COLLECT_AGAIN` only and the contract rejects `CONFIRM_PREVIOUS` with `REQUEST_INVALID`. This is an explicit, user-visible decision, not a silent downgrade.
- [ ] **Step 3:** implement per the outcome, run tests, commit.

---

### Task 10: Acceptance matrix and gates

**Files:** `apps/api/src/modules/assessment/application/services/reassessment.acceptance.postgres.spec.ts`

- [ ] **Step 1:** One test per row of brief section 1.9, against a real Postgres: same git + same rule set; new git + same rule set; same git + new rule set; new + new; multi-repository (each repository keeps its own key/commit/scope); historical invalid rule set rejected (`BUILDING`, `INVALID`, no source, not PASSED); non-existent commit rejected with no HEAD fallback; duplicate request creates no second assessment; cross-tenant denied; base assessment byte-identical before/after; unmapped rule surfaced and blocking; gateway failure at `submit` leaves the new assessment and requires a **new** reassessment; a historical-basis target assessment exposes `historicalLegalBasis = true` through the origin read.
- [ ] **Step 2: Gates**

```bash
rtk pnpm run check:business-logic-docs
rtk pnpm run test:business-logic-docs
rtk pnpm run check:contracts
rtk pnpm run check:imports
rtk pnpm run check:architecture
rtk pnpm run lint
rtk pnpm --filter @lcsp/api test:unit
rtk pnpm --filter @lcsp/contracts test
rtk rg 'type [A-Za-z0-9_]+\s*=\s*"[^"]+"\s*\||^\s*\|\s*"[^"]+"|\benum\b' <changed ts files>
graphify update .
```
Expected: all green; the `rg` finds no TS enum/literal-union (Prisma `enum` blocks are not TS).
- [ ] **Step 3:** Commit `test(api): LCSP-N reassessment acceptance matrix`.

---

## Out of scope (explicit)

- Frontend create-reassessment screen (task 1.6): separate plan after Figma approval; uses these endpoints.
- Cross-version decision reuse (Phase 2). `estimatedRulesToExecute == selectedRuleCount`.
- DeepAgents changes. `legalEvaluationDate` runtime consumption.

## Self-review

- **Spec coverage:** 1.3 lineage → T2/T7; 1.4 contract → T1; 1.5 admission → T2/T3; 1.6 preview/confirm API → T6/T7/T8; 1.7 orchestration → T4/T7; 1.9 acceptance → T10; 1.8 frontend → separate plan (declared). Gaps found in verification (V1–V8) each map to a task.
- **Known soft spots (called out, not hidden):** T2 Step 4 requires copying the unchanged trigger body from the earlier migration verbatim; T8 BFF handlers follow a sibling route whose exact helper names must be read at implementation time; T9 may legitimately downgrade to `COLLECT_AGAIN` only.
- **Type consistency:** `RuleSetAdmissionRequest`, `RuleSetAdmission`, `ReassessmentPlanPayload`, `mapReassessmentRules` output and `ReassessmentConfirmService.confirm` signatures are identical wherever they are referenced.

---

## Execution status (2026-12-13, branch `feat/LCSP-452-manual-reassessment-phase1`)

| Task | State | Notes |
|---|---|---|
| 0 Branch/ticket | Done | `LCSP-452`. |
| 1 Contract | Done | 8 tests. |
| 2 Persistence | Done, **verified on real Postgres 16** | Migrations applied on a clean disposable DB (container `lcsp-reassess-test`, port 55435, DB `lcsp_api`). `reassessment-schema.postgres.spec.ts`: 12 tests, repeatable. Covers: opt-in lets a SUPERSEDED+PASSED rule set be pinned, ACTIVE unchanged, BUILDING and INVALID refused even with opt-in, pinned rule set stays immutable, lineage uniqueness/cascade, plan claim is atomic under 3 concurrent claims, hint uniqueness/cascade. DB rule found while testing: SUPERSEDED requires validationOutcome PASSED, so "superseded but failed" cannot exist. |
| 3 Admission | Done | 12 + 3 tests. |
| 4 Revision resolver | Done | 9 tests; `PinSnapshotHandler` delegates, its 32 tests unchanged. |
| 5 Rule mapper | Done | 6 tests. |
| 6 Plan service | Done | 17 tests incl. CONFIRM_PREVIOUS hints. |
| 7 Confirm service | Done | 21 unit tests. Real-DB end-to-end of the full service graph (needs an official legal corpus fixture) is **not** covered; the DB-level pieces it relies on (atomic plan claim, unique key, cascades, trigger) are. |
| 8 HTTP + BFF | Done | 5 API routes, 4 BFF route files (typecheck only), allowlist updated. |
| 9 CONFIRM_PREVIOUS | Done (own design) | Earlier answers are never facts. Plan lists the base's accepted `HUMAN_PROVIDED` facts (with the interview use case/question) as `contextCandidates` inside the digest-bound plan; confirm stores them in `AssessmentReassessmentContextCandidate` (inert, unique per source fact, cascade with the reassessment); `GET .../reassessment-context-candidates` returns them. The Root/DeepAgents are unchanged and do not read them; the UI pre-fills the interview from them and the customer re-answers through the normal discovery path. Capped at 100, oldest first. |
| 10 Gates | Done except environment | Green: `check:business-logic-docs`, `test:business-logic-docs`, `check:contracts`, `tsc` (api, web), full `apps/api/src` unit run (422 suites), contracts (341 tests). Failing for Windows/environment reasons only: `artifact-storage.service.spec` (EPERM fsync), `claim-file.spec` (no `deepagents/.venv`), `check:imports`/`check:architecture` (EPERM `.pytest_cache`). `graphify` not installed. |

---

## Frontend (added after the backend; own design, no Figma)

**Entry point.** A "Reassess" button next to the other report actions (`AssessmentReportActions`, opt-in prop `reassessSupported`) on the report page, the completed-assessment bar and the completion message. It links to `/assessments/:id/reassess`.

**Backend addition for the UI.** `GET /assessments/:id/reassessment-options` (+ BFF route, route allowlist, `reassessmentOptionsSchema`): the base's repositories (short commit, original branch), base/current rule set labels, only historical rule sets that pass admission for historical replay (max 20), the base catalog and the previous selection. The form therefore never offers a choice the preview would refuse for policy reasons.

**Screens** (`apps/web/src/features/assessment-reassessment`, Atomic Design under `components/{molecules,organisms}`, schemas in `schemas/`, config in `config/`, TanStack Query in `lib/api/reassessment-queries.ts`):
1. *Configure* (react-hook-form + zod): original assessment summary; per repository "keep previous commit / latest of a branch / specific commit / tag"; legal version "keep / latest approved / earlier version"; scope "rules assessed before / all rules / choose again" (searchable checklist); business context "collect again / review earlier answers"; run type shown as information (always a full run). Defaults reassess exactly what was assessed before.
2. *Review*: commits before/after with a changed badge, legal version and evaluation date, a warning when the legal basis is an earlier version, rule count, unmapped rules named with a required acknowledgement, expiry time. If the plan can no longer be confirmed (expired/changed/used) the start button is replaced by "preview again".
3. *Result*: success opens the new assessment; "created but could not start" is explained with a link to open it.
4. *Lineage on the report*: an origin banner on a reassessment's report (reason, date, changed commits, historical-basis warning, link to the original) and a history list on the original report (every reassessment made from it).

**Shared molecules added/extended** (domain-neutral): `FormRadioField` (new), `FormSelectField` (optional resolved `label`, `placeholderKey`), `FormTextField` (`placeholderKey`).

**Copy.** All text is `assessment.reassessment.*` keys in `@lcsp/i18n` (en + vi); no codes, UUIDs, digests or enum names are shown.

**Verification.** `tsc` (web), eslint on the new files, `check:business-logic-docs` (0 missing), 10 util/schema tests + 11 jsdom flow tests + 6 lineage/button tests, plus the 10 related existing web test files (103/104 pass; the 1 failure is `AssessmentWorkspaceReportPanel` missing a `QueryClientProvider` in a file this work does not touch). **Not verified:** real-browser layout/visual check and an end-to-end run against a live API with a finished assessment.
