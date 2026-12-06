import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const workspaceRoot = path.resolve(__dirname, "..");
const bootstrapScript = path.join(workspaceRoot, "scripts/bootstrap-redeploy.sh");

test("bootstrap-redeploy: CI requires 3 GiB free on every deployment filesystem by default", () => {
  // Stub only capacity discovery. An invalid SHA stops the run before Git or deployment.
  const run = (availableKiB, override = "") =>
    spawnSync(
      "bash",
      [
        "-c",
        [
          "docker() { echo .; }",
          "df() {",
          "  printf '%s\\n' 'Filesystem 1024-blocks Used Available Capacity Mounted on' 'app 9000000 1 9000000 1% /app'",
          "  printf 'docker 9000000 1 %s 1%% /docker\\n' \"$AVAILABLE_KIB\"",
          "  printf '%s\\n' 'tmp 9000000 1 9000000 1% /tmp'",
          "}",
          // Preflight can attempt cleanup under pressure. Keep the fixture away from the real store.
          "pnpm() { :; }",
          "rm() { :; }",
          "export -f docker df pnpm rm",
          // The fixture runs from workspaceRoot, so Bash can use a fixed script path.
          "bash ./scripts/bootstrap-redeploy.sh --ci keep",
        ].join("\n"),
      ],
      {
        cwd: workspaceRoot,
        env: {
          ...process.env,
          APP: ".",
          AVAILABLE_KIB: String(availableKiB),
          LCSP_DEPLOY_MIN_FREE_MIB: override,
          LCSP_DEPLOY_EXPECTED_SHA: "stop-before-deploy",
        },
        encoding: "utf8",
      },
    );

  const below = run(3072 * 1024 - 1);
  assert.equal(below.status, 1, below.stderr);
  assert.match(below.stdout, /Minimum free disk per filesystem: 3072 MiB/);
  assert.match(below.stderr, /Insufficient free disk for deploy/);

  const atMinimum = run(3072 * 1024);
  assert.equal(atMinimum.status, 1, atMinimum.stderr);
  assert.match(atMinimum.stderr, /LCSP_DEPLOY_EXPECTED_SHA must pin/);

  const overridden = run(3072 * 1024, "4096");
  assert.equal(overridden.status, 1, overridden.stderr);
  assert.match(overridden.stdout, /Minimum free disk per filesystem: 4096 MiB/);
  assert.match(overridden.stderr, /Insufficient free disk for deploy/);
});

// Exercise the streamed bootstrap entry point, including low disk and partial probe failures.
const runDiskReport = (fixture) =>
  spawnSync(
    "bash",
    [
      "-c",
      [
        "docker() {",
        "  case \"$*\" in",
        "    'info --format {{.DockerRootDir}}') echo . ;;",
        "    'system df') if [[ $FIXTURE == unavailable ]]; then echo private-daemon-error >&2; return 1; fi; echo 'Build Cache 535MB' ;;",
        "    'ps -a --filter label=lcsp.repository-sandbox=true --format '* )",
        "      [[ $FIXTURE != unavailable ]] || return 1",
        "      [[ $FIXTURE != empty ]] || return 0",
        "      printf '%s\\t%s\\t%s\\n' abcdef123456 '2026-12-05 19:00:00 +0700 +07' running abcdef123457 '2026-12-06 11:00:00 +0000 UTC' exited abcdef123458 private-unparseable-value running ;;",
        "    *) echo UNEXPECTED_DOCKER_COMMAND; return 99 ;;",
        "  esac",
        "}",
        "df() { printf '%s\\n' 'Filesystem 1024-blocks Used Available Capacity Mounted on' 'app 9000000 8000000 1000000 89% /app'; }",
        "du() { printf '120\\t%s\\n' \"${!#}\"; }",
        "date() { if [[ $* == '-u +%s' ]]; then command date -u -d '2026-12-06 12:00:00 UTC' +%s; else command date \"$@\"; fi; }",
        "pnpm() { echo UNEXPECTED_PNPM_COMMAND; return 99; }",
        "rm() { echo UNEXPECTED_REMOVAL; return 99; }",
        "git() { echo UNEXPECTED_GIT_COMMAND; return 99; }",
        "export -f docker df du date pnpm rm git",
        // Actions streams the reviewed script to Bash instead of relying on a remote checkout update.
        "bash -s -- --disk-only < ./scripts/bootstrap-redeploy.sh",
      ].join("\n"),
    ],
    {
      cwd: workspaceRoot,
      env: { ...process.env, APP: ".", TZ: "UTC", FIXTURE: fixture },
      encoding: "utf8",
    },
  );

