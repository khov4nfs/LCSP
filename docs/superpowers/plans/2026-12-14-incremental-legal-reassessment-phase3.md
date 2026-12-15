# Incremental Legal Reassessment (Phase 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When the law changes but the customer's code does not, a reassessment re-runs only the rules whose legal dependencies actually changed, and re-binds (never copies) the earlier decision of every rule that is provably unaffected, while keeping legal provenance and decision integrity.

**Architecture:** A pure `LegalDependencyManifest` (portable ids, effective wording, incoming relations, pinned evaluation date) is computed per Assessment Rule. It is **stored at audit-submit time** so the base assessment's legal state is never reconstructed after the fact. A pure planner compares base and target manifests (plus the existing `AssessmentRuleLineage`) and classifies each rule. Stage A ships the correctness fixes, manifests, change analysis and an advisory plan in the preview. Stage B pre-seeds the new assessment's decision coverage with re-validated decisions *before* `AssessmentRuleAuditService.submit`, so the existing `reusedDecisionId` path and the Root agent are reused unchanged. DeepAgents (Python) is untouched.

**Tech Stack:** NestJS + CQRS, Prisma/PostgreSQL (additive migrations), zod contracts in `packages/contracts`, Jest (`apps/api`, `packages/contracts/test`).

**Spec:** the "PHASE 3 — Incremental Legal Reassessment" brief (tasks 3.1–3.6) as corrected by this plan's "Verified constraints" and "Decisions". Frontend (preview legal impact, review/acknowledge lists, "reused" badge, i18n keys, Figma) is a **separate follow-up plan**, as in Phase 1.

