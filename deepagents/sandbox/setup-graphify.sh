#!/usr/bin/env bash
set -euo pipefail

# Build-time installation only. Keep Graphify dependencies isolated from the
# DeepAgents interpreter and never install provider extras in a source sandbox.
VERSION=0.9.129
WHEEL="graphifyy-${VERSION}-py3-none-any.whl"
WHEEL_SHA256=b69f013759072f0d74b3465e414e73bfbb7513cc6977e98e3dcd98612736bfc6
INSTALL_ROOT=/opt/lcsp-graphify
STAGING="$(mktemp -d)"
trap 'rm -rf -- "${STAGING}"' EXIT

python -m venv "${INSTALL_ROOT}"
"${INSTALL_ROOT}/bin/python" -m pip download --no-cache-dir --only-binary=:all: --no-deps \
    --dest "${STAGING}" "graphifyy==${VERSION}"
printf '%s  %s\n' "${WHEEL_SHA256}" "${STAGING}/${WHEEL}" | sha256sum --check --strict
"${INSTALL_ROOT}/bin/python" -m pip install --no-cache-dir --only-binary=:all: "${STAGING}/${WHEEL}"
"${INSTALL_ROOT}/bin/python" -m pip check

# Exercise the real CLI on a tiny isolated fixture before publishing an image.
# Fail the build rather than deploy an unusable or incompatible graph engine.
command -v flock >/dev/null
command -v timeout >/dev/null
mkdir -p "${STAGING}/source" "${STAGING}/home" "${STAGING}/cache" "${STAGING}/output"
printf 'def lcsp_graphify_probe():\n    return 42\n' > "${STAGING}/source/probe.py"
run_graphify() {
    env -i PATH="${INSTALL_ROOT}/bin:/usr/local/bin:/usr/bin:/bin" \
        HOME="${STAGING}/home" XDG_CACHE_HOME="${STAGING}/cache" \
        GRAPHIFY_BACKEND=none GRAPHIFY_QUERY_LOG_DISABLE=1 \
        timeout --kill-after=5s 60s "${INSTALL_ROOT}/bin/graphify" "$@"
}
cd "${STAGING}"
run_graphify extract "${STAGING}/source" --out "${STAGING}/output" --code-only --no-dedup --max-workers 2
GRAPH="${STAGING}/output/graphify-out/graph.json"
test -s "${GRAPH}"
run_graphify query lcsp_graphify_probe --graph "${GRAPH}" --budget 2000 --depth 2 > "${STAGING}/query.txt"
grep -Fq lcsp_graphify_probe "${STAGING}/query.txt"
