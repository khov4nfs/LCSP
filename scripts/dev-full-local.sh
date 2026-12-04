#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

# Make the root .env authoritative so an exported production URL cannot reach Prisma.
unset DATABASE_URL MIGRATION_DATABASE_URL LANGGRAPH_CHECKPOINT_DATABASE_URL NODE_ENV
unset RABBITMQ_URL LCSP_API_BASE_URL NESTJS_API_BASE_URL
node --input-type=module <<'JS'
import { readFileSync } from "node:fs";
import { parse } from "dotenv";

const env = parse(readFileSync(".env"));
const isLocalDatabase = (value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "postgresql:" && url.hostname === "127.0.0.1" &&
    url.port === "5432" && url.pathname === "/lcsp_dev";
};

if (env.NODE_ENV !== "development" || !isLocalDatabase(env.DATABASE_URL) ||
    !isLocalDatabase(env.MIGRATION_DATABASE_URL || env.DATABASE_URL) ||
    !isLocalDatabase(env.LANGGRAPH_CHECKPOINT_DATABASE_URL ?? env.DATABASE_URL)) {
  console.error("Use NODE_ENV=development and local runtime, migration and checkpoint DB URLs (127.0.0.1:5432/lcsp_dev).");
  process.exit(1);
}
JS

# Keep runtime logs private and keep Web local separate from the Web on port 3000.
umask 077
mkdir -p .cache/lcsp-local
log_file="$(mktemp .cache/lcsp-local/run-XXXXXXXX.log)"
export NEXT_PORT="${NEXT_PORT:-3002}"
export NEXT_DIST_DIR="${NEXT_DIST_DIR:-.next/local}"
export PHOENIX_TRACING="${PHOENIX_TRACING:-true}"
# Automatically reload edited skills, instructions, and Python worker code in local deepagents runs.
export LCSP_DEV_RELOAD_INSTRUCTIONS="${LCSP_DEV_RELOAD_INSTRUCTIONS:-true}"
export LCSP_DEV_RELOAD_PYTHON="${LCSP_DEV_RELOAD_PYTHON:-true}"
printf 'LCSP startup and runtime log: %s/%s\n' "$PWD" "$log_file"
exec > >(tee -a "$log_file") 2>&1

# Compose owns the PostgreSQL container; its health check gates migrations.
# Refuse a duplicate stack before any shared packages are rebuilt.
node scripts/run.mjs dev_preflight
docker compose -f fogewise-dev-launchers/common/docker-compose.local-infra.yml \
  --env-file fogewise-dev-launchers/common/.env up -d --wait
pnpm run prepare:cli
pnpm run build:runtime-packages
pnpm run prisma:generate
pnpm --filter @lcsp/api prisma:migrate:deploy
exec node scripts/run.mjs dev
