# Git Incremental Reassessment + Continuous Compliance Monitoring (Phase 4 + Phase 5, merged) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a customer's source code changes, LCSP re-investigates only the rules the change can affect and re-binds (never copies) the earlier decision of every rule it can prove unaffected; and LCSP watches opted-in baselines (Git and legal changes), keeps a freshness status, and proposes or — only with explicit opt-in and budget — runs that reassessment.

**Architecture:** One plan contract. The existing reassessment plan (`ReassessmentPlan.payload`, planner, confirm, `ReassessmentDecisionReuseService`) gains a `codeImpact` block next to the existing `legalImpact`; the final action of a rule is the most severe of its legal and code verdicts. Code impact is computed from (1) a normalized, content-addressed `RepositoryChangeSet` (GitHub Compare), (2) a *derived* technical dependency manifest per decision (built from existing evidence rows, no migration), (3) a change classifier (AST-normalized cosmetic detection, path classes), and (4) in Stage B a Graphify old+new graph impact job in Python. Monitoring is a new `compliance-monitoring` module that **polls** branch heads and rule-set state with the owner's leased credential (webhooks are only a signed *hint* to poll sooner), coalesces events, stores freshness on the monitor (never touching historical verdicts), and drives the *existing* preview/confirm services.

**Tech Stack:** NestJS + CQRS, Prisma/PostgreSQL (additive migrations), zod contracts in `packages/contracts`, Jest, outbox + RabbitMQ (existing), Python 3 + graphify `0.9.129` in the sandbox (Stage B only).

**Spec:** the "PHASE 4 — Incremental Git Reassessment" and "PHASE 5 — Continuous Compliance Monitoring" briefs (tasks 4.1–4.7, 5.1–5.6), plus "III. Thiết kế chung của Reassessment Planner" and "IV. Cấu trúc source code đề xuất", as corrected by this plan's "Verified constraints" and "Decisions". The frontend (monitoring dashboard 5.5, bell/notification UI, preview code-impact section, "reused" badges) is a **separate follow-up plan** after Figma approval, as in Phases 1 and 3.

