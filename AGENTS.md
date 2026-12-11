<!-- Source: AGENTS.md -->

@RTK.md

## Browser verification

For frontend or web application work:

- Use Playwright MCP for user flows and UI interaction.
- Use Chrome DevTools MCP for console, network, DOM, CSS, and performance debugging.
- Do not consider a frontend bug fixed until the application has been opened in a real browser and the affected flow has been verified.
- When possible, reproduce the issue before changing code and verify the same flow after the change.

## Tailwind CSS v4.3 utility policy

- Before adding or editing a Tailwind class, prefer the canonical Tailwind v4.3 utility over an arbitrary value whenever both produce the same CSS.
- Do not write `min-h-[100dvh]`, `min-h-[18rem]`, `rounded-[2px]`, or equivalent arbitrary forms when `min-h-dvh`, `min-h-72`, and `rounded-sm` exist.
- Use an arbitrary value only when there is no semantically equivalent built-in utility (for example, `clamp()`, `min()`, a `ch` measure, or an approved design token not represented in Tailwind's scale).
- During frontend review, search changed TSX/JSX for `-[` utilities and replace every built-in-equivalent occurrence before declaring the task complete.

## Frontend Atomic Design boundaries

- Keep shadcn primitives in `apps/web/src/components/ui`. Keep reusable Atomic Design components in `apps/web/src/components/{atoms,molecules,organisms}`; they must remain domain-neutral and reusable across features.
- Keep feature-specific composition in `apps/web/src/features/<feature>/components/{molecules,organisms}`. Do not place feature components directly under `features/<feature>/molecules` or `features/<feature>/organisms`.
- Split reusable UI behavior into the smallest existing Atomic Design primitive that owns it; do not place an entire interaction surface, visual fixture, or multi-step workflow in one large page/component when existing atoms, molecules, or organisms can compose it.
- Put schemas, types, and static configuration in sibling `schemas/`, `types/`, and `config/` directories, never inline in a component.
- All customer-facing copy, including labels, helper text, validation messages, alerts, metadata, and accessible labels, must be represented by keys and resolved from `@lcsp/i18n`; never hardcode display strings in `apps/web`.
- Do not add HTML `title` attributes for hover hints or truncated text. Use the existing shadcn `Tooltip`, `TooltipTrigger`, and `TooltipContent` primitives while preserving semantic labels with visible text or `aria-label`.

## Brand invariant

- The approved product brand source is the Figma DS Brand system: DS Brand `1104:31791`, Logo Mark `1105:31795`, Logo Lockup `1106:31809`, and usage notes `1107:31803`.
- Whenever an approved screen contains product branding, reuse the shared production `LCSPLogo` component backed by the exact Figma asset.
- Use the Logo Lockup for navigation, auth, admin, and footer surfaces where space permits.
- Use the Logo Mark only for constrained icon contexts such as favicon and app icon.
- Never recreate, approximate, replace with Lucide, or render plain `LCSP` text when the approved lockup is required.

## Frontend form architecture

- In `apps/web`, non-trivial forms must use `react-hook-form` for form state and `zod` for validation. Do not build new forms around ad hoc `useState` field state plus manual error maps when the UI is a real form.
- Form schemas must live in feature-local sibling `schemas/` files; do not inline `z.object(...)` definitions inside page or component files.
- Reusable field molecules and organisms should bind through `react-hook-form` context (`FormProvider`, `useFormContext`, `Controller`) instead of receiving parallel `value`/`error`/`setError` plumbing from every parent.
- Keep draft-saving, submit orchestration, and step navigation in the form container, but keep field rendering and field-level wiring in atomic components.

<!-- Source: .ruler/AGENTS.md -->

# AGENTS.md

Centralised AI agent instructions. Add coding guidelines, style guides, and project context here.

Ruler concatenates all .md files in this directory (and subdirectories), starting with AGENTS.md (if present), then remaining files in sorted order.

## Modular agent instruction maintenance

- Edit the canonical module under `deepagents/instructions/modules/{en,vi}/<sourceId>/` for a composed instruction. Preserve bilingual intent, registered source IDs, inventory order, and all authority, safety, evidence and lifecycle invariants. Do not hand-edit the generated compatibility mirrors.
- When changing a prompt, update the relevant module and regenerate its mirrors:

  ```bash
  cd deepagents
  uv run python -m scripts.sync_instruction_modules
  ```

- Check consistency without writing any files (from `deepagents`):

  ```bash
  uv run python -m scripts.sync_instruction_modules --check
  ```

- Run focused instruction inventory, runtime bundle and affected workflow tests. Deduplicate repeated guidance only when its remaining canonical location preserves the same constraints. Do not claim token savings or semantic improvements without measured evidence.

## Mandatory business-logic documentation (project-wide)

- **Before implementing or modifying a production handler or business-logic function**, write a structured explanation of the business behavior. TypeScript/JavaScript: a JSDoc block immediately before the function/method declaration. Python agents: a docstring as the first statement in the function body. A class-level comment alone is not sufficient for its `execute()` or other methods.
- Use exactly these five headings and include meaningful content under each: **Business purpose:** business goal/outcome; **Business rules:** actor eligibility, authorization and invariants; **Execution flow:** numbered business steps in order; **Failure cases:** rejected states, error codes or rollback behavior; **Side effects:** persistence, transactions, auditing, notifications, external actions or an explicit read-only/pure statement.
- Explain **what the business decides and why**, not a line-by-line translation of TypeScript or Python. Use concrete entities, guards, state transitions, failure results and external effects. Never write `TODO`/`N/A`/generic placeholder comments simply to appease the checker.
- Applies across API commands/queries/services/domain, frontend feature logic/shared contracts and Python agents; if a UI callback contains domain decisions, extract a named business function and document it. Pure framework plumbing and DI constructors do not need the full five-section format.
- New and **changed** business functions must meet this standard. Legacy functions are tracked by an immutable implementation-fingerprint baseline; never regenerate/expand the baseline to hide violations. Review actual semantics even if a machine-checked comment passes.
- Full examples, review checklist and gradual migration guidance: `docs/developer/business-logic-documentation-standard.md`. Run `pnpm run check:business-logic-docs` and `pnpm run test:business-logic-docs` before submitting changes. CI enforces this gate.

## Mandatory Explanatory Comments Policy (Core-First Invariant)

- **Universal Scope**: In addition to formal JSDoc/docstrings, EVERY code modification, bugfix, refactor, or configuration tweak across the entire repository MUST contain clear, human-readable explanatory comments directly above or alongside the changed code blocks.
- **Core-System Priority**: This rule is enforced with highest strictness on changes touching the project's **core architecture**:
  - `packages/contracts` (domain models, API envelopes, error codes, canonical value sets).
  - `apps/api` core services (owner/resource-scoped RBAC authorization, BOLA isolation, transactions, domain entities).
  - `apps/web` core logic (BFF server proxies, auth guards, form state orchestration).
  - `deepagents` core workflows (decision engines, state machines, prompt injection defenses).
  - `.github/workflows` (CI/CD pipelines, release gates, quality checks).
- **Required Comment Content**:
  1. **Rationale ("Why")**: Explain why the change is necessary and what problem it solves.
  2. **Mechanism ("How")**: Explain how the modified logic behaves and prevents regressions or unexpected edge cases.
  3. **Invariants & Constraints**: Highlight any security boundaries, cross-layer contracts, or side-effects being preserved.
- **Review Bar**: Do not consider a core task, refactor, or fix complete without clear inline explanatory comments.

## Git Commit & PR Authorization Policy

- **Explicit User Command Only**: NEVER execute `git commit`, `git push`, or `gh pr create` proactively on your own.
- **Stop at Local Verification**: After completing any code modification, refactoring, or bugfix, the agent MUST run targeted verification tests and present the findings, diffs, and test results to the user.
- **Wait for Instructions**: Only proceed with `git commit`, `git push`, and creating a PR when the user explicitly instructs to do so (e.g. "commit", "push", "tạo PR").

## Contract value-set typing

- Do not define TypeScript enums for app/domain value sets. Use `as const` objects and derive types from them.
- Do not define direct string literal unions such as `type Status = "A" | "B"`. Define a constant source first, then derive the type:

  ```ts
  export const EVIDENCE_SEVERITIES = {
    low: "LOW",
    medium: "MEDIUM",
    high: "HIGH",
  } as const;

  export type EvidenceSeverity =
    (typeof EVIDENCE_SEVERITIES)[keyof typeof EVIDENCE_SEVERITIES];
  ```

- Apply the same rule to discriminators such as `kind`, `type`, `status`, `reason`, `requiredAction`, and UI state strings. Local UI-only states may keep local constants, but domain/API values must live in `packages/contracts`.
- Canonical domain/API values must use one format: `SCREAMING_SNAKE_CASE`. Do not introduce mixed styles such as `pending`, `pending_approval`, `FinalReport`, or `accessRevoked` for contract values.
- Hardcoded error codes, status values, workflow values, RBAC actions, scan statuses, evidence severities, document types, lifecycle statuses, audit/resource/reason/aggregate values, and wizard/assessment statuses must be imported from `packages/contracts`; do not repeat raw strings in `apps/web` or `apps/api`.
- `apps/api` may translate between Prisma enums and contract constants only at explicit persistence boundaries. Do not leak Prisma enum values into controllers, BFF responses, or shared contracts.
- For bounded database value sets in `apps/api/prisma/schema.prisma`, use Prisma enums instead of plain `String` fields when the set is closed. The enum members themselves must also be `SCREAMING_SNAKE_CASE`; do not rely on lower/mixed-case Prisma members plus `@map(...)` to simulate the canonical value set.
- Tests must assert the value set of the layer they exercise: contract/API tests use shared contract constants, and Prisma persistence tests use Prisma enums or shared mapper helpers for that boundary.
- Before finishing a TS change, search changed code for direct literal unions and enums:
  `rg 'type [A-Za-z0-9_]+\\s*=\\s*"[^"]+"\\s*\\||^\\s*\\|\\s*"[^"]+"|\\benum\\b'`.

## API result contract

- Backend JSON controllers must return one envelope contract for success and failure:
  - success: `{ ok: true, data }`
  - failure: `{ ok: false, problem: { type, status, code, titleKey, detailKey, requiredAction, correlationId, meta } }`
- The HTTP status code must match `problem.status` in the failure body. If status metadata is emitted elsewhere, it must match the same value. Add or update tests when touching problem factories, filters, or interceptors.
- Use the backend problem factory/global exception filter for failures instead of ad hoc response shapes. Do not introduce legacy shapes such as `{ error_code }`, `{ code }`, or custom per-controller error bodies.
- Success responses for JSON controllers must also use the shared envelope directly from backend helpers/interceptors; do not return bare DTOs from some controllers and wrapped DTOs from others.
- Do not apply a global success wrapper to stream/download endpoints unless the endpoint is explicitly JSON-only.

## Web BFF and API client layer

- Keep Next route handlers as BFF/proxy code. They should use shared server helpers for upstream calls, bearer/session handling, query param normalization, result JSON, and payload validation. Do not repeat `fetch(apiBaseUrl...)`, `response.json()`, credential/session cookie guards, or pagination parsing in every route.
- When a web business rule depends on server-side routing behavior such as auth gates, owner/resource entry, redirects before render, locale routing, or route-level access control, prefer a Next server-side route proxy (`apps/web/src/proxy.ts` with `export function proxy`) over client-side redirects or component-level guards. Do not add the deprecated `middleware.ts` convention for Next 16+; use Proxy naming, matcher coverage, and focused tests for the protected route set. Proxy is an early routing guard only; backend owner/resource-scoped RBAC enforcement remains the source of truth.
- `LCSP_API_BASE_URL` must be read in one shared upstream helper, not repeatedly inside `apps/web/src/app/api` or client modules.
- Shared upstream server logic belongs under `apps/web/src/lib/server` such as `upstream-request.ts`; do not keep Next BFF proxy code in `apps/web/src/lib/api`.
- Shared session/cookie guards, repeated query param normalization, and repeated success/problem forwarding must be centralized in helpers instead of copied across route handlers.
- Client-side API calls must go through the shared `apiRequest` helper so envelope parsing and credential behavior are centralized.
- TanStack Query belongs in `*-queries.ts` hooks. Query hooks orchestrate caching/retries only; envelope parsing stays in `apiRequest`, and domain mapping from `problem.code` to page outcomes stays in domain client modules, using shared outcome constants instead of raw `kind` strings.
- Avoid keeping old `*-client.ts` modules as thin wrappers with duplicated fetch logic. If a domain module remains, it should exist for domain outcome mapping, not to re-implement request plumbing already handled by shared helpers.
- Keep server-only proxy helpers under `apps/web/src/lib/server`, not under `apps/web/src/lib/api`.

## Mock data placement

- All mock payload data must live under `apps/web/src/public/assets/mocks`.
- Type definitions, fixture readers, cookie constants, and mock-mode helpers may live under server/helper folders, but they must not embed mock payload objects that should be JSON assets.
- Do not add mock JSON, fixture payloads, or seed-like web data outside `apps/web/src/public/assets/mocks`.

## Debugging and bug-fixing protocol

When debugging, fixing a bug, or tracing an error, the response **must** include two clearly labelled sections before or alongside any code change:

1. **Root cause** – Explain _why_ the bug occurred: the exact code path, incorrect assumption, race condition, stale closure, wrong contract shape, etc. Be specific enough that a reader who was not involved can understand the failure without running the code.
2. **Fix** – Explain _how_ the fix works: what changed, why it resolves the root cause, and any trade-offs or follow-up risks.

Do not skip either section even for seemingly trivial fixes. If both sections can be stated in one sentence each, that is acceptable, but they must appear.

### Mandatory Red-Test First Policy (TDD Reproducer)

- **Zero Blind Fixes**: Before touching or modifying any production code or business logic to fix a reported bug, the agent **MUST** first author or run a focused, minimal reproduction test that asserts the expected behavior and reproduces the bug.
- **Verify Failure (RED)**: Run the fast scoped test runner for the reproduction test and confirm that it fails (exit code non-zero). Never skip this step — if the reproducer does not fail before the fix, the test is invalid.
- **Apply Minimal Fix**: Implement the targeted fix to resolve the identified root cause.
- **Verify Success (GREEN)**: Re-run the reproduction test and confirm it now passes (exit code 0).
- **Permanent Regression Lock**: The reproduction test must be preserved in the test suite so the issue can never silently regress.

## Adaptive Learning Protocol (Fail-Learn-Persist)

When you fix a non-trivial bug, resolve a complex architectural edge-case, or receive a behavioral correction from the developer:

1. **Distill the Invariant**: Identify the root cause and the permanent rule required to prevent it.
2. **Persist to Memory**: Append the lesson to `.agents/memory/lessons-learned.md` using the standard incident schema.
3. **Elevate to Verification Checklist**: If the lesson represents a recurring regression risk, add a concrete item to the verification checklist in the target module's `AGENTS.md` (`apps/api`, `apps/web`, or `deepagents`).
4. **Pre-Task Memory Lookup**: Before starting complex refactoring or critical feature work in a module, review `.agents/memory/lessons-learned.md` for historical pitfalls related to that module.

## Fast Scoped Verification Protocol (Sensory Feedback Loop)

- **Zero Guesswork Invariant**: Never declare a feature, refactor, or bugfix complete based on code inspection alone. Always execute the fast, targeted test command for the modified file(s) and verify a green exit code (0).
- **Avoid Full-Suite Bottlenecks**: Do not run the entire repository test suite while iterating on a single file. Use the fast scoped runner for the specific workspace:
  - **NestJS (`apps/api`)**: `pnpm --filter @lcsp/api exec jest --config ./jest.config.ts <path-to-spec>` (runs in ~2s).
  - **Next.js (`apps/web`)**: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test <path-to-test>` (runs in ~1s).
  - **Python (`deepagents`)**: `cd deepagents && uv run pytest <path-to-test-file> -v` (runs in ~1s).
  - **Root scripts**: `node --test <path-to-test>` (runs in ~100ms).
- **Reproducer First on Bugs**: When fixing a bug, first write or run a targeted test that reproduces the failure (RED), apply the minimal fix, and verify it passes (GREEN).

## graphify

When `graphify-out/graph.json` exists, this project has a local code knowledge graph with god nodes, community structure, and cross-file relationships. The graph is a regenerable navigation index, never a source of truth.

When the user types `/graphify`, use the installed graphify skill or instructions before doing anything else.

Rules:

- **Why and trust boundary:** use Graphify to reduce repeated repository discovery and to surface candidate relationships across files. Never treat a graph edge as proof of runtime behavior, authorization, tenant isolation, transaction semantics, or business correctness; confirm material conclusions in current source, contracts, migrations, and tests.
- **Local-only bootstrap:** if `graphify-out/graph.json` is absent and the task justifies building a persistent graph, use the code-only pipeline below. This keeps source analysis deterministic and local, avoids semantic model calls over LCSP documentation, skips oversized HTML generation, and creates community labels without an LLM:
  `graphify extract . --code-only --no-cluster && graphify cluster-only . --no-viz --no-label`
- **Use Graphify first** for broad architecture questions, unfamiliar modules, cross-runtime flows, dependency or caller tracing, impact analysis before a core refactor, and questions likely to span three or more files or layers.
- **Skip Graphify** for a known-file/localized edit, an exact-text lookup, a small bug with an established reproducer, runtime/browser debugging, test execution, or any task where the graph is absent/stale and building it would cost more than direct `rg` plus focused reads. Also skip it when the user explicitly says not to use it or when investigating Graphify output itself.
- For codebase questions, first run `graphify query "<question>"` when graphify-out/graph.json exists. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- Prefer `graphify affected "<symbol>"` before changing shared contracts, public API envelopes, persistence mappings, authorization primitives, or cross-runtime event schemas. Treat the result as a candidate blast radius and verify every material consumer in source.
- Query with a bounded output first (`--budget 1500 --depth 2` by default), then refine with an explicit `--seed`, `explain`, or `path`; do not issue repeated broad queries when the first result is noisy.
- Every answer or change based on Graphify must distinguish `EXTRACTED`, `INFERRED`, and `AMBIGUOUS` edges. Verify `INFERRED` and `AMBIGUOUS` relationships before relying on them, and cite the underlying `file:line` evidence in analysis or handoff notes.
- Dirty graphify-out/ files are expected after hooks or incremental updates; dirty graph files are not a reason to skip graphify. Only skip graphify if the task is about stale or incorrect graph output, or the user explicitly says not to use it.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep an existing graph current (AST-only, no API cost). If code was intentionally deleted and the shrink guard refuses the update, inspect the scope before using `--force`; never force merely to silence the guard.
- Do not enable semantic extraction, hosted Graphify, HTTP MCP, URL ingestion, or external model backends for LCSP unless the user explicitly authorizes that data boundary. Never place model/API keys in repository files.
- Do not generate or open the HTML visualization for graphs above 5,000 nodes. Use scoped CLI queries and `--no-viz`; `graphify-out/` remains ignored and must not be committed unless the user explicitly changes the repository policy.

## Security & Production-Grade Standards (OWASP ASVS & API Top 10)

- **BOLA Prevention (API1:2023)**: Every query retrieving or mutating an entity by ID must be scoped to the authenticated owner/resource relationship (for example `where: { id, ownerId: user.id }` or `where: { id, wallet: { userId: user.id } }`). Active MVP authorization has no organization boundary.
- **Mass Assignment Prevention (API3:2023)**: Global validation with strict whitelisting (`whitelist: true, forbidNonWhitelisted: true` in NestJS; Pydantic `extra = "forbid"` in Python; Zod `safeParse()` in Next BFF).
- **Secret Isolation**: Never prefix API secrets or private keys with `NEXT_PUBLIC_`. Use `import 'server-only'` in Next.js server helpers.
- **Error Masking (RFC 7807)**: Never leak stack traces, database schema names, or raw SQL errors to production clients.
- **Traceability & Correlation**: Every request spanning Next.js BFF -> NestJS API -> Python deepagents must forward and log an identical `x-correlation-id`.
- **Scoped AGENTS.md Hierarchy**: In addition to this root file, every application directory enforces its own layer invariants:
  - `apps/api/AGENTS.md`: NestJS Clean Architecture, Thin Controllers, and persistence boundaries.
  - `apps/web/AGENTS.md`: Next.js App Router, Atomic Design boundaries, Zod form schemas, and server proxy isolation.
  - `deepagents/AGENTS.md`: Python Clean Architecture, RORO pattern, Pydantic contracts, and prompt injection defense.
  - `packages/contracts/AGENTS.md`: Canonical Single Source of Truth for domain and API contract constants.
