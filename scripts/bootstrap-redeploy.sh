#!/usr/bin/env bash
set -euo pipefail

# Bootstrap redeploy runner for LCSP
# Safely extracts and executes redeploy.sh from the pinned target SHA
# without altering the working tree before preflight verification and drain.

readonly APP="${APP:-/srv/apps/LCSP}"
readonly BOOTSTRAP_MODE="${1:-}"
cd "$APP"

# Docker can use a non-default data root. Both disk checks and maintenance measure the daemon's path.
docker_storage_root() {
  local root
  root="$(docker info --format '{{.DockerRootDir}}')" || return
  if [[ ! -d "$root" ]]; then
    echo "Docker storage directory could not be determined" >&2
    return 1
  fi
  printf '%s\n' "$root"
}

# Business purpose: Stage the exact sandbox built for the approved release before interrupting admission.
# Business rules: Deployments use a GHCR digest and the image revision must match the verified Git commit.
# Execution flow:
# 1. Authenticate with a temporary Docker config and pull the immutable reference.
# 2. Confirm the OCI revision label on the resulting local image.
# Failure cases: Missing inputs, denied pulls or revision mismatches abort before deployment or drain.
# Side effects: Store the image in Docker, report its verified reference and remove the temporary client credentials.
pull_verified_sandbox_image() (
  local config revision
  if [[ ! "${LCSP_DEPLOY_SANDBOX_IMAGE:-}" =~ ^ghcr\.io/[a-z0-9][a-z0-9_.-]*/[a-z0-9][a-z0-9_.-]*-pm2-sandbox@sha256:[0-9a-f]{64}$ ||
    -z "${LCSP_DEPLOY_GHCR_USER:-}" || -z "${LCSP_DEPLOY_GHCR_TOKEN:-}" ]]; then
    echo "CI requires a pinned GHCR sandbox image and pull credentials" >&2
    return 1
  fi
  umask 077
  config="$(mktemp -d)"
  trap 'rm -rf -- "$config"' EXIT
  printf '%s\n' "$LCSP_DEPLOY_GHCR_TOKEN" |
    docker --config "$config" login ghcr.io --username "$LCSP_DEPLOY_GHCR_USER" --password-stdin >/dev/null
  docker --config "$config" pull "$LCSP_DEPLOY_SANDBOX_IMAGE"
  revision="$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$LCSP_DEPLOY_SANDBOX_IMAGE")"
  if [[ "$revision" != "$LCSP_DEPLOY_EXPECTED_SHA" ]]; then
    echo "Sandbox image revision does not match the verified deployment commit" >&2
    return 1
  fi
  printf 'Verified sandbox image %s for %s\n' "$LCSP_DEPLOY_SANDBOX_IMAGE" "$LCSP_DEPLOY_EXPECTED_SHA"
)

# Business purpose: Reclaim obsolete LCSP sandbox images and unused Docker build cache.
# Business rules: The manual workflow and CI share the deploy lock. Keep the active runtime alias,
# unrelated images, container-referenced layers and volumes; never force image removal.
# Execution flow: 1. Measure disk and resolve the active image before changing Docker.
# 2. Remove the two retired rollback aliases and obsolete references in the LCSP GHCR repository.
# 3. Prune dangling images and unused build cache, then re-measure free disk.
# Failure cases: Missing active image or inventory prevents removal. Failed cleanup is reported after measuring disk.
# Side effects: Removes eligible image references and build cache, without stopping containers or deploying.
prune_dangling_images() {
  local docker_root prune_status=0 active_id inventory repository tag digest image_id ref
  local -a paths
  local -A seen=()
  docker_root="$(docker_storage_root)" || return
  paths=("$APP" "$docker_root")
  if [[ -d /var/lib/containerd ]]; then
    paths+=(/var/lib/containerd)
  fi

  echo 'Disk before image prune'
  LC_ALL=C df -Pk -- "${paths[@]}" || return
  if ! active_id="$(docker image inspect --format '{{.Id}}' lcsp-agent-runtime:production-sandbox)" ||
    [[ -z "$active_id" ]]; then
    echo 'Active sandbox image unavailable; refusing image cleanup.' >&2
    return 1
  fi
  inventory="$(docker image ls --no-trunc --digests --format '{{.Repository}} {{.Tag}} {{.Digest}} {{.ID}}')" || return
  while read -r repository tag digest image_id; do
    [[ -n "$image_id" ]] || continue
    ref=
    if [[ "$repository" == lcsp-agent-runtime &&
      ( "$tag" == production-sandbox-last-good || "$tag" == production-sandbox-previous ) ]]; then
      ref="$repository:$tag"
    elif [[ "$repository" == ghcr.io/khov4nfs/lcsp-pm2-sandbox && "$image_id" != "$active_id" ]]; then
      if [[ "$tag" != '<none>' ]]; then
        ref="$repository:$tag"
      elif [[ "$digest" != '<none>' ]]; then
        ref="$repository@$digest"
      fi
    fi
    [[ -n "$ref" && -z "${seen[$ref]:-}" ]] || continue
    seen[$ref]=1
    echo "Removing obsolete sandbox reference $ref"
    # Docker rejects a removal that would delete an image still needed by a container.
    docker image rm "$ref" || prune_status=$?
  done <<< "$inventory"
  docker image prune --force || prune_status=$?
  docker builder prune --all --force || prune_status=$?
  echo 'Disk after image prune'
  LC_ALL=C df -Pk -- "${paths[@]}" || return
  return "$prune_status"
}