**Builds on (already merged to `develop`):** manual reassessment `docs/superpowers/plans/2026-12-13-manual-reassessment-phase1.md` (PR #819), history comparison/lineage `...-assessment-history-comparison-phase2.md`, incremental legal reassessment `docs/superpowers/plans/2026-12-14-incremental-legal-reassessment-phase3.md` (Stage A+B merged as PR #853; its Stage C items 2, 3, 6 are absorbed below).

## Global Constraints

- No TypeScript `enum`, no direct string-literal unions for domain values: `as const` objects + derived types, `SCREAMING_SNAKE_CASE` values; closed DB value sets are Prisma enums with `SCREAMING_SNAKE_CASE` members (AGENTS.md "Contract value-set typing"). Domain/API values live in `packages/contracts`; tests assert the value set of the layer they exercise.
- JSON controllers return `resultEnvelope(...)` on success and `problemException(code, correlationId, { status })` on failure; HTTP status equals `problem.status`. Webhook ingress returns the same envelope.
- Every new or changed production handler/service method/business function gets the five-heading JSDoc (**Business purpose / Business rules / Execution flow / Failure cases / Side effects**). Snippets omit it for brevity; the implementer must add it. Run `rtk pnpm run check:business-logic-docs` and `rtk pnpm run test:business-logic-docs`; never regenerate the baseline.
- Tenant isolation: every monitor/event/run query filters by `ownerId`; locks on `Assessment` use `SELECT 1 FROM "Assessment" WHERE "id" = $id AND "ownerId" = $owner FOR UPDATE`.
- Customer-facing strings are `@lcsp/i18n` keys (`titleKey`/`detailKey`); no display literals in `apps/web`. (API e-mail bodies follow the existing inline vi/en template pattern in `apps/api/src/platform/mail`.)
- Migrations are additive. Adding a value to an existing Prisma enum uses `ALTER TYPE ... ADD VALUE` in its **own** migration. New enums/tables may share a migration.
- Never add mock payloads outside `apps/web/src/public/assets/mocks`. (No web work in this plan.)
- Mixed-case literals, ad-hoc `{ error_code }` shapes and Prisma enum leakage into controllers/contracts are forbidden (AGENTS.md). Translate Prisma enums ↔ contract constants only at persistence boundaries (`prisma-enum-mappers.ts` pattern).
- Branch name `^(feat|fix|...)/LCSP-[0-9]+-[a-z0-9-]+$` with the ticket the user assigns (none exists yet: ask before creating the implementation branch). Commit trailer: `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Shell commands are prefixed with `rtk`. Unit test command (`UNIT`): `rtk pnpm --filter @lcsp/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts <path>`. DB specs (`*.postgres.spec.ts`) need the disposable Postgres on 55435 + `prisma migrate deploy` (never `migrate reset`); they only run when `LCSP_TEST_POSTGRES_PORT/DB/USER/PASSWORD` match `DATABASE_URL`; supersede any ACTIVE rule set before walking fixtures (single-ACTIVE index). Python: `cd deepagents && uv run pytest <file>`.
- Windows note: the repo contains paths that exceed the Windows limit (`report-research/…`); implementation worktrees must be created with `git -c core.longpaths=true worktree add --no-checkout …` + `git config core.longpaths true` (a full checkout through the default tooling fails).
- Lean process (user preference): one code-review pass per Stage; heavy gates (`check:contracts`, `check:business-logic-docs`, repo `tsc`, enum/literal `rg` search, lint) only at the end of each Stage.
- After code changes run `graphify update .` if installed (it was not installed on the last attempt; note it, do not block).

## Verified constraints (why this plan differs from the briefs)

| # | Brief assumed | Code reality (verified on `develop` @ `802dff210`) | Consequence |
|---|---|---|---|
| V1 | GitHub App webhooks are the primary trigger | GitHub auth is a user-supplied PAT stored envelope-encrypted and passed to the `gh` CLI. `GITHUB_APP`/`installationId` still exist in the schema but `RepositoryRevisionResolver` rejects them (`REPOSITORY_AUTHENTICATION_MODE_UNSUPPORTED`). There is no webhook controller, signature check or delivery-id dedup (only billing SePay, a usable template: `SePayWebhookIngress`). | **Polling is the source of truth**: a runner resolves branch heads with the owner's leased credential. A webhook (Stage D) is only a signed *hint* that makes the next poll immediate; a forged or replayed hint can never inject a commit. "Repository access revoked" is detected from provider 401/403/404 on poll, not from `installation_repositories`. |
| V2 | `git diff --name-status -M / --numstat / --unified=0` | The API never clones; it fetches tarballs by SHA (`gh api repos/{repo}/tarball/{sha}`) and single files (`readTextFile`). `GitHubRepositoryProviderPort` has no compare/diff method. File-level rename detection and force-push handling do not exist; "changed" is `targetCommit !== previousCommit` (`reassessment-plan.service.ts`). | Add `compareCommits` to the provider port using `gh api repos/{repo}/compare/{base}...{head}` (paginated; `files[].status/previous_filename/additions/deletions/patch`, `status: identical|ahead|behind|diverged`, `merge_base_commit`). `--unified=0` ranges are parsed from `patch` hunks. Missing `patch` (binary/too large), too many files, `behind`/`diverged`, or any non-GitHub provider ⇒ `complete:false` ⇒ conservative fallback. Verify the Compare limits against current GitHub REST docs in Task A2 step 1. |
| V3 | Plan contract with `FULL_EXECUTION`, `REUSE`, `policyRevision`, `repositoryChanged` | The shipped contract has actions `REVALIDATE / REEVALUATE / REINVESTIGATE / NEW_RULE / REMOVED_RULE / REQUIRES_REVIEW`; **FULL is an `executionMode`**, not an action; `REVALIDATE` *is* "reuse after revalidation"; the pinned revision is `legalImpact.effectPolicyRevision`; code change is `repositories[].changed`; `INCREMENTAL` requires `legalImpact`. | Do **not** add `FULL_EXECUTION`/`REUSE`. Add an optional `codeImpact` block and per-rule `codeVerdict`; add code reasons to `REASSESSMENT_PLAN_REASONS`; add `codeImpactPolicyRevision`. A second plan type would fork the digest, confirm and seeding paths. |
| V4 | Reuse can follow impact analysis | Reuse is blocked for any changed repo by `CODE_CHANGED` and `EVIDENCE_PIN_UNCHANGED_REQUIRED` (`domain/decision-reuse.ts`); `cloneEvidence` copies evidence on the **same** commit; the planner only appends reason `CODE_CHANGED` to a `REVALIDATE`. | Task A7 relaxes exactly these two checks per rule, with rebinding to the target commit. All other D8 conditions of Phase 3 stay (no fact dependencies, `ACCEPTED`, complete graph, receipts). |
| V5 | A manifest to store `callers/callees/configuration/searchedPaths/…` per decision | A decision records only evidence ids (`AssessmentDecisionEvidenceDependency`) and fact ids. `SEARCH_COVERAGE` is an `AssessmentEvidence` row (payload: `scopes[{kind,path}]`, `queries[]`, `matches[]`, `knownGaps`, `directSourceFallbacks`); source evidence payload is `{path,startLine,endLine,excerptSha256}` — **no symbol, no per-file hash in coverage**. | The manifest is a **derived read-model** over existing rows (`buildDecisionTechnicalManifest`, Task A3): no migration, no backfill, works for every legacy decision. Callers/callees/config are *not stored* — they are obtained from the graph at impact time (old+new), exactly as the brief's algorithm does. |
| V6 | Same-hash re-location of evidence | `excerptSha256 = "sha256:" + sha256(utf-8("\n".join(lines[start-1:end])))` where `lines = content.decode("utf-8", errors="replace").splitlines()` (Python semantics: also splits on `\r`, `\v`, `\f`, `\x1c-\x1e`, `\x85`, U+2028, U+2029) — `deepagents/assessment_root/tools.py` ~3121–3138. The hash comes from the agent; the server never recomputes it today. | The TS re-binder must mirror Python `splitlines` exactly (shared pure helper + golden vectors in Task A4/A5). Any mismatch fails safe (`EVIDENCE_REBIND_FAILED` → rule re-investigated). |
| V7 | `graphify_impact.py` + old/new graph + `expand_dependencies` | Graphify exists only inside the per-thread Docker sandbox, graph is ephemeral (`/workspace/runtime/graphify/<stamp>/graph.json`), runtime holds **one** active graph identity (`_ACTIVE_GRAPHIFY`), only `calls`/`indirect_call` edges are traversable (`graphify_trace.py`), no `*impact*` module, and the API has **no** way to call Python (zero `graphify` mentions in `apps/`). | Stage B builds a worker command + internal result endpoint (legal-discovery pattern), a pure `graphify_impact.py` over two `graph.json` files, and a cache table. **Until Stage B ships, behavioural source changes are not scopable per rule** (see D3) — Stage A reuse is deliberately limited to provably safe changes. |
| V8 | "AST normalization appropriate to the language" | No parser in `apps/api` or `deepagents` (only transitive `ts-morph`/`@babel/parser` in the lockfile; root devDependency `typescript ^5.8`). | Cosmetic detection: TS/JS/TSX/JSX via `ts.createSourceFile` + `createPrinter({ removeComments: true })` equality (syntax error ⇒ unknown); JSON via parse + re-stringify equality; every other language ⇒ **unknown (not cosmetic)**. `typescript` moves to `apps/api` `dependencies`. |
| V9 | Scheduler / Transactional Outbox / RabbitMQ | Outbox + RabbitMQ are mature (idempotent `enqueue(tx)`, `FOR UPDATE SKIP LOCKED` batches, DLQ). Scheduling is `setInterval` only; no `@nestjs/schedule`, no leader lock; the consumer helper requeues once then drops; `event.compliance-rule-set.activated.v1` has **no consumer**. | Distribute work with a DB lease (`nextCheckAt`, `FOR UPDATE SKIP LOCKED`, same shape as the outbox claim), not a tick message. RabbitMQ is used for the activation *wake-up* and e-mail delivery only; a sweep is the source of truth, so a dropped message cannot lose an event. |
| V10 | Reuse the Notification module | `Notification` requires `assessmentId` + `humanRequestId`; `NotificationType` has only `HUMAN_INPUT_REQUIRED`. | Do not bend that table. The `ComplianceChangeEvent` row is the in-app source (read by the future web plan); e-mail goes through a new outbox deliverer cloned from the legal-discovery admin-email pattern. |
| V11 | Billing cost estimate, monthly budget, max concurrency, circuit breaker | Only a read-only balance gate (`assertOwnerHasSpendableBillingBalanceInTx`), per-run budgets, and a *global* Root capacity exist; `EstimateBillingQuery` converts a payment to credits (not a run estimator). No throttler, no breaker, no monthly budget. | Build monitor-scoped estimator, monthly budget ledger (`ComplianceMonitorRun`), per-monitor concurrency, circuit breaker (Stage C). Funds are still reserved by the existing per-invocation admission; nothing here bypasses it. |
| V12 | Freshness on the assessment | Tracking is a computed read model, code-only (`FRESHNESS_CURRENT/STALE/UNKNOWN`), driven only by a newer `RepositorySnapshot` row; no legal dimension; no stored freshness. | Store `ComplianceFreshnessStatus` on `ComplianceMonitor` only. Do not change tracking or any `Assessment`/decision column. |
| V13 | `BUSINESS_FACT_EXPIRED` | Facts have no `validUntil`/TTL; nothing in api/prisma/contracts/web mentions fact expiry; Phase 3 Stage C item 4 is still open. | Business-context monitoring is a **declared gap**: the enum values `CONTEXT_EXPIRED` and event kind `BUSINESS_FACT_EXPIRED` are created now (avoids a later enum migration) but nothing produces them. |
| V14 | Preview yields a plan the customer approves later | `ReassessmentPlanService.preview` persists a `ReassessmentPlan` that expires in 30 min (`REASSESSMENT_PLAN_TTL_MS`). | A change event stores an *advisory summary* only. Approval (or auto policy) re-runs preview+confirm against the **exact commit pair** stored on the event. `preview` gains `persist?: boolean` (default `true`) so summaries do not leave OPEN plans. |
| V15 | Evals in `deepagents/evals/reassessment/*.py` | The logic under test (change detection, classification, planner, reuse) is TypeScript; the Python harness (`evals/cli.py`) has no reassessment evals. | Gold-verdict corpus + metrics live in a TS Jest eval under `apps/api/src/modules/assessment/fixtures/`. Python gets only `git_incremental_eval.py` for the graph-impact recall (Stage B). |
| V16 | A `ComplianceMonitor` row with `repositoryPolicy Json` | Webhook matching and polling need to query by repo/branch/commit; assessments are multi-repository (`AssessmentCaseRepository`). | `ComplianceMonitorRepository` child table (queryable) plus `legalScopePolicy`/`budgetPolicy` as zod-validated Json. |
| V17 | Cross-repository impact "if a dependency exists" | Evidence/coverage carry `repositoryKey`; the Graphify runtime supports a multi-repository identity but no cross-repo edge model is exposed. | Stage A rule: a behavioural change in **any** repository of the assessment disables per-rule reuse everywhere (D3). Stage B refines with the multi-repo graph; unresolved cross-repo edges ⇒ conservative fallback. |
| V18 | Planner/analyzer files under `assessment/application/services` and `legal-source` | Legal impact already lives in `compliance-rule-set` (`LegalChangeAnalyzerService`) and `assessment` (`ReassessmentLegalImpactService`, `ReassessmentPlanService`). There is no `decision-carry-forward` service — `ReassessmentDecisionReuseService` is it. | Extend those services; do not create parallel `reassessment-planner.service.ts` / `decision-carry-forward.service.ts` files from the brief's tree. New code goes only where a new responsibility exists (change detector in `github-integration`, `compliance-monitoring` module). |

## Decisions (ADR, binding for this plan; the user may override D2, D3, D7, D9)

- **D1 Staging.** Stage A (A1–A8) is deterministic and shippable alone. Stage B (B1–B5) adds Graphify impact and shadow evaluation. Stage C (C1–C7) is monitoring over polling. Stage D (D1–D4) adds webhook hints, legal/effective-date triggers and the Phase 5 acceptance matrix. Web is a separate plan.
- **D2 Soundness rule.** Reuse across a code change is allowed only when a missed impact is impossible by construction; otherwise the rule falls through to Root with a receipt naming the reason. Graphify is a *candidate-impact* source that can only **widen** the impacted set; "not found by Graphify" never narrows below the conservative policy unless the analysis is `RESOLVED` for that repository and the shadow gate (D8) passed.
- **D3 Code verdicts per rule** (`CLEAN | REBIND_REQUIRED | IMPACTED | UNKNOWN`), from the classified change set of **every** repository of the assessment:

  | Change class (per file) | Stage A policy | Stage B policy |
  |---|---|---|
  | `COSMETIC` (supported language, AST-normalized equal) | rule `REBIND_REQUIRED` if its evidence file is touched, else `CLEAN`; does **not** invalidate `SEARCH_COVERAGE` unless the file lies in a coverage scope/match (then `IMPACTED`) | same |
  | `NON_EXECUTABLE` (docs, tests, static assets) | **path-scoped**: `IMPACTED` iff the path is an evidence file or lies in a coverage scope/match of the rule (sound: such files cannot change behaviour by reaching other code) | same |
  | `RENAMED_IDENTICAL` (100% rename, identical bytes) | evidence path remapped (`REBIND_REQUIRED`); the importers are separate changed files and classified on their own | same |
  | `SOURCE` (behavioural, any language) | **all rules** `IMPACTED` (reason `CODE_IMPACT_UNSCOPED`) | graph impact: `IMPACTED` iff affected files ∩ rule files ≠ ∅; unresolved ⇒ `UNKNOWN` |
  | `CONFIGURATION` (`*.env*`, `config/**`, feature-flag files, `*.ya?ml`/`*.toml` outside infra) | all rules `IMPACTED` (`CODE_CONFIGURATION_CHANGED`) | same (broad by design; the graph cannot see configuration effects) |
  | `DEPENDENCY` (`package.json`, lockfiles, `go.mod`, `requirements*.txt`, `pom.xml`, `Cargo.toml`…) | all rules `IMPACTED` (`CODE_DEPENDENCY_CHANGED`) + advisory `newCapabilitySignals` | same |
  | `INFRASTRUCTURE` (Dockerfile, compose, k8s/helm, terraform, `.github/workflows`) | all rules `IMPACTED` (`CODE_INFRASTRUCTURE_CHANGED`) | same |
  | file in a rule's evidence set is deleted | that rule `IMPACTED` (`CODE_EVIDENCE_DELETED`); other rules by their own files | same |
  | `UNKNOWN` (patch missing, binary, unsupported-language cosmetic check, change set `complete:false`) | treated as `SOURCE` (`CODE_IMPACT_UNKNOWN`) | same |

  Consequence stated plainly: **Stage A saves model calls only for legal-only, cosmetic-only and docs/tests/assets-only changes.** The 8/5/5/32 simulator in the brief becomes reachable only after Stage B, and only if the shadow gate passes. Residual risk accepted for cosmetic changes: a comment-only edit can add or remove a textual query match; D6/shadow measure it.
- **D4 Final action.** `final = max(legalAction, codeAction)` with severity `REVALIDATE < REEVALUATE < REINVESTIGATE < REQUIRES_REVIEW`; `NEW_RULE`/`REMOVED_RULE` come from legal lineage only. A rule whose verdict is `REBIND_REQUIRED` stays `REVALIDATE` with `rebindRequired=true`; `IMPACTED`/`UNKNOWN` ⇒ `REINVESTIGATE` with code reasons. `codeChanged` stops being a bare reason.
- **D5 Change set integrity.** A `RepositoryChangeSet` is content-addressed (`digest = sha256(canonicalJson(normalized))`), stored once in `RepositoryChangeSet`, and its digest is pinned in the plan. Confirm/seed re-read the stored row (no second provider call); a missing/mismatching row rejects with `REASSESSMENT_CODE_PROJECTION_CHANGED` (409). `complete:false` for any repository ⇒ every rule `UNKNOWN` ⇒ behaves as FULL for code (never "no change").
- **D6 Rebinding contract (brief 4.6).** Evidence is rebound only when all hold: target-commit file content found; the excerpt hash is re-computed with Python `splitlines` semantics and matches `excerptSha256`; the match position is **unique** (at the old lines, else exactly one window, else rename-detected path with the same rule); path/repository is inside the target pin's `sourcePathPrefix`; the rule's code verdict is not `IMPACTED/UNKNOWN`; the cloned evidence carries the **target** commit; the rebound decision passes `evaluateRuleDecisionGate`. Coverage evidence is cloned only when **no** changed file (even cosmetic) intersects its scopes or match paths.
- **D7 Execution-policy defaults.** `NOTIFY_ONLY` default for API-created monitors; `AUTO_REASSESS` requires `autoReassessConsentedAt`, a non-null `budgetPolicy` with a monthly cap, and still never executes a plan that has `REQUIRES_REVIEW`/unmapped rules (it downgrades the event to approval-required). `CURRENT` means "no material change observed within the monitored scope", never "compliant".
- **D8 Rollout of code reuse.** `LCSP_CODE_REUSE_MODE = OFF | SHADOW | ENFORCED` (config, default `SHADOW`). `SHADOW`: the plan computes and records what incremental *would* reuse but execution is FULL for code; the comparator measures the would-reuse decisions against the real FULL decisions (no extra model cost). `ENFORCED` requires: incorrect-reuse count = 0 over the release corpus and ≥ N shadow comparisons (N set by the user at promotion). Cosmetic/non-executable reuse (Stage A) is gated by the same switch. Legal-only incremental reuse (Phase 3) is unaffected by this switch.
- **D9 Polling cadence.** Default branch-head poll every 15 min per monitored repository (config `complianceMonitoring.pollIntervalMs`), debounce/settle window 10 min (`settleMs`), per-monitor concurrency 1, circuit breaker opens after 5 consecutive provider/run failures. Values are config, not constants.

## File Structure

**Contracts (`packages/contracts/src/`)**
- Create `assessment-domain/code-impact.ts`: change classes, verdicts, reuse modes, change set / manifest / `codeImpact` schemas, new reasons.
- Modify `assessment-domain/reassessment-legal-impact.ts` (`REASSESSMENT_PLAN_REASONS`, plan entry), `assessment-domain/reassessment.ts` (payload `codeImpact`, error codes, trigger types), `assessment-domain/decision-reuse.ts` (failure codes).
- Create `compliance-monitoring/{constants,schemas,events}.ts` (+ export from `index.ts`).

**Persistence (`apps/api/prisma/`)** — migrations (names are indicative; use the next free timestamps):
- `…_repository_change_set` (A2): table `RepositoryChangeSet`.
- `…_reassessment_trigger_monitored_*` (C1): `ALTER TYPE "ReassessmentTriggerType" ADD VALUE 'MONITORED_CODE_REASSESSMENT'` / `'MONITORED_LEGAL_REASSESSMENT'` / `'MONITORED_CODE_AND_LEGAL_REASSESSMENT'`, each statement in its own migration.
- `…_compliance_monitoring` (C1): enums + `ComplianceMonitor`, `ComplianceMonitorRepository`, `ComplianceChangeEvent`, `ComplianceMonitorRun`, `GithubWebhookDelivery`; partial unique index (open event per monitor+kind) in raw SQL.
- `…_code_impact_analysis` (B2): `CodeImpactAnalysis`.
- `…_reassessment_shadow_verdict` (B4): `ReassessmentShadowVerdict`.
- `…_outbox_aggregate_monitoring` (C5): `OutboxAggregateType` += `COMPLIANCE_MONITOR` (own migration) + mapper entry.
- `…_monitor_webhook_secret` (D1).

**GitHub integration (`apps/api/src/modules/github-integration/`)**
- Modify `application/ports/github-repository-provider.port.ts`, `infrastructure/github/github-cli-repository.provider.ts` (`compareCommits`).
- Create `application/services/repository-change-detector.service.ts`, `domain/repository-change-set.ts` (pure normalization/digest/pagination merge).

**Assessment (`apps/api/src/modules/assessment/`)**
- Create `domain/decision-technical-manifest.ts`, `domain/change-classifier.ts`, `domain/evidence-rebinder.ts`, `domain/python-splitlines.ts`, `domain/code-impact.ts` (pure verdict computation), `domain/code-reuse-mode.ts`.
- Modify `domain/reassessment-planner.ts`, `domain/decision-reuse.ts`.
- Create `application/services/reassessment-code-impact.service.ts` (loads change sets + manifests + expander, runs the pure analyzer), `application/services/evidence-revalidation.service.ts` (target-commit file reads + rebinding), `application/services/decision-technical-manifest.loader.ts`.
- Modify `application/services/reassessment-plan.service.ts`, `reassessment-confirm.service.ts`, `reassessment-decision-reuse.service.ts`, `reassessment-legal-impact.service.ts`.
- Create `application/services/reassessment-shadow.service.ts` (B4), `fixtures/git-incremental/**` + `application/services/git-incremental.eval.spec.ts` (A8/B5).

**Compliance monitoring (`apps/api/src/modules/compliance-monitoring/`, new; follows the legal-discovery layout)**
- `domain/` (pure: freshness projection, coalescing, execution-policy decision, budget/circuit rules), `application/{commands,queries,services}/`, `infrastructure/{persistence,scheduling,messaging,delivery,security}/`, `presentation/http/`, `config/`.

**Python (`deepagents/`)** — Stage B only
- Create `tools/common/capabilities/platform/graphify_impact.py` (+ `tests/test_graphify_impact.py`), `tests/test_graphify_impact_worker.py`, worker command handler, `evals/reassessment/git_incremental_eval.py`.

---

## STAGE A — Deterministic code-change foundation

### Task A1: Contracts and value sets

**Files:**
- Create: `packages/contracts/src/assessment-domain/code-impact.ts` (export from `index.ts`), test `packages/contracts/test/code-impact.spec.ts`
- Modify: `reassessment-legal-impact.ts`, `reassessment.ts`, `decision-reuse.ts`

**Interfaces — Produces:**

```ts
export const COMMIT_RELATIONS = { IDENTICAL: "IDENTICAL", AHEAD: "AHEAD", BEHIND: "BEHIND", DIVERGED: "DIVERGED" } as const;
export const CHANGE_SET_INCOMPLETE_REASONS = {
  PROVIDER_UNSUPPORTED: "PROVIDER_UNSUPPORTED", NON_LINEAR_HISTORY: "NON_LINEAR_HISTORY",
  FILE_LIMIT_REACHED: "FILE_LIMIT_REACHED", PAGINATION_TRUNCATED: "PAGINATION_TRUNCATED",
  PATCH_UNAVAILABLE: "PATCH_UNAVAILABLE", PROVIDER_ERROR: "PROVIDER_ERROR",
} as const;
export const CODE_CHANGE_CLASSES = {
  COSMETIC: "COSMETIC", NON_EXECUTABLE: "NON_EXECUTABLE", RENAMED_IDENTICAL: "RENAMED_IDENTICAL",
  SOURCE: "SOURCE", CONFIGURATION: "CONFIGURATION", DEPENDENCY: "DEPENDENCY",
  INFRASTRUCTURE: "INFRASTRUCTURE", UNKNOWN: "UNKNOWN",
} as const;
export const CODE_RULE_VERDICTS = { CLEAN: "CLEAN", REBIND_REQUIRED: "REBIND_REQUIRED", IMPACTED: "IMPACTED", UNKNOWN: "UNKNOWN" } as const;
export const CODE_REUSE_MODES = { OFF: "OFF", SHADOW: "SHADOW", ENFORCED: "ENFORCED" } as const;
export const GRAPH_IMPACT_STATUSES = { NOT_REQUESTED: "NOT_REQUESTED", PENDING: "PENDING", RESOLVED: "RESOLVED", UNRESOLVED: "UNRESOLVED" } as const;
export const CODE_IMPACT_POLICY_REVISION = "code-impact-v1"; // bump whenever the D3 table changes

export const changedRangeSchema = z.strictObject({ path: z.string().min(1), oldStart: z.number().int().min(0), oldLines: z.number().int().min(0), newStart: z.number().int().min(0), newLines: z.number().int().min(0) });
export const repositoryChangeSetSchema = z.strictObject({
  repositoryKey: z.string().min(1), baseCommit: z.string().min(40), targetCommit: z.string().min(40),
  relation: z.enum(COMMIT_RELATIONS), mergeBaseCommit: z.string().nullable(),
  addedFiles: z.array(z.string()), modifiedFiles: z.array(z.string()), deletedFiles: z.array(z.string()),
  renamedFiles: z.array(z.strictObject({ oldPath: z.string(), newPath: z.string(), identical: z.boolean() })),
  typeChangedFiles: z.array(z.string()),
  changedRanges: z.array(changedRangeSchema),
  unpatchedFiles: z.array(z.string()),                 // binary / patch omitted by provider
  complete: z.boolean(), incompleteReasons: z.array(z.enum(CHANGE_SET_INCOMPLETE_REASONS)),
  digest: z.string(),
});
export const decisionTechnicalManifestSchema = z.strictObject({
  assessmentRuleId: z.string(), decisionId: z.string(), repositoryCommits: z.record(z.string(), z.string()),
  positiveEvidence: z.array(z.strictObject({ repositoryKey: z.string().nullable(), path: z.string(), startLine: z.number().int(), endLine: z.number().int(), excerptSha256: z.string() })),
  searchCoverage: z.array(z.strictObject({ repositoryKey: z.string().nullable(), scopes: z.array(z.strictObject({ kind: z.string(), path: z.string() })), queries: z.array(z.string()), matchedPaths: z.array(z.string()), complete: z.boolean() })),
  businessFactIds: z.array(z.string()),
  manifestIncomplete: z.boolean(),
  digest: z.string(),
});
```

plus `ruleCodeVerdictSchema { assessmentRuleId, verdict, reasons[], rebindRequired, repositoryKeys[] }` and `codeImpactSchema { policyRevision, reuseMode, repositories: [{ repositoryKey, changeSetDigest, complete, classHistogram: Record<class, number>, graphImpactStatus, graphImpactDigest: string | null }], newCapabilitySignals: string[], impactDigest }`. In `reassessment-legal-impact.ts` extend `reassessmentRulePlanEntrySchema` with optional `codeVerdict`, `rebindRequired`, `codeReasons`; add reasons `CODE_IMPACT_UNSCOPED, CODE_IMPACT_UNKNOWN, CODE_CONFIGURATION_CHANGED, CODE_DEPENDENCY_CHANGED, CODE_INFRASTRUCTURE_CHANGED, CODE_EVIDENCE_DELETED, CODE_EVIDENCE_TOUCHED, CODE_COVERAGE_SCOPE_CHANGED, CODE_COSMETIC_ONLY, CODE_CHANGE_SET_INCOMPLETE, CODE_GRAPH_AFFECTED`. In `reassessment.ts` add optional `codeImpact` to `reassessmentPlanPayloadSchema` (inside the digest) and `REASSESSMENT_ERROR_CODES.CODE_PROJECTION_CHANGED = "REASSESSMENT_CODE_PROJECTION_CHANGED"`. In `decision-reuse.ts` add failure codes `CODE_IMPACTED`, `CODE_IMPACT_UNKNOWN`, `EVIDENCE_REBIND_FAILED`, `COVERAGE_SCOPE_CHANGED`.

- [ ] **Step 1: Failing contract tests** (`code-impact.spec.ts`): each schema accepts a minimal valid sample and rejects an unknown key; `COMMIT_RELATIONS`/`CODE_CHANGE_CLASSES` values are `SCREAMING_SNAKE_CASE`; the existing `reassessmentPlanPayloadSchema` fixture without `codeImpact` still parses (backward compatible); an entry with `codeVerdict` but no `codeReasons` is rejected.
- [ ] **Step 2: Run** `rtk pnpm --filter @lcsp/contracts test` → FAIL. **Step 3: Implement** the file and the three modifications. **Step 4: Run** → PASS; `rtk pnpm run check:contracts`.
- [ ] **Step 5: Commit** `feat(contracts): LCSP-XXX code impact contracts` (ticket per user).

### Task A2: Repository Change Detector (brief 4.2)

**Files:**
- Modify: `github-integration/application/ports/github-repository-provider.port.ts`, `infrastructure/github/github-cli-repository.provider.ts` (+ spec)
- Create: `github-integration/domain/repository-change-set.ts` (+ spec), `application/services/repository-change-detector.service.ts` (+ spec)
- Create: migration `…_repository_change_set`; modify `schema.prisma`

**Interfaces:**
- Produces (port): `compareCommits?(credential: CredentialLease, repositoryFullName: string, baseSha: string, headSha: string, page: { page: number; perPage: number }): Promise<GitHubComparePage>` where `GitHubComparePage = { status: "identical" | "ahead" | "behind" | "diverged"; mergeBaseSha: string | null; totalCommits: number; files: Array<{ filename: string; status: "added" | "removed" | "modified" | "renamed" | "copied" | "changed" | "unchanged"; previousFilename?: string; additions: number; deletions: number; changes: number; patch?: string; sha?: string }> }`. Other providers do not implement it.
- Produces (domain): `normalizeComparePages(input: { repositoryKey; baseCommit; targetCommit; pages: GitHubComparePage[]; fileLimit: number; sourcePathPrefix: string | null }): RepositoryChangeSet` (pure); `parsePatchRanges(path: string, patch: string): ChangedRange[]` (parses `@@ -a,b +c,d @@`; omitted counts mean 1; `b=0`/`d=0` allowed).
- Produces (service): `RepositoryChangeDetectorService.detect(input: { ownerId: string; connectionId: string; repositoryKey: string; repositoryFullName: string; baseCommit: string; targetCommit: string; sourcePathPrefix: string | null; correlationId: string }): Promise<RepositoryChangeSet>` — never throws for provider-side incompleteness; returns `complete:false` + reasons. Reads/writes `RepositoryChangeSet` by `(repositoryKey, baseCommit, targetCommit, sourcePathPrefix)`.
- Schema: `model RepositoryChangeSet { id String @id @default(uuid()) @db.Uuid; digest String @unique; repositoryKey String; baseCommit String; targetCommit String; sourcePathPrefix String?; payload Json; complete Boolean; createdAt DateTime @default(now()) @db.Timestamptz(3); @@unique([repositoryKey, baseCommit, targetCommit, sourcePathPrefix]) }` (a row is immutable; an incomplete result is stored too so a plan can pin it; use a non-null sentinel for the prefix in the unique key if Prisma rejects nullable members).

- [ ] **Step 1: Verify the provider contract.** Read the current GitHub REST "Compare two commits" docs; record the per-page file cap, total file cap and `patch` omission rules in `domain/repository-change-set.ts` as named constants `COMPARE_MAX_FILES_PER_PAGE`, `COMPARE_MAX_FILES_TOTAL` (do not hard-code numbers elsewhere).
- [ ] **Step 2: Failing domain tests** (`repository-change-set.spec.ts`), one per rule: identical ⇒ all lists empty, `complete:true`; ahead with added/modified/removed/renamed files maps to the right lists and `renamedFiles[].identical = (changes === 0)`; `parsePatchRanges("a.ts", "@@ -10,2 +12 @@\n…")` ⇒ `{oldStart:10, oldLines:2, newStart:12, newLines:1}`, pure-add hunk `@@ -0,0 +1,3 @@` ⇒ `oldLines:0`; a file with no `patch` and `additions+deletions > 0` goes to `unpatchedFiles` and sets `complete:false` with `PATCH_UNAVAILABLE`; `behind`/`diverged` ⇒ `complete:false`, `NON_LINEAR_HISTORY` (a force-pushed branch lands here because base is not an ancestor of target); files ≥ `COMPARE_MAX_FILES_TOTAL` ⇒ `FILE_LIMIT_REACHED`; a page request that failed after a full page ⇒ `PAGINATION_TRUNCATED`; `sourcePathPrefix = "services/api"` drops files outside it, a rename from inside to outside becomes a deletion and outside→inside an addition; digest is order-independent (shuffle input) and changes when any file status changes; `complete:false` is never turned into an empty change set.
- [ ] **Step 3: Implement** the pure module (use the same `canonicalJson`/`sha256Hex` that `compliance-rule-set-activation.service.ts` imports).
- [ ] **Step 4: Failing provider tests** (`github-cli-repository.provider.spec.ts`, fake `gh` runner as in the existing `resolveCommit` tests): builds `repos/{repo}/compare/{base}...{head}?per_page=…&page=…`; maps `status`; maps a 404/422 (unknown SHA, e.g. garbage-collected after a force push) to a typed `ProviderCompareFailure` that the service converts to `PROVIDER_ERROR`; transient errors (rate limit/timeout) are rethrown as retryable like `resolveCommit`. **Step 5: Implement** `compareCommits` in the provider.
- [ ] **Step 6: Failing service tests** (`repository-change-detector.service.spec.ts`, fake port + fake persistence): leases the credential once and disposes it; fetches pages until a short page or the cap; a provider without `compareCommits` ⇒ `complete:false/PROVIDER_UNSUPPORTED` (not a throw); the same `(repositoryKey, base, target, prefix)` returns the stored row without a provider call; an invalid-credential failure marks the credential invalid exactly as `RepositoryRevisionResolver` does (reuse its helper, do not copy); `baseCommit === targetCommit` ⇒ `IDENTICAL` without a call. **Step 7: Implement**, add the migration and `prisma generate`.
- [ ] **Step 8: Run** `UNIT apps/api/src/modules/github-integration`; `rtk pnpm --filter @lcsp/api exec tsc --noEmit`. **Step 9: Commit** `feat(github): repository change detector with compare pagination and completeness`.

### Task A3: Decision technical dependency manifest (brief 4.3, derived)

**Files:** Create `assessment/domain/decision-technical-manifest.ts` (+ spec), `assessment/application/services/decision-technical-manifest.loader.ts` (+ spec).

**Interfaces:**
- Produces (pure): `buildDecisionTechnicalManifest(input: { assessmentRuleId: string; decisionId: string; pins: Record<string, string>; evidence: Array<{ evidenceId: string; type: AssessmentEvidenceType; state: string; repositoryKey: string | null; repositoryCommit: string; contentSha256: string; payload: unknown }>; factIds: string[] }): DecisionTechnicalManifest`. Source evidence → `positiveEvidence`; `SEARCH_COVERAGE` → `searchCoverage` with `matchedPaths` = distinct `queries[].matches[].path` ∪ `directSourceFallbacks[].path`, `complete = knownGaps.length === 0 && no query.truncated` (the same rule the agent uses); `REPOSITORY_DOCUMENT` evidence is positive evidence with its original path; `HUMAN_ANSWER` is ignored here (fact dependencies make the rule non-reusable anyway). `digest` = sha256 of canonical JSON **excluding** `decisionId`, `repositoryCommits` and `evidenceId`s (two decisions with the same technical footprint compare equal across commits).
- Produces (loader): `DecisionTechnicalManifestLoader.loadForDecisions(db, baseAssessmentId, decisionIds: string[]): Promise<Map<string /*assessmentRuleId*/, DecisionTechnicalManifest>>` — read-only; joins `AssessmentDecisionEvidenceDependency` → `AssessmentEvidence` and `AssessmentDecisionFactDependency`; only `ACCEPTED` current decisions.

- [ ] **Step 1: Read** `packages/contracts/src/assessment-domain/schemas.ts` ~lines 178–260 (`repositorySourceEvidenceRequestSchema`, `searchCoverageEvidenceRequestSchema`) and use their exported types for payload parsing; a payload that fails parsing, or an `INVALIDATED` evidence row, sets `manifestIncomplete: true` (consumed by Task A6 ⇒ `UNKNOWN`). Never guess a missing field.
- [ ] **Step 2: Failing tests:** source evidence + one coverage evidence → expected manifest; two coverage rows merge scopes; truncated query ⇒ `complete:false`; malformed payload ⇒ `manifestIncomplete`; digest equal for identical footprints with different evidence ids/commits and different when a path/line/sha/scope/query changes; fact ids carried through. Loader test with a fake DB returns one manifest per rule.
- [ ] **Step 3: Implement. Step 4: Run** `UNIT apps/api/src/modules/assessment/domain/decision-technical-manifest.spec.ts apps/api/src/modules/assessment/application/services/decision-technical-manifest.loader.spec.ts` → PASS. **Step 5: Commit** `feat(assessment): derived decision technical dependency manifest`.

### Task A4: Change classifier (brief 4.5)

**Files:** Create `assessment/domain/change-classifier.ts` (+ spec), `assessment/domain/python-splitlines.ts` (+ spec, shared with A5); `apps/api/package.json` (`typescript` → `dependencies`); static config `assessment/config/code-change-paths.config.ts` (path globs per class) and `assessment/config/new-capability-signals.config.ts`.

**Interfaces — Produces:**

```ts
export interface ClassifiableFile { path: string; status: "added" | "removed" | "modified" | "renamed"; oldPath?: string;
  oldContent?: string; newContent?: string; patchAvailable: boolean }
export interface ClassifiedFile { path: string; changeClass: CodeChangeClass; reasons: string[] }
export function classifyChangedFile(file: ClassifiableFile): ClassifiedFile;            // pure
export function isCosmeticOnly(fileName: string, oldContent: string, newContent: string): boolean; // true only when provably AST-equal
export function detectNewCapabilitySignals(manifestPath: string, oldContent: string | null, newContent: string): string[];
```

Rules (in order): path class first — `INFRASTRUCTURE` (`Dockerfile*`, `docker-compose*`, `*.tf`, `k8s/`, `helm/`, `.github/workflows/`) > `DEPENDENCY` (`package.json`, `*lock*`, `go.mod`/`go.sum`, `requirements*.txt`, `pyproject.toml`, `Pipfile*`, `pom.xml`, `build.gradle*`, `Cargo.*`, `Gemfile*`, `composer.*`) > `CONFIGURATION` (`.env*`, `config/`, `*.config.*`, feature-flag filenames, `*.ya?ml|toml|ini` not already infra) > `NON_EXECUTABLE` (`*.md|mdx|txt|rst`, `docs/`, tests `*.spec.*|*.test.*|__tests__/|tests/`, images/fonts) > code. Code files: `status=renamed` with identical bytes ⇒ `RENAMED_IDENTICAL`; `modified` with both contents ⇒ `COSMETIC` iff `isCosmeticOnly`; missing contents or no `patch` ⇒ `UNKNOWN`; otherwise `SOURCE`. Added/removed code files ⇒ `SOURCE`. A path class is **never downgraded** by a cosmetic result (a reformatted `Dockerfile` is still `INFRASTRUCTURE`, a deliberately conservative choice).

```ts
import ts from "typescript";
const TS_KINDS: Record<string, ts.ScriptKind> = { ".ts": ts.ScriptKind.TS, ".tsx": ts.ScriptKind.TSX, ".js": ts.ScriptKind.JS, ".jsx": ts.ScriptKind.JSX, ".mjs": ts.ScriptKind.JS, ".cjs": ts.ScriptKind.JS };
function normalize(fileName: string, text: string): string | null {
  const ext = fileName.slice(fileName.lastIndexOf(".")).toLowerCase();
  if (ext === ".json") { try { return JSON.stringify(JSON.parse(text)); } catch { return null; } }
  const kind = TS_KINDS[ext]; if (kind === undefined) return null;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false, kind);
  if ((sf as unknown as { parseDiagnostics: readonly unknown[] }).parseDiagnostics.length > 0) return null;
  return ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed }).printFile(sf);
}
export const isCosmeticOnly = (f: string, a: string, b: string) => { const x = normalize(f, a), y = normalize(f, b); return x !== null && y !== null && x === y; };
```

- [ ] **Step 1: Failing tests:** whitespace/indent/blank-line/comment-only TS change ⇒ cosmetic; adding a statement, changing a string literal's quote style, renaming an identifier, reordering imports ⇒ **not** cosmetic (conservative); a file with a syntax error ⇒ not cosmetic; Python/Go/Java edits ⇒ never cosmetic (no parser) and classify `SOURCE`; `package.json` ⇒ `DEPENDENCY` even when only whitespace changed; JSON key reorder ⇒ not cosmetic; 100% rename ⇒ `RENAMED_IDENTICAL`; rename with edits ⇒ `SOURCE`; docs/tests/images ⇒ `NON_EXECUTABLE`; missing `patch` ⇒ `UNKNOWN`. `detectNewCapabilitySignals("package.json", old, new)` returns the **added** dependency names that match the static signal list (e.g. `openai`, `@anthropic-ai/sdk`, `@google/generative-ai`, `langchain`, `bcrypt`, `crypto-js`) and `["UNPARSED_DEPENDENCY_MANIFEST"]` for any other manifest type that changed.
- [ ] **Step 2: Python `splitlines` helper tests** (`python-splitlines.spec.ts`), golden vectors: `"a\r\nb"` ⇒ 2 lines; `"a\rb"` ⇒ 2; `"a b"` ⇒ 2; `"a\x0bb"` ⇒ 2; a trailing newline does not add an empty line; `""` ⇒ `[]`; `"\n"` ⇒ `[""]`. **Step 3: Implement both. Step 4: Run, PASS. Step 5: Commit** `feat(assessment): change classifier with AST-normalized cosmetic detection`.

### Task A5: Evidence rebinder (brief 4.6)

**Files:** Create `assessment/domain/evidence-rebinder.ts` (+ spec), `assessment/application/services/evidence-revalidation.service.ts` (+ spec).

**Interfaces:**
- Produces (pure):

```ts
export interface RebindInput { evidence: { path: string; startLine: number; endLine: number; excerptSha256: string };
  targetContent: string;            // full file at the target commit, utf-8 decoded with replacement like the agent
  targetPath: string; renameMap: ReadonlyMap<string, string>; sourcePathPrefix: string | null }