**Builds on (already merged to `develop`):** manual reassessment `docs/superpowers/plans/2026-12-13-manual-reassessment-phase1.md` (PR #819), history comparison and rule lineage `docs/superpowers/plans/2026-12-13-assessment-history-comparison-phase2.md`, legal effect engine (`LegalEffectiveProvisionService`, branch `feat/LCSP-447-legal-effect-engine`, merged).

## Global Constraints

- No TypeScript `enum`, no direct string-literal unions for domain values: `as const` objects + derived types, `SCREAMING_SNAKE_CASE` values; closed DB value sets are Prisma enums with `SCREAMING_SNAKE_CASE` members (AGENTS.md "Contract value-set typing"). Domain/API values live in `packages/contracts`.
- JSON controllers return `resultEnvelope(...)` on success and `problemException(code, correlationId, { status })` on failure; HTTP status equals `problem.status`.
- Every new or changed production handler/service method/business function gets the five-heading JSDoc (**Business purpose / Business rules / Execution flow / Failure cases / Side effects**). Snippets below omit it for brevity; the implementer must add it. Run `rtk pnpm run check:business-logic-docs` and `rtk pnpm run test:business-logic-docs`; never regenerate the baseline.
- Tenant isolation: locks on `Assessment` use `SELECT 1 FROM "Assessment" WHERE "id" = $id AND "ownerId" = $owner FOR UPDATE`.
- Customer-facing strings are `@lcsp/i18n` keys (`titleKey`/`detailKey`); no literals.
- Migrations are additive. Adding a value to a Prisma enum uses `ALTER TYPE ... ADD VALUE` in its **own** migration (it cannot be used in the transaction that adds it).
- Never add mock payloads outside `apps/web/src/public/assets/mocks`. (No web work in this plan.)
- Branch name `^(feat|fix|...)/LCSP-[0-9]+-[a-z0-9-]+$` with the ticket the user assigns (no ticket exists yet: ask before creating the branch). Commit trailer: `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Shell commands are prefixed with `rtk`. Unit test command used below (`UNIT`):
  `rtk pnpm --filter @lcsp/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts <path>`
  DB specs (`*.postgres.spec.ts`) need the disposable Postgres on 55435 + `prisma migrate deploy` (never `migrate reset`).

## Verified constraints (why this plan differs from the brief)

| # | Brief assumed | Code reality | Consequence |
|---|---|---|---|
| V1 | Compare "Legal Source V1 → V2 snapshots" | An assessment pins a `ComplianceRuleSetVersion` → one `LegalSourceVersion`. Rules have a stable `assessmentRuleId` across rule sets. `AssessmentRuleLineage` (UNCHANGED / MODIFIED / REPLACED / SPLIT / MERGED / REMOVED / NEW, with `PENDING_ADMIN_REVIEW` / `ADMIN_VERIFIED`) and `diffRuleSets` already exist and are built only from `contentDigest` + citations. | Analyze at two levels: rule level = **reuse the existing lineage** (`AssessmentRuleLineageService.ensure(base, target)`), provision level = new manifest diff. Do not rebuild lineage. |
| V2 | "Rule carry-forward" is the reusable diff | `classifyCarryForward` runs at **catalog preparation time** on a DRAFT source (admin), over citations only, and is shaped around `ProvisionWording` fingerprints. | Reuse its primitives (`provisionKey`, `legalTextFingerprints`, `readEffectiveProvisionWording`) but do not call it from the planner. Fix its fail-open behaviour (V3–V5) because carry-forward and Phase 3 share the same effect reader. |
| V3 | Resolver "may fall back to original text" is a risk | Confirmed and worse: `readEffectiveProvisionWording` (carry-forward-source-reader.ts) **discards `resolution.issues`** and `effective.get(key) ?? null` falls back to stored wording. `LegalEffectiveProvisionService` has **no assessment-side consumer** at all. | Task 1: fail-closed reader returning `unresolved` provisions. Manifest loader (Task 3) is the first assessment-side consumer. |
| V4 | Same-effective-date amendments need precedence or review | `resolveEffectiveProvisions` sorts by acting date then `relationId` — arbitrary but deterministic precedence. | Task 1: order-independent ties apply, order-dependent ties report new issue `SAME_DATE_CONFLICT` and apply nothing (review). |
| V5 | New exception may sit outside old citations | Nothing reads `LegalDocumentRelation` / `LegalDocumentReference` **incoming** to cited provisions. Relations have a cross-materialization stable `matchKey` and review states in `LegalDocumentRelationDecision`. | Manifest includes incoming relations and incoming resolved references (any kind, any review state) in its digest. |
| V6 | `AssessmentRule.sourceFingerprint` could anchor reuse | It hashes **chunk row ids** (`chunk.id:contentSha256`), which differ on every Legal Source Version. `contentDigest` = `sha256(canonicalJson(rulePacket))` is portable (its `sourceRefs` are `{documentId, locator, contentSha256}`) but excludes effective wording and incoming relations. | Never use `sourceFingerprint`. Manifest digest = new digest over portable ids that **includes** `AssessmentRule.contentDigest` as a component. |
| V7 | Compare base manifest vs target manifest | Base-time legal state is not recorded. Effective wording depends on relation review states that admins change later; recomputing the base manifest now would apply later-confirmed amendments retroactively and report "unchanged" wrongly. | Task 3 stores the manifest per audit item at `submit()`. Bases without a stored manifest (all legacy rows) are never reused — same precedent as `dependencyGraphComplete=false` ("no guessed backfill"). |
| V8 | Deterministic predicate `{factKey, operator, value, unit}` | `criteria` is a strict `{criterionId, legalRequirementIds, statement, investigationFocus}`; accepted facts are free text (`AssessmentCaseFact.statement`); `AssessmentFactNeed.valueKind` is typed but the resolved fact keeps no typed value. Nothing in `apps/api` or `deepagents` has a `predicate`. | **Task 3.5 (fact-based re-evaluation without LLM) is out of Phase 3** (Stage C, needs rule-authoring + typed fact storage + verification workflow). In this plan `REEVALUATE` still executes through Root; the planner only classifies and explains. |
| V9 | New reuse infrastructure | Intra-assessment reuse exists: `AssessmentRuleAuditService.submit` fills `AssessmentRuleAuditItem.reusedDecisionId` from the assessment's own RESOLVED + ACCEPTED coverage; Root reads coverage `resolutionState`; the completion gate needs RESOLVED + ACCEPTED current decisions. | Cross-assessment reuse = **pre-seed target coverage + decision before `submit`**. No change to `submit`, Root or Python. |
| V10 | Copy decision, evidence, facts into the new assessment | Evidence has a composite FK to the case's repository pin `(assessmentId, repositoryKey, repositoryCommit)`. Facts are unique per `(assessmentId, caseRevision)`; accepting a fact bumps `caseRevision` and invalidates older revisions. `ruleDecisionSchema` requires every confirmed-fact reference revision to equal `decision.caseRevision`. Phase 1 decided human answers are never copied as facts. | v1 reuse is restricted: every repository `changed=false`; decision has **no fact dependencies**; all evidence dependencies ACCEPTED on an unchanged pin. Fact cloning (EVIDENCE_CITED) is Stage C after a revision-binding spike. Human-provided facts are always re-confirmed (there is no expiry field to base anything else on). |
| V11 | Reuse goes through "current decision integrity gate" | `SubmitRuleDecisionHandler` requires a leased Root run (`authorizeInTx`) and has the persist logic inline; the gate is the pure `evaluateRuleDecisionGate(decision, context)` with `AssessmentCaseSupport.buildValidationContext`. | Task 6 extracts the persist half into `RuleDecisionRecorder`; reuse calls the same gate and recorder without Root authority. |
| V12 | `executionMode` is a plan field | Contract `REASSESSMENT_EXECUTION_MODES = { FULL }`, payload and request use `z.literal(FULL)`, Prisma enum `ReassessmentExecutionMode { FULL }`. `mapReassessmentRules` reports only **unmapped** (removed) rules, never **new** ones. | Stage A adds an optional `legalImpact` block to the preview (any mode). Stage B adds `INCREMENTAL` (enum migration). New rules are surfaced per Decision D7. |
| V13 | Analyzer lives in `legal-source/application/services/` and reports `affectedRuleIds` | `legal-source` has no knowledge of rules; rule tables live in `compliance-rule-set`. | Pure diff in `legal-source/domain/legal-change-analyzer.ts`; the service that joins impacted rules lives in `compliance-rule-set/application/services/legal-change-analyzer.service.ts`. |
| V14 | DoD: update without rescanning the repository | Phase 1 already re-verifies commits and re-pins snapshots; the archive is only downloaded by Root when a rule executes. | DoD wording: no Root investigation, evidence re-collection or LLM run for rules that pass revalidation. Whole-run download cost is not claimed. |

## Decisions (ADR, binding for this plan; the user may override D3, D4, D6, D7)

- **D1 Staging.** Stage A (Tasks 1–5) is read-only/advisory and shippable alone. Stage B (Tasks 6–9) changes execution. Stage C is listed, not planned.
- **D2 Manifest lifecycle.** Computed at `AssessmentRuleAuditService.submit` for the pinned rule set and stored on `AssessmentRuleAuditItem`. At preview the target manifest is computed and its digests are pinned in the plan payload. At confirm and at seeding it is recomputed; a mismatch rejects with `REASSESSMENT_LEGAL_PROJECTION_CHANGED` (409), because an admin may confirm a relation between preview and confirm.
- **D3 Completeness semantics.** `COMPLETE` = all of effective wording, incoming relations and rule content could be read. `INCOMPLETE` = cannot prove (no document graph or materialization, manifest not stored for the base) → never reused, executed by Root, **not** a review item. `UNRESOLVED` = a blocking effect issue touches a cited provision or one of its ancestors → `REQUIRES_REVIEW`.
- **D4 REQUIRES_REVIEW rules** are excluded from execution and must be named in `acknowledgedReviewRuleIds` at confirm (same pattern as `acknowledgedUnmappedRuleIds`). An admin resolves the relation, then the customer previews again.
- **D5 Evaluation date.** `legalEvaluationDate` (already on the plan, a UTC date) is evaluated as `T00:00:00.000Z` of that day, so an amendment effective that day applies.
- **D6 Action table (deterministic, from changed manifest components).**
  | Changed components | Action |
  |---|---|
  | none | `REVALIDATE` |
  | only `provisions` / `effectiveContent` | `REEVALUATE` |
  | only `incomingRelations` | `REEVALUATE` with `needsHumanReview=true` |
  | any of `applicability`, `exceptions`, `definitions`, `semanticClosure`, `ruleContent`, `effectPolicy` | `REINVESTIGATE` |
  | base manifest missing, or either side `INCOMPLETE` | `REINVESTIGATE` (reason says why) |
  | target `UNRESOLVED` | `REQUIRES_REVIEW` |
  | lineage `NEW` or `ADMIN_REJECTED` | `NEW_RULE` |
  | lineage `REMOVED` | `REMOVED_RULE` |
  | lineage `REPLACED`/`SPLIT`/`MERGED`, `PENDING_ADMIN_REVIEW` | `REQUIRES_REVIEW` |
  | lineage `REPLACED`/`SPLIT`/`MERGED`, `ADMIN_VERIFIED` | `REINVESTIGATE` |
  Until Stage C, only `REVALIDATE` saves work.
- **D7 New rules.** Request field `newRuleScope: NOTIFY_ONLY (default) | INCLUDE`. The plan always lists `newRules`; `INCLUDE` adds them to `selectedRules`; `NOTIFY_ONLY` never evaluates them silently and the preview says so.
- **D8 Reuse eligibility (v1).** All of: every repository `changed=false`; base decision `ACCEPTED` with `dependencyGraphComplete=true`; **no fact dependencies** (so every applicability decision that rests on business facts is re-run, deliberately); every evidence dependency `ACCEPTED` on an unchanged pin; the base audit item has a stored `COMPLETE` manifest whose `dependencyDigest` equals the target's; the target rule maps by exact `assessmentRuleId` (lineage `UNCHANGED` or `MODIFIED`); rebinding succeeds; the integrity gate accepts the rebound decision. Anything else falls through to Root with a `REJECTED` receipt that names the reason.
- **D9 Lineage storage.** Columns on `AssessmentRuleDecision`: `derivedFromDecisionId` (plain UUID, **no FK**, like `reusedDecisionId`, so deleting the base assessment never cascades into the derived one), `executionMethod` (Prisma enum), `validationReceiptId`. New table `AssessmentDecisionReuseReceipt`: one row per REVALIDATE rule, including REJECTED ones.

## File Structure

**Contracts (`packages/contracts/src/`)**
- Modify `legal-source/relations.ts`: add `SAME_DATE_CONFLICT`, `LEGAL_EFFECTIVE_PROVISION_BLOCKING_ISSUES`.
- Modify `legal-rule-catalog/carry-forward.ts`: `EFFECT_UNRESOLVED` citation change + classification.
- Create `assessment-domain/legal-dependency.ts`: completeness, manifest component, change type, rule action, execution method, reuse failure codes, `legalDependencyManifestSchema`, `legalImpactSchema`.
- Modify `assessment-domain/reassessment.ts`: optional `legalImpact`, `newRuleScope`, `acknowledgedReviewRuleIds`, `INCREMENTAL` (Stage B), new error codes.

**Persistence (`apps/api/prisma/`)**
- `schema.prisma` + `migrations/20261214090000_audit_item_legal_manifest` (Task 3): nullable `legalDependencyDigest`, `legalDependencyManifest`, on `AssessmentRuleAuditItem`; `legalEvaluationAt` on `AssessmentRuleAuditRequest`.
- `migrations/20261214100000_reassessment_incremental_mode` (Task 8): `ALTER TYPE "ReassessmentExecutionMode" ADD VALUE 'INCREMENTAL'`.
- `migrations/20261214110000_decision_reuse_lineage` (Task 8): enum `DecisionExecutionMethod`, three columns on `AssessmentRuleDecision`, model `AssessmentDecisionReuseReceipt`.

**Legal source (`apps/api/src/modules/legal-source/`)**
- Modify `domain/effective-provision-resolver.ts`, `application/services/legal-effective-provision.service.ts` (add `resolveWithRelations`).
- Create `domain/legal-change-analyzer.ts`.

**Legal rule catalog (`apps/api/src/modules/legal-rule-catalog/`)**
- Modify `application/services/carry-forward-source-reader.ts`, `domain/carry-forward-classification.ts`, `.../carry-forward-prepared-rules.handler.ts`.

**Compliance rule set (`apps/api/src/modules/compliance-rule-set/`)**
- Create `domain/legal-dependency-manifest.ts` (pure types, digest, diff).
- Create `application/services/legal-dependency-manifest.service.ts` (loader).
- Create `application/services/legal-change-analyzer.service.ts`.
- Register both services in `compliance-rule-set.module.ts` and export them.

**Assessment (`apps/api/src/modules/assessment/`)**
- Modify `application/services/assessment-rule-audit.service.ts` (store manifest at submit).
- Create `domain/reassessment-planner.ts` (pure).
- Create `application/services/reassessment-legal-impact.service.ts` (loads inputs, runs planner).
- Modify `application/services/reassessment-plan.service.ts` and `reassessment-confirm.service.ts`.
- Create `application/commands/submit-rule-decision/rule-decision-recorder.ts` (extracted, Task 6).
- Create `domain/decision-reuse.ts` (pure validator + rebinder).
- Create `application/services/reassessment-decision-reuse.service.ts` (seeding).

---

## STAGE A — Legal correctness, manifests, analysis, advisory plan

### Task 1: Fail-closed effect resolution (brief 3.1)

**Files:**
- Modify: `packages/contracts/src/legal-source/relations.ts` (the `LEGAL_EFFECTIVE_PROVISION_ISSUES` block, ~line 36)
- Modify: `apps/api/src/modules/legal-source/domain/effective-provision-resolver.ts` (+ `.spec.ts`)
- Modify: `apps/api/src/modules/legal-source/application/services/legal-effective-provision.service.ts` (+ spec)
- Modify: `apps/api/src/modules/legal-rule-catalog/application/services/carry-forward-source-reader.ts` (+ spec)
- Modify: `apps/api/src/modules/legal-rule-catalog/domain/carry-forward-classification.ts` (+ spec), `packages/contracts/src/legal-rule-catalog/carry-forward.ts`, `carry-forward-prepared-rules.handler.ts`
- Search `packages/i18n` and `apps/web` for the carry-forward classification labels (`CARRY_FORWARD_CLASSIFICATIONS` is used by `apps/web/tests/carry-forward-form.test.ts`); add the i18n key for the new classification wherever the existing four are labelled.

**Interfaces:**
- Produces (contracts): `LEGAL_EFFECTIVE_PROVISION_ISSUES.SAME_DATE_CONFLICT`; `LEGAL_EFFECTIVE_PROVISION_BLOCKING_ISSUES: ReadonlySet<LegalEffectiveProvisionIssue>` = every issue except `NOT_YET_EFFECTIVE`; `CARRY_FORWARD_CITATION_CHANGES.EFFECT_UNRESOLVED`, `CARRY_FORWARD_CLASSIFICATIONS.EFFECT_UNRESOLVED`.
- Produces (service): `LegalEffectiveProvisionService.resolveWithRelations(db, input): Promise<{ resolution: EffectiveProvisionResolution; relations: EvaluatedRelation[] }>`; `resolve` delegates to it.
- Produces (reader): `readEffectiveProvisionWording(...)` now returns `{ effective: Map<string, string[]>; unresolved: Set<string> }` (provision keys).
- Produces (domain): `ProvisionWording.effectUnresolved?: boolean`.

- [ ] **Step 1: Write failing resolver tests** in `effective-provision-resolver.spec.ts`:

```ts
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
const op = (relationId: string, oldText: string, newText: string, date = "2026-01-01"): AmendmentOperationInput => ({
  relationId, operation: O.REPLACE_TEXT, targetNodeId: "n1", sourceNodeId: `s-${relationId}`,
  reviewState: S.CONFIRMED, actingEffectiveDate: day(date), oldText, newText, replacementContent: null,
});
const source = [{ nodeId: "n1", documentId: "d1", content: "A pays 30 days. B files 10 days." }];

it("applies same-date amendments that do not interact, in either order", () => {
  const r = resolveEffectiveProvisions(source, [op("r2", "10 days", "20 days"), op("r1", "30 days", "60 days")], day("2026-06-01"));
  expect(r.issues).toEqual([]);
  expect(r.provisions[0].effectiveContent).toBe("A pays 60 days. B files 20 days.");
});
it("applies neither same-date amendment when the order changes the result", () => {
  const r = resolveEffectiveProvisions(source, [op("r1", "30 days", "60 days"), op("r2", "30 days", "90 days")], day("2026-06-01"));
  expect(r.provisions).toEqual([]);
  expect(r.issues.map((i) => i.issue)).toEqual([I.SAME_DATE_CONFLICT, I.SAME_DATE_CONFLICT]);
});
it("treats three same-date amendments on one provision as a conflict", () => { /* r1,r2,r3 disjoint phrases → all SAME_DATE_CONFLICT (k>2 is never proven independent) */ });
it("does not tie amendments on different provisions or on different dates", () => { /* existing ordering behaviour unchanged */ });
```

- [ ] **Step 2: Run to confirm failure.** `UNIT apps/api/src/modules/legal-source/domain/effective-provision-resolver.spec.ts` → FAIL (`SAME_DATE_CONFLICT` undefined).

- [ ] **Step 3: Implement.** In `relations.ts` add `SAME_DATE_CONFLICT: "SAME_DATE_CONFLICT"` and export `LEGAL_EFFECTIVE_PROVISION_BLOCKING_ISSUES`. In the resolver, before the loop build tie groups of **applicable** operations (confirmed, in force, known target) and consult them inside the loop:

```ts
const tieKey = (o: AmendmentOperationInput) => `${o.targetNodeId}|${o.actingEffectiveDate!.getTime()}`;
const ties = new Map<string, AmendmentOperationInput[]>();
for (const o of ordered)
  if (o.reviewState === S.CONFIRMED && o.actingEffectiveDate && o.actingEffectiveDate.getTime() <= evaluatedAt.getTime() && sourceById.has(o.targetNodeId))
    ties.set(tieKey(o), [...(ties.get(tieKey(o)) ?? []), o]);

// inside the loop, after the TARGET_REMOVED check and before applyOperation:
const tie = ties.get(tieKey(operation))!;
if (tie.length > 1 && !orderIndependent(current.effectiveContent ?? "", tie)) {
  report(I.SAME_DATE_CONFLICT);
  continue;
}

function orderIndependent(content: string, group: ReadonlyArray<AmendmentOperationInput>): boolean {
  if (group.length !== 2) return false; // more than two ties are never proven independent
  const run = (a: AmendmentOperationInput, b: AmendmentOperationInput) => {
    const first = applyOperation(content, a);
    if (typeof first !== "string") return JSON.stringify(first);
    return JSON.stringify(applyOperation(first, b));
  };
  return run(group[0], group[1]) === run(group[1], group[0]);
}
```

Update the resolver JSDoc "Failure cases" with `SAME_DATE_CONFLICT`.

- [ ] **Step 4: Run resolver spec** → PASS (including the pre-existing cases).

- [ ] **Step 5: Write failing reader tests** (`carry-forward-source-reader.spec.ts`). Fake `LegalEffectiveProvisionService.resolve` returning issues. Cases: issue `NOT_CONFIRMED` on a cited node → `unresolved` contains its key; issue on an **ancestor** node of a cited node → unresolved; `NOT_YET_EFFECTIVE` → not unresolved; issue on an unrelated node → not unresolved; no service / no materialization → `{ effective: empty, unresolved: empty }` (unchanged behaviour, documented).

- [ ] **Step 6: Implement the reader change.** Fetch the materialization's `LegalDocumentNode {nodeId, parentNodeId}` once, map cited chunks to nodes via `LegalDocumentChunkNode` (extend the existing mapping query so it is **not** filtered to changed nodes only), compute each cited node's ancestor set, and mark a provision key unresolved when any blocking issue's `targetNodeId` is in `{node} ∪ ancestors(node)`. Use `LEGAL_EFFECTIVE_PROVISION_BLOCKING_ISSUES`.

- [ ] **Step 7: Failing classification tests** (`carry-forward-classification.spec.ts`): unchanged stored text + `effectUnresolved: true` on the draft → classification `EFFECT_UNRESOLVED`, rule not carried; severity order `CITATION_REMOVED > CONTENT_CHANGED > EFFECT_UNRESOLVED > AMENDED`. Implement: add `EFFECT_UNRESOLVED` constants, severity map `{AMENDED:1, EFFECT_UNRESOLVED:2, CONTENT_CHANGED:3, REMOVED:4}`, and in `changeOf` return `CHANGE.EFFECT_UNRESOLVED` after the stored-text check and before the effective-text check when `draft.effectUnresolved`. The handler builds `draftWording` with `effectUnresolved: unresolved.has(key)`. Map the new outcome to `OUTCOME.NEEDS_PREPARATION` (existing branch handles any non-UNCHANGED classification).

- [ ] **Step 8: Service method.** Add `resolveWithRelations` (returns the already-computed `evaluation.relations` next to the resolution) and make `resolve` call it; extend `legal-effective-provision.service.spec.ts`.

- [ ] **Step 9: Run** `UNIT apps/api/src/modules/legal-source apps/api/src/modules/legal-rule-catalog` and `rtk pnpm --filter @lcsp/contracts test`; run `rtk pnpm run check:contracts`. All green.

- [ ] **Step 10: Commit** `fix(legal-source): LCSP-452 fail closed on unresolved or same-date amendments`.

---

### Task 2: Legal dependency manifest — pure model, digest, diff (brief 3.2)

**Files:**
- Create: `packages/contracts/src/assessment-domain/legal-dependency.ts` (export from `index.ts`), test `packages/contracts/test/legal-dependency.spec.ts`
- Create: `apps/api/src/modules/compliance-rule-set/domain/legal-dependency-manifest.ts` (+ `.spec.ts`)

**Interfaces:**
- Produces (contracts):

```ts
export const LEGAL_DEPENDENCY_COMPLETENESS = { COMPLETE: "COMPLETE", INCOMPLETE: "INCOMPLETE", UNRESOLVED: "UNRESOLVED" } as const;
export const MANIFEST_COMPONENTS = {
  PROVISIONS: "PROVISIONS", EFFECTIVE_CONTENT: "EFFECTIVE_CONTENT", DEFINITIONS: "DEFINITIONS",
  EXCEPTIONS: "EXCEPTIONS", APPLICABILITY: "APPLICABILITY", SEMANTIC_CLOSURE: "SEMANTIC_CLOSURE",
  INCOMING_RELATIONS: "INCOMING_RELATIONS", RULE_CONTENT: "RULE_CONTENT", EFFECT_POLICY: "EFFECT_POLICY",
} as const;
export const provisionRefSchema = z.strictObject({ documentId: z.string().min(1), locator: z.string().min(1), contentSha256: z.string().min(1) });
export const legalDependencyManifestSchema = z.strictObject({
  assessmentRuleId: z.string().min(1),
  primaryProvisions: z.array(provisionRefSchema),
  definitions: z.array(provisionRefSchema),
  exceptions: z.array(provisionRefSchema),
  exceptionTextDigests: z.array(z.string()),          // LegalRequirement exceptions/qualifiers are text, not provisions
  applicabilityConditions: z.array(z.string()),        // sha256 of each condition text, sorted
  semanticClaimIds: z.array(z.string()),
  effectDependencies: z.array(z.strictObject({ relationId: z.string(), issue: z.string().nullable() })),
  incomingRelations: z.array(z.strictObject({ matchKey: z.string(), kind: z.string(), reviewState: z.string(), fromDocumentId: z.string(), evidenceSha256: z.string() })),
  effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  effectPolicyRevision: z.string().min(1),
  semanticClosureDigest: z.string(), effectiveContentDigest: z.string(), incomingRelationsDigest: z.string(),
  ruleContentDigest: z.string(), dependencyDigest: z.string(),
  completeness: z.enum(LEGAL_DEPENDENCY_COMPLETENESS),
  incompleteReasons: z.array(z.string()),
});
```

- Produces (domain): `computeLegalDependencyDigest(input): string`; `diffManifests(base, target): { unchanged: boolean; changed: ManifestComponent[] }`; `EFFECT_POLICY_REVISION = "legal-effect-v1"` (bump whenever the resolver semantics change).

- [ ] **Step 1: Failing tests** (`legal-dependency-manifest.spec.ts`):
  - digest is identical for the same content with arrays in a different order;
  - digest ignores `effectiveDate` and any row/chunk id (feed two inputs that differ only in a random `chunkId` field);
  - digest changes when each of: a provision `contentSha256`, an effective-content digest, an applicability condition, an exception digest, an incoming relation (added, or `reviewState` SUGGESTED→CONFIRMED), `ruleContentDigest`, `effectPolicyRevision` changes (one test per component);
  - `diffManifests` returns exactly the changed components, and `unchanged=true` only when every component digest is equal **and** both are `COMPLETE`.

- [ ] **Step 2: Run** → FAIL.

- [ ] **Step 3: Implement.** Use the same `canonicalJson`/`sha256Hex` that `compliance-rule-set-activation.service.ts` imports. Digest exactly as the brief, plus the new components:

```ts
export function computeLegalDependencyDigest(i: DigestInput): string {
  return `sha256:${sha256Hex(canonicalJson({
    provisions: sortRefs(i.provisions),
    semanticClosure: i.semanticClosureDigest,
    exceptions: [...sortRefs(i.exceptions), ...[...i.exceptionTextDigests].sort()],
    applicability: [...i.applicabilityConditions].sort(),
    effectiveContent: i.effectiveContentDigest,
    incomingRelations: i.incomingRelationsDigest,
    ruleContent: i.ruleContentDigest,
    effectPolicyRevision: i.effectPolicyRevision,
  }))}`;
}
```

Per-component digests are computed the same way over their own slice so `diffManifests` can say *which* component moved.

- [ ] **Step 4: Run** → PASS. Run `rtk pnpm --filter @lcsp/contracts test -- legal-dependency` and `rtk pnpm run check:contracts`.

- [ ] **Step 5: Commit** `feat(contracts): LCSP-452 legal dependency manifest model and digest`.

---

### Task 3: Manifest loader and storage at audit submit (brief 3.2, constraint V7)

**Files:**
- Create: `apps/api/src/modules/compliance-rule-set/application/services/legal-dependency-manifest.service.ts` (+ `.spec.ts`, + `.postgres.spec.ts`)
- Modify: `apps/api/prisma/schema.prisma`; create `migrations/20261214090000_audit_item_legal_manifest/migration.sql`
- Modify: `apps/api/src/modules/assessment/application/services/assessment-rule-audit.service.ts` (`submit`, around the `reusable` map ~line 700) and its spec
- Modify: `compliance-rule-set.module.ts` (provide + export), `assessment.module.ts` already imports `ComplianceRuleSetModule` and `LegalSourceModule`.

**Interfaces:**
- Produces: `LegalDependencyManifestService.build(db, { ruleSetVersionId: string; evaluatedAt: Date; ruleIds?: string[] }): Promise<Map<string, LegalDependencyManifest>>`.
- Produces (schema): `AssessmentRuleAuditRequest.legalEvaluationAt DateTime? @db.Timestamptz(3)`; `AssessmentRuleAuditItem.legalDependencyDigest String?`, `AssessmentRuleAuditItem.legalDependencyManifest Json?`.

Loader algorithm (reads only, no writes):
1. Rule set → `legalSourceVersionId`; load `AssessmentRule` (+ `contentDigest`, `criteria`) with `AssessmentRuleLegalRequirement` → `LegalRequirement` (`applicabilityConditions`, `qualifiers`, `exceptions`, `applicabilityLogic`, `claimBindings`) and `LegalRequirementProvenance` (`documentId`, `locator`, `contentSha256`, `legalEffectStatus`, `chunkId`).
2. Latest `LegalDocumentMaterialization` of that source (same lookup as `readEffectiveProvisionWording`). None → every manifest `INCOMPLETE` with reason `NO_DOCUMENT_GRAPH`.
3. `LegalEffectiveProvisionService.resolveWithRelations` at `evaluatedAt`. Fingerprint each cited provision's **effective** wording with `legalTextFingerprints`; a removed provision contributes an empty marker. Blocking issues on a cited node or ancestor (reuse the Task 1 ancestor logic: extract it into a shared helper `citedNodeScope(materializationId, chunkIds)` used by both the reader and this service) → `UNRESOLVED`; `NOT_YET_EFFECTIVE` issues are recorded in `effectDependencies` but do not block.
4. Incoming relations: `LegalDocumentRelation` of the materialization whose `toNodeId` ∈ cited nodes ∪ ancestors, or `toNodeId IS NULL AND toDocumentId` = a cited document; plus `LegalDocumentReference` rows with `toNodeId` in that set coming from another document. Review state comes from `resolveWithRelations().relations` (`EvaluatedRelation.reviewState`); `REJECTED` stays in the digest so un-rejecting is visible. Identify by `matchKey` (stable across materializations), never by `id`.
5. Semantic closure: only when the rule set has a `LegalSemanticGraph`; rebuild the graph shape and call the existing TS function `semanticClosure(graph, anchorId)` from `compliance-rule-set/domain/source-completeness.ts` (the TS twin of `deepagents/rule_set_preparation/semantic_closure.py`; do **not** port the Python). No graph (selected-result publication has none) → `semanticClaimIds: []`, closure digest of the empty list; this is not an incompleteness reason.
6. Assemble the manifest, compute digests, set `completeness`.

- [ ] **Step 1: Failing unit tests** with an in-memory Prisma fake (pattern: `reassessment-confirm.service.spec.ts`): (a) unchanged law twice → identical `dependencyDigest`; (b) a new incoming CONFIRMED `AMENDS` relation onto a cited node changes `incomingRelationsDigest` only; (c) a SUGGESTED amendment on a cited node → `UNRESOLVED`; (d) a SUGGESTED amendment on an **unrelated** node → `COMPLETE`; (e) no materialization → `INCOMPLETE`/`NO_DOCUMENT_GRAPH`; (f) two Legal Source Versions with identical text but different chunk row ids → same digest (guards V6).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement the service. Step 4: Run** → PASS.
- [ ] **Step 5: Postgres spec** `legal-dependency-manifest.postgres.spec.ts`: seed two legal source versions with an amendment relation, assert the target digest moves only after the relation is CONFIRMED and its acting document is in force on `evaluatedAt`.
- [ ] **Step 6: Migration + schema** (additive, nullable). Run `rtk pnpm --filter @lcsp/api exec prisma migrate deploy` against the disposable DB; `rtk pnpm --filter @lcsp/api exec prisma generate`.
- [ ] **Step 7: Failing `submit` test** (`assessment-rule-audit.service.spec.ts`): the created items carry `legalDependencyDigest` / `legalDependencyManifest` for the chosen rules and the request carries `legalEvaluationAt`; and when the manifest service throws, the audit request is **still created** with null manifest columns (storing is best-effort; reuse later fails closed).
- [ ] **Step 8: Implement in `submit`.** Compute the manifests **before** the transaction (rule sets are immutable once published, so the pinned `ruleSet.id` is stable; keeps the transaction short), then write them in `rules: { create: chosen.map(...) }`. Use `evaluatedAt = new Date()` for ordinary submits; reassessment submits pass the plan's pinned day (Task 5 passes it via an optional `legalEvaluationDate` on the internal call; the public `SubmitRuleAudit` contract is unchanged).
- [ ] **Step 9: Run** `UNIT apps/api/src/modules/assessment/application/services/assessment-rule-audit.service.spec.ts apps/api/src/modules/compliance-rule-set` → PASS. **Step 10: Commit** `feat(assessment): LCSP-452 store legal dependency manifest on audit items`.

---

### Task 4: Legal change analyzer (brief 3.3)

**Files:**
- Create: `apps/api/src/modules/legal-source/domain/legal-change-analyzer.ts` (+ `.spec.ts`) — pure.
- Create: `apps/api/src/modules/compliance-rule-set/application/services/legal-change-analyzer.service.ts` (+ spec) — joins rules.
- Modify: `packages/contracts/src/assessment-domain/legal-dependency.ts` (`LEGAL_CHANGE_TYPES`, `legalChangeReportSchema`)

**Interfaces:**
- Produces (contracts): `LEGAL_CHANGE_TYPES` with exactly the brief's nine values (`PROVISION_ADDED`, `PROVISION_REMOVED`, `PROVISION_AMENDED`, `EFFECT_STATUS_CHANGED`, `DEFINITION_CHANGED`, `EXCEPTION_ADDED`, `APPLICABILITY_CHANGED`, `REFERENCE_CHANGED`, `UNRESOLVED_EFFECT`) and
  `legalChangeReportSchema = { baseLegalVersion, targetLegalVersion, changes: [{ type, documentId, locator, affectedRuleIds[] }], uncoveredNewProvisions: [{documentId, locator}] }`.
- Produces (domain): `analyzeLegalChanges(base: Map<ruleId, LegalDependencyManifest>, target: Map<ruleId, LegalDependencyManifest>, newProvisionKeys: readonly string[]): LegalChange[]`.
- Produces (service): `LegalChangeAnalyzerService.analyze(baseRuleSetVersionId, targetRuleSetVersionId, evaluatedAt, baseManifests?): Promise<LegalChangeReport>`.

Mapping rules (pure, over manifests; a change is attributed to the provision's `provisionKey(documentId, locator)` and lists every rule that cites or depends on it):
- cited in target only → `PROVISION_ADDED`; base only → `PROVISION_REMOVED`; same key, different `contentSha256` or different effective digest → `PROVISION_AMENDED`.
- provenance `legalEffectStatus` differs → `EFFECT_STATUS_CHANGED`.
- `definitions` set differs → `DEFINITION_CHANGED`; `exceptions`/`exceptionTextDigests`/new incoming relation of kind `AMENDS` or an exception claim → `EXCEPTION_ADDED`.
- `applicabilityConditions` differ → `APPLICABILITY_CHANGED`; incoming/outgoing reference digest differs (not an exception) → `REFERENCE_CHANGED`.
- target `UNRESOLVED` → `UNRESOLVED_EFFECT`.
- `uncoveredNewProvisions` = `findNewProvisionKeys(baseKeys, targetKeys)` from `carry-forward-classification.ts` minus keys already cited by a target rule (provisions in the new law that no rule covers → candidate new obligations).

- [ ] **Step 1: Failing tests** (one per change type + "unchanged law → `changes: []`" + deterministic ordering by `documentId`, `locator`, `type`).
- [ ] **Step 2–4: Run → implement → pass.** The service obtains the base manifests from the stored audit items when called from a reassessment (Task 5), or builds them with the loader at `evaluatedAt` for an admin comparison of two rule sets; document that the latter is **not** historically exact (V7) in its JSDoc.
- [ ] **Step 5: Commit** `feat(legal-source): LCSP-452 legal change analyzer`.

---

### Task 5: Reassessment planner and advisory legal impact in the preview (brief 3.4)

**Files:**
- Create: `apps/api/src/modules/assessment/domain/reassessment-planner.ts` (+ `.spec.ts`) — pure.
- Create: `apps/api/src/modules/assessment/application/services/reassessment-legal-impact.service.ts` (+ spec)
- Modify: `reassessment-plan.service.ts` (+ spec), `packages/contracts/src/assessment-domain/reassessment.ts` (+ `packages/contracts/test/reassessment.spec.ts`), `assessment.module.ts`

**Interfaces:**
- Produces (contracts):

```ts
export const REASSESSMENT_RULE_ACTIONS = {
  REVALIDATE: "REVALIDATE", REEVALUATE: "REEVALUATE", REINVESTIGATE: "REINVESTIGATE",
  NEW_RULE: "NEW_RULE", REMOVED_RULE: "REMOVED_RULE", REQUIRES_REVIEW: "REQUIRES_REVIEW",
} as const;
export const REASSESSMENT_PLAN_REASONS = { /* SCREAMING_SNAKE codes: NO_LEGAL_CHANGE, BASE_MANIFEST_MISSING, MANIFEST_INCOMPLETE,
  EFFECT_UNRESOLVED, LINEAGE_UNVERIFIED, LINEAGE_REBOUND, NEW_OBLIGATION, OBLIGATION_REMOVED, PROVISIONS_CHANGED,
  INCOMING_RELATION_CHANGED, APPLICABILITY_CHANGED, EXCEPTIONS_CHANGED, DEFINITIONS_CHANGED, RULE_CONTENT_CHANGED, CODE_CHANGED } */ } as const;
export const reassessmentRulePlanEntrySchema = z.strictObject({
  assessmentRuleId: z.string().min(1), action: z.enum(REASSESSMENT_RULE_ACTIONS),
  reasons: z.array(z.enum(REASSESSMENT_PLAN_REASONS)), changedComponents: z.array(z.enum(MANIFEST_COMPONENTS)),
  needsHumanReview: z.boolean(), targetDependencyDigest: z.string().nullable(), baseDecisionId: z.uuid().nullable(),
});
export const legalImpactSchema = z.strictObject({
  legalProjectionDigest: z.string(), effectPolicyRevision: z.string(), evaluatedAt: z.string(),
  rulePlan: z.array(reassessmentRulePlanEntrySchema), newRules: z.array(ruleIdentitySchema),
  removedRules: z.array(ruleIdentitySchema), reviewRules: z.array(ruleIdentitySchema),
  changes: z.array(legalChangeSchema), uncoveredNewProvisions: z.array(z.strictObject({ documentId: z.string(), locator: z.string() })),
});
```
  Add to `reassessmentPlanPayloadSchema`: `legalImpact: legalImpactSchema.optional()` (optional so FULL plans keep their existing digest). Add to the preview request `newRuleScope: z.enum(["NOTIFY_ONLY","INCLUDE"]).default("NOTIFY_ONLY")` via an `as const` object `REASSESSMENT_NEW_RULE_SCOPES`; add to the confirm request `acknowledgedReviewRuleIds: z.array(z.string().min(1)).max(10000).default([])`; add error codes `REASSESSMENT_REVIEW_RULES_NOT_ACKNOWLEDGED` (422) and `REASSESSMENT_LEGAL_PROJECTION_CHANGED` (409).
- Produces (planner):

```ts
export interface PlannerRuleInput {
  assessmentRuleId: string;
  lineage: { relationship: RuleLineageRelationship; verificationState: RuleLineageVerificationState } | null;
  baseManifest: LegalDependencyManifest | null;   // stored at base audit submit
  targetManifest: LegalDependencyManifest;
  baseDecisionId: string | null;
}
export function planReassessmentRules(input: { rules: PlannerRuleInput[]; removed: string[]; codeChanged: boolean }): ReassessmentRulePlanEntry[];
```

Pseudo-code the planner implements (D6 table):

```ts
for (const r of rules) {
  if (r.lineage?.relationship === REL.NEW || r.lineage?.verificationState === VS.ADMIN_REJECTED) { push(NEW_RULE); continue; }
  if (r.lineage && [REPLACED, SPLIT, MERGED].includes(r.lineage.relationship)) {
    push(r.lineage.verificationState === VS.PENDING_ADMIN_REVIEW ? REQUIRES_REVIEW : REINVESTIGATE); continue;
  }
  if (r.targetManifest.completeness === UNRESOLVED) { push(REQUIRES_REVIEW, EFFECT_UNRESOLVED); continue; }
  if (!r.baseManifest) { push(REINVESTIGATE, BASE_MANIFEST_MISSING); continue; }
  if (either INCOMPLETE) { push(REINVESTIGATE, MANIFEST_INCOMPLETE); continue; }
  const diff = diffManifests(r.baseManifest, r.targetManifest);
  push(diff.unchanged ? REVALIDATE : actionForComponents(diff.changed), reasonsFor(diff.changed));
}
for (const id of removed) push(REMOVED_RULE)
```

- [ ] **Step 1: Failing planner tests**, one per brief acceptance row that is decidable from manifests: unchanged law → `REVALIDATE`; provision text change only → `REEVALUATE` (reasons `PROVISIONS_CHANGED`); definition changed → `REINVESTIGATE`; new exception outside the old citation (new incoming `AMENDS` relation) → `REEVALUATE` with `needsHumanReview`; new obligation (lineage NEW) → `NEW_RULE`; abolished (in `removed`) → `REMOVED_RULE`; target `UNRESOLVED` → `REQUIRES_REVIEW`; missing base manifest → `REINVESTIGATE`; output is independent of input order.
- [ ] **Step 2–4: Run → implement → pass.**
- [ ] **Step 5: `ReassessmentLegalImpactService.compute(tx, { baseAssessmentId, baseRuleSetVersionId, targetRuleSetVersionId, selectedRules, evaluatedAt, newRuleScope })`**: loads the base's stored items (latest audit request's `AssessmentRuleAuditItem.legalDependencyManifest` + the base current decision id per rule from `AssessmentDecisionCoverage.currentDecisionId`), runs `AssessmentRuleLineageService.ensure(base, target)`, builds target manifests with the loader, calls the analyzer and planner, and returns `legalImpact`. Failing tests with fakes for each collaborator, including: `PREVIOUS_SELECTED_RULES` scope + a new target rule → listed in `newRules`, **not** added to `selectedRules` under `NOTIFY_ONLY`, added under `INCLUDE`; `REMOVED` lineage → `removedRules` (and still handled by the existing `unmappedRules` acknowledgement).
- [ ] **Step 6: Wire into `preview`** when `legalChanged` (target rule set differs from base): attach `legalImpact` to the payload before computing `planDigest`, move `REQUIRES_REVIEW` rules out of the executed scope into `reviewRules` (D4), keep `estimatedRulesToExecute = selectedRules.length` (no reuse until Stage B). In `confirm`: reject unless every `reviewRules` id is in `acknowledgedReviewRuleIds`; recompute `legalProjectionDigest` (hash of every `targetDependencyDigest`, `effectPolicyRevision`, evaluation day) and reject with `REASSESSMENT_LEGAL_PROJECTION_CHANGED` when it differs from the plan. Tests in `reassessment-plan.service.spec.ts` and `reassessment-confirm.service.spec.ts` (existing fixtures with `digestOf(payload)` must stay green because `legalImpact` is optional).
- [ ] **Step 7: Run** `UNIT apps/api/src/modules/assessment apps/api/src/modules/compliance-rule-set apps/api/src/modules/legal-source`, `rtk pnpm --filter @lcsp/contracts test`, `rtk pnpm run check:contracts`, `rtk pnpm run check:business-logic-docs`, `rtk pnpm --filter @lcsp/api exec tsc --noEmit`.
- [ ] **Step 8: Commit** `feat(assessment): LCSP-452 advisory legal impact plan for reassessment`.

> **Stage A exit check:** a legal reassessment preview shows, per rule, REVALIDATE / REEVALUATE / REINVESTIGATE / NEW / REMOVED / REQUIRES_REVIEW with reasons, lists new obligations and uncovered new provisions, blocks unreviewed amendments, and FULL execution is byte-for-byte unchanged. Ship and verify with real data before starting Stage B.

---

## STAGE B — Revalidated decision reuse

### Task 6: Extract the decision recorder (characterization first)

**Files:**
- Create: `apps/api/src/modules/assessment/application/commands/submit-rule-decision/rule-decision-recorder.ts` (+ spec)
- Modify: `submit-rule-decision.handler.ts`; the existing `submit-rule-decision.handler.spec.ts` must pass **unchanged**.

**Interfaces:**
- Produces: `RuleDecisionRecorder.recordAcceptedInTx(tx, input: { assessmentId; auditRequestId: string | null; pins; decision: RuleDecision; requestDigest; idempotencyKey; expectedDecisionRevision; gateResult; executionId?: string; provenance?: { derivedFromDecisionId; executionMethod; validationReceiptId } }): Promise<{ decisionId; decisionRevision }>` — supersedes the previous ACCEPTED record, writes the decision with `dependencyGraphComplete: true`, evidence/fact dependency rows, the `AssessmentDecisionTrace`, advances coverage to RESOLVED, appends the `DECISION_ACCEPTED` event and the `RULE_DECISION_ACCEPTED` audit record (current lines ~225–345 of the handler).

- [ ] **Step 1:** run the existing handler spec to record the green baseline. **Step 2:** add a recorder spec that asserts the same writes in the same order for a fresh decision, a superseding decision, and a stale `expectedDecisionRevision` (rejects `DECISION_REVISION_STALE`). **Step 3:** move the code; the handler keeps authority, replay and gate logic and calls the recorder. **Step 4:** run `UNIT apps/api/src/modules/assessment/application/commands/submit-rule-decision` → all pass. **Step 5:** commit `refactor(assessment): LCSP-452 extract rule decision recorder`.

### Task 7: Reuse validator and rebinder (brief 3.6, pure)

**Files:** Create `apps/api/src/modules/assessment/domain/decision-reuse.ts` (+ `.spec.ts`); contracts constants `DECISION_REUSE_FAILURE_CODES` and `DECISION_EXECUTION_METHODS = { AGENT_INVESTIGATION, REVALIDATED_REUSE }` in `legal-dependency.ts`.

**Interfaces:**

```ts
export interface ReuseCandidate {
  baseDecision: { decisionId: string; state: string; dependencyGraphComplete: boolean; assessmentRuleVersion: string;
    decision: unknown; evidenceDependencyIds: string[]; factDependencyIds: string[] };
  baseManifest: LegalDependencyManifest | null;
  targetManifest: LegalDependencyManifest;
  planDependencyDigest: string;                 // digest pinned in the confirmed plan
  repositories: Array<{ repositoryKey: string; changed: boolean }>;
  baseEvidence: Array<{ evidenceId: string; state: string; repositoryKey: string | null; repositoryCommit: string; contentSha256: string }>;
}
export type ReuseCheck = { ok: true; checks: ReuseCheckRecord[] } | { ok: false; failures: DecisionReuseFailureCode[]; checks: ReuseCheckRecord[] };
export function validateDecisionReuse(c: ReuseCandidate): ReuseCheck;
export function rebindDecision(decision: RuleDecision, t: {
  ruleSetVersionId: string; repositorySnapshotId: string; repositoryCommit: string; caseRevision: number;
  assessmentRuleVersion: string; evidenceIdMap: ReadonlyMap<string, string>; legalContextIds: ReadonlySet<string>;
}): { ok: true; decision: RuleDecision } | { ok: false; failure: DecisionReuseFailureCode };
```

Failure codes (as const): `BASE_DECISION_NOT_ACCEPTED`, `DEPENDENCY_GRAPH_INCOMPLETE`, `BASE_MANIFEST_MISSING`, `LEGAL_DEPENDENCY_CHANGED`, `LEGAL_MANIFEST_INCOMPLETE`, `PLAN_DIGEST_MISMATCH`, `CODE_CHANGED`, `FACT_DEPENDENCY_PRESENT`, `EVIDENCE_NOT_ACCEPTED`, `EVIDENCE_PIN_UNCHANGED_REQUIRED`, `REBIND_REFERENCE_MISSING`, `GATE_REJECTED`.

- [ ] **Step 1: Failing tests**, one per failure code plus a passing candidate: unchanged law + unchanged code + evidence-only → ok; `factDependencyIds` non-empty → `FACT_DEPENDENCY_PRESENT`; any repository `changed` → `CODE_CHANGED`; target digest ≠ plan digest → `PLAN_DIGEST_MISMATCH`; rebind maps every evidence reference through `evidenceIdMap` (a reference with no mapping → `REBIND_REFERENCE_MISSING`), remaps `legalContextRefs` by business `legalRequirementId` and fails when one is absent from the target rule set; rebound output still satisfies `ruleDecisionSchema`; criteria, outcomes, rationale and compliance are **not** altered.
- [ ] **Step 2–4: Run → implement → pass.** **Step 5: Commit** `feat(assessment): LCSP-452 decision reuse validator and rebinder`.

### Task 8: Seeding, receipts and lineage (brief 3.6)

**Files:**
- Modify: `schema.prisma`; create `migrations/20261214100000_reassessment_incremental_mode/` (enum value only) and `migrations/20261214110000_decision_reuse_lineage/`
- Create: `apps/api/src/modules/assessment/application/services/reassessment-decision-reuse.service.ts` (+ spec, + `.postgres.spec.ts`)
- Modify: `reassessment-confirm.service.ts`, `reassessment-plan.service.ts`, `packages/contracts/src/assessment-domain/reassessment.ts` (`executionMode: z.enum(REASSESSMENT_EXECUTION_MODES)` with `INCREMENTAL`), `apps/web/src/features/assessment-reassessment/utils/reassessment-request.ts` only if the type change breaks its compile (no UI work).

**Schema:**

```prisma
enum DecisionExecutionMethod { AGENT_INVESTIGATION REVALIDATED_REUSE }
enum DecisionReuseOutcome { ACCEPTED REJECTED }

model AssessmentRuleDecision {
  // ...existing fields...
  /// Plain UUID, no FK: deleting the base assessment must not cascade into the derived one (same as reusedDecisionId).
  derivedFromDecisionId String?                 @db.Uuid
  executionMethod       DecisionExecutionMethod @default(AGENT_INVESTIGATION)
  validationReceiptId   String?                 @db.Uuid
}

model AssessmentDecisionReuseReceipt {
  receiptId            String              @id @default(uuid()) @db.Uuid
  reassessmentId       String              @db.Uuid
  targetAssessmentId   String
  assessmentRuleId     String
  baseDecisionId       String              @db.Uuid
  targetDecisionId     String?             @db.Uuid
  outcome              DecisionReuseOutcome
  failureCodes         Json                @default("[]")
  checks               Json
  baseDependencyDigest   String
  targetDependencyDigest String
  createdAt            DateTime            @default(now()) @db.Timestamptz(3)
  reassessment         AssessmentReassessment @relation(fields: [reassessmentId], references: [id], onDelete: Cascade, onUpdate: Restrict)

  @@unique([reassessmentId, assessmentRuleId])
  @@index([targetAssessmentId])
}
```
(add the back-relation on `AssessmentReassessment`). `INCREMENTAL` is added to `ReassessmentExecutionMode` in the separate enum migration.

**`ReassessmentDecisionReuseService.seed(reassessmentId)` flow** (called from `confirm` after `createInTx` and before `startAudit`; idempotent, resumable):
1. Load the reassessment, its plan payload and the target case. Do nothing unless `executionMode = INCREMENTAL`.
2. Recompute target manifests; if the `legalProjectionDigest` differs from the plan, reject the **confirm** (`REASSESSMENT_LEGAL_PROJECTION_CHANGED`) — done earlier in `confirm`, re-asserted here.
3. For each plan entry with action `REVALIDATE` that has no receipt yet, in **its own transaction** (a failing rule must never fail the confirm; it simply falls through to Root):
   1. Load the base decision, its evidence/fact dependency rows and evidence rows (read-only on the base).
   2. `validateDecisionReuse(...)`; on failure write a `REJECTED` receipt with the failure codes and continue.
   3. Clone each evidence row into the target with `evidenceId = deterministicUuid(targetAssessmentId + ":" + baseEvidenceId)`, same `type`, `repositoryKey`, `repositoryCommit` (unchanged by D8, so the composite pin FK holds), `contentSha256`, `payload`.
   4. `rebindDecision(...)` using the target case pins (`AssessmentCaseSupport.loadPins`), the evidence id map and the target rule set's `legalRequirementId`s.
   5. `evaluateRuleDecisionGate(rebound, await support.buildValidationContext(tx, { assessmentId: target, pins, decision: rebound }))`; if not accepted → `REJECTED` receipt with `GATE_REJECTED` plus the gate's failure tokens (clones are rolled back with the transaction).
   6. `RuleDecisionRecorder.recordAcceptedInTx` with `auditRequestId: null`, `provenance: { derivedFromDecisionId, executionMethod: REVALIDATED_REUSE, validationReceiptId }`, deterministic idempotency key `reuse:${reassessmentId}:${assessmentRuleId}`; then write the `ACCEPTED` receipt and a `RULE_DECISION_REUSED` audit event (new `ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES` value).
4. `startAudit` then runs unchanged. `submit` finds RESOLVED + ACCEPTED coverage whose `ruleSetVersionId`, `assessmentRuleVersion`, `caseRevision` and repository-set digest match the target and sets `reusedDecisionId`; Root skips those rules.

- [ ] **Step 1: Failing service spec** (fakes): REVALIDATE + valid base → decision recorded with lineage columns, evidence cloned with deterministic ids, `ACCEPTED` receipt; REVALIDATE + gate rejection → no decision row, `REJECTED` receipt, evidence clones absent; REVALIDATE + fact dependency → `REJECTED` (`FACT_DEPENDENCY_PRESENT`); `REEVALUATE`/`REINVESTIGATE`/`NEW_RULE` → untouched (no receipt); second `seed` call is a no-op (unique `(reassessmentId, assessmentRuleId)`); `INCREMENTAL` plan with code changed → every REVALIDATE rejected `CODE_CHANGED`.
- [ ] **Step 2–4: Migrations, run → implement → pass.** Check the enum migration separately (`prisma migrate deploy`), then `prisma generate`.
- [ ] **Step 5: Plan/confirm wiring.** `preview` with `executionMode=INCREMENTAL`: `estimatedRulesToExecute = selectedRules.length − (# REVALIDATE rules that pass a dry-run of validateDecisionReuse)`; this is an estimate and the response says so. Confirm tests: INCREMENTAL requires `legalImpact`; FULL path untouched.
- [ ] **Step 6: Postgres spec** (`reassessment-decision-reuse.postgres.spec.ts`): walk a base assessment with one evidence-only decision through a same-commit INCREMENTAL reassessment against a rule set whose rule is unchanged; assert the target has an ACCEPTED decision with `executionMethod=REVALIDATED_REUSE`, `derivedFromDecisionId` = base decision, RESOLVED coverage, the audit item's `reusedDecisionId` = the new decision after `submit`, and **no** change to any base row (compare checksums of the base decision, evidence and coverage rows before/after). Remember the single-ACTIVE rule-set index: supersede any ACTIVE rule set before walking fixtures.
- [ ] **Step 7: Run** `UNIT apps/api/src/modules/assessment`, `rtk pnpm --filter @lcsp/api exec tsc --noEmit`, `rtk pnpm run check:business-logic-docs`, `rtk pnpm run check:contracts`. **Step 8: Commit** `feat(assessment): LCSP-452 revalidated decision reuse for incremental reassessment`.

### Task 9: Acceptance matrix and Full-vs-Incremental equivalence (brief 3.8)

**Files:** Create `apps/api/src/modules/assessment/application/services/reassessment.incremental.acceptance.postgres.spec.ts`.

Each brief row maps to one test; "supported case" = same commit, evidence-only decisions.

| Brief case | Test asserts |
|---|---|
| Law unchanged | plan action `REVALIDATE`; seeding accepts; no Root-executed rule for it |
| Threshold changed | provision text changed → `REEVALUATE` (executed by Root; **not** reused) |
| Definition changed | `REINVESTIGATE`, never reused, receipt absent |
| New exception | new incoming `AMENDS` relation outside old citation → not reused, `needsHumanReview` |
| New obligation | target-only rule → `newRules`; `NOTIFY_ONLY` leaves it out of `selectedRules`, `INCLUDE` adds it |
| Law repealed | `removedRules` lists it, confirm still demands the unmapped acknowledgement |
| Unresolved amendment | SUGGESTED amendment on a cited node → `REQUIRES_REVIEW`; confirm without acknowledgement → 422 |
| Business fact expired | decision with a fact dependency → `REJECTED` receipt `FACT_DEPENDENCY_PRESENT` (always re-confirmed) |
| New rule set, new provenance | rebound decision cites the **target** `ruleSetVersionId`, requirement ids and `repositorySnapshotId`; gate accepts |
| Full vs Incremental | for the supported case, project both resulting decision sets to `(assessmentRuleId, applicability, compliance, criteria[].{criterionId,outcome})` and assert equality (the Root is replaced by a deterministic fake that re-emits the base decision for the FULL run) |
| Same commit but base manifest legacy (null) | `REINVESTIGATE (BASE_MANIFEST_MISSING)`, no reuse |
| Admin confirms a relation after the base audit | recomputing now would hide it; stored manifest still differs → not reused (guards V7) |

- [ ] **Step 1: Write the spec (red), step 2: fix gaps until green.** Run with the disposable Postgres. Then the phase-end gates once: `rtk pnpm run check:contracts`, `rtk pnpm run check:business-logic-docs`, `rtk pnpm run test:business-logic-docs`, the `rg 'type [A-Za-z0-9_]+\s*=\s*"[^"]+"\s*\||^\s*\|\s*"[^"]+"|\benum\b'` search over changed TS, `rtk pnpm --filter @lcsp/api run lint`, and `tsc` for `apps/web` (the contract change in `reassessment.ts` is consumed by `apps/web/src/features/assessment-reassessment`). **Step 3: Commit** `test(assessment): LCSP-452 incremental reassessment acceptance matrix`.
- [ ] **Step 4 (user's lean process):** one code-review pass per stage (A and B), not per task; heavy gates only at the end of each stage.

---

## STAGE C — Not planned here (each needs its own design)

1. **Deterministic fact-based re-evaluation (brief 3.5):** machine-checked `predicate` on criteria (extends the strict criterion schema, rule authoring in `deepagents`, a verification workflow so the predicate is "đã được kiểm chứng"), a typed `value` + `unit` + `validUntil` on accepted facts, and a server-owned evaluator producing the criterion outcomes. Until then `REEVALUATE` runs Root.
2. Cloning `EVIDENCE_CITED` facts into the new assessment (needs the case-revision binding spike from V10) so fact-dependent decisions become reusable.
3. Evidence revalidation when the repository changed (per-file content hash comparison against the target archive) so reuse is not limited to unchanged commits.
4. Human-provided fact expiry policy (`validUntil`, re-confirmation prompts).
5. Frontend: legal-impact section in the preview, review/new/removed lists with acknowledgements, "reused from <base assessment>" badge in the report and workspace, `@lcsp/i18n` keys, Figma-approved screens, Atomic Design split.
6. Web/API metrics: reuse ratio per reassessment (REVALIDATE accepted ÷ selected) to learn whether v1 eligibility (no fact dependencies) is too narrow in practice.

## Self-review (against the brief)

- 3.2 prerequisites: fail-closed (Task 1), semantic dependency comparison (Tasks 2–3), same-date precedence/review (Task 1), incoming relations (Task 3 step 4), pinned effective date + projection digest (D2, D5, Task 5 step 6). ✔
- 3.3 manifest incl. `effectPolicyRevision`, no row ids in the digest (Task 2, tested). ✔
- 3.4 analyzer with the nine change types, reusing resolver / extractor / carry-forward primitives / `semanticClosure` TS twin; no new Legal Effect Engine (Task 4). ✔ (`amendment-operation-extractor.ts` is consumed through `LegalEffectiveProvisionService`; no direct call is needed.)
- 3.5 planner actions and new-rule policy (Task 5, D6, D7). ✔
- 3.6 deterministic re-evaluation: **explicitly deferred** with reasons (V8). ✖ by design.
- 3.7 cross-version reuse with validation chain, rebinding, integrity gate and lineage (Tasks 6–8). ✔ (`validationReceiptId`, `derivedFromDecisionId`, `executionMethod`; `targetRuleSetVersionId` is already on `AssessmentReassessment` and on the decision as `ruleSetVersionId`.)
- 3.8 acceptance rows: Task 9 matrix. ✔
- Type names used across tasks: `LegalDependencyManifest`, `MANIFEST_COMPONENTS`, `REASSESSMENT_RULE_ACTIONS`, `legalImpact`, `DECISION_EXECUTION_METHODS`, `DECISION_REUSE_FAILURE_CODES`, `RuleDecisionRecorder.recordAcceptedInTx` are defined in the task that first produces them.
