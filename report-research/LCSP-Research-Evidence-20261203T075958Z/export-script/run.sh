#!/usr/bin/env bash
# Supply LCSP_RESEARCH_DB_URL via a trusted parent process. Its value is never printed or archived.
set -euo pipefail
umask 077
repo="$(realpath "${1:?repository root}")"
assessment_id="${2:?authorized assessment UUID}"
output="${3:?new output directory}"
mkdir -- "$output"
output="$(realpath "$output")"
scratch="$(mktemp -d)"
dir="$(cd -- "$(dirname -- "$0")" && pwd)"
mkdir "$output/export-script"
cp -- "$dir/"*.cjs "$dir/"*.py "$dir/run.sh" "$output/export-script/"
node "$dir/read-snapshot.cjs" "$repo" "$scratch/snapshot.json" "$assessment_id"
"$repo/deepagents/.venv/bin/python" "$dir/inspect-harness.py" "$repo" "$scratch/harness.json"
set +e
(cd "$repo/deepagents" && .venv/bin/python -m pytest --override-ini=addopts="" -q tests/test_harness_production_release.py tests/test_xtrareg_preparation_eval.py tests/test_legal_reasoning_vietnam_p14_integration.py) >"$scratch/validator.log" 2>&1
validator_status=$?
set -e
python3 "$dir/package-evidence.py" "$repo" "$output" "$scratch/snapshot.json" "$scratch/harness.json" "$scratch/validator.log" "$validator_status"
(cd "$output" && sha256sum --check --quiet checksums.sha256)
# The raw intermediate snapshot is never packaged.
unlink "$scratch/snapshot.json"
unlink "$scratch/harness.json"
unlink "$scratch/validator.log"
rmdir "$scratch"
(cd "$(dirname "$output")" && zip -q -r "$(basename "$output").zip" "$(basename "$output")")
sha256sum "$output.zip"
