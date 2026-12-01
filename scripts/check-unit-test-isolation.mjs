#!/usr/bin/env node
/**
 * Guardrail: Pure unit test specs (`*.spec.ts`) in `apps/api/src` must not
 * open real PostgreSQL connections or invoke test DB bootstrap helpers.
 *
 * Why: Keeping pure unit specs free of shared DB state allows Jest to run them
 * in parallel safely (~1-2m) while DB-backed specs (`*.postgres.spec.ts` /
 * `*.integration.spec.ts`) remain isolated under `--runInBand`.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

const DB_SPEC_SUFFIX_RE =
  /\.(postgres|integration|postgres\.integration)\.spec\.ts$/;
const UNIT_SPEC_RE = /^apps\/api\/src\/.*\.spec\.ts$/;

const FORBIDDEN_PATTERNS = [
  {
    name: "ensure-test-postgres helper",
    regex: /ensure-test-postgres/,
  },
  {
    name: "direct pg Pool/Client instantiation",
    regex: /\bnew\s+(?:Pool|Client)\s*\(/,
  },
  {
    name: "direct PrismaPg adapter instantiation",
    regex: /\bnew\s+PrismaPg\s*\(/,
  },
  {
    name: "direct PrismaClient instantiation",
    regex: /\bnew\s+PrismaClient\s*\(/,
  },
];

/**
 * Pure validator for unit-test isolation against real database drivers.
 * Exported so `scripts/check-unit-test-isolation.test.mjs` can test it directly.
 */
export function findUnitTestIsolationViolations(relativePath, content) {
  const normalized = relativePath.replace(/\\/g, "/");
  if (!UNIT_SPEC_RE.test(normalized) || DB_SPEC_SUFFIX_RE.test(normalized)) {
    return [];
  }

  const violations = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const rule of FORBIDDEN_PATTERNS) {
      if (rule.regex.test(line)) {
        violations.push({
          file: normalized,
          line: i + 1,
          rule: rule.name,
          snippet: line.trim(),
        });
      }
    }
  }
  return violations;
}

function collectSpecFiles(dir, rootDir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = resolve(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      collectSpecFiles(full, rootDir, out);
    } else if (entry.endsWith(".spec.ts")) {
      out.push(full.slice(rootDir.length + 1).replace(/\\/g, "/"));
    }
  }
  return out;
}

function getStagedFiles() {
  const raw = execFileSync(
    "git",
    ["diff", "--cached", "--name-only", "--diff-filter=ACMR"],
    { encoding: "utf8" },
  );
  return raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function main() {
  const args = new Set(process.argv.slice(2));
  const rootDir = process.cwd();
  const candidateFiles = args.has("--staged")
    ? getStagedFiles().filter((f) => UNIT_SPEC_RE.test(f))
    : collectSpecFiles(resolve(rootDir, "apps/api/src"), rootDir);

  const allViolations = [];
  for (const rel of candidateFiles) {
    const content = readFileSync(resolve(rootDir, rel), "utf8");
    allViolations.push(...findUnitTestIsolationViolations(rel, content));
  }

  if (allViolations.length > 0) {
    console.error(
      "Unit test isolation violation: pure `*.spec.ts` files must not connect to real PostgreSQL.",
    );
    console.error(
      "Rename DB-backed specs to `*.postgres.spec.ts` or `*.integration.spec.ts`, or mock PrismaService.",
    );
    for (const v of allViolations) {
      console.error(`  - ${v.file}:${v.line} [${v.rule}] ${v.snippet}`);
    }
    process.exit(1);
  }

  console.log(
    `OK: ${candidateFiles.length} API spec file(s) passed unit-test isolation check.`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
