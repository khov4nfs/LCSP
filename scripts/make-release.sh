#!/usr/bin/env bash
# Builds dist/release/LCSP-<date>-<sha>.zip: source, database scripts and documents for thesis submission.
# Needs a prepared checkout (pnpm install, uv sync), Docker, zip and python3.
set -euo pipefail
cd "$(dirname "$0")/.."

sha=$(git rev-parse --short HEAD)
[ -z "$(git status --porcelain)" ] || sha="$sha-dirty"
name="${RELEASE_NAME:-LCSP-$(date +%F)-$sha}"
out="dist/release/$name"
container=lcsp-release-pg
port=55441
tmp=$(mktemp -d)
rm -rf "$out" "$out.zip"
mkdir -p "$out/source" "$out/database"
trap 'docker rm -f -v "$container" >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT

# Working-tree files that git would track; agent tooling and research scratch stay out.
git ls-files -z --cached --others --exclude-standard -- . \
  ':!.agents' ':!.claude' ':!.ruler' ':!.rtk' ':!output' ':!report-research' ':!screenshort' \
  ':!assessment-*' ':!deep-research-report.md' |
  tar --null --ignore-failed-read -T - -cf - | tar -xf - -C "$out/source"

# Database scripts come from a throwaway server so no local data can leak into them.
docker run -d --name "$container" -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=lcsp_demo \
  -p "127.0.0.1:$port:5432" postgres:16 >/dev/null
until docker exec "$container" psql -h 127.0.0.1 -U postgres -d lcsp_demo -c 'select 1' >/dev/null 2>&1; do sleep 1; done

export DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:$port/lcsp_demo?schema=public"
export LEGAL_CHROMA_PATH="$tmp/chroma"
pnpm run build:runtime-packages
pnpm --filter @lcsp/api build
pnpm --filter @lcsp/api prisma:migrate:deploy
pnpm --filter @lcsp/api exec tsx scripts/seed-demo.ts
pnpm run dev:seed-pricing
node scripts/seed-legal-dev.mjs all

docker exec "$container" pg_dump -U postgres --no-owner --no-privileges --schema-only lcsp_demo >"$out/database/01-schema.sql"
docker exec "$container" pg_dump -U postgres --no-owner --data-only --disable-triggers lcsp_demo >"$out/database/02-demo-data.sql"

{
  echo "# Tài khoản demo (mật khẩu: Admin@123456)"
  echo
  echo "| Role | Email | Tên hiển thị |"
  echo "| --- | --- | --- |"
  docker exec "$container" psql -U postgres -d lcsp_demo -At -F ' | ' \
    -c 'select role, email, "displayName" from "User" order by role, email' | sed 's/.*/| & |/'
} >"$out/ACCOUNTS.md"

# Prove the two scripts restore into an empty database before shipping them.
docker exec "$container" createdb -U postgres restore_check
cat "$out/database/01-schema.sql" "$out/database/02-demo-data.sql" |
  docker exec -i "$container" psql -U postgres -d restore_check -v ON_ERROR_STOP=1 -q >/dev/null

cp docs/release/INSTALL.vi.md "$out/HUONG-DAN-CAI-DAT.md"
git log -1 --format='Commit: %H%nNgày: %cd' >"$out/PHIEN-BAN.txt"
pnpm licenses list --prod --json >"$tmp/licenses.json"
python3 -I - "$tmp/licenses.json" "$out/THU-VIEN-BEN-THU-BA.md" <<'PY'
import json, sys, tomllib

licenses, target = sys.argv[1:]
lines = ["# Thư viện và công cụ bên thứ ba", "", "Hạ tầng: PostgreSQL, RabbitMQ, Docker, Node.js, Python, pnpm, uv.", "",
         "## JavaScript/TypeScript (gồm phụ thuộc bắc cầu)", "", "| Gói | Phiên bản | Giấy phép |", "| --- | --- | --- |"]
rows = {(p["name"], ", ".join(p["versions"]), kind) for kind, group in json.load(open(licenses)).items() for p in group}
lines += [f"| {n} | {v} | {l} |" for n, v, l in sorted(rows) if not n.startswith("@lcsp/")]
project = tomllib.load(open("deepagents/pyproject.toml", "rb"))["project"]
lines += ["", "## Python (Agent Runtime, phụ thuộc trực tiếp; đầy đủ trong deepagents/uv.lock)", ""]
lines += [f"- `{d}`" for d in project["dependencies"]]
open(target, "w").write("\n".join(lines) + "\n")
PY

(cd dist/release && zip -qr "$name.zip" "$name")
echo "Release: $out.zip"
