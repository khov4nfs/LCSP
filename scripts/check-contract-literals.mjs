import { readFile, readdir } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { isSvgPresentationLiteral } from "./lib/contract-literal-context.mjs";

import {
  ASSESSMENT_ERROR_CODES,
  ASSESSMENT_EVENT_TYPES,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DECISION_RECORD_STATES,
  ASSESSMENT_DOMAIN_ERROR_CODES,
  ASSESSMENT_EVIDENCE_TYPES,
  ASSESSMENT_FACT_AUTHORITIES,
  ASSESSMENT_FACT_KINDS,
  ASSESSMENT_RECORD_STATES,
  ASSESSMENT_ROOT_COMMAND_TYPES,
  DECISION_VALIDATION_FAILURE_CODES,
  SEARCH_COVERAGE_SCOPE_KINDS,
  TRACKING_ACTION_REASONS,
  TRACKING_ANOMALY_TYPES,
  TRACKING_CHANGE_TYPES,
  TRACKING_FRESHNESS_STATUSES,
  TRACKING_IMPACT_REASONS,
  TRACKING_TRUST_STATUSES,
  TRACKING_UNTRUSTED_REASONS,
} from "@lcsp/contracts/assessment-domain";
import { AUDIT_DECISIONS, AUDIT_EVENT_RESULTS } from "@lcsp/contracts/audit";
import {
  AUTH_AUDIT_EVENT_TYPES,
  AUTH_ERROR_CODES,
  AUTH_LEGACY_AUDIT_EVENT_TYPES,
  AUTH_MEMBERSHIP_STATUSES,
  ORGANIZATION_SCOPE_ERROR_CODES,
  REQUIRED_ACTIONS,
  WORKSPACE_CAPABILITY_SOURCES,
} from "@lcsp/contracts/auth";
import {
  GITHUB_INTEGRATION_ERROR_CODES,
  GITHUB_INTEGRATION_EVENT_TYPES,
  GITHUB_REPOSITORY_PERMISSION_LEVELS,
  REPOSITORY_CONNECTION_STATUSES,
  REPOSITORY_SCAN_JOB_STATUSES,
  REPOSITORY_SCAN_TRIGGER_SOURCES,
  REPOSITORY_SNAPSHOT_STATUSES,
} from "@lcsp/contracts/github-integration";
import {
  COMPLIANCE_RULE_SET_ERROR_CODES,
  COMPLIANCE_RULE_SET_EVENT_TYPES,
  COMPLIANCE_RULE_SET_FAILURE_CODES,
} from "@lcsp/contracts/compliance-rule-set";
import {
  OUTBOX_AUDIT_EVENT_TYPES,
  OUTBOX_STATUSES,
} from "@lcsp/contracts/outbox";
import { RBAC_REASON_CODES } from "@lcsp/contracts/rbac";
import { SERVICE_HEALTH_STATUSES } from "@lcsp/contracts/shared";

const root = fileURLToPath(new URL("../", import.meta.url));
const sourceRoots = ["apps/api/src", "apps/web/src"];
const extensions = new Set([".ts", ".tsx"]);
const canonicalValues = new Set(
  [
    ASSESSMENT_DECISION_RECORD_STATES,
    ASSESSMENT_DOMAIN_ERROR_CODES,
    ASSESSMENT_ERROR_CODES,
    ASSESSMENT_EVENT_TYPES,
    ASSESSMENT_EVIDENCE_TYPES,
    ASSESSMENT_FACT_AUTHORITIES,
    ASSESSMENT_FACT_KINDS,
    ASSESSMENT_RECORD_STATES,
    ASSESSMENT_ROOT_COMMAND_TYPES,
    AUDIT_DECISIONS,
    AUDIT_EVENT_RESULTS,
    AUTH_AUDIT_EVENT_TYPES,
    AUTH_ERROR_CODES,
    AUTH_LEGACY_AUDIT_EVENT_TYPES,
    AUTH_MEMBERSHIP_STATUSES,
    DECISION_VALIDATION_FAILURE_CODES,
    GITHUB_INTEGRATION_ERROR_CODES,
    GITHUB_INTEGRATION_EVENT_TYPES,
    GITHUB_REPOSITORY_PERMISSION_LEVELS,
    COMPLIANCE_RULE_SET_ERROR_CODES,
    COMPLIANCE_RULE_SET_EVENT_TYPES,
    COMPLIANCE_RULE_SET_FAILURE_CODES,
    ORGANIZATION_SCOPE_ERROR_CODES,
    OUTBOX_AUDIT_EVENT_TYPES,
    OUTBOX_STATUSES,
    RBAC_REASON_CODES,
    REPOSITORY_CONNECTION_STATUSES,
    REPOSITORY_SCAN_JOB_STATUSES,
    REPOSITORY_SCAN_TRIGGER_SOURCES,
    REPOSITORY_SNAPSHOT_STATUSES,
    REQUIRED_ACTIONS,
    SEARCH_COVERAGE_SCOPE_KINDS,
    SERVICE_HEALTH_STATUSES,
    TRACKING_ACTION_REASONS,
    TRACKING_ANOMALY_TYPES,
    TRACKING_CHANGE_TYPES,
    TRACKING_FRESHNESS_STATUSES,
    TRACKING_IMPACT_REASONS,
    TRACKING_TRUST_STATUSES,
    TRACKING_UNTRUSTED_REASONS,
    WORKSPACE_CAPABILITY_SOURCES,
  ].flatMap(Object.values),
);

async function collectFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (path === join(root, "apps/web/src/components/ui")) continue;
      files.push(...(await collectFiles(path)));
    } else if (extensions.has(extname(entry.name))) {
      files.push(path);
    }
  }

  return files;
}

const violations = [];

for (const sourceRoot of sourceRoots) {
  for (const file of await collectFiles(join(root, sourceRoot))) {
    const source = await readFile(file, "utf8");
    const sourceFile = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const isTestFile = file.endsWith(".spec.ts") || file.endsWith(".test.ts");
    if (isTestFile) continue;

    function visit(node) {
      if (
        (ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node)) &&
        canonicalValues.has(node.text) &&
        !isSvgPresentationLiteral(node)
      ) {
        if (!(
          isTestFile &&
          node.text === SERVICE_HEALTH_STATUSES.ok &&
          !file.includes(`${join("modules", "health")}`)
        )) {
          const { line } = sourceFile.getLineAndCharacterOfPosition(
            node.getStart(sourceFile),
          );
          violations.push(`${relative(root, file)}:${line + 1}: ${node.text}`);
        }
      }

      ts.forEachChild(node, visit);
    }

    visit(sourceFile);
  }
}

if (violations.length > 0) {
  console.error(
    "Canonical contract values must be referenced through @lcsp/contracts:",
  );
  for (const violation of violations) console.error(`- ${violation}`);
  process.exitCode = 1;
} else {
  console.log("Contract literal policy passed.");
}
