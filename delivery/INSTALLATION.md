# Installation and reproduction

Status: documented candidate procedure; clean-machine execution remains required.

Use an isolated Linux x86-64 host or VM with Docker, Git, Node.js 24 (matches the API/Web Dockerfiles), Corepack, pnpm 12.3.4, Python 3.11 and uv. Node 22 is documented for native development in the root README; confirm the actual native toolchain during rehearsal. The application images currently download amd64 CLI packages. Do not use production secrets or existing production volumes.

## Native / Docker development reproduction

From the repository root at the exact candidate commit:

```bash
git rev-parse HEAD
corepack enable
pnpm install --frozen-lockfile
cd deepagents
uv sync --frozen --extra dev
cd ..
cp .env.example .env
```

Only copy the template on a fresh checkout without an existing .env. Configure a new local PostgreSQL and RabbitMQ, unique secrets and permitted provider credentials as described in [CONFIGURATION.md](CONFIGURATION.md). Review all effective environment overrides, including DATABASE_URL, before continuing.

```bash
pnpm run dev:docker
```

The existing dispatcher starts or reuses local infrastructure, prepares CLI dependencies, builds shared packages, generates Prisma, applies migrations and starts the selected runtime. Do not run it against production. Windows requires the Docker worker rather than native Python mode. Use the URLs/ports actually printed by the launcher. To stop the owned development stack use `pnpm run dev:stop`; do not delete unrelated containers or volumes.

## Packaged release topology

The current .fogewise/deploy.yml declares **four** application services: Web (apps/web), API (apps/api), Agent Runtime bridge (deepagents), and Agent Runtime server (deepagents-langgraph). PostgreSQL, RabbitMQ and the declared Redis dependency must be accounted for. The server uses a separate checkpoint database and the release-matched worker image for repository sandboxes. The API Dockerfile runs Prisma migration on startup. Only the web service is public in the production topology.

A standalone Compose candidate must preserve this split, internal service DNS, health checks, volumes, checkpoint database initialization and the restricted Docker socket trust boundary. Never expose the Docker socket to repository sandbox containers, the browser, or an untrusted public network. Do not blindly copy production .env into a demo stack. Standalone Compose and clean-install acceptance are pending.

Existing verification tools: tests/release-images.py and tests/staging-stack.py. See docs/architecture/RELEASE_RUNBOOK.md for historical instructions; review their current code and accepted inputs before execution rather than treating old receipts as release approval.

Record exact commit, runtime versions, image IDs/digests, migration status, service readiness, successful login and full assessment flow in a sanitized receipt. Record installation video from the same candidate.
