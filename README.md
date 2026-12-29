<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/lcsp-lockup-dark.svg">
    <img src="apps/web/public/brand/lcsp-lockup-light.svg" width="156" alt="LCSP">
  </picture>
  <br>
  Legal Compliance Support Platform
</h1>

<p align="center">
  <strong>Which compliance claims can your team defend for the release you ship?</strong>
</p>

<p align="center">
  <a href="https://github.com/khov4nfs/LCSP/actions/workflows/test.yml"><img alt="Tests on develop" src="https://github.com/khov4nfs/LCSP/actions/workflows/test.yml/badge.svg?branch=develop"></a>
  <a href="LICENSE.md"><img alt="Apache License 2.0" src="https://img.shields.io/badge/License-Apache_2.0-145DA0"></a>
  <a href="SECURITY.md"><img alt="Security policy" src="https://img.shields.io/badge/Security-Private_reporting-087F6B"></a>
</p>

<p align="center">
  <a href="#assessment-workflow">Workflow</a> ·
  <a href="#production-pilot">Production pilot</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#getting-started">Quickstart</a> ·
  <a href="docs-vn/README.md">Tiếng Việt</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

<p align="center">
  <img src="apps/web/public/brand/evidence-constellation.svg" width="420" alt="">
</p>

**LCSP helps teams reviewing AI products in Vietnam connect legal requirements to evidence from a specific software release.** It brings the applicable provisions, a repository snapshot and answers from service operators into one assessment. A reviewer can trace a decision back to its sources and see which questions remain open.

| Who uses LCSP | Decision to make | Evidence to review |
| --- | --- | --- |
| Product owner | Which feature and users are in scope? | Product workflow, data use and confirmed operating facts |
| Engineering team | What does this release actually implement? | Pinned source files, configuration and relevant code paths |
| Compliance reviewer | Does the requirement apply, and is it met? | Versioned provisions, criterion results and unresolved evidence |
| Release owner | What needs attention before rollout? | Findings, risk assessments and recommended changes |

## Assessment workflow

| Stage | What happens | What you can review |
| --- | --- | --- |
| **01 · Prepare** | An administrator selects a legal source version. The preparation agent drafts rules and links each criterion to its source. | The provision, its scope and the evidence it calls for |
| **02 · Investigate** | The Assessment Root selects what to investigate. The Repository Researcher follows the relevant paths in the chosen snapshot. | Source references and the behavior they establish |
| **03 · Ask** | When a decision depends on a fact only the operator can supply, the agent asks a focused question. | The original answer, separate from the agent’s interpretation |
| **04 · Review** | The API validates the proposed findings. People review the evidence, unresolved questions and recommended changes before submission. | A report tied to the assessed version |

### Example · How long do you keep audit logs?

A repository contains a cleanup job with a **30-day default**. Its schedule and retention period can both change at deployment. A reviewer needs three pieces of evidence.

- **Legal source** — Which retention period applies to this service, and when does it start?
- **Repository** — What does the cleanup job delete, and which settings override the default?
- **Operator** — Is the job enabled in production, and how long are these logs actually retained?

The third question is where human review enters the workflow. If the operator does not know, the duration remains unresolved. The default alone cannot establish compliance or a violation. A finding of *not applicable* needs evidence that the requirement falls outside the assessed scope.

> [!NOTE]
> LCSP supports review. Its findings do not constitute a legal opinion or certification.

## Production pilot

Start with one feature, one repository revision and a small set of rules that the team can independently verify. Include a known control, a known gap and a question that only an operator can answer.

| Checkpoint | What the team should demonstrate before expanding scope |
| --- | --- |
| **Scope** | Record the exact repository revision, rule set version and legal sources. Confirm which evidence may reach a model provider. |
| **Decision quality** | Compare each result with an independent review. Require a reason for exclusions and preserve missing evidence when a conclusion is premature. |
| **Human review** | Pause for an operator answer, resume the same case and verify that the answer and its effect on the finding are visible. |
| **Operating cost** | Record model usage, elapsed time, repeated tool calls and any reused decisions. Compare equivalent runs before widening the rule set. |
| **Release** | Check access boundaries, migrations and rollback. Verify the deployed commit and complete a representative assessment through report review. |

