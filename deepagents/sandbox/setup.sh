#!/usr/bin/env bash
set -euo pipefail

# Stable setup entry point; Graphify is the only repository graph engine.
exec bash "$(dirname -- "$0")/setup-graphify.sh"