# Business purpose: Explain which storage and sandbox groups warrant investigation on the VPS.
# Business rules: Disk diagnostics are read-only. Container age alone grants no cleanup eligibility.
# Execution flow:
# 1. Record Docker's accounting and physical sizes for common deployment directories.
# 2. List LCSP-labelled containers and summarize their age from a single inventory snapshot.
# Failure cases: Mark failed probes and unknown ages so a missing measurement is never shown as zero.
# Side effects: Read filesystem metadata and the Docker inventory and emit a sanitized operator report.
report_disk_diagnostics() {
  local docker_root="$1" usage entry directory size rows now id created state created_at age
  local older=0 younger=0 unknown=0

  printf '\nDocker storage accounting\n'
  if ! LC_ALL=C docker system df 2>/dev/null; then
    echo "Docker storage summary unavailable" >&2
  fi

  # Docker's accounting includes shared layers. Report physical directory totals separately.
  printf '\nDirectory usage (physical MiB per path, totals may overlap)\n'
  for entry in "LCSP checkout=$APP" "Docker storage=$docker_root" \
    'Containerd (default path)=/var/lib/containerd' 'System logs=/var/log' \
    "Deploy user cache=${HOME:-/nonexistent}/.cache" \
    "VS Code Server=${HOME:-/nonexistent}/.vscode-server"; do
    directory="${entry#*=}"
    if [[ -d "$directory" ]] && usage="$(LC_ALL=C du -smx -- "$directory" 2>/dev/null)"; then
      size="${usage%%$'\t'*}"
      printf '%s: %s MiB\n' "${entry%%=*}" "$size"
    else
      printf '%s: unavailable\n' "${entry%%=*}"
    fi
  done

  # Emit only short Docker IDs and state. Raw names, labels, errors and commands can contain tenant data.
  printf '\nLCSP repository sandboxes\n'
  if ! rows="$(LC_ALL=C docker ps -a --filter 'label=lcsp.repository-sandbox=true' \
    --format '{{.ID}}\t{{.CreatedAt}}\t{{.State}}' 2>/dev/null)" || ! now="$(date -u +%s)"; then
    echo "Sandbox inventory unavailable" >&2
    return 0
  fi
  printf 'CONTAINER\tSTATE\tAGE\n'
  while IFS=$'\t' read -r id created state; do
    [[ -n "$id" ]] || continue
    # CreatedAt includes a numeric offset and a display abbreviation. Keep the numeric offset for parsing.
    if [[ "$id" =~ ^[0-9a-f]{12}$ && "$state" =~ ^[a-z]+$ ]] &&
      created_at="$(LC_ALL=C date -u -d "${created% *}" +%s 2>/dev/null)" && ((created_at <= now)); then
      age=$(((now - created_at) / 3600))
      printf '%s\t%s\t%sh\n' "$id" "$state" "$age"
      if ((age >= 24)); then
        ((older += 1))
      else
        ((younger += 1))
      fi
    else
      ((unknown += 1))
    fi
  done <<< "$rows"
  printf '%s aged 24h or more, %s younger, %s unknown\n' "$older" "$younger" "$unknown"
  echo 'Cleanup eligibility: requires assessment and checkpoint verification.'
}