A pilot succeeds when reviewers can explain the results, reproduce the evidence and identify the remaining risks. Agree on acceptable cost and review time before scaling up.

## Architecture

```mermaid
flowchart LR
    Web["Next.js · Web"] <--> API["NestJS · API"]
    API <--> DB[("PostgreSQL")]
    API --> Queue["RabbitMQ"]
    Queue --> Agents["Deep Agents · LangGraph"]
    Agents -->|Findings and questions| API
    Agents <--> DB
```

The API checks permissions, validates agent output and records state transitions. The runtime reads pinned sources, gathers evidence and checkpoints its work so an assessment can pause for a human answer.

| Workspace | Where to start |
| --- | --- |
| [Web](apps/web) · [API](apps/api) | Customer and admin workflows, authorization and [database schema](apps/api/prisma/schema.prisma) |
| [Agent runtime](deepagents) | [Rule preparation](deepagents/rule_set_preparation), [Assessment Root](deepagents/assessment_root), [instructions](deepagents/instructions/modules) and [skills](deepagents/skills) |
| [Contracts](packages/contracts) · [Translations](packages/i18n) | Shared payloads, validation schemas and localized copy |
| [Tests](tests) · [Scripts](scripts) | Cross-package checks, development commands and release checks |

## Getting started

Use **Node.js 22**, **pnpm 12.3.4**, **Python 3.11–3.13**, **uv** and **Docker** for the standard local setup. Run the following commands from the repository root.

### 1. Install dependencies

```bash
pnpm install --frozen-lockfile
(cd deepagents && uv sync --frozen --extra dev)
```

### 2. Configure your environment