export type RebindResult = { ok: true; path: string; startLine: number; endLine: number; moved: boolean }
  | { ok: false; reason: "PATH_OUT_OF_SCOPE" | "HASH_NOT_FOUND" | "AMBIGUOUS" };
export function rebindSourceEvidence(i: RebindInput): RebindResult;
export function excerptSha256(lines: string[], startLine: number, endLine: number): string; // "sha256:" + hex, Python-compatible
```
Algorithm: resolve the target path through `renameMap`; reject if outside `sourcePathPrefix`; split with `pythonSplitlines`; if the hash at the **same lines** matches ⇒ `moved:false`; otherwise slide a window of `endLine-startLine+1` lines collecting every hash match: exactly one ⇒ `moved:true`, none ⇒ `HASH_NOT_FOUND`, more than one ⇒ `AMBIGUOUS`.
- Produces (service): `EvidenceRevalidationService.revalidate(input: { ownerId; connectionId; repositoryFullName; targetCommit; sourcePathPrefix; manifest: DecisionTechnicalManifest; renameMap }): Promise<{ ok: true; rebound: RebindResult[] } | { ok: false; failure: DecisionReuseFailureCode }>` — reads each distinct evidence path once through `provider.readTextFile` (leased credential; per-file size cap from config), returns `EVIDENCE_REBIND_FAILED` when any file is missing/unreadable/oversized or any evidence fails to rebind; `REPOSITORY_DOCUMENT` evidence is **not** rebound (needs the document extractor) ⇒ failure ⇒ the rule is re-investigated (declared limitation).

- [ ] **Step 1: Failing tests** mirroring the brief's example: evidence on lines 50–51 (`audit.record()` / `return result`); the target file has 20 comment/blank lines inserted above ⇒ `moved:true, startLine:70, endLine:71`; unchanged position ⇒ `moved:false`; the same two lines appear twice in the target ⇒ `AMBIGUOUS`; the cited lines were edited ⇒ `HASH_NOT_FOUND`; file renamed (`renameMap`) ⇒ found at the new path; new path outside `sourcePathPrefix` ⇒ `PATH_OUT_OF_SCOPE`; CRLF file hashes like the agent would; a vector computed with the real Python (`hashlib.sha256("\n".join(lines[s-1:e]).encode()).hexdigest()` over `content.decode("utf-8", errors="replace").splitlines()`) is committed as a fixture with the snippet in the spec header. Service test with a fake provider: one `readTextFile` per path; oversized file ⇒ failure; `REPOSITORY_DOCUMENT` ⇒ failure.
- [ ] **Step 2: Implement. Step 3: Run** `UNIT apps/api/src/modules/assessment/domain/evidence-rebinder.spec.ts apps/api/src/modules/assessment/application/services/evidence-revalidation.service.spec.ts` → PASS. **Step 4: Commit** `feat(assessment): evidence rebinding by excerpt hash`.

### Task A6: Code impact analysis, planner merge and plan wiring (brief 4.3 / 4.6 / III)

**Files:**
- Create: `assessment/domain/code-impact.ts` (+ spec), `assessment/domain/code-reuse-mode.ts`, `assessment/application/services/reassessment-code-impact.service.ts` (+ spec)
- Modify: `domain/reassessment-planner.ts` (+ spec), `application/services/reassessment-plan.service.ts` (+ spec), `application/services/reassessment-confirm.service.ts`, `application/services/reassessment-legal-impact.service.ts` (accept per-rule code verdicts instead of the bare `codeChanged`), `apps/api/src/config/config.ts` (`reassessment.codeReuseMode`, env `LCSP_CODE_REUSE_MODE`, default `SHADOW`)

**Interfaces:**
- Produces (pure):

```ts
export interface CodeImpactInput {
  repositories: Array<{ repositoryKey: string; changeSet: RepositoryChangeSet; files: ClassifiedFile[]; graph: GraphImpactResult | null }>;
  manifests: Map<string, DecisionTechnicalManifest>;   // by assessmentRuleId, only rules that have a base decision
  selectedRuleIds: string[];
}
export interface GraphImpactResult { status: "RESOLVED" | "UNRESOLVED"; affectedFiles: Array<{ repositoryKey: string; path: string }>; unresolvedFiles: Array<{ repositoryKey: string; path: string }>; digest: string }
export function analyzeCodeImpact(i: CodeImpactInput): { verdicts: RuleCodeVerdict[]; repositories: CodeImpactRepositoryBlock[]; newCapabilitySignals: string[] };
export interface CodeImpactExpander { expand(input: { repositories: Array<{ repositoryKey: string; baseCommit: string; targetCommit: string; changeSet: RepositoryChangeSet }> }): Promise<Map<string /*repositoryKey*/, GraphImpactResult | null>> }
export const CODE_IMPACT_EXPANDER = Symbol("CODE_IMPACT_EXPANDER");   // Stage A binds a NullCodeImpactExpander → null (the D3 Stage A column)
```
- Verdict algorithm, in this order per rule (no manifest or `manifestIncomplete` ⇒ `UNKNOWN/CODE_IMPACT_UNKNOWN`): (1) any repository `changeSet.complete === false` ⇒ `UNKNOWN/CODE_CHANGE_SET_INCOMPLETE`; (2) any repository with an `INFRASTRUCTURE|CONFIGURATION|DEPENDENCY` file ⇒ `IMPACTED` with the matching reason; (3) a rule evidence file in `deletedFiles` ⇒ `IMPACTED/CODE_EVIDENCE_DELETED`; (4) any `SOURCE|UNKNOWN` file in any repository: with `graph = null` ⇒ `IMPACTED/CODE_IMPACT_UNSCOPED`; with `graph.status = UNRESOLVED` or any `unresolvedFiles` ⇒ `UNKNOWN/CODE_IMPACT_UNKNOWN`; with `RESOLVED` ⇒ `IMPACTED/CODE_GRAPH_AFFECTED` iff `affectedFiles` ∩ (evidence files ∪ coverage `matchedPaths` ∪ files under coverage scopes) ≠ ∅, else continue; (5) a `NON_EXECUTABLE` file that equals an evidence path ⇒ `IMPACTED/CODE_EVIDENCE_TOUCHED`, or lies in a coverage scope/`matchedPaths` ⇒ `IMPACTED/CODE_COVERAGE_SCOPE_CHANGED`; (6) a `COSMETIC`/`RENAMED_IDENTICAL` file that equals an evidence path ⇒ `REBIND_REQUIRED/CODE_COSMETIC_ONLY`; a cosmetic/renamed file inside a **coverage** scope or `matchedPaths` ⇒ `IMPACTED/CODE_COVERAGE_SCOPE_CHANGED` (D6); (7) otherwise `CLEAN`.
- Planner: `PlannerRuleInput` gains `codeVerdict: RuleCodeVerdict | null`; `planReassessmentRules` takes `codeImpact` instead of `codeChanged`; final action via `max(legalAction, codeAction)` (D4); `REBIND_REQUIRED` ⇒ keep `REVALIDATE`, `rebindRequired: true`; `needsHumanReview` is unchanged.
- `ReassessmentPlanService.preview`: after `resolveRepositories`, for each `changed` repository call `RepositoryChangeDetectorService.detect` (base = `previousCommit`, target = `targetCommit`), read old/new content only for files that need it (`modified` code files up to a per-plan cap from config; beyond the cap ⇒ `UNKNOWN`), classify, load manifests for the base decisions, call the expander, `analyzeCodeImpact`, and embed `codeImpact` (+ per-entry verdicts) in the payload so `planDigest` covers them. `reuseMode = OFF` ⇒ no code analysis; code-changed repos behave as today (all `IMPACTED`). `SHADOW`/`ENFORCED` ⇒ analysis runs; `estimatedRulesToExecute` only counts code reuse when `ENFORCED`. `preview` gains `persist?: boolean`.
- `confirm`: re-read the stored `RepositoryChangeSet` rows by the digests in `codeImpact`; mismatch ⇒ `REASSESSMENT_CODE_PROJECTION_CHANGED` (409).

- [ ] **Step 1: Failing pure tests** (`code-impact.spec.ts`), one per D3 table row and per algorithm step: docs-only change with evidence files elsewhere ⇒ all `CLEAN`; a docs file that is a cited `REPOSITORY_DOCUMENT` ⇒ that rule `IMPACTED/CODE_EVIDENCE_TOUCHED`, others `CLEAN`; docs added under a coverage scope ⇒ rules with that coverage `IMPACTED`; comment-only change in a cited file ⇒ `REBIND_REQUIRED`; formatting change in a file under a coverage scope ⇒ `IMPACTED`; a behavioural `SOURCE` change in repository B of a two-repository assessment ⇒ every rule `IMPACTED` (V17); `Dockerfile`, feature-flag file and `package.json` changes ⇒ all rules `IMPACTED` with the right reason, and `package.json` adding `openai` ⇒ `newCapabilitySignals = ["openai"]`; incomplete change set ⇒ all `UNKNOWN`; deleted evidence file ⇒ only that rule `IMPACTED`; with a `RESOLVED` graph whose affected files miss a rule's files ⇒ `CLEAN`, with unresolved files ⇒ `UNKNOWN`; rule with no manifest ⇒ `UNKNOWN`.
- [ ] **Step 2: Planner tests:** legal `REVALIDATE` + code `IMPACTED` ⇒ `REINVESTIGATE` (reasons from both); legal `REEVALUATE` + `CLEAN` ⇒ `REEVALUATE`; legal `REQUIRES_REVIEW` is never softened by `CLEAN`; `REBIND_REQUIRED` ⇒ `REVALIDATE` + `rebindRequired`; `NEW_RULE`/`REMOVED_RULE` unchanged; existing planner fixtures still pass with `codeImpact: null`. **Step 3: Service tests** (fakes): a code-unchanged assessment never calls the detector; `OFF` skips analysis; `SHADOW` records verdicts but `estimatedRulesToExecute === selectedRules.length`; the payload digest changes when a verdict changes; `persist:false` writes no `ReassessmentPlan` row; confirm rejects a missing/modified stored change set.
- [ ] **Step 4: Implement** (pure module first, then service, then wiring and config), keeping existing exports and the FULL path byte-for-byte unchanged (a regression test compares a FULL preview payload before/after).
- [ ] **Step 5: Run** `UNIT apps/api/src/modules/assessment/domain apps/api/src/modules/assessment/application/services/reassessment-`; `rtk pnpm --filter @lcsp/api exec tsc --noEmit`. **Step 6: Commit** `feat(assessment): code impact in the reassessment plan`.

### Task A7: Relax reuse for rebound evidence (Phase 3 Stage C item 3)

**Files:** Modify `assessment/domain/decision-reuse.ts` (+ spec), `application/services/reassessment-decision-reuse.service.ts` (+ spec, + `reassessment-decision-reuse.postgres.spec.ts`), `application/services/reassessment-confirm.service.ts` (pass change sets).

**Interfaces:** `ReuseCandidate` gains `codeVerdict: RuleCodeVerdict | null`, `reuseMode: CodeReuseMode`, and `evidenceRebinding: Array<{ baseEvidenceId: string; path: string; startLine: number; endLine: number }> | null`. `cloneEvidence` takes an optional rebinding map and writes the **target** `repositoryCommit`, new `path/startLine/endLine` in `payload`, the same `excerptSha256`, and a recomputed `contentSha256`/identity using the same function as `accept-assessment-evidence.handler.ts` (extract that function to a shared helper in that handler's folder rather than duplicating it).

- [ ] **Step 1: Failing pure tests:** `CODE_CHANGED` now fails only when a repository is `changed` **and** (`reuseMode !== ENFORCED` or `codeVerdict` is `IMPACTED|UNKNOWN|null`) ⇒ failure `CODE_IMPACTED`/`CODE_IMPACT_UNKNOWN`; `EVIDENCE_PIN_UNCHANGED_REQUIRED` is replaced by: each evidence is either on an unchanged pin or has a rebinding entry (else `EVIDENCE_REBIND_FAILED`); coverage evidence on a changed repo with any intersecting changed file ⇒ `COVERAGE_SCOPE_CHANGED`; **every Phase 3 check still applies** (no fact dependencies, `ACCEPTED`, complete graph, matching manifests/digests); `SHADOW` never passes a changed-code candidate (it is recorded elsewhere, Task B4).
- [ ] **Step 2: Failing service tests:** `ENFORCED` + `REBIND_REQUIRED` + successful `EvidenceRevalidationService` ⇒ evidence cloned on the target commit with moved lines, decision recorded with lineage columns, `ACCEPTED` receipt whose `checks` include the rebinding; failed rebinding ⇒ `REJECTED` receipt `EVIDENCE_REBIND_FAILED`, no clone, the rule falls through to Root; `IMPACTED` rule ⇒ untouched (no receipt, as today for non-REVALIDATE); the rebound decision must pass `evaluateRuleDecisionGate`; a base-row checksum comparison proves no base row changed.
- [ ] **Step 3: Postgres spec:** base assessment with one source-evidence decision at commit C1 → target pin C2 where only comment lines above the evidence were added → `ENFORCED` incremental reassessment ⇒ target evidence row has `repositoryCommit = C2`, shifted lines, same `excerptSha256`, decision `executionMethod = REVALIDATED_REUSE`, `derivedFromDecisionId` = base decision, audit item `reusedDecisionId` set after `submit`; the composite pin FK `(assessmentId, repositoryKey, repositoryCommit)` holds. **Step 4: Implement. Step 5: Run** unit + the Postgres spec. **Step 6: Commit** `feat(assessment): rebind and reuse decisions across a code change`.

### Task A8: Acceptance matrix and eval corpus (brief 4.9, 4.7 metrics skeleton)

**Files:** Create `assessment/fixtures/git-incremental/*.json` (gold cases), `assessment/application/services/git-incremental.eval.spec.ts`, `assessment/application/services/reassessment.git.acceptance.postgres.spec.ts`.

Gold fixture shape: `{ id, description, base: { files: {path: content}, decisions: [{ruleId, evidence:[…], coverage:[…], factIds:[]}] }, target: { files }, expected: { perRule: {[ruleId]: {verdict, action, reuse: boolean}}, mustNotReuse: string[] } }` — verdicts are authored by hand (gold), never generated by the system under test.

| Brief row | Test asserts (Stage A, `ENFORCED` in test) |
|---|---|
| Only line positions change | comments/blank lines above evidence ⇒ `REBIND_REQUIRED`, evidence rebound to new lines, rule reused |
| Fix a violating function | source file with cited lines edited ⇒ `IMPACTED`/`REINVESTIGATE`; **never** reused |
| Add a bypass path | new/changed source file ⇒ `IMPACTED` (`CODE_IMPACT_UNSCOPED`) for every rule; no PASS reused (Stage A cannot prove otherwise) |
| Remove logging middleware | cited file deleted ⇒ that rule `IMPACTED/CODE_EVIDENCE_DELETED` |
| Change a feature flag | config file ⇒ all rules `IMPACTED/CODE_CONFIGURATION_CHANGED` |
| Add an AI dependency | `package.json` adds `openai` ⇒ all `IMPACTED/CODE_DEPENDENCY_CHANGED` and `newCapabilitySignals` includes it |
| Change in another repository | two-repo assessment, source change in repo B ⇒ rules citing only repo A still `IMPACTED` (V17) |
| Graph cannot resolve | expander returns `null`/`UNRESOLVED` ⇒ `UNKNOWN`/`IMPACTED`, never `CLEAN` |
| Git diff missing | detector returns `complete:false` ⇒ all `UNKNOWN`, plan behaves as FULL for code |
| Force push | `diverged`/`behind` ⇒ `complete:false/NON_LINEAR_HISTORY` |
| Docs-only change | rules not citing the doc reused; rule citing it re-investigated |
| Model gateway fails | existing checkpoint/selective-retry behaviour unchanged (regression test: a failed Root run leaves the rebound decisions RESOLVED and only unresolved rules re-run) |

- [ ] **Step 1: Write the fixtures and the eval spec** computing, over the corpus, `incorrectReuseCount` (a reused rule whose gold says must-not-reuse), `impactDetectionRecall` (gold-impacted rules flagged `IMPACTED/UNKNOWN` ÷ gold-impacted), `conservativeFallbackRate`, `rulesExecutedFraction`. Assertions: `incorrectReuseCount === 0`, `impactDetectionRecall === 1`. **Step 2: Acceptance Postgres spec** for the rows that cross DB boundaries (rebind, gate rejection, receipts, FULL byte-equality).
- [ ] **Step 3: Stage A gates:** `rtk pnpm run check:contracts`, `check:business-logic-docs`, `test:business-logic-docs`, the `rg 'type [A-Za-z0-9_]+\s*=\s*"[^"]+"\s*\||^\s*\|\s*"[^"]+"|\benum\b'` search over changed TS, `rtk pnpm --filter @lcsp/api run lint`, `tsc` for `apps/web` (the contract change in `reassessment.ts` is consumed by `apps/web/src/features/assessment-reassessment`). **Step 4: One code-review pass. Step 5: Commit** `test(assessment): LCSP-XXX git incremental acceptance matrix and eval corpus`.

> **Stage A exit check:** a code-changed preview classifies every changed file, lists per-rule verdicts/reasons, FULL is byte-for-byte unchanged, mode `SHADOW` (default) executes exactly as before, and with `ENFORCED` only cosmetic / docs-tests-assets / legal-only changes are reused. Ship and observe real data before Stage B.

---

## STAGE B — Graphify impact and shadow evaluation

### Task B1: `graphify_impact.py` (pure, two graphs) (brief 4.4)

**Files:** Create `deepagents/tools/common/capabilities/platform/graphify_impact.py`, `deepagents/tests/test_graphify_impact.py`, fixtures `deepagents/tests/fixtures/graphify_impact/{old,new}/graph.json`.

**Interfaces — Produces:**

```python
@dataclass(frozen=True)
class ChangedFile:  # from the API's RepositoryChangeSet
    path: str; status: str; old_path: str | None; ranges: tuple[tuple[int, int], ...]  # new-side (start, count); () ⇒ whole file
def map_changed_files_to_nodes(old_graph: dict, new_graph: dict, files: Sequence[ChangedFile]) -> ChangedNodes
def expand_dependencies(old_graph: dict, new_graph: dict, changed: ChangedNodes, *, depth: int = 4, limit: int = 5000) -> Expansion
def analyze_impact(old_graph: dict, new_graph: dict, files: Sequence[ChangedFile], *, depth: int = 4, limit: int = 5000) -> dict
# → {"status": "RESOLVED"|"UNRESOLVED", "affectedFiles": [{"path": str}], "unresolvedFiles": [{"path": str, "reason": str}], "truncated": bool, "digest": "sha256:…"}
```
Behaviour: changed nodes come from the **old** graph (modified/deleted/renamed-from) and the **new** graph (added/modified/renamed-to) by `source_file` + source location overlap with ranges; expansion = union of callers and callees over `calls`/`indirect_call` edges in **both** graphs (reuse `CALL_RELATIONS` and the BFS in `graphify_trace.py`, do not reimplement it), plus every file importing a changed module if import edges exist in the graph (probe the real `graph.json` schema first; if absent, document it and rely on call edges + file-level membership). `status = UNRESOLVED` when: a changed code file has no node in either graph (unsupported/parse failure), the BFS hits `limit` (`truncated`), a changed node is an `indirect_call` target or has unresolved dispatch markers, or either graph is missing. `affectedFiles` is the set of `source_file` of all expanded nodes. Output is deterministic (sorted) and its `digest` covers the input graph hashes (`lcsp-graph.sha256` receipts) + the file list.

- [ ] **Step 1: Probe.** Generate a real `graph.json` for a small fixture repo with the pinned graphify and record the node/edge field names in the module header (this resolves what "import edges" and "source location" are actually called). **Step 2: Failing pytest cases:** modified function ⇒ its callers (old graph) and callees (new graph) affected; a **new** call path (exists only in the new graph) found via the new graph; a **deleted** dependency (exists only in the old graph) found via the old graph; added file with no edges ⇒ `affectedFiles` contains it; changed file with no nodes ⇒ `UNRESOLVED`; depth/limit exceeded ⇒ `truncated` + `UNRESOLVED`; deterministic digest; identical inputs ⇒ identical output. **Step 3: Implement. Step 4:** `cd deepagents && uv run pytest tests/test_graphify_impact.py`. **Step 5: Commit** `feat(deepagents): graphify impact over old and new graphs`.

### Task B2: Worker command, result endpoint and cache (API ↔ Python boundary)

**Files:** API: create `assessment/application/services/code-impact-graph.service.ts` (+ spec), `assessment/presentation/http/internal-code-impact.controller.ts` (guarded by `WorkerApiKeyGuard`, route registered in `app.routes.allowlist.json`), migration `…_code_impact_analysis`, contracts `assessment-domain/code-impact-graph.ts` (`CODE_IMPACT_GRAPH_COMMAND = "command.assessment.code-impact-graph.v1"`, request/result schemas). Python: worker handler next to the legal-discovery worker consumer (follow its structure and the `internal/…` client helpers in `api_client.py`), test `deepagents/tests/test_graphify_impact_worker.py`.

**Schema:** `model CodeImpactAnalysis { id String @id @default(uuid()) @db.Uuid; ownerId String; repositoryKey String; baseCommit String; targetCommit String; sourcePathPrefix String?; changeSetDigest String; status CodeImpactAnalysisStatus (REQUESTED | RESOLVED | UNRESOLVED | FAILED); result Json?; resultDigest String?; graphIdentity String?; requestedAt DateTime; completedAt DateTime?; @@unique([ownerId, repositoryKey, baseCommit, targetCommit, changeSetDigest]) }`.

Flow: `CodeImpactGraphService.requestOrGet(...)` — a cached `RESOLVED/UNRESOLVED` row is returned; otherwise upsert `REQUESTED` and enqueue the outbox command (idempotency key = the unique tuple) in the same transaction; returns `PENDING`. The Python worker hydrates **both** snapshots via the existing `GET /internal/repository-snapshots/:snapshotId/archive` flow into separate directories (no contextvar identity: call the extraction function directly with explicit paths; `graphify_runtime.py` ~105–127 flags), extracts both graphs, runs `analyze_impact`, and POSTs the result to the internal controller, which validates the schema and stores it. Failures post `FAILED` with a code ⇒ treated as `UNRESOLVED`. Results are owner-scoped; the worker call carries the owner id from the command and the controller re-checks it against the row.

- [ ] **Step 1: Failing API tests:** `requestOrGet` is idempotent (a second call creates no second outbox row); a result for an unknown/other-owner row ⇒ 404; a schema-invalid result ⇒ 422; `FAILED` ⇒ stored as `UNRESOLVED`; the worker-key guard is enforced. **Step 2: Failing Python tests** (fake API client, fake sandbox): the handler hydrates two roots, passes both graphs and the change set to `analyze_impact`, posts the result; a hydration failure posts `FAILED` and does not raise. **Step 3: Implement** (migration, controller, service, worker). **Step 4: Run** API unit + `uv run pytest tests/test_graphify_impact_worker.py`. **Step 5: Commit** `feat(assessment): graph impact job boundary between api and agent runtime`.

### Task B3: Graph expander in the plan (brief 4.3 / D3 Stage B column)

**Files:** Create `assessment/application/services/graph-code-impact-expander.service.ts` (+ spec); modify `assessment.module.ts` (replace the `NullCodeImpactExpander` binding), `reassessment-code-impact.service.ts`, `reassessment-plan.service.ts`.

Behaviour: `expand()` returns, per repository, the cached `GraphImpactResult` or `null` when `PENDING`; `preview` with a `PENDING` repository returns the **conservative** plan (Stage A policy: `SOURCE` ⇒ all `IMPACTED`) with `codeImpact.repositories[].graphImpactStatus = PENDING` and the request already enqueued, so a later preview (the customer or the monitor) gets the narrowed plan. The graph result digest is part of `codeImpact.impactDigest`; confirm re-reads the stored analysis row and rejects if the digest changed (`REASSESSMENT_CODE_PROJECTION_CHANGED`). A `RESOLVED` result is applied to plan *execution* only when `reuseMode = ENFORCED`; in `SHADOW` the narrowed verdicts are recorded (Task B4) but execution stays FULL.

- [ ] **Step 1: Failing tests:** `PENDING` ⇒ conservative plan + one enqueue; `RESOLVED` ⇒ verdicts narrowed per D3; `UNRESOLVED` ⇒ `UNKNOWN`; digest drift at confirm ⇒ 409. **Step 2: Implement. Step 3: Run** `UNIT apps/api/src/modules/assessment`. **Step 4: Commit** `feat(assessment): graph-narrowed code impact verdicts`.

### Task B4: Shadow evaluation (brief 4.7)

**Files:** Create `assessment/application/services/reassessment-shadow.service.ts` (+ spec), migration `…_reassessment_shadow_verdict`, `schema.prisma` model, an admin read endpoint `GET admin/reassessments/shadow-metrics` (RBAC `@RequireRoles(AUTH_USER_ROLES.admin)`, envelope response).

**Schema:** `model ReassessmentShadowVerdict { id String @id @default(uuid()) @db.Uuid; reassessmentId String @db.Uuid; assessmentRuleId String; wouldReuse Boolean; codeVerdict String; legalAction String; baseDecisionId String @db.Uuid; shadowOutcome ShadowOutcome? (MATCH | MISMATCH | NOT_COMPARABLE); comparedDecisionId String? @db.Uuid; mismatchFields Json?; createdAt DateTime @default(now()); @@unique([reassessmentId, assessmentRuleId]) }` (+ back-relation to `AssessmentReassessment`; `codeVerdict`/`legalAction` stored as contract constants via a Prisma enum or validated string — prefer Prisma enums per AGENTS.md).

Flow: at confirm in `SHADOW` mode, after the plan is accepted and before `startAudit`, write one row per rule the plan said it *would* reuse (`REVALIDATE` and all D8 checks pass in a **dry run** of `validateDecisionReuse` + rebinding) — **no** seeding happens, so Root runs everything. When the target audit completes, a comparator (called from the completion hook; if none exists it runs from the monitor reconciliation loop, Task C6) compares each shadow rule with the real target decision over `(applicability, compliance, criteria[].{criterionId, outcome})` and stores `MATCH|MISMATCH|NOT_COMPARABLE`. The metrics endpoint returns: `shadowComparisons`, `incorrectReuseCount` (MISMATCH where `wouldReuse`), `decisionAccuracy`, `conservativeFallbackRate`, `rulesWouldReuseFraction`, per-`codeVerdict` breakdown; model-call, P95 latency and gateway-retry figures are read from the existing usage receipts of the FULL runs (shadow adds no calls).

- [ ] **Step 1: Locate the completion hook** (`rtk grep -rn "AUDIT_SUBMITTED" apps/api/src/modules/assessment`) and note it in the task. **Step 2: Failing tests:** `SHADOW` writes rows only for dry-run-eligible rules and seeds nothing (assert zero decisions recorded before the audit); the comparator marks `MATCH` when the real decision agrees and `MISMATCH` (with the field list) otherwise; a rule the real run failed to decide ⇒ `NOT_COMPARABLE`; the metrics endpoint is admin-only and returns zeroes (not an error) with no data. **Step 3: Implement. Step 4: Run. Step 5: Commit** `feat(assessment): shadow evaluation of incremental code reuse`.

### Task B5: Gold-verdict evals and promotion gate

**Files:** Extend `assessment/fixtures/git-incremental/` with graph-based cases (a recorded `graph.json` pair per case produced by B1's probe); `git-incremental.eval.spec.ts` (graph variants); `deepagents/evals/reassessment/git_incremental_eval.py` + `deepagents/evals/reassessment/__init__.py` + a `reassessment-impact` subcommand in `deepagents/evals/cli.py`; `docs/developer/code-reuse-promotion.md`.

- [ ] **Step 1: Gold cases (hand-authored verdicts, not model-generated):** a bypass added in a route file that is **not** cited (the graph reaches the cited middleware ⇒ rule `IMPACTED`, not reused); an unrelated module changed (not reachable ⇒ `CLEAN`, reused); caller changed; callee changed; a new call path present only in the new graph; a removed dependency present only in the old graph; dynamic dispatch (`indirect_call` target changed ⇒ `UNKNOWN`); a cross-repository call edge (multi-repo graph) ⇒ `IMPACTED`; an unsupported-language file ⇒ `UNRESOLVED`. The Python eval asserts `impactDetectionRecall = 1.0` over these (a miss is a hard failure) and reports node/file counts and the truncation rate. **Step 2:** `cd deepagents && uv run python -m evals.cli reassessment-impact --fixtures evals/fixtures/reassessment` (verify the exact subcommand wiring against `evals/cli.py` when adding it). **Step 3: Promotion document** states the `ENFORCED` gate from D8 (zero incorrect reuse on the release corpus; shadow `incorrectReuseCount = 0` over ≥ N comparisons — N chosen by the user; recall 1.0 on gold; conservative fallback rate reported). Do **not** flip the default to `ENFORCED` in this plan.
- [ ] **Step 4: Stage B gates** as in A8 step 3 plus `uv run pytest tests/test_graphify_impact.py tests/test_graphify_impact_worker.py` and `uv run pytest tests/test_graphify_runtime.py` (regression). **Step 5: One code-review pass. Step 6: Commit** `test(reassessment): graph impact gold evals and promotion gate`.

---

## STAGE C — Continuous monitoring core (Git over polling)

### Task C1: Contracts, schema and migrations

**Files:** Create `packages/contracts/src/compliance-monitoring/{constants,schemas,events}.ts`; modify `schema.prisma`; create the migrations listed in File Structure.

**Contracts:**

```ts
export const COMPLIANCE_EXECUTION_POLICIES = { NOTIFY_ONLY: "NOTIFY_ONLY", REQUIRE_APPROVAL: "REQUIRE_APPROVAL", AUTO_REASSESS: "AUTO_REASSESS" } as const;
export const COMPLIANCE_FRESHNESS_STATUSES = { CURRENT: "CURRENT", CODE_OUTDATED: "CODE_OUTDATED", LAW_OUTDATED: "LAW_OUTDATED",
  CONTEXT_EXPIRED: "CONTEXT_EXPIRED", REVIEW_REQUIRED: "REVIEW_REQUIRED", REASSESSMENT_RUNNING: "REASSESSMENT_RUNNING",
  MONITORING_UNAVAILABLE: "MONITORING_UNAVAILABLE" } as const;
export const COMPLIANCE_CHANGE_EVENT_KINDS = { REPOSITORY_VERSION_CHANGED: "REPOSITORY_VERSION_CHANGED", LEGAL_RULE_SET_ACTIVATED: "LEGAL_RULE_SET_ACTIVATED",
  LEGAL_EFFECT_BECAME_APPLICABLE: "LEGAL_EFFECT_BECAME_APPLICABLE", BUSINESS_FACT_EXPIRED: "BUSINESS_FACT_EXPIRED", COMPLIANCE_REASSESSMENT_REQUESTED: "COMPLIANCE_REASSESSMENT_REQUESTED" } as const;   // names from the brief
export const COMPLIANCE_CHANGE_EVENT_STATES = { COALESCING, READY, PLANNED, AWAITING_APPROVAL, EXECUTING, COMPLETED, DISMISSED, SUPERSEDED, FAILED } as const;   // each value = its own name
export const COMPLIANCE_MONITOR_PAUSE_REASONS = { USER, REPOSITORY_ACCESS_LOST, BRANCH_DELETED, BUDGET_EXHAUSTED, CIRCUIT_OPEN, BASELINE_INELIGIBLE } as const;   // each value = its own name
export const COMPLIANCE_MONITORING_ERROR_CODES = { MONITOR_NOT_FOUND, BASELINE_NOT_ELIGIBLE, REPOSITORY_NOT_IN_BASELINE, AUTO_REASSESS_NOT_CONSENTED, BUDGET_POLICY_REQUIRED,
  MONITOR_PAUSED, EVENT_NOT_FOUND, EVENT_NOT_APPROVABLE, WEBHOOK_SIGNATURE_INVALID, WEBHOOK_REPLAY, RATE_LIMITED } as const;   // values prefixed COMPLIANCE_MONITORING_
export const budgetPolicySchema = z.strictObject({ monthlyCreditCap: z.number().int().positive(), maxConcurrentReassessments: z.number().int().min(1).max(5).default(1) });
export const legalScopePolicySchema = z.strictObject({ trackRuleSetActivation: z.boolean(), trackEffectDates: z.boolean() });
```
(Write each constant with explicit `KEY: "KEY"` pairs; the shorthand above is only for brevity.)

Prisma: `ComplianceMonitor` (the brief's fields with `executionPolicy` as the Prisma enum, plus `freshnessStatus`, `freshnessReasons Json`, `freshnessEvaluatedAt`, `pausedReason?`, `autoReassessConsentedAt?`, `nextLegalCheckAt`, `consecutiveFailures Int @default(0)`, `@@unique([ownerId, baselineAssessmentId])`, FK `(baselineAssessmentId, ownerId)` to `Assessment` via the existing `@@unique([id, ownerId])`), `ComplianceMonitorRepository` (`monitorId`, `repositoryKey`, `connectionId`, `repositoryFullName`, `branch`, `baselineCommit`, `lastObservedCommit?`, `lastObservedAt?`, `state ACTIVE|PAUSED|ACCESS_LOST|BRANCH_DELETED`, `nextCheckAt`, `@@id([monitorId, repositoryKey])`, index `(state, nextCheckAt)`), `ComplianceChangeEvent` (`id`, `monitorId`, `ownerId`, `kind`, `state`, `dedupeKey`, `payload Json` (commit pairs / rule-set pair / document refs), `planSummary Json?`, `reassessmentId?`, `settleAt?`, `createdAt`, `updatedAt`, `@@unique([monitorId, dedupeKey])`; a raw-SQL partial unique index on `("monitorId","kind") WHERE state IN ('COALESCING','READY','AWAITING_APPROVAL')` so a monitor has at most one open event per kind), `ComplianceMonitorRun` (`id`, `monitorId`, `changeEventId`, `reassessmentId?`, `estimatedCredits Int`, `status RUNNING|COMPLETED|FAILED|CANCELLED`, `startedAt`, `completedAt?`), `GithubWebhookDelivery` (`deliveryId String @id`, `connectionId?`, `event`, `receivedAt`, `outcome`).

- [ ] **Step 1: Failing contract tests** (value format, schemas strict, `budgetPolicySchema` rejects a zero cap). **Step 2: Implement contracts, Prisma enums/models/migrations** (the `ALTER TYPE` migrations separate). **Step 3:** `rtk pnpm --filter @lcsp/api exec prisma migrate deploy` on the disposable DB, `prisma generate`, add the mapper entries. **Step 4: Run** contracts tests + `check:contracts`. **Step 5: Commit** `feat(monitoring): contracts and persistence for compliance monitors`.

### Task C2: Monitor subscription (brief 5.1)

**Files:** Create `compliance-monitoring/{domain/monitor-policy.ts, application/commands/{create-compliance-monitor,update-compliance-monitor,pause-compliance-monitor,resume-compliance-monitor}/, application/queries/{get-compliance-monitor,list-compliance-monitors,list-change-events}/, presentation/http/compliance-monitor.controller.ts, compliance-monitoring.module.ts}`; register in `app.module.ts` and `app.routes.allowlist.json`; PBAC `COMPLIANCE_MONITORING_ACTIONS = { manage: "compliance-monitoring:manage" }` in contracts.

Rules: a monitor attaches to an assessment owned by the caller whose lifecycle is a valid reassessment base (call `isReassessmentBaseEligibleInTx`; otherwise `BASELINE_NOT_ELIGIBLE` 409); repositories are taken **from the baseline's `AssessmentCaseRepository` rows** (the caller may choose a subset and a branch per repository; the branch defaults to the pinned snapshot's branch and must be known — never the default branch, same rule as `resolveForReassessment`); `executionPolicy` default `NOTIFY_ONLY`; `AUTO_REASSESS` requires `autoReassessConsentedAt` (set server-side from an explicit `consentToAutoReassess: true`) **and** a `budgetPolicy` (D7); at most one active monitor per baseline; changing to `AUTO_REASSESS` re-asserts consent; all queries scoped by `ownerId`; PATCH requires a client-supplied `updatedAt`/version to prevent lost updates.

- [ ] **Step 1: Failing handler tests:** create happy path returns the envelope with freshness `CURRENT`; another owner's assessment ⇒ 404; ineligible baseline ⇒ 409; repository not in baseline ⇒ 422; `AUTO_REASSESS` without consent or without budget ⇒ 422; duplicate monitor ⇒ 409; pause/resume idempotent; list never returns another owner's monitors. **Step 2: Controller test** (envelope + status equals `problem.status`; RBAC guard + `@RequireSession`). **Step 3: Implement. Step 4: Run. Step 5: Commit** `feat(monitoring): compliance monitor subscription api`.

### Task C3: Branch-head observer, coalescing and access/branch lifecycle (brief 5.2 / 5.3)

**Files:** Create `compliance-monitoring/infrastructure/scheduling/monitor-poll.runner.ts` (+ spec), `application/services/repository-head-observer.service.ts` (+ spec), `domain/event-coalescing.ts` (+ spec), `compliance-monitoring/config/compliance-monitoring.config.ts` (+ keys in `apps/api/src/config/config.ts`: `complianceMonitoring.enabled` default `false`, `pollIntervalMs`, `settleMs`, `batchSize`).

**Behaviour:** `MonitorPollRunner` is a `setInterval` (unref'd, in-process mutex like `BillingReconciliationSweeper`) that claims due `ComplianceMonitorRepository` rows (`state = ACTIVE AND nextCheckAt <= now`, `ORDER BY nextCheckAt LIMIT batchSize FOR UPDATE SKIP LOCKED`, bumping `nextCheckAt = now + pollIntervalMs` in the same statement as the lease). For each row `RepositoryHeadObserver.observe` calls `RepositoryRevisionResolver.resolveForReassessment({ actorId: ownerId, assessmentId: baselineAssessmentId, connectionId, selector: { branch }, correlationId })`:
- head == `baselineCommit` (and no open event) ⇒ update `lastObservedCommit/At`, nothing else;
- head != `baselineCommit` ⇒ `coalesce` into the monitor's single open `REPOSITORY_VERSION_CHANGED` event: create `COALESCING` (`payload.repositories[repositoryKey] = { baseCommit: baselineCommit, targetCommit: head }`, `settleAt = now + settleMs`) or update the target and **push `settleAt` forward** when the head moved again; it becomes `READY` only when `now >= settleAt` and the head is unchanged (one plan per stable burst; the domain function `coalesce(event, observation, now, settleMs)` is pure and tested);
- a head equal to the commit of an already `COMPLETED`/`DISMISSED` event for the same pair ⇒ no new event (dedupe key `REPOSITORY_VERSION_CHANGED:{monitorId}:{repositoryKey}:{head}`);
- `REASSESSMENT_REPOSITORY_ACCESS_LOST` / 401-class ⇒ repository `ACCESS_LOST`, monitor `pausedReason = REPOSITORY_ACCESS_LOST`, freshness `MONITORING_UNAVAILABLE`, notification enqueued (C5);
- branch not found (404 on the branch selector, confirmed by a second consecutive observation to avoid a transient) ⇒ `BRANCH_DELETED`, monitor paused with `BRANCH_DELETED`, freshness `REVIEW_REQUIRED` ("policy update required");
- transient provider errors (rate limit/timeout) ⇒ keep state, back off `nextCheckAt` (exponential, capped), increment `consecutiveFailures`; the circuit breaker (C5) reads this counter.
Every state change commits in one transaction with its outbox row (if any). A monitor with `enabled=false` or `monitorGitChanges=false` is never claimed.

- [ ] **Step 1: Failing pure tests** (`event-coalescing.spec.ts`): the first observation creates `COALESCING`; a second push within the window extends `settleAt` and replaces the target (one event); the window elapses with a stable head ⇒ `READY`; the head returns to baseline within the window ⇒ event `SUPERSEDED`; a head already handled ⇒ no-op. **Step 2: Failing service/runner tests (fakes + one Postgres spec for the claim):** two runners cannot claim the same row (`SKIP LOCKED`); a push to a branch the monitor does not track ⇒ no event, no assessment; credential revoked ⇒ paused/`ACCESS_LOST`; a deleted branch needs two observations; a disabled monitor is ignored; a transient provider error ⇒ backoff, no event; the runner never starts a reassessment. **Step 3: Implement. Step 4: Run. Step 5: Commit** `feat(monitoring): branch head observer with debounce and coalescing`.

### Task C4: Freshness projection (brief 5.4)

**Files:** Create `compliance-monitoring/domain/freshness-projection.ts` (+ spec), `application/services/freshness-projector.service.ts` (+ spec); wire from C3 (after each state change) and C6.

Pure `projectFreshness(input: { monitor: { enabled; pausedReason }; repositories: Array<{ state; lastObservedCommit; baselineCommit }>; openEvents: Array<{ kind; state }>; runningReassessment: boolean; legalDivergence: "NONE" | "OUTDATED" | "UNKNOWN" }): { status: ComplianceFreshnessStatus; reasons: string[] }` with precedence: `MONITORING_UNAVAILABLE` (paused for access/branch/circuit, or any repository `ACCESS_LOST`, or `UNKNOWN` legal divergence when legal monitoring is on) > `REASSESSMENT_RUNNING` > `REVIEW_REQUIRED` (an event whose plan has `UNKNOWN`/`REQUIRES_REVIEW`, or `BRANCH_DELETED`) > `CODE_OUTDATED` and/or `LAW_OUTDATED` (both ⇒ `CODE_OUTDATED` with both reasons; `reasons` always lists every active dimension) > `CONTEXT_EXPIRED` (never produced, V13) > `CURRENT`. It never reads or writes an assessment, decision or report; `CURRENT` carries the reason `NO_MATERIAL_CHANGE_OBSERVED`, and the API contract documentation states it is not a compliance verdict.

- [ ] **Step 1: Failing tests** for every status and the precedence order; an old assessment stays readable and unchanged (assert no write to `Assessment*` tables via the repository fake). **Step 2: Implement. Step 3: Run. Step 4: Commit** `feat(monitoring): compliance freshness projection`.

### Task C5: Plan summary, notification, billing guard and execution policy (brief 5.6 / D7)

**Files:** Create `compliance-monitoring/application/services/{change-event-planner.service.ts,reassessment-cost-estimator.service.ts,monitor-budget-guard.service.ts,change-event-executor.service.ts}` (+ specs), `domain/{execution-policy.ts,budget-policy.ts,circuit-breaker.ts}` (+ specs), `infrastructure/delivery/compliance-change-email-delivery.service.ts` (+ spec), `platform/outbox/compliance-change-email-deliverer.port.ts`, a mail template under `platform/mail/` (vi/en inline pattern), outbox wiring (`outbox.module.ts`, a `deliverComplianceChangeEmailBatch` in `OutboxPublisherService`, the `COMPLIANCE_MONITOR` aggregate type via its own enum migration, contracts `COMPLIANCE_MONITORING_OUTBOX_EVENT_TYPES.changeEmail = "event.compliance-monitoring.change-email.v1"`, mapper entry).

**Behaviour:**
- `ChangeEventPlanner.plan(eventId)` for a `READY` event: builds a `ReassessmentPreviewRequest` from the event payload (`selector: { commitSha }` per repository — **exact commits**, V14; legal version `SAME_RULE_SET` for code-only events, `LATEST_APPROVED` for legal events; scope `PREVIOUS_SELECTED_RULES`; `executionMode: INCREMENTAL`), calls `ReassessmentPlanService.preview({ …, persist: false })`, and stores `planSummary = { potentiallyAffected, unchangedCandidates, estimatedRulesToExecute, hasReviewOrUnmappedRules, estimatedCredits, repositories: [{ repositoryKey, repositoryFullName, previousCommit, targetCommit }], legal?: [{ documentNumberRef, locator, effectiveDate, affectedRuleCount }] }` where `potentiallyAffected` = entries whose action ≠ `REVALIDATE` and `unchangedCandidates` = `REVALIDATE` entries (matches the brief's "Potentially affected rules: 8 / Unchanged candidates: 22"; the numbers are candidates, never a guarantee). Legal `documentNumberRef`/`effectiveDate` come from the legal-source document of each `legalImpact.changes[]` entry (`documentId` + `locator` → document number and `effectiveDate`; resolve via the legal-source read API, not by joining tables ad hoc). Preview failures with `REASSESSMENT_*` problem codes move the event to `AWAITING_APPROVAL` with `planSummary.failureCode`; they are never retried silently.
- `ReassessmentCostEstimator.estimate(baseAssessmentId, rulesToExecute)`: average settled credits per executed rule of the base assessment (from `ModelUsageReceipt`/`CreditLedgerEntry` rows of the base assessment — confirm the join in step 1) × `rulesToExecute`; when no history exists the estimate is `null` and **AUTO is not allowed** for that event.
- `ExecutionPolicy.decide(monitor, event, plan, budgetState): "NOTIFY" | "AWAIT_APPROVAL" | "AUTO_EXECUTE" | "PAUSE"` — pure: `NOTIFY_ONLY` ⇒ notify only (event `PLANNED`); `REQUIRE_APPROVAL` ⇒ notify + `AWAITING_APPROVAL`; `AUTO_REASSESS` ⇒ `AUTO_EXECUTE` only if consent is set, the estimate is known, `monthSpend + estimate <= monthlyCreditCap`, running runs < `maxConcurrentReassessments`, the circuit is closed, the plan has no `REQUIRES_REVIEW`/unmapped rules, and the wallet passes `assertOwnerHasSpendableBillingBalanceInTx`; otherwise `AWAIT_APPROVAL`; exceeding the monthly cap ⇒ `PAUSE` with `BUDGET_EXHAUSTED`.
- Dedup of simultaneous Git + legal changes: a monitor's open events of different kinds are merged at execution time into **one** reassessment (a single preview with both the new commit and the latest rule set; the executor marks all merged events `EXECUTING` with the same `reassessmentId`), so the customer is billed once.
- `ChangeEventExecutor` (customer approval endpoint `POST compliance-monitors/:id/events/:eventId/approve` and the `AUTO_EXECUTE` path): re-runs `ReassessmentPlanService.preview` (persisting) then `ReassessmentConfirmService.confirm` (idempotency key `monitor:${eventId}`; `acknowledged*RuleIds` only when the **customer** supplies them; auto never does), records a `ComplianceMonitorRun(RUNNING, estimatedCredits)`, sets the event `EXECUTING` and freshness `REASSESSMENT_RUNNING`. A reassessment trigger of `MONITORED_*` is passed through so history shows it was system-proposed.
- Circuit breaker (pure `circuit-breaker.ts`): `consecutiveFailures` ≥ `failureThreshold` (config, default 5) ⇒ monitor paused `CIRCUIT_OPEN` and a notification; a successful run resets the counter; resume is a customer action.
- E-mail: the producer enqueues one outbox row per (owner, event) in the transaction that moves the event to `PLANNED/AWAITING_APPROVAL`, idempotency key `compliance-change-email:${ownerId}:${eventId}:${state}`; the deliverer re-checks ownership, honours `NotificationPreference.emailEnabled` and `locale`, skips when SMTP is unconfigured, throws only on transport failure (copy `LegalDiscoveryEmailDeliveryService`). The body lists repository, previous/new commit, affected/unchanged counts and the action ("Review reassessment plan"); legal events list document number, locator, effective date and affected rule count. The recipient is **only** the monitor's `ownerId` (tenant authorization).

- [ ] **Step 1: Confirm the billing join** (`rtk grep -n "model ModelUsageReceipt\|model CreditLedgerEntry" apps/api/prisma/schema.prisma`) and write the estimator's query contract in its spec header. **Step 2: Failing pure tests** (`execution-policy.spec.ts`, `budget-policy.spec.ts`, `circuit-breaker.spec.ts`): every row of the policy table above; `AUTO_REASSESS` without opt-in never returns `AUTO_EXECUTE` (**auto reassessment not enabled ⇒ no self-execution**); over cap ⇒ `PAUSE`; a plan with review rules ⇒ `AWAIT_APPROVAL`; the breaker opens at the threshold and not before. **Step 3: Failing service tests (fakes):** summary counts match the plan entries; preview uses `persist:false`; approval re-previews with the stored exact commits and calls `confirm` once (a second approve ⇒ idempotent, same reassessment); another owner's event ⇒ 404; Git+legal events merge into one run; a `confirm` failure ⇒ event `FAILED` + `consecutiveFailures++` (no retry loop); the e-mail row is idempotent per key and not created for `NOTIFY` when `emailEnabled=false`. **Step 4: Implement** incl. the enum migration and outbox wiring. **Step 5: Run** `UNIT apps/api/src/modules/compliance-monitoring apps/api/src/platform/outbox`. **Step 6: Commit** `feat(monitoring): change plans, notifications, billing guard and execution policy`.

### Task C6: Baseline advancement and run reconciliation

**Files:** Create `compliance-monitoring/application/services/monitor-reconciler.service.ts` (+ spec); a second loop in `monitor-poll.runner.ts` (same `setInterval`, same mutex).

Each tick: for monitors with `EXECUTING` events, load the `AssessmentReassessment` by `reassessmentId` and its target assessment: `FAILED` ⇒ run `FAILED`, event `FAILED`, breaker counter++; target assessment completed (the same terminal/eligibility predicate `isReassessmentBaseEligibleInTx` uses) ⇒ run `COMPLETED`, event `COMPLETED`, **advance the baseline in one transaction**: `baselineAssessmentId = target`, each `ComplianceMonitorRepository.baselineCommit = targetCommit`, counter reset, freshness re-projected (`CURRENT` unless new open events exist). The old assessment, its decisions and reports are untouched and remain independently traceable via the existing reassessment history. This is also where Task B4's shadow comparator is triggered when no completion hook exists.

- [ ] **Step 1: Failing tests:** success advances the baseline atomically and leaves the old assessment's rows unchanged (checksum comparison in the Postgres spec); a failed reassessment leaves the baseline and sets `FAILED`; reconciliation is idempotent (running it twice changes nothing); a new open event created during the run keeps freshness `CODE_OUTDATED` after advancement. **Step 2: Implement. Step 3: Run. Step 4: Commit** `feat(monitoring): baseline advancement after a monitored reassessment`.

### Task C7: Stage C gates

- [ ] Stage gates as in A8 step 3 (`check:contracts`, business-logic docs, enum/literal search, lint, `tsc`), `UNIT apps/api/src/modules/compliance-monitoring apps/api/src/platform/outbox apps/api/src/modules/assessment`, and the Postgres specs for the claim, advancement and policy. Verify `complianceMonitoring.enabled=false` leaves application behaviour identical (no timers started). One code-review pass. **Commit** `chore(monitoring): stage C gates`.

> **Stage C exit check:** with the feature flag on, a push to a monitored branch yields exactly one coalesced change event, a plan summary and a notification; nothing executes unless the customer approves or has opted into `AUTO_REASSESS` with a budget; freshness is stored on the monitor only.

---

## STAGE D — Ingress hints, legal triggers, acceptance

### Task D1: GitHub webhook hint ingress (brief 5.2)

**Files:** Create `compliance-monitoring/presentation/http/github-webhook.controller.ts` (+ spec), `compliance-monitoring/infrastructure/security/github-webhook-ingress.ts` (+ spec; modelled on `SePayWebhookIngress`), `compliance-monitoring/infrastructure/security/webhook-rate-limiter.ts` (+ spec); modify `platform/http/middlewares/http-body-parser.middleware.ts` (raw body for `/integrations/github/webhooks/:monitorId`, as for SePay) and `app.routes.allowlist.json`; add `webhookSecretCiphertext` handling on `ComplianceMonitor` via the existing envelope-encryption helpers (migration `…_monitor_webhook_secret`).

**Behaviour:** the customer opts in per monitor (`POST compliance-monitors/:id/webhook-secret` returns the secret **once**; stored envelope-encrypted). Ingress: (1) rate limit per monitor id and source IP (in-memory sliding window, config `webhookRateLimit`; DB-level dedup is the safety net and the limiter only sheds load — document that it is per instance); (2) read the **raw** body and verify `X-Hub-Signature-256` (`sha256=` HMAC, `timingSafeEqual`) before parsing; (3) insert `X-GitHub-Delivery` into `GithubWebhookDelivery` (unique) — a repeat is acknowledged `200` with `outcome = DUPLICATE` and does nothing (replay protection: delivery ids are single-use and retained ≥ N days via config); (4) event handling is **hint-only**: `push` to a tracked branch ref, `pull_request` closed+merged into a tracked base branch, `release` published ⇒ set `nextCheckAt = now` on the matching `ComplianceMonitorRepository` rows (matched by `repositoryFullName` + branch, **scoped to the monitor in the URL's owner**, never across tenants); `repository` `deleted`/`privatized` and `delete` of a tracked branch ⇒ also wake the poller, which performs the authoritative `ACCESS_LOST`/`BRANCH_DELETED` check; unknown events ⇒ `204`. The commit values in the payload are **never trusted**. Responses use the shared envelope; an invalid signature ⇒ 401 `COMPLIANCE_MONITORING_WEBHOOK_SIGNATURE_INVALID`.

- [ ] **Step 1: Failing tests:** bad/missing signature ⇒ 401 and no DB write; a good signature + new delivery ⇒ wakes only the matching monitor's repository row; a repeated delivery id ⇒ 200 duplicate, no second wake; a forged payload commit is ignored (the poller still resolves the real head); a payload for a repository/branch the monitor does not track ⇒ no wake; rate limit exceeded ⇒ 429 envelope; the secret is never logged or returned after creation; the body parser keeps the raw bytes (test with a payload whose JSON re-serialization would differ). **Step 2: Implement. Step 3: Run. Step 4: Commit** `feat(monitoring): signed github webhook hints`.

### Task D2: Legal triggers (brief 5.3)

**Files:** Create `compliance-monitoring/application/services/legal-change-sweeper.service.ts` (+ spec), `infrastructure/messaging/rule-set-activated.consumer.ts` (+ spec; template `legal-source-activated.consumer.ts`), `domain/legal-divergence.ts` (+ spec); runner hook in `monitor-poll.runner.ts` (claims monitors by `nextLegalCheckAt`).

**Behaviour:** two distinct paths, as the brief requires:
1. **Rule set activated (verified, applicable change)** — the consumer of `event.compliance-rule-set.activated.v1` and `...reactivated.v1` sets `nextLegalCheckAt = now` for every monitor with `monitorLegalChanges` (wake-up only; a dropped/failed message is harmless because the sweeper re-checks every `legalSweepIntervalMs`). The sweeper, for a claimed monitor, loads the **current ACTIVE** rule set; if it differs from the baseline's `ruleSetVersionId` it calls `LegalChangeAnalyzerService.analyze(baseRuleSet, activeRuleSet, today, …)` (read-only, already exported) and, when `changes` or `uncoveredNewProvisions` is non-empty or rule lineage needs review, creates/coalesces an open `LEGAL_RULE_SET_ACTIVATED` event (dedupe key `LEGAL_RULE_SET_ACTIVATED:{monitorId}:{activeRuleSetVersionId}`) whose payload carries the rule-set pair and the counts; an empty report ⇒ `NO_MATERIAL_CHANGE` recorded on the monitor (freshness stays `CURRENT`).
2. **Effective-date applicability** — the sweeper also evaluates the baseline's own rule set at `evaluatedAt = today (UTC, the Phase 3 D5 convention)` with `LegalDependencyManifestService.build(db, { ruleSetVersionId, evaluatedAt })` and compares each rule's `dependencyDigest` with the manifest **stored at the baseline's audit submit** (`AssessmentRuleAuditItem.legalDependencyManifest`). A digest difference with the same rule set is by construction a time-driven change (a FUTURE provision or amendment that has now taken effect) ⇒ open a `LEGAL_EFFECT_BECAME_APPLICABLE` event with the affected rule ids. Baselines without stored manifests (legacy) are skipped with freshness reason `LEGAL_BASELINE_UNVERIFIABLE`. This needs no new scheduled persistence of document status (V9) and works even when no new document appears on the effective date.
3. **Discovery candidates never reach customers' execution path:** `LegalDiscoveryCandidate`/`LegalDocumentUpdateAlert` stay admin-facing (existing admin e-mail). No consumer is added, and a test asserts the monitoring module creates no event and no assessment from them ("new law discovered ⇒ notify for review, do not auto-run" is satisfied by the admin-only flow).

- [ ] **Step 1: Failing tests:** activation with differing rule sets and a non-empty report ⇒ one `LEGAL_RULE_SET_ACTIVATED` event (not two when the message is delivered twice); the same rule set + a provision effective today ⇒ `LEGAL_EFFECT_BECAME_APPLICABLE`; nothing changed ⇒ no event; a monitor with `monitorLegalChanges=false` is ignored; a consumer failure followed by a sweep ⇒ the event is still created; a legacy baseline ⇒ `LEGAL_BASELINE_UNVERIFIABLE`; discovery candidate/alert fixtures ⇒ zero monitoring side effects. **Step 2: Implement. Step 3: Run. Step 4: Commit** `feat(monitoring): legal rule-set and effective-date change events`.

### Task D3: Phase 5 acceptance matrix (brief 5.8)

**Files:** Create `compliance-monitoring/application/services/compliance-monitoring.acceptance.postgres.spec.ts`.

| Brief case | Test asserts |
|---|---|
| Push to monitored branch | poller observes the new head ⇒ one change event `COALESCING`→`READY` |
| Push to an untracked branch | no event, no assessment, no plan |
| Webhook delivered twice | second delivery `DUPLICATE`, no extra wake/event |
| Many consecutive pushes | one coalesced event whose target is the last stable head |
| Law discovered | no customer event, no assessment (admin flow only) |
| New rule set activated | `LEGAL_RULE_SET_ACTIVATED` event with a plan summary |
| Law reaches effective date | `LEGAL_EFFECT_BECAME_APPLICABLE` event |
| Auto reassessment not enabled | `NOTIFY_ONLY`/`REQUIRE_APPROVAL` never call `confirm` |
| Over billing budget | `PAUSE` with `BUDGET_EXHAUSTED`, no confirm |
| Repository access revoked | repository `ACCESS_LOST`, monitor paused, freshness `MONITORING_UNAVAILABLE` |
| Event processing fails | retry is idempotent (same dedupe key/idempotency key; no duplicate run/outbox row) |
| Old assessment | readable and unchanged after baseline advancement (checksums) |
| Circuit breaker | 5 consecutive failures ⇒ `CIRCUIT_OPEN` pause + notification |
| Cross-tenant | owner B cannot read, approve or wake owner A's monitor/events |

- [ ] **Step 1: Write the spec (red); step 2: fix gaps until green** with the disposable Postgres. **Step 3: Final gates:** `rtk pnpm run check:contracts`, `check:business-logic-docs`, `test:business-logic-docs`, the enum/literal `rg`, `rtk pnpm --filter @lcsp/api run lint`, `tsc` for `apps/api` and `apps/web`, `UNIT apps/api/src`, and `cd deepagents && uv run pytest tests/test_graphify_impact.py`. **Step 4: One code-review pass. Step 5: Commit** `test(monitoring): LCSP-XXX continuous monitoring acceptance matrix`.

### Task D4: Operational documentation

**Files:** Create `docs/developer/git-incremental-reassessment.md` (D2/D3 soundness policy, verdict table, reuse modes, promotion gate, how to read shadow metrics) and `docs/developer/continuous-compliance-monitoring.md` (polling vs webhook-hint model, config keys and defaults, freshness semantics — "CURRENT ≠ compliant", opt-in/budget rules, runbook for paused monitors).

- [ ] Write both documents from the implemented behaviour (no aspirational text), run `rtk pnpm run check:business-logic-docs`, **Commit** `docs: git incremental reassessment and continuous monitoring`.

---

## Explicit gaps (not planned here; each needs its own design)

1. **Frontend** (separate plan after Figma approval, Atomic Design + `@lcsp/i18n` keys): monitoring settings/dashboard (brief 5.5), change-event inbox / bell integration, preview code-impact section, "reused (rebound)" badges, freshness badge.
2. **Business-context monitoring** (`BUSINESS_FACT_EXPIRED`, `CONTEXT_EXPIRED`): needs `validUntil` on facts and a re-confirmation workflow (Phase 3 Stage C item 4). The enum values exist but are never produced.
3. **Reuse of decisions with fact dependencies** and deterministic predicate re-evaluation (Phase 3 Stage C items 1–2).
4. **Document-evidence rebinding** (`REPOSITORY_DOCUMENT` PDF/DOCX locators) — rules citing them are re-investigated when the file changes.
5. **Non-GitHub providers** for change detection and monitoring (GitLab/Bitbucket/Azure): `compareCommits` is GitHub-only; others report `PROVIDER_UNSUPPORTED` ⇒ conservative.
6. **Cosmetic detection beyond TS/JS/JSON** (Python, Go, Java…): needs a parser dependency decision.
7. **GitHub App installation events** (the PAT model has no installation); revisit if the retired `GITHUB_APP` mode returns.
8. **Persisting Graphify graphs** as artifacts (B2 re-hydrates and re-extracts both commits per analysis; results are cached, graphs are not).
9. **Distributed rate limiting** for the webhook (the in-memory limiter is per instance).

## Self-review (against the briefs)

- 4.2 change detector: pagination, truncation, binary/unpatched, force-push/non-linear, `complete` flag, fail-closed (A2, D5). ✔ (`git diff` shell is replaced by the Compare API — V2.)
- 4.3 manifest incl. negative evidence: derived read-model with search coverage scopes/queries/matched paths, and a rule that any file added/changed in a coverage scope invalidates it (A3, A6 steps 5–6, D6). ✔ (callers/callees/config come from the graph at impact time, V5/B1.)
- 4.4 graph impact with old **and** new graph, candidate-only semantics, fallback when unresolved (B1–B3, D2). ✔ (Stage B; Stage A is conservative.)
- 4.5 classification table (cosmetic AST, direct, structural, configuration, dependency, infrastructure, new capability, deleted evidence, unknown) → D3 (A4/A6). "Structural / new capability" are subsumed by `SOURCE`→graph (Stage B) and `newCapabilitySignals` (A4); there is no separate action, stated in D3.
- 4.6 rebinding conditions 1–6 (A5, A7, D6). ✔ (document evidence excluded, gap 4.)
- 4.7 planner + simulator: contract reconciled (V3/D4); the 50-rule numbers are reachable only after Stage B + promotion (stated in D3).
- 4.8 shadow evaluation: production shadow without double model cost, gold corpus, metrics (B4–B5). `Model Calls`/`P95`/`Gateway Retry Count` are read from existing usage data of FULL runs; a side-by-side latency benchmark, if wanted, is a separate paid eval run.
- 4.9 acceptance rows: A8 table. ✔  5.2–5.3 monitoring/webhook/legal: C1–C6, D1–D2 (webhook demoted to hint, V1). 5.4 freshness (C4). 5.6 notification & billing: estimator, monthly cap, max concurrency, dedup, opt-in, breaker (C5). 5.8 acceptance rows: D3 table. ✔
- III state machine: orchestration states stay in `AssessmentReassessment.status`; `CANCELLED/SUPERSEDED/REQUIRES_REVIEW` for *events* live in `ComplianceChangeEvent.state` (`DISMISSED`, `SUPERSEDED`, `AWAITING_APPROVAL`); no second Agent state machine is introduced.
- Type names used across tasks (`RepositoryChangeSet`, `DecisionTechnicalManifest`, `ClassifiedFile`, `RuleCodeVerdict`, `GraphImpactResult`, `CodeImpactExpander`, `CODE_REUSE_MODES`, `ComplianceFreshnessStatus`, `ComplianceChangeEvent`) are defined in the task that first produces them (A1/A2/A3/A4/A6/B1/C1).
- Known unknowns to resolve at the stated step, not guessed: GitHub Compare limits (A2.1), real `graph.json` field names (B1.1), the reassessment-completion hook (B4.1), the `ModelUsageReceipt` join for the estimator (C5.1), the exact `evals/cli.py` subcommand wiring (B5.2).