# CI checks each filesystem that can grow during a build. Disk-only mode also
# works when the checkout is dirty and reports capacity without changing the host.
case "$BOOTSTRAP_MODE" in
  --prune-images)
    # Keep manual maintenance separate from SHA validation, checkout, runtime drain and deploy.
    prune_dangling_images
    exit 0
    ;;
  --disk-only|--ci)
    # Match the CI preflight's 3 GiB default when invoked directly on the VPS.
    readonly MIN_FREE_MIB="${LCSP_DEPLOY_MIN_FREE_MIB:-3072}"
    if [[ ! "$MIN_FREE_MIB" =~ ^[1-9][0-9]{0,7}$ ]]; then
      echo "LCSP_DEPLOY_MIN_FREE_MIB must be a positive integer in MiB" >&2
      exit 1
    fi
    DOCKER_ROOT="$(docker_storage_root)"
    DISK_USAGE="$(LC_ALL=C df -Pk -- "$APP" "$DOCKER_ROOT" "${TMPDIR:-/tmp}")"
    printf '%s\n' "$DISK_USAGE"
    echo "Minimum free disk per filesystem: $MIN_FREE_MIB MiB"
    if ! awk -v minimum="$((MIN_FREE_MIB * 1024))" 'NR > 1 && $4 < minimum { low = 1 } END { exit low }' <<< "$DISK_USAGE"; then
      # Rationale: Repeated CI builds accumulate dangling Docker layers, buildx caches, and
      # unreferenced pnpm store tarballs on the 40 GiB VPS, tripping the 3 GiB preflight guard.
      # Mechanism: In --ci mode only, run safe non-destructive prunes (no volumes or running
      # containers) and re-measure free disk once before failing preflight.
      if [[ "$1" == --ci ]]; then
        echo "Free disk below ${MIN_FREE_MIB} MiB; pruning dangling Docker/pnpm caches..."
        rm -f "${APP}/.cache"/redeploy.bootstrap.* 2>/dev/null || true
        docker image prune -f >/dev/null 2>&1 || true
        docker builder prune -f >/dev/null 2>&1 || true
        pnpm store prune >/dev/null 2>&1 || true
        DISK_USAGE="$(LC_ALL=C df -Pk -- "$APP" "$DOCKER_ROOT" "${TMPDIR:-/tmp}")"
        printf '%s\n' "$DISK_USAGE"
      fi
      if ! awk -v minimum="$((MIN_FREE_MIB * 1024))" 'NR > 1 && $4 < minimum { low = 1 } END { exit low }' <<< "$DISK_USAGE"; then
        echo "Insufficient free disk for deploy" >&2
        [[ "$1" == --ci ]] && exit 1
      fi
    fi
    # Surface the diagnostic report even when the same disk measurement would block a deploy.
    if [[ "$1" == --disk-only ]]; then
      report_disk_diagnostics "$DOCKER_ROOT"
      exit 0
    fi

    # Keep is the regular deployment. Reset requires a preconfigured, site-owned
    # command so the pipeline never guesses which shared stores are safe to reset.
    case "${2:-}" in
      keep) ;;
      reset)
        if [[ ! -x /usr/local/sbin/lcsp-reset-data || ! -O /usr/local/sbin/lcsp-reset-data || -L /usr/local/sbin/lcsp-reset-data ]]; then
          echo "Reset unavailable: install the LCSP-specific /usr/local/sbin/lcsp-reset-data handler" >&2
          exit 1
        fi
        ;;
      *) echo "Deployment mode must be keep or reset" >&2; exit 1 ;;
    esac
    export LCSP_DEPLOY_DATA_MODE="$2"
    shift 2
    ;;
esac

if [[ ! "${LCSP_DEPLOY_EXPECTED_SHA:-}" =~ ^[0-9a-f]{40}$ ]]; then
  echo "LCSP_DEPLOY_EXPECTED_SHA must pin the reviewed 40-character target revision" >&2
  exit 1