Copy [`.env.example`](.env.example) to `.env` if you do not already have one. Set local credentials for PostgreSQL and RabbitMQ. Choose a [model routing mode](#model-routing) before running an assessment.

> [!IMPORTANT]
> Startup applies Prisma migrations automatically. Check that `DATABASE_URL`, `LANGGRAPH_CHECKPOINT_DATABASE_URL` and `RABBITMQ_URL` point to development services. Shell variables can override the file.

### 3. Start the stack

```bash
pnpm run dev
```

The [development launcher](scripts/dev-entry.mjs) checks local infrastructure, builds shared packages, generates the Prisma client and applies migrations. Open [localhost:3000](http://localhost:3000) once the web server is ready. Set `NEXT_PORT` to change the web port.

| Command | Worker |
| --- | --- |
| `pnpm run dev:local` | Local Python process, the default on macOS and Linux |
| `pnpm run dev:docker` | Docker container, the default on Windows |

<details>
<summary><strong>Start individual services or apply local migrations</strong></summary>

After the shared packages and database are ready, run each service in its own terminal.

```bash
pnpm --filter @lcsp/api start:dev
pnpm --filter @lcsp/web dev
```

To run just the LangGraph server, use the following command from `deepagents/`.

```bash
uv run --extra dev langgraph dev --no-browser --no-reload --allow-blocking
```

To apply the [migration history](apps/api/prisma/migrations) to a disposable local database outside the launcher, run these commands from the repository root.

```bash
pnpm --filter @lcsp/api prisma:generate
pnpm --filter @lcsp/api prisma:migrate:deploy
```

</details>

### Model routing

Choose one source with `AI_CONFIGURATION_SOURCE`.

| Mode | Where to configure it |
| --- | --- |
| **SERVER** · template default | Manage connections, models and role assignments at `/admin/ai-configuration`. The worker retrieves settings from the authenticated API. Keep `AI_CONFIGURATION_ENCRYPTION_KEY` on the API and back it up securely. |
| **FILE** | Edit [model_routes.yaml](deepagents/config/model_routes.yaml). The checked-in routes use `deepseek-flash` over Anthropic Messages. Set `ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic` and supply the DeepSeek key through `ANTHROPIC_API_KEY`. |

<details>
<summary><strong>Provider credentials, context limits and retries</strong></summary>

| Canonical provider            | Protocol                                | Client family                   | Credential authority                 |
| ----------------------------- | --------------------------------------- | ------------------------------- | ------------------------------------ |
| APX (`apx`)                   | Anthropic or OpenAI, selected per route | `ChatAnthropic` or `ChatOpenAI` | `APX_API_KEY`                        |
| Anthropic (`anthropic`)       | Anthropic                               | `ChatAnthropic`                 | `ANTHROPIC_API_KEY`                  |
| OpenAI (`openai`)             | OpenAI                                  | `ChatOpenAI`                    | `OPENAI_API_KEY`                     |
| Google GenAI (`google_genai`) | Google GenAI                            | Native Google GenAI integration | `GOOGLE_API_KEY` or `GEMINI_API_KEY` |
| Inception (`inception`)       | OpenAI-compatible                       | `ChatOpenAI`                    | `INCEPTION_API_KEY`                  |
| Mirai API (`miraiapi`)        | Anthropic Messages / OpenAI-compatible   | `ChatAnthropic` / `ChatOpenAI`  | `MIRAI_API_KEY`                      |

Assessment Root logs `ASSESSMENT_ROOT_STEP` with the phase, reported input, cached input, output and tokens since the last new observation or accepted change. In one execution, the no-progress limits are 1,500,000 reported tokens for audit and 1,000,000 for risk. A corrective write gets 50% extra headroom. Repeated tool calls and unproductive results also have turn limits when usage is unavailable. These limits do not cap total assessment cost.

The checked-in routes allow 1,000,000 context tokens and up to 384,000 output tokens, including thinking. A compaction threshold of 500,000 leaves 116,000 tokens of headroom at maximum output. See [AI configuration](docs/developer/admin-ai-configuration.md) for server settings. Verify the web server’s upstream before editing settings through an SSH tunnel.

With [DeepSeek Messages](https://api-docs.deepseek.com/guides/anthropic_api/), keep the assistant's thinking and tool blocks in conversation history. Only visible text or a validated tool result can supply structured output. The Chat Completions JSON option does not apply here. [Context caching](https://api-docs.deepseek.com/guides/kv_cache/) is automatic for matching prefixes. Cache hits depend on the provider and never replace checkpoints.

Provider key variables may contain comma-separated credential pools. LCSP uses one credential at a time, moves to another slot when an allowance is permanently exhausted, and applies cooldown handling to transient rate limits. The checked-in route has no fallback model. Keep credential values and pools secret. Operational logs may include only safe credential fingerprints.

DeepSeek [limits concurrency by account](https://api-docs.deepseek.com/quick_start/rate_limit/). The worker backs off on HTTP 429 and avoids cycling keys for balance or server errors. A metered attempt with uncertain settlement cannot be replayed automatically.

</details>

<details>
<summary><strong>Environment variable reference</strong></summary>

The complete local template is [`.env.example`](.env.example). The names below are configuration identifiers only; values belong in a local environment or approved secret store.

| Group                                     | Variable names                                                                                                                                                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Database and infrastructure               | `DATABASE_URL`, `RABBITMQ_URL`, `PORT`, `NODE_ENV`                                                                                                                                                                       |
| Authentication and repository credentials | `MFA_SECRET_ENCRYPTION_KEY`, `OAUTH_GOOGLE_CLIENT_ID`, `OAUTH_GOOGLE_CLIENT_SECRET`, `OAUTH_ALLOWED_REDIRECT_ORIGINS`, `WORKER_API_KEY`, `GITHUB_CLI_CREDENTIAL_KEK_ACTIVE_VERSION`, `GITHUB_CLI_CREDENTIAL_KEK_KEYRING` |
| Provider credentials                      | `APX_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_API_KEY`, `GEMINI_API_KEY`, `INCEPTION_API_KEY`, `MIRAI_API_KEY`                                                                                            |
| Agent Runtime                             | `LCSP_API_BASE_URL`, `NESTJS_API_BASE_URL`, `LCSP_AGENT_SERVER_URL`, `LCSP_MODEL_ROUTES_FILE`, `LANGGRAPH_CHECKPOINT_DATABASE_URL`, `USAGE_RECOVERY_STORE_PATH`                                                          |
| Optional observability                    | `LCSP_LANGSMITH_TRACING`, `PHOENIX_TRACING`, `PHOENIX_COLLECTOR_ENDPOINT`, `PHOENIX_PROJECT`                                                                                                                             |
| Email and payment integrations            | `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `BILLING_SEPAY_BANK_NAME`, `BILLING_SEPAY_BANK_ACCOUNT_NUMBER`, `BILLING_SEPAY_ACCOUNT_HOLDER`, `BILLING_SEPAY_QR_URL_TEMPLATE`, `SEPAY_WEBHOOK_SECRET`              |

The APX credential pool is a list of secrets, even though it is comma-separated. Do not commit provider keys, repository tokens, encryption keys, webhook secrets, or production environment files.

</details>

## Testing and checks

Run the checks for the area you changed. The [test workflow](.github/workflows/test.yml) defines pull request coverage.

```bash
pnpm run test:web
pnpm --filter @lcsp/api test
pnpm --filter @lcsp/api test:e2e
pnpm run typecheck
pnpm run lint
pnpm run check:contracts
```

Run the Python suite from `deepagents/`.

```bash
uv sync --frozen --extra dev
uv run pytest
```

The API end-to-end suite provisions a disposable PostgreSQL database. When editing agent instructions, follow the [module and regeneration guide](AGENTS.md) and verify the generated files from `deepagents/`.

```bash
uv run python -m scripts.sync_instruction_modules --check
```

## Documentation and releases

- **Explore LCSP** · [Documentation map](docs/index.md) · [Vietnamese guides](docs-vn/README.md)
- **Contribute** · [Contribution guide](CONTRIBUTING.md) · [Contributors](CONTRIBUTORS.md) · [Security reporting](SECURITY.md)
- **Review a release** · [Changelog](CHANGELOG.md) · [Verification reports](reports) · [Fall 2026 handover](delivery/README.md)

The [VPS deployment workflow](.github/workflows/deploy.yml) runs on pushes to `main` and supports manual dispatch. A merge into `develop` alone does not trigger it. Verify the deployed commit against the reviewed SHA and test pending migrations on a disposable database before promotion. Keep production credentials and migrations inside the release process.

## Contributors

<p align="center">
  <a href="https://github.com/khov4nfs"><img src="https://avatars.githubusercontent.com/u/152273723?v=4" width="60" height="60" alt="khov4nfs"></a>
  <a href="https://github.com/anhtunguyen05"><img src="https://avatars.githubusercontent.com/u/165994520?v=4" width="60" height="60" alt="anhtunguyen05"></a>
  <a href="https://github.com/DThuyInk"><img src="https://avatars.githubusercontent.com/u/185572513?v=4" width="60" height="60" alt="DThuyInk"></a>
  <a href="https://github.com/NTA1210"><img src="https://avatars.githubusercontent.com/u/162094232?v=4" width="60" height="60" alt="NTA1210"></a>
  <a href="https://github.com/nhibao08"><img src="https://avatars.githubusercontent.com/u/184260557?v=4" width="60" height="60" alt="nhibao08"></a>
</p>

<p align="center">Automation</p>

<p align="center">
  <a href="https://github.com/apps/dependabot"><img src="https://avatars.githubusercontent.com/in/29110?v=4" width="36" height="36" alt="dependabot[bot]"></a>
  <a href="https://github.com/apps/autofix-ci"><img src="https://avatars.githubusercontent.com/in/243519?v=4" width="36" height="36" alt="autofix-ci[bot]"></a>
</p>

<p align="center">
  <a href="CONTRIBUTORS.md">Meet the contributors</a> ·
  <a href="CONTRIBUTING.md">Make your first contribution</a> ·
  <a href="https://github.com/khov4nfs/LCSP/graphs/contributors">Live activity</a>
</p>

## License

LCSP is distributed under the [Apache License 2.0](LICENSE). See the [licensing guide](LICENSE.md) for distribution and contribution information.

<p align="center"><a href="#assessment-workflow">Back to the workflow ↑</a></p>