test("bootstrap-redeploy: disk-only reports storage and sandbox age below the deploy threshold", () => {
  const result = runDiskReport("mixed");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Insufficient free disk for deploy/);
  assert.match(result.stdout, /Build Cache 535MB/);
  assert.match(result.stdout, /LCSP checkout: 120 MiB/);
  assert.match(result.stdout, /Docker storage: 120 MiB/);
  assert.match(result.stdout, /abcdef123456\s+running\s+24h/);
  assert.match(result.stdout, /abcdef123457\s+exited\s+1h/);
  assert.match(result.stdout, /1 aged 24h or more, 1 younger, 1 unknown/);
  assert.match(result.stdout, /Cleanup eligibility: requires assessment and checkpoint verification/);
  assert.doesNotMatch(result.stdout + result.stderr, /UNEXPECTED_|private-unparseable-value/);
});

test("bootstrap-redeploy: disk-only distinguishes an empty sandbox inventory from an unavailable probe", () => {
  const empty = runDiskReport("empty");
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.stdout, /0 aged 24h or more, 0 younger, 0 unknown/);

  const unavailable = runDiskReport("unavailable");
  assert.equal(unavailable.status, 0, unavailable.stderr);
  assert.match(unavailable.stderr, /Docker storage summary unavailable/);
  assert.match(unavailable.stderr, /Sandbox inventory unavailable/);
  assert.doesNotMatch(
    unavailable.stdout + unavailable.stderr,
    /0 aged|UNEXPECTED_|private-daemon-error/,
  );
});

// Simulate the exact Docker command without exposing the local daemon to a destructive test.
test("bootstrap-redeploy: manual maintenance removes only obsolete LCSP image references and unused cache", () => {
  for (const [pruneStatus, activePresent] of [[0, true], [17, true], [0, false]]) {
    const result = spawnSync(
      "bash",
      [
        "-c",
        [
          "docker() {",
          "  case \"$*\" in",
          "    'info --format {{.DockerRootDir}}') echo . ;;",
          "    'image inspect --format {{.Id}} lcsp-agent-runtime:production-sandbox') if [[ $ACTIVE_PRESENT == yes ]]; then echo active-id; else return 1; fi ;;",
          "    'image ls --no-trunc --digests --format {{.Repository}} {{.Tag}} {{.Digest}} {{.ID}}') printf '%s\\n' 'lcsp-agent-runtime production-sandbox <none> active-id' 'lcsp-agent-runtime production-sandbox-last-good <none> active-id' 'lcsp-agent-runtime production-sandbox-previous <none> stale-id' 'ghcr.io/khov4nfs/lcsp-pm2-sandbox <none> sha256:old stale-id' 'ghcr.io/khov4nfs/lcsp-pm2-sandbox <none> sha256:active active-id' 'postgres latest <none> other-id' ;;",
          "    'image rm lcsp-agent-runtime:production-sandbox-last-good'|'image rm lcsp-agent-runtime:production-sandbox-previous'|'image rm ghcr.io/khov4nfs/lcsp-pm2-sandbox@sha256:old') echo REMOVE:\\ \"$3\" ;;",
          "    'builder prune --all --force') echo PRUNE_BUILD_CACHE ;;",
          "    'image prune --force') echo PRUNE_DANGLING; return \"$PRUNE_STATUS\" ;;",
          "    *) echo UNEXPECTED_DOCKER_COMMAND >&2; return 99 ;;",
          "  esac",
          "}",
          "df() { echo DISK_MEASUREMENT; }",
          "git() { echo UNEXPECTED_GIT_COMMAND >&2; return 99; }",
          "export -f docker df git",
          "bash -s -- --prune-images < ./scripts/bootstrap-redeploy.sh",
        ].join("\n"),
      ],
      {
        cwd: workspaceRoot,
        env: {
          ...process.env,
          APP: ".",
          PRUNE_STATUS: String(pruneStatus),
          ACTIVE_PRESENT: activePresent ? "yes" : "no",
          LCSP_DEPLOY_EXPECTED_SHA: "not-a-deploy",
          LCSP_DEPLOY_MIN_FREE_MIB: "not-a-deploy-threshold",
        },
        encoding: "utf8",
      },
    );
    if (!activePresent) {
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /Active sandbox image unavailable/);
      assert.doesNotMatch(result.stdout, /REMOVE:|PRUNE_DANGLING|PRUNE_BUILD_CACHE/);
      continue;
    }
    assert.equal(result.status, pruneStatus, result.stderr);
    assert.match(
      result.stdout,
      /Disk before image prune[\s\S]*REMOVE: lcsp-agent-runtime:production-sandbox-last-good[\s\S]*REMOVE: lcsp-agent-runtime:production-sandbox-previous[\s\S]*REMOVE: ghcr.io\/khov4nfs\/lcsp-pm2-sandbox@sha256:old[\s\S]*PRUNE_DANGLING[\s\S]*PRUNE_BUILD_CACHE[\s\S]*Disk after image prune\r?\nDISK_MEASUREMENT/,
    );
    assert.doesNotMatch(result.stdout + result.stderr, /UNEXPECTED_|Minimum free disk/);
  }
});