fi
if [[ -n "$(git status --porcelain)" ]]; then
  echo "Production checkout has local changes; preserve them before deployment" >&2
  exit 1
fi

# CI accepts only a current main or develop tip from the configured origin.
# Legacy CLI calls without a branch retain their existing develop check.
readonly TARGET_BRANCH="${LCSP_DEPLOY_BRANCH:-develop}"
readonly TARGET_REF="refs/remotes/origin/$TARGET_BRANCH"
if [[ -n "${LCSP_DEPLOY_BRANCH:-}" ]]; then
  case "$TARGET_BRANCH" in
    main|develop) ;;
    *) echo "Unsupported LCSP deployment branch: $TARGET_BRANCH" >&2; exit 1 ;;
  esac
  git fetch --no-tags origin "+refs/heads/$TARGET_BRANCH:$TARGET_REF"
elif git remote get-url origin >/dev/null 2>&1; then
  git fetch origin
fi

if ! git cat-file -e "${LCSP_DEPLOY_EXPECTED_SHA}^{commit}" 2>/dev/null; then
  echo "Target revision ${LCSP_DEPLOY_EXPECTED_SHA} is missing in git repository" >&2
  exit 1
fi

echo "==> Verify origin/$TARGET_BRANCH matches expected SHA before drain"
readonly ORIGIN_TARGET_SHA="$(git rev-parse --verify "$TARGET_REF" 2>/dev/null || true)"
if [[ -n "${LCSP_DEPLOY_BRANCH:-}$ORIGIN_TARGET_SHA" && "$ORIGIN_TARGET_SHA" != "$LCSP_DEPLOY_EXPECTED_SHA" ]]; then
  echo "origin/$TARGET_BRANCH ($ORIGIN_TARGET_SHA) does not match expected SHA ($LCSP_DEPLOY_EXPECTED_SHA); aborting before drain" >&2
  exit 1
fi

if [[ "$BOOTSTRAP_MODE" == --ci ]]; then
  pull_verified_sandbox_image
  # Registry credentials end at the pull. A cold image must leave room for the remaining on-host builds.
  unset LCSP_DEPLOY_GHCR_TOKEN LCSP_DEPLOY_GHCR_USER
  deploy_paths=("$APP" "$DOCKER_ROOT" "${TMPDIR:-/tmp}")
  if [[ -d /var/lib/containerd ]]; then
    deploy_paths+=(/var/lib/containerd)
  fi
  DISK_USAGE="$(LC_ALL=C df -Pk -- "${deploy_paths[@]}")"
  printf 'Disk after sandbox image pull\n%s\n' "$DISK_USAGE"
  if ! awk -v minimum="$((MIN_FREE_MIB * 1024))" 'NR > 1 && $4 < minimum { low = 1 } END { exit low }' <<< "$DISK_USAGE"; then
    echo "Insufficient free disk after sandbox image pull; aborting before drain" >&2
    exit 1
  fi
  # Only the verified reference crosses into the script that can activate the image.
  export LCSP_DEPLOY_VERIFIED_SANDBOX_IMAGE="$LCSP_DEPLOY_SANDBOX_IMAGE"
  unset LCSP_DEPLOY_SANDBOX_IMAGE
fi

echo "==> Extract and execute target redeploy.sh from ${LCSP_DEPLOY_EXPECTED_SHA}"
mkdir -p "${APP}/.cache"
readonly TARGET_SCRIPT="${APP}/.cache/redeploy.bootstrap.${LCSP_DEPLOY_EXPECTED_SHA}.sh"
git show "${LCSP_DEPLOY_EXPECTED_SHA}:redeploy.sh" > "$TARGET_SCRIPT"
chmod +x "$TARGET_SCRIPT"

cleanup() {
  rm -f "$TARGET_SCRIPT"
}
trap cleanup EXIT

export LCSP_REDEPLOY_BOOTSTRAPPED="$LCSP_DEPLOY_EXPECTED_SHA"
bash "$TARGET_SCRIPT" "$@"

rm -f "$TARGET_SCRIPT"
trap - EXIT
