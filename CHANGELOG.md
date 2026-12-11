# Changelog

Append new changes under `## Unreleased` only. Keep the newest entry first and
do not rewrite older entries unless correcting a factual error.

## Unreleased

- LCSP-451: add `scripts/demo-up.mjs` (one-command local demo setup with a seeded `lcsp_demo` database), `scripts/make-release.sh` (submission zip with source, schema and data SQL, accounts and third-party list) and `docs/release/INSTALL.vi.md`.
### 2026-12-11 — Academic delivery preparation (LCSP-451)

- Added a centralized candidate handover index, installation and configuration guidance, database/demo inventory, AI dependency and evidence inventory, and explicit release acceptance checklist. No release approval, final tag or production deployment is implied.

### 2026-10-14 — Proxy routing and release documentation

#### Added

- Added a production-focused README, current security policy, concise dated release notes, and a durable release report. The current web workspace guidance files are included unchanged. ([#383](https://github.com/khov4nfs/LCSP/pull/383))

#### Changed

- Model routes now declare canonical provider and protocol independently. APX can use Anthropic or OpenAI transport per route while retaining APX credential and usage identity; the checked-in primary route uses Anthropic protocol. ([#382](https://github.com/khov4nfs/LCSP/pull/382))
- Updated release documentation for the current Rule Set Preparation lifecycle, validated activity state, and APX credential-pool behavior. ([#374](https://github.com/khov4nfs/LCSP/pull/374), [#377](https://github.com/khov4nfs/LCSP/pull/377), [#378](https://github.com/khov4nfs/LCSP/pull/378), [#381](https://github.com/khov4nfs/LCSP/pull/381))

#### Fixed

- APX credential rotation retires an exhausted allowance slot while transient rate limits use cooldown; configured provider fallback follows same-provider credential handling. ([#381](https://github.com/khov4nfs/LCSP/pull/381))
- Persisted agent terminal contracts and activity projection keep preparation and assessment status aligned through cancellation and reconnect. ([#377](https://github.com/khov4nfs/LCSP/pull/377))
- Removed the remaining shell-command injection path from the developer launcher. ([#379](https://github.com/khov4nfs/LCSP/pull/379))

#### Migration

- Added [`20261013132644_re_generate_db`](apps/api/prisma/migrations/20261013132644_re_generate_db/migration.sql) to reconcile the current schema, remove the unused `WizardProfile` table/type, and add AuditEvent and RepositoryConnection indexes while preserving the rule-set boundary constraint. The table drop is destructive if rows remain; production application is not verified.

#### Operations

- Follow the repository's date-based release-promotion convention; no product version, Git tag, or GitHub Release was invented. See the [release notes](docs/releases/2026-10-14.md) and [production release report](reports/releases/2026-10-14-production-release.md).
- The two local web workspace guidance files, [`apps/web/AGENTS.md`](apps/web/AGENTS.md) and [`apps/web/CLAUDE.md`](apps/web/CLAUDE.md), are retained as supplied.

### 2026-10-02 - Runtime configuration simplification

#### Changed

- Model routing (provider, model, inference options, role bindings, fallback chains) now lives only in `deepagents/config/model_routes.yaml` (optional path override `LCSP_MODEL_ROUTES_FILE`). Model ids are opaque and case-preserved; provider ids are exact transport adapters (`openai`, `anthropic`, `google_genai`, `llm7`, `inception`) with no aliases.
- Model invocations no longer touch the customer wallet. Provider-reported token usage is posted to `POST /internal/billing/usage` (no reservation id, price or charge) and recovered durably by a usage-only retry store (`USAGE_RECOVERY_STORE_PATH` optional override). The runtime model audit identity is derived automatically (`cfg-<hash>`) with no bootstrap or migration.
- `.env.example` is now secrets and deployment addresses only. `MFA_SECRET_ENCRYPTION_KEY` is the single MFA key. `INTERVIEW_GUIDANCE_VERSION` is a code constant. The scan inactivity threshold is a 5-minute code default.

#### Removed

- GitHub App authentication, `GITHUB_APP_*` configuration, and the `GITHUB_CLI_*_ENABLED`, `*_PROVIDER_ENABLED`, `OUTBOX_ENABLED` and `PIPELINE_RECONCILIATION_ENABLED` flags. Per-user encrypted repository credentials and the KEK keyring remain.
- The model-price billing chain: pricing preflight, wallet reservation/claim/settlement, the insufficient-credit (HTTP 402) assessment preflight, billing pause/resume, model-cost estimate and `bootstrap:model-pricing`. Wallet, top-up, payment history and SePay are unchanged.
- Dead configuration: `AGENTIC_RUNTIME_*` (except a fixed tool-call default in code), `JWT_SECRET`, `AUTH_BCRYPT_COST`, `AUTH_SESSION_TTL_SECONDS`, `MFA_ENCRYPTION_KEY`, `REPOSITORY_SCAN_STALE_AFTER_MS`, legacy `LLM_*`/`BILLING_*` model, limit and metering variables, and the MDA, Redis and worker-version variables.

#### Notes

- No database migration was added. Unused schema left in place for a separate decision: `ModelPricingSnapshot`, `BillingReservation*`, `WorkflowBillingPause`, `GitHubAppInstallState`, `RepositoryScanJobStatus.WAITING_FOR_CREDITS`, `GITHUB_APP` authentication mode, and the unused money columns on `LlmUsageEvent`. Legacy `RESERVED` reservations still reduce available balance until released.

### 2026-08-28 - Optimized Authentication ERD

#### Changed

- Renamed the active Prisma account model from `AuthUser` to `User` and updated account ownership relations to use the canonical user model.
- Collapsed authentication persistence into `User` plus a generic `AuthRecord` store while preserving session, MFA OTP/recovery, password recovery, and OAuth state/identity behavior.
- Moved MFA enrollment and rate-limit state onto `User`, while repeatable authentication records are represented by `AuthRecordType` and indexed `AuthRecord` rows.
- Generalized `AuthAuditEvent` to the platform-level `AuditEvent` store and aligned audit readers/writers, fixtures, and JSDoc with the canonical audit model.

#### Removed

- Removed the legacy auth persistence models `AuthSession`, `AuthUserMfa`, `AuthMfaOtpUsed`, `AuthMfaRateLimit`, `AuthMfaRecoveryCode`, `AuthRecoveryRequest`, `AuthOAuthIdentity`, and `AuthOAuthState` after migrating their data into `User` / `AuthRecord`.
- Removed `AuthDecisionLog`; authorization decision records are now stored in `AuditEvent` with `eventType = AUTHORIZATION_DECISION`.

#### Migration

- Added `20260828170000_optimize_auth_erd` to rename `AuthUser` to `User`, backfill MFA state, migrate session/MFA/recovery/OAuth records into `AuthRecord`, merge authorization decisions into `AuditEvent`, and drop the retired auth tables.

#### Verification

- `pnpm --filter @lcsp/api lint`
- `pnpm --filter @lcsp/api test`
- `pnpm --filter @lcsp/api test:e2e`
- `pnpm exec tsc -b packages/contracts packages/i18n apps/api`
- GitHub Actions `Jira PR Link` ✅
- GitHub Actions `EngineeringRule managed runtime` ✅
- GitHub Actions `autofix.ci` ✅
- GitHub Actions `Tests` ✅

### 2026-08-27 - Legal Corpus Recovery and Artifact Management

#### Added

- Added bounded official-source crawl recovery driven by `sourceCrawlRequests` / `LEGAL_SOURCE_CRAWL_REQUESTS` instead of relying on pre-reviewed local files.
- Added content-addressed legal corpus versioning from crawler manifests and source text artifacts.
- Added the `OFFICIAL_SOURCE_AUTO_TRUSTED` corpus trust policy for verified official-source recovery payloads.
- Added partial-update context generation by comparing freshly crawled source snapshots with previously stored snapshots.
- Added durable `.corpus` recovery artifacts for legal corpus ingest payloads, retrieval index metadata, corpus activation metadata, legal rule catalog state, and EngineeringRule bundles.
- Added API and worker recovery utilities for restoring legal corpus, catalog, retrieval index, and EngineeringRule state after database/runtime loss.
- Added the canonical `deepagents/skills/legal-rule-triage/SKILL.md` reasoning skill for approved LegalRule chunk classification and Candidate-to-EngineeringRule conversion.
- Added a checked-in project skill loader so governed triage and compiler agents use the same skill policy instead of disconnected inline prompts.

#### Changed

- Refactored legal corpus recovery to build ingest payloads directly from official crawler manifests and text artifacts.
- Moved recovery artifact ownership into `deepagents/tools/legal/sources/recovery` so recovery implementation stays inside the legal-source recovery capability boundary.
- Updated legal corpus activation scope and recovery tests for the official-source crawl path.
- Standardized Managed Deep Agent skill discovery on canonical project-level skill directories: `deepagents/skills/lcsp` and `deepagents/skills/legal-rule-triage`.
- Updated the Triage subagent to use the legal-rule-triage skill as its decision framework while deterministic runtime continues to own persisted compilation and activation.
- Updated legal chunk triage to require grounded reasons, Candidate obligations, bounded verification targets, and fail-closed non-promotion of definitions, broad principles, or weak keyword matches.
- Updated EngineeringRule compilation to consume the same triage skill and Candidate handoff metadata, preserving legal modality, conditions, timing, evidence distinctions, and exact source traceability.
- Bumped legal chunk triage and EngineeringRule compiler prompt versions to `legal-chunk-triage/v2` and `legal-to-engineering/v2` so rules prepared under the old reasoning policy are not silently reused from cache.

#### Removed

- Removed the duplicate legacy `deepagents/skills/deep_agent_skills/lcsp` skill tree and stale test references to that path.
- Removed the root `deepagents/scripts` recovery utility location; the EngineeringRule restore utility now lives under the legal recovery capability.
- Removed the root-level `deepagents/tools/legal/corpus/artifact_store.py` implementation in favor of the recovery-owned module.

#### Fixed

- Restored the canonical LCSP Managed Deep Agent skill contract after the recovery refactor.
- Added project-layout coverage so `deepagents/skills` is constrained to the canonical `lcsp` and `legal-rule-triage` skill directories and duplicate skill trees cannot be reintroduced silently.
- Added skill-specific tests covering triage verdict semantics, concreteness reasoning, Assessment independence, Candidate-to-EngineeringRule conversion, and source traceability.

#### Verification

- GitHub Actions `EngineeringRule managed runtime` ✅
- GitHub Actions `autofix.ci` / import-policy checks rerun for the skill loader and prompt wiring.
- GitHub Actions `Jira PR Link` ✅
- GitHub Actions `Tests` rerun on the latest PR head for API, Web, and Python worker coverage.

### 2026-08-25 - Remove Legacy User Table

#### Removed

- Removed the legacy standalone `User` Prisma model/table and its unused `users` API module.
- Removed the old `/users` CQRS controller, handlers, repository, DTOs, domain entity, value objects, and bootstrap/export wiring.
- Removed test cleanup against `prisma.user` and the legacy user-controller DI test.

#### Changed

- Kept the active account flow on `AuthUser`, `AuthOrganization`, `AuthMembership`, and `AuthSession`.

#### Migration

- Added `20260825093000_drop_legacy_user` to drop the obsolete `"User"` table.

#### Verification

- `rtk pnpm --filter @lcsp/api exec prisma format --schema prisma/schema.prisma`
- `rtk pnpm run typecheck`
- `rtk pnpm --filter @lcsp/api build`
- `rtk pnpm --filter @lcsp/api test:e2e -- --runInBand --runTestsByPath test/app.e2e-spec.ts test/sign-up.e2e-spec.ts test/auth-workspace.e2e-spec.ts`
- `rtk pnpm run check:imports`
- `git diff --check`

#### Known Remaining Work

- `rtk pnpm run check:contracts` still reports the existing canonical literal audit failures in classification, evidence, legal-rule-catalog, scan, outbox, PBAC, runtime-event, and related tests/services outside this table cleanup.

### 2026-08-25 - Retire Developer Collaboration Flow

#### Removed

- Removed Developer invitation, invitation acceptance, membership revocation, task workspace, navigation, BFF routes, API handlers, client hooks, mock fixtures, and related tests.
- Removed the `AuthInvitation` Prisma model/table and `AuthInvitationState` enum with migration `20260825090000_drop_auth_invitation`.
- Removed active Developer PBAC role/action contracts, including `Developer`, `invite:developer`, and `membership:revoke`.

#### Changed

- Kept self-signup and Manager-owned workspace flow as the active account path.
- Updated assessment, readiness, repository snapshot, and mock workspace paths to fail closed for non-Manager subjects instead of using scoped Developer behavior.
- Updated current docs to mark the Developer invitation/task flow as retired and prevent reintroducing it through task docs.

#### Verification

- `rtk pnpm run typecheck`
- `rtk pnpm run test:web`
- `rtk pnpm --filter @lcsp/api test -- --runInBand --runTestsByPath src/modules/assessment/application/queries/list-assessments/list-assessments.handler.spec.ts src/modules/assessment/application/queries/get-assessment/get-assessment.handler.spec.ts src/modules/github-integration/application/commands/pin-snapshot/pin-snapshot.handler.spec.ts src/modules/scan/application/queries/get-scan-job/get-scan-job.handler.spec.ts src/modules/wizard/application/queries/get-readiness/get-readiness.handler.spec.ts src/platform/pbac/pbac.guard.spec.ts src/platform/pbac/pbac-evaluator.service.spec.ts src/platform/pbac/pbac-context.loader.spec.ts src/modules/auth-workspace/application/commands/oauth-callback/oauth-callback.handler.spec.ts`
- `rtk pnpm --filter @lcsp/api test:e2e -- --runInBand --runTestsByPath test/auth-workspace.e2e-spec.ts test/sign-up.e2e-spec.ts test/assessment-list.e2e-spec.ts test/assessment-get.e2e-spec.ts test/scan-job-status.e2e-spec.ts test/get-technical-evidence.e2e-spec.ts test/document-status.e2e-spec.ts test/resolve-conflict.e2e-spec.ts test/manager-golden-path.e2e-spec.ts`
- `rtk pnpm --filter @lcsp/api build`
- `rtk pnpm --filter @lcsp/web lint`
- `rtk pnpm --filter @lcsp/web build`
- `rtk pnpm run check:imports`
- `rtk pnpm run check:agentic-tools`
- `git diff --check`

#### Compatibility Note

- `AUTH_INVITATION` remains in audit resource enums/mappers for historical audit records only; it is no longer backed by an active invitation table or product flow.

#### Known Remaining Work

- `rtk pnpm run check:contracts` now reaches the existing canonical literal audit and still reports broader literal policy violations in classification, evidence, legal-rule-catalog, scan, outbox, PBAC and runtime-event tests/services outside the Developer flow removal.

### 2026-08-25 - Remove GitHub OAuth Login

#### Removed

- Removed GitHub classic OAuth login from auth-workspace provider registration, config, sign-in UI, and account-link UI.

#### Changed

- Kept OAuth login on Google OIDC only when configured.
- Updated BFF OAuth allowlists so `provider=github` is rejected instead of redirected.
- Updated auth/web/config docs to keep GitHub App repository authorization separate from user login.

#### Verification

- `rtk pnpm --filter @lcsp/api test -- --runTestsByPath src/config/config.spec.ts src/modules/auth-workspace/application/commands/oauth-start/oauth-start.handler.spec.ts src/modules/auth-workspace/application/commands/oauth-callback/oauth-callback.handler.spec.ts --runInBand`
- `rtk pnpm --filter @lcsp/api test:e2e -- --runInBand --runTestsByPath test/oauth-login.e2e-spec.ts`
- `rtk pnpm run typecheck`
- `rtk pnpm run test:web`
- `rtk pnpm --filter @lcsp/api build`
- `rtk pnpm --filter @lcsp/web lint`
- `rtk pnpm --filter @lcsp/web build`
- `rtk pnpm run check:imports`
- `rtk pnpm run check:agentic-tools`
- `git diff --check`

#### Known Remaining Work

- `rtk pnpm --filter @lcsp/api lint` still reports the pre-existing `require-await` error in `apps/api/src/modules/wizard/presentation/http/wizard.controller.ts` plus existing legal-rule-catalog warnings.
- `rtk pnpm run check:contracts` still reports broader pre-existing canonical literal policy violations outside the OAuth login removal.

### 2026-08-25 - Self Sign-Up Account Flow

#### Added

- Added public API endpoint `POST /auth/sign-up` for account creation without invitation acceptance.
- Added transactional self-signup handler that creates the user, organization workspace, Manager PBAC policy, active membership, scoped session, and auth audit event together.
- Added web BFF route `/api/auth/sign-up`, `/sign-up` page, signup form schema/config, i18n copy, and sign-in page link to account creation.
- Added `SIGN_UP_ERROR_CODES` and auth signup audit event constants in shared contracts.

#### Changed

- Exported signup schema/client helpers from `@lcsp/web`.
- Updated auth/web implementation docs and web component index for the signup path.

#### Verification

- `rtk pnpm --filter @lcsp/api test:e2e -- --runInBand --runTestsByPath test/sign-up.e2e-spec.ts`
- `rtk pnpm run typecheck`
- `rtk pnpm run test:web`
- `rtk pnpm --filter @lcsp/api build`
- `rtk pnpm --filter @lcsp/web build`
- `rtk pnpm run check:imports`
- `rtk pnpm run check:agentic-tools`
- `git diff --check`

#### Known Remaining Work

- `rtk pnpm run check:contracts` still reports broader pre-existing canonical literal policy violations outside the signup change.
- `rtk pnpm --filter @lcsp/api lint` still reports a pre-existing `require-await` error in `apps/api/src/modules/wizard/presentation/http/wizard.controller.ts` and warnings in legal-rule-catalog specs.

### 2026-08-25 - GitHub PR Milestone Mapping

#### Changed

- Updated GitHub milestone descriptions for `Release` and `Core Backend`.
- Mapped all 270 pull requests across the milestone taxonomy:
  - `Landing & Docs`
  - `Release`
  - `Core Backend`
  - `Tools & Deep Agents`
  - `Web App & UI`

#### Verification

- Refreshed all PR milestone metadata from GitHub after update.
- Verified final mapping mismatch count: `0`.

### 2026-08-25 - EngineeringRule Runtime Cleanup

#### Changed

- Renamed the managed runtime CI surface from Sprint-6/AO terminology to EngineeringRule terminology.
  - Workflow: `EngineeringRule managed runtime`
  - Job: `EngineeringRule runtime integrity`
  - Job: `Worker EngineeringRule runtime`
  - Runtime checker log tag: `[engineering-rule-runtime]`
- Renamed active Deep Agents runtime symbols away from stale Sprint-6/AO labels.
  - `ENGINEERING_RULE_AGENTIC_CAPABILITIES`
  - `ENGINEERING_RULE_AGENTIC_TOOL_BINDINGS`
  - `build_engineering_rule_agentic_registry`
  - `SCANNER_TOOL_BINDINGS`
  - `LEGAL_CORPUS_TOOL_BINDINGS`
- Renamed contract wrapper files and constants to functional names for wizard, gap requirements, admin source catalog, and PBAC gap requirements.
- Updated reviewed legal corpus recovery labels and generated version prefix from `VN-LEGAL-AO6` to `VN-LEGAL-CORPUS`.
- Corrected current documentation references for contract and Deep Agents runtime paths.

#### Removed

- Removed legacy verified-profile and legal-rule-match callback test coverage that targeted retired handlers.
- Removed stale runtime input expectations for retired legal-rule-match callback flow.
- Removed retired managed invocation boundaries for the legacy classification proposal path.

#### Fixed

- Fixed the managed runtime workflow path trigger to watch `deepagents/tools/common/capabilities/agentic_evidence/**`.
- Fixed Deep Agents tests and runtime manifest expectations after retiring obsolete CQRS tools.
- Fixed AI usage smoke expectations so they assert the current structured claim/provenance flow.

#### Verification

- `rtk node scripts/check-agentic-tool-runtime.mjs`
- `rtk uv run --directory deepagents --extra dev python -m pytest -q`
- `rtk uv run --directory deepagents --extra dev python -m pytest tests/agentic_evidence tests/test_legal_corpus_recovery_driver.py -q`
- `rtk pnpm run test:web`
- `rtk pnpm --filter @lcsp/api test:e2e`
- `rtk pnpm --filter @lcsp/api build`
- `rtk pnpm --filter @lcsp/api test -- --runTestsByPath src/modules/legal-rule-catalog/application/services/rule-catalog-version.service.spec.ts --runInBand`
- `rtk pnpm run typecheck`
- `git diff --check`

#### Known Remaining Work

- `rtk pnpm run check:contracts` still reports broader pre-existing canonical literal policy violations across API specs/services. These are outside the CI/runtime rename cleanup.
