# Dependencies, AI resources and demo evidence

Use pnpm-lock.yaml and deepagents/uv.lock for resolved dependencies. Package manifests describe direct dependencies. Dockerfiles describe OS tools and base images.

| Component | Canonical location |
| --- | --- |
| Web / Next.js | apps/web/package.json |
| API / NestJS / Prisma | apps/api/package.json |
| Shared contracts and i18n | packages/contracts, packages/i18n |
| Python / Deep Agents / LangGraph | deepagents/pyproject.toml, deepagents/uv.lock |
| Runtime bridge and sandbox tools | deepagents/Dockerfile |
| Runtime server | deepagents-langgraph/Dockerfile |
| PostgreSQL and RabbitMQ | scripts/ensure-dev-infra.mjs; CI service definitions |
| Graphify and MarkItDown | deepagents/sandbox/setup-graphify.sh, deepagents/sandbox/setup-markitdown.sh |
| GitHub CLI and GitLab CLI | apps/api/Dockerfile |

Before final release, generate an SBOM for shipped components and image contents, record versions and applicable license notices. The root product license is not selected here; obtain the required owner agreement. A public repository alone is not a grant of an open-source license.

## AI resource index

- deepagents/config/model_routes.yaml: checked-in route configuration; separately record actual managed model configuration without secrets.
- deepagents/assessment_root, deepagents/rule_set_preparation, deepagents/harness.py, deepagents/decision, deepagents/skills, deepagents/instructions: agent logic and governance.
- deepagents/evals and deepagents/evaluation: evaluation inputs and code; distinguish scripted controls from live provider evaluation.
- deepagents/tests and tests: regression and integration verification.
- docs/architecture/lcsp-448-document-markdown.md and the repository-document evidence migration: traceability implementation reference, not a claim of successful end-to-end operation.
- reports: historical evaluation and implementation receipts; verify exact commit, provenance, and sensitivity before using any as final evidence.

The school requires training assets if the project trained models. For API-based inference, document providers and pre-trained models used; do not invent a training dataset or claim ownership of model weights. If any actual training/fine-tuning was performed, inventory its authorized input and resulting artifacts separately.

## Demo package acceptance

Collect a sanitized, redistribution-authorized legal source with citation/version, synthetic or authorized repository snapshot with commit SHA, and expected scenario description. Include actual report PDF/JSON/Markdown from the final rehearsal, linked evidence and provenance, and a test receipt that distinguishes deterministic fixtures from live outputs. Preserve hashes of originals; never publish raw private repository files, tokens, personal information or unreviewed traces. A missing artifact remains pending, not a passed test.