// CI must authenticate and verify the image before it can hand off to the script that drains the VPS.
test("bootstrap-redeploy: CI hands off only the verified sandbox digest and strips its pull credentials", () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), "bootstrap-image-test-"));
  const sha = "a".repeat(40);
  const image = `ghcr.io/fixture/lcsp-pm2-sandbox@sha256:${"b".repeat(64)}`;
  try {
    for (const fixture of [
      "verified",
      "mismatch",
      "pull-fails",
      "low-after-pull",
      "missing",
    ]) {
      const result = spawnSync(
        "bash",
        [
          "-c",
          [
            "docker() {",
            "  if [[ $1 == info ]]; then echo .; return; fi",
            "  if [[ $1 == --config && $3 == login ]]; then",
            "    IFS= read -r token; [[ $token == fixture-token ]]; return;",
            "  fi",
            '  if [[ $1 == --config && $3 == pull && $4 == "$LCSP_DEPLOY_SANDBOX_IMAGE" ]]; then',
            "    echo VERIFIED_PULL_COMMAND",
            '    if [[ $FIXTURE == low-after-pull ]]; then : > "$APP/.fixture-low-disk"; fi',
            "    [[ $FIXTURE != pull-fails ]]; return;",
            "  fi",
            '  if [[ $1 == image && $2 == inspect && ${!#} == "$LCSP_DEPLOY_SANDBOX_IMAGE" ]]; then',
            '    if [[ $FIXTURE == mismatch ]]; then echo wrong-revision; else echo "$LCSP_DEPLOY_EXPECTED_SHA"; fi; return;',
            "  fi",
            "  echo UNEXPECTED_DOCKER_COMMAND >&2; return 99",
            "}",
            "df() {",
            "  echo 'Filesystem 1024-blocks Used Available Capacity Mounted on'",
            "  if [[ $FIXTURE == low-after-pull && -f $APP/.fixture-low-disk ]]; then echo 'app 9000000 8 1 99% /app'; else echo 'app 9000000 1 9000000 1% /app'; fi",
            "}",
            "git() {",
            "  case $1 in",
            "    status|fetch|cat-file) return 0 ;;",
            '    rev-parse) echo "$LCSP_DEPLOY_EXPECTED_SHA" ;;',
            "    show) printf '%s\\n' '[[ -z \"${LCSP_DEPLOY_GHCR_TOKEN:-}\" ]] || exit 99' 'echo \"HANDOFF=$LCSP_DEPLOY_VERIFIED_SANDBOX_IMAGE\"' ;;",
            "    *) return 99 ;;",
            "  esac",
            "}",
            "export -f docker df git",
            "bash -s -- --ci keep < ./scripts/bootstrap-redeploy.sh",
          ].join("\n"),
        ],
        {
          cwd: workspaceRoot,
          env: {
            ...process.env,
            APP: app,
            FIXTURE: fixture,
            LCSP_DEPLOY_BRANCH: "develop",
            LCSP_DEPLOY_EXPECTED_SHA: sha,
            LCSP_DEPLOY_SANDBOX_IMAGE: fixture === "missing" ? "" : image,
            LCSP_DEPLOY_GHCR_USER: "fixture-user",
            LCSP_DEPLOY_GHCR_TOKEN: "fixture-token",
          },
          encoding: "utf8",
        },
      );
      if (fixture === "verified") {
        assert.equal(result.status, 0, result.stderr);
        assert.ok(result.stdout.includes(`HANDOFF=${image}`), result.stdout);
      } else {
        assert.notEqual(result.status, 0, fixture);
        assert.doesNotMatch(result.stdout, /HANDOFF=/);
      }
      assert.doesNotMatch(
        result.stdout + result.stderr,
        /fixture-token|UNEXPECTED_DOCKER/,
      );
      if (fixture === "missing")
        assert.doesNotMatch(result.stdout, /VERIFIED_PULL_COMMAND/);
      if (fixture === "low-after-pull")
        assert.match(
          result.stderr,
          /Insufficient free disk after sandbox image pull/,
        );
    }
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

// Trace the deploy entry point with a staged image and isolate cleanup from release failure.
test("redeploy: CI removes rollback aliases only after readiness without recreating them", () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), "redeploy-image-test-"));
  fs.mkdirSync(path.join(app, "scripts"));
  fs.copyFileSync(bootstrapScript, path.join(app, "scripts/bootstrap-redeploy.sh"));
  const sha = "a".repeat(40);
  const image = `ghcr.io/fixture/lcsp-pm2-sandbox@sha256:${"b".repeat(64)}`;
  try {
    for (const [ready, pruneStatus] of [
      ["yes", "0"],
      ["yes", "17"],
      ["no", "0"],
    ]) {
      const result = spawnSync(
        "bash",
        [
          "-c",
          [
            "docker() {",
            "  if [[ $1 == build ]]; then echo UNEXPECTED_LOCAL_BUILD; return 99; fi",
            "  case $2 in",
            '    tag) echo TAG:\\ "$3 $4" ;;',
            '    --format) [[ $1 == info ]] || return 99; echo . ;;',
            '    inspect) [[ $3 == --format && ${!#} == lcsp-agent-runtime:production-sandbox ]] || return 99; echo active-id ;;',
            '    prune) if [[ "$*" == "builder prune --all --force" ]]; then echo PRUNE_BUILD_CACHE; return 0; fi; [[ "$*" == "image prune --force" ]] || return 99; echo PRUNE_DANGLING; return "$PRUNE_STATUS" ;;',
            '    ls) [[ $3 == --no-trunc ]] || return 99; printf "%s\\n" "lcsp-agent-runtime production-sandbox <none> active-id" "lcsp-agent-runtime production-sandbox-last-good <none> active-id" "lcsp-agent-runtime production-sandbox-previous <none> stale-id" "ghcr.io/khov4nfs/lcsp-pm2-sandbox <none> sha256:old stale-id" "ghcr.io/khov4nfs/lcsp-pm2-sandbox <none> sha256:active active-id" "postgres latest <none> other-id" ;;',
            '    rm) [[ $# == 3 && $3 != lcsp-agent-runtime:production-sandbox ]] || return 99; echo REMOVE:\\ "$3" ;;',
            "    *) return 99 ;;",
            "  esac",
            "}",
            "pm2() {",
            "  if [[ $1 == describe ]]; then [[ $2 =~ ^lcsp-(api|web|agent-runtime)$ ]]; return; fi",
            '  echo PM2:\\ "$1"',
            "}",
            "node() {",
            "  if [[ $* == *--check-admission ]]; then",
            "    echo ADMISSION_PROBE; [[ $RUNTIME_READY == yes ]]; return",
            "  fi",
            "  if [[ $1 == scripts/drain-agent-runtime.mjs ]]; then echo DRAIN; fi",
            "}",
            "git() {",
            "  case $1 in",
            "    status|cat-file|switch) return 0 ;;",
            '    rev-parse) echo "$LCSP_DEPLOY_EXPECTED_SHA" ;;',
            "    show) echo '// migration preflight fixture' ;;",
            "    *) return 99 ;;",
            "  esac",
            "}",
            'curl() { echo HTTP:\\ "${!#}" >&2; }',
            "dotenv() { :; }; npm() { :; }; pnpm() { :; }; uv() { :; }",
            "export -f docker pm2 node git curl dotenv npm pnpm uv",
            "bash ./redeploy.sh",
          ].join("\n"),
        ],
        {
          cwd: workspaceRoot,
          env: {
            ...process.env,
            APP: app,
            NVM_DIR: app,
            LCSP_DEPLOY_DATA_MODE: "keep",
            LCSP_DEPLOY_BRANCH: "develop",
            LCSP_DEPLOY_EXPECTED_SHA: sha,
            LCSP_REDEPLOY_BOOTSTRAPPED: sha,
            LCSP_DEPLOY_VERIFIED_SANDBOX_IMAGE: image,
            RUNTIME_READY: ready,
            PRUNE_STATUS: pruneStatus,
          },
          encoding: "utf8",
        },
      );
      assert.equal(result.status, ready === "yes" ? 0 : 1, result.stderr);
      assert.ok(
        result.stdout.includes(
          `${image} lcsp-agent-runtime:production-sandbox`,
        ),
      );
      assert.doesNotMatch(result.stdout, /UNEXPECTED_LOCAL_BUILD/);
      assert.match(result.stderr, /2024\/health/);
      assert.match(
        result.stdout,
        /DRAIN[\s\S]*PM2: startOrRestart[\s\S]*Agent Runtime is healthy[\s\S]*ADMISSION_PROBE/,
      );
      if (ready === "yes") {
        const stages = [
          "ADMISSION_PROBE",
          "Web is healthy",
          "PM2: save",
          "REMOVE: lcsp-agent-runtime:production-sandbox-last-good",
          "REMOVE: lcsp-agent-runtime:production-sandbox-previous",
          "REMOVE: ghcr.io/khov4nfs/lcsp-pm2-sandbox@sha256:old",
          "PRUNE_DANGLING",
          "PRUNE_BUILD_CACHE",
          "LCSP redeploy completed",
        ];
        let offset = 0;
        for (const stage of stages) {
          const position = result.stdout.indexOf(stage, offset);
          assert.ok(position >= 0, `Expected ${stage} after offset ${offset}`);
          offset = position + stage.length;
        }
        // Only the active image and unrelated repositories survive the retention sweep.
        assert.doesNotMatch(result.stdout, /REMOVE: (?:lcsp-agent-runtime:production-sandbox\s|.*sha256:active|postgres)|TAG: .*production-sandbox-(?:previous|last-good)/);
        if (pruneStatus === "0") {
          assert.doesNotMatch(result.stderr, /image prune failed/);
        } else {
          assert.match(result.stderr, /image prune failed/);
        }
      } else {
        assert.doesNotMatch(
          result.stdout,
          /production-sandbox-previous|PM2: save|PRUNE_DANGLING/,
        );
      }
    }
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

test("bootstrap-redeploy: fails when LCSP_DEPLOY_EXPECTED_SHA is invalid or unset", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bootstrap-redeploy-test-"));
  try {
    const res = spawnSync("bash", [bootstrapScript], {
      cwd: tmpDir,
      env: { ...process.env, APP: tmpDir, LCSP_DEPLOY_EXPECTED_SHA: "invalid-sha" },
      encoding: "utf8",
    });
    assert.equal(res.status, 1);
    assert.match(
      res.stderr,
      /LCSP_DEPLOY_EXPECTED_SHA must pin the reviewed 40-character target revision/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("bootstrap-redeploy: rejects deployment when working tree is dirty", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bootstrap-redeploy-dirty-"));
  try {
    execSync("git init && git config user.name 'Test' && git config user.email 'test@example.com'", {
      cwd: tmpDir,
    });
    fs.writeFileSync(path.join(tmpDir, "file.txt"), "hello\n");
    execSync("git add . && git commit -m 'Initial commit'", { cwd: tmpDir });
    const initialSha = execSync("git rev-parse HEAD", { cwd: tmpDir, encoding: "utf8" }).trim();

    // Make working tree dirty
    fs.writeFileSync(path.join(tmpDir, "dirty.txt"), "uncommitted change\n");

    const res = spawnSync("bash", [bootstrapScript], {
      cwd: tmpDir,
      env: { ...process.env, APP: tmpDir, LCSP_DEPLOY_EXPECTED_SHA: initialSha },
      encoding: "utf8",
    });

    assert.equal(res.status, 1);
    assert.match(
      res.stderr,
      /Production checkout has local changes; preserve them before deployment/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("bootstrap-redeploy: rejects when origin/develop does not match expected target SHA", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bootstrap-redeploy-mismatch-"));
  try {
    execSync("git init && git config user.name 'Test' && git config user.email 'test@example.com'", {
      cwd: tmpDir,
    });
    fs.writeFileSync(path.join(tmpDir, "file.txt"), "initial\n");
    execSync("git add . && git commit -m 'Initial commit'", { cwd: tmpDir });
    const initialSha = execSync("git rev-parse HEAD", { cwd: tmpDir, encoding: "utf8" }).trim();

    // Create a target commit
    fs.writeFileSync(path.join(tmpDir, "file.txt"), "target update\n");
    execSync("git commit -am 'Target commit'", { cwd: tmpDir });
    const targetSha = execSync("git rev-parse HEAD", { cwd: tmpDir, encoding: "utf8" }).trim();

    // Set origin/develop to point to initialSha (simulating origin/develop not updated to targetSha yet)
    execSync(`git update-ref refs/remotes/origin/develop ${initialSha}`, { cwd: tmpDir });

    const res = spawnSync("bash", [bootstrapScript], {
      cwd: tmpDir,
      env: {
        ...process.env,
        APP: tmpDir,
        LCSP_DEPLOY_EXPECTED_SHA: targetSha,
      },
      encoding: "utf8",
    });

    assert.equal(res.status, 1);
    assert.match(
      res.stderr,
      /origin\/develop .* does not match expected SHA .*; aborting before drain/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("bootstrap-redeploy: extracts target redeploy.sh without modifying working tree before execution", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bootstrap-redeploy-exec-"));
  try {
    execSync("git init && git config user.name 'Test' && git config user.email 'test@example.com'", {
      cwd: tmpDir,
    });

    // Old revision: has old redeploy.sh that records OLD_EXECUTION
    const oldRedeploy = `#!/usr/bin/env bash\necho "OLD_EXECUTION"\nexit 1\n`;
    fs.writeFileSync(path.join(tmpDir, "redeploy.sh"), oldRedeploy);
    execSync("git add redeploy.sh && git commit -m 'Old redeploy revision'", { cwd: tmpDir });
    const oldSha = execSync("git rev-parse HEAD", { cwd: tmpDir, encoding: "utf8" }).trim();

    // New revision: has new redeploy.sh that records TARGET_EXECUTION and exits cleanly
    const targetRedeploy = `#!/usr/bin/env bash\necho "TARGET_EXECUTION_SUCCESS: \${LCSP_DEPLOY_EXPECTED_SHA}"\nexit 0\n`;
    fs.writeFileSync(path.join(tmpDir, "redeploy.sh"), targetRedeploy);
    execSync("git commit -am 'New redeploy revision'", { cwd: tmpDir });
    const targetSha = execSync("git rev-parse HEAD", { cwd: tmpDir, encoding: "utf8" }).trim();

    // Reset checkout back to old revision so working tree is in the "old" state
    execSync(`git checkout ${oldSha} --quiet`, { cwd: tmpDir });

    // Set origin/develop to point to targetSha
    execSync(`git update-ref refs/remotes/origin/develop ${targetSha}`, { cwd: tmpDir });

    // Verify working tree has old redeploy content
    assert.equal(fs.readFileSync(path.join(tmpDir, "redeploy.sh"), "utf8"), oldRedeploy);

    const res = spawnSync("bash", [bootstrapScript], {
      cwd: tmpDir,
      env: {
        ...process.env,
        APP: tmpDir,
        LCSP_DEPLOY_EXPECTED_SHA: targetSha,
      },
      encoding: "utf8",
    });

    assert.equal(res.status, 0);
    assert.match(res.stdout, new RegExp(`TARGET_EXECUTION_SUCCESS: ${targetSha}`));
    assert.doesNotMatch(res.stdout, /OLD_EXECUTION/);

    // Verify working tree was not mutated during extraction
    assert.equal(fs.readFileSync(path.join(tmpDir, "redeploy.sh"), "utf8"), oldRedeploy);

    // Verify bootstrap cache was cleaned up
    const cacheDir = path.join(tmpDir, ".cache");
    if (fs.existsSync(cacheDir)) {
      const remainingFiles = fs.readdirSync(cacheDir);
      assert.deepEqual(remainingFiles, []);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("redeploy.sh: self-reexecutes target redeploy.sh when invoked directly on an intermediate checkout", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "redeploy-self-reexec-"));
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "redeploy-test-bin-"));
  // The fixture stops at script handoff. Satisfy command discovery without
  // depending on deployment tooling being installed on the test runner.
  for (const command of ["dotenv", "pm2", "docker", "pnpm"]) {
    fs.writeFileSync(path.join(binDir, command), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }

  try {
    execSync("git init && git config user.name 'Test' && git config user.email 'test@example.com'", {
      cwd: tmpDir,
    });

    const realRedeployContent = fs.readFileSync(path.join(workspaceRoot, "redeploy.sh"), "utf8");

    // Commit current redeploy.sh with self-reexec support
    fs.writeFileSync(path.join(tmpDir, "redeploy.sh"), realRedeployContent);
    execSync("git add redeploy.sh && git commit -m 'Intermediate redeploy revision'", { cwd: tmpDir });
    const intermediateSha = execSync("git rev-parse HEAD", { cwd: tmpDir, encoding: "utf8" }).trim();

    // Now commit a new target revision where redeploy.sh echoes a marker and exits 0
    const targetRedeployContent = `#!/usr/bin/env bash\necho "TARGET_SELF_REEXEC_PASSED: \${LCSP_DEPLOY_EXPECTED_SHA}"\nexit 0\n`;
    fs.writeFileSync(path.join(tmpDir, "redeploy.sh"), targetRedeployContent);
    execSync("git commit -am 'Target future revision'", { cwd: tmpDir });
    const targetSha = execSync("git rev-parse HEAD", { cwd: tmpDir, encoding: "utf8" }).trim();

    // Check out intermediateSha so intermediate redeploy.sh is on disk
    execSync(`git checkout ${intermediateSha} --quiet`, { cwd: tmpDir });

    // Point origin/develop to targetSha
    execSync(`git update-ref refs/remotes/origin/develop ${targetSha}`, { cwd: tmpDir });

    // Run the intermediate redeploy.sh directly from disk!
    const res = spawnSync("bash", [path.join(tmpDir, "redeploy.sh")], {
      cwd: tmpDir,
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        APP: tmpDir,
        LCSP_DEPLOY_EXPECTED_SHA: targetSha,
      },
      encoding: "utf8",
    });

    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, new RegExp(`TARGET_SELF_REEXEC_PASSED: ${targetSha}`));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});

test("bootstrap-redeploy pins main independently and refuses a stale dispatch", () => {
  const origin = fs.mkdtempSync(path.join(os.tmpdir(), "lcsp-deploy-origin-"));
  const app = fs.mkdtempSync(path.join(os.tmpdir(), "lcsp-deploy-app-"));
  try {
    // Model a server currently on develop with a different main release.
    const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
    const commands = [
      ["init", "-b", "main"],
      ["config", "user.name", "Test"],
      ["config", "user.email", "test@example.com"],
    ];
    for (const args of commands) {
      const result = git(origin, ...args);
      assert.equal(result.status, 0, result.stderr);
    }
    fs.writeFileSync(path.join(origin, "redeploy.sh"), "#!/bin/bash\necho MAIN_TARGET_LOADED\n");
    assert.equal(git(origin, "add", "redeploy.sh").status, 0);
    assert.equal(git(origin, "commit", "-m", "main release").status, 0);
    const mainSha = git(origin, "rev-parse", "HEAD").stdout.trim();
    assert.equal(git(origin, "switch", "-c", "develop").status, 0);
    assert.equal(git(origin, "commit", "--allow-empty", "-m", "develop release").status, 0);
    const developSha = git(origin, "rev-parse", "HEAD").stdout.trim();
    assert.equal(git(app, "clone", origin, ".").status, 0);

    const env = { ...process.env, APP: app, LCSP_DEPLOY_BRANCH: "main" };
    const fresh = spawnSync("bash", [bootstrapScript], {
      env: { ...env, LCSP_DEPLOY_EXPECTED_SHA: mainSha },
      encoding: "utf8",
    });
    assert.equal(fresh.status, 0, fresh.stderr);
    assert.match(fresh.stdout, /MAIN_TARGET_LOADED/);
    assert.equal(git(app, "rev-parse", "HEAD").stdout.trim(), developSha);

    const stale = spawnSync("bash", [bootstrapScript], {
      env: { ...env, LCSP_DEPLOY_EXPECTED_SHA: developSha },
      encoding: "utf8",
    });
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /origin\/main .* does not match expected SHA/);
    assert.doesNotMatch(stale.stdout, /MAIN_TARGET_LOADED/);
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
    fs.rmSync(origin, { recursive: true, force: true });
  }
});
