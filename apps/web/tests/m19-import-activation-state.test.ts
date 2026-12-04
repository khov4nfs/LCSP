import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AGENT_EXECUTION_STATES,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
  LEGAL_RULE_PREPARATION_STATES,
  type LegalRuleListItem,
} from "@lcsp/contracts/legal-rule-catalog";
import {
  ASSESSMENT_RULE_IMPORT_FILE_ISSUES,
} from "../src/features/admin/config/legal-rule-catalog.config.ts";
import {
  buildImportCheckSnapshotKey,
  buildSelectedActivationManifest,
  classifyLegalSourceProvenance,
  collectImportedCandidates,
  hasImportActivationSnapshotDrifted,
  hasWorkflowActivationSnapshotDrifted,
  LEGAL_PROVENANCE_STATES,
  parseAssessmentRuleImportBatch,
} from "../src/features/admin/utils/m19-import-activation-state.ts";

const CATALOG_ID = "11111111-1111-4111-8111-111111111111";
const SOURCE_V1 = "22222222-2222-4222-8222-222222222222";
const SOURCE_V2 = "33333333-3333-4333-8333-333333333333";
const RULE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const RULE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RESULT_A = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const RESULT_B = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function validImportText(expectedCatalogRevision = 4) {
  return JSON.stringify({
    schemaVersion: ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
    catalogVersionId: CATALOG_ID,
    expectedCatalogRevision,
    legalSourceVersionId: SOURCE_V1,
    dryRun: false,
    items: [],
    excludedItems: [],
  });
}

describe("M19 import and activation integrity state", () => {
  it("rejects duplicate filenames and duplicate file payloads while accepting distinct files", () => {
    const valid = validImportText(4);
    const other = JSON.stringify({
      schemaVersion: ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
      catalogVersionId: CATALOG_ID,
      expectedCatalogRevision: 4,
      legalSourceVersionId: SOURCE_V2,
      dryRun: false,
      items: [],
      excludedItems: [],
    });

    const dupByName = parseAssessmentRuleImportBatch(
      [
        { name: "rules.json", text: valid },
        { name: "RULES.json", text: other },
      ],
      { catalogId: CATALOG_ID, catalogRevision: 4 },
    );
    assert.equal(dupByName[0]?.ok, true);
    assert.equal(dupByName[1]?.ok, false);
    if (!dupByName[1]?.ok) {
      assert.equal(dupByName[1]?.issue, ASSESSMENT_RULE_IMPORT_FILE_ISSUES.DUPLICATE_FILE);
    }

    const dupByContent = parseAssessmentRuleImportBatch(
      [
        { name: "one.json", text: valid },
        { name: "two.json", text: valid },
      ],
      { catalogId: CATALOG_ID, catalogRevision: 4 },
    );
    assert.equal(dupByContent[1]?.ok, false);
    if (!dupByContent[1]?.ok) {
      assert.equal(dupByContent[1]?.issue, ASSESSMENT_RULE_IMPORT_FILE_ISSUES.DUPLICATE_FILE);
    }
  });

  it("changes check snapshot fingerprint whenever catalog revision, source version, files, or self-attestation diverge", () => {
    const base = {
      catalogId: CATALOG_ID,
      catalogRevision: 4,
      legalSourceVersionId: SOURCE_V1,
      documents: [{ name: "a.json", text: validImportText(4) }],
      selfAttest: false,
      selfAttestReason: "",
    };
    const keyBase = buildImportCheckSnapshotKey(base);
    assert.notEqual(
      buildImportCheckSnapshotKey({ ...base, catalogRevision: 5 }),
      keyBase,
    );
    assert.notEqual(
      buildImportCheckSnapshotKey({ ...base, legalSourceVersionId: SOURCE_V2 }),
      keyBase,
    );
    assert.notEqual(
      buildImportCheckSnapshotKey({ ...base, selfAttest: true, selfAttestReason: "Checked" }),
      keyBase,
    );
  });

  it("records exact server-committed revision instead of Math.max and separates eligible vs zero-rule candidates", () => {
    const summary = collectImportedCandidates({
      0: {
        kind: "RESULT",
        result: {
          catalogVersionId: CATALOG_ID,
          catalogRevision: 8,
          legalSourceVersionId: SOURCE_V1,
          dryRun: false,
          imported: [
            {
              ruleId: RULE_A,
              title: "Log retention",
              resultId: RESULT_A,
              revision: 2,
              assessmentRuleCount: 3,
              replayed: false,
            },
            {
              ruleId: RULE_B,
              resultId: RESULT_B,
              revision: 1,
              assessmentRuleCount: 0,
              replayed: false,
            },
          ],
          excludedItems: [],
          unmatched: [],
        },
      },
      1: {
        kind: "ERROR",
        message: "Revision conflict",
      },
    });

    assert.equal(summary.committedRevision, 8);
    assert.equal(summary.eligibleCount, 1);
    assert.equal(summary.candidates.find((item) => item.ruleId === RULE_A)?.title, "Log retention");
    assert.equal(summary.ineligibleCount, 1);

    // Explicit selection filters out zero-rule candidates even if somehow present in selected set.
    const manifest = buildSelectedActivationManifest(
      summary.candidates,
      new Set([RULE_A, RULE_B]),
    );
    assert.deepEqual(manifest.resultsManifest, [
      { ruleId: RULE_A, resultId: RESULT_A, revision: 2 },
    ]);
    assert.equal(manifest.totalAssessmentRules, 3);
  });

  it("detects live catalog/active version drift during import and workflow activation confirmations", () => {
    assert.equal(
      hasImportActivationSnapshotDrifted(
        {
          catalogId: CATALOG_ID,
          openedAtCatalogRevision: 7,
          committedCatalogRevision: 8,
          activeRuleSetVersion: "2026.10.p1",
          resultsManifest: [{ ruleId: RULE_A, resultId: RESULT_A, revision: 1 }],
          totalAssessmentRules: 3,
          idempotencyKey: "k1",
        },
        {
          catalogId: CATALOG_ID,
          catalogRevision: 9,
          activeRuleSetVersion: "2026.10.p1",
        },
      ),
      true,
    );

    const liveRules: LegalRuleListItem[] = [
      {
        id: RULE_A,
        legalRuleId: "LR-01",
        title: "Log retention",
        description: "Keep access logs",
        citationLocatorRefs: [],
        state: LEGAL_RULE_PREPARATION_STATES.PREPARED,
        ineligibleReason: null,
        lastResultId: RESULT_B, // drifted to newer result!
        lastRunId: null,
        lastResultRevision: 3,
        lastOutcome: AGENT_EXECUTION_STATES.SUCCEEDED,
        assessmentRuleCount: 2,
      },
    ];
    assert.equal(
      hasWorkflowActivationSnapshotDrifted(
        {
          catalogId: CATALOG_ID,
          expectedRevision: 8,
          activeRuleSetVersionId: SOURCE_V1,
          items: [{ ruleId: RULE_A, resultId: RESULT_A, revision: 1 }],
        },
        liveRules,
        CATALOG_ID,
        8,
        SOURCE_V1,
      ),
      true,
    );
  });

  it("treats a preview computed against a different ACTIVE version than the pinned one as drift", () => {
    const snapshot = {
      catalogId: CATALOG_ID,
      expectedRevision: 8,
      activeRuleSetVersionId: SOURCE_V1,
      items: [{ ruleId: RULE_A, resultId: RESULT_A, revision: 1 }],
    };
    const drifted = (previewActive?: string | null) =>
      hasWorkflowActivationSnapshotDrifted(snapshot, undefined, CATALOG_ID, 8, SOURCE_V1, previewActive);
    assert.equal(drifted(undefined), false, "no preview yet: nothing to compare");
    assert.equal(drifted(SOURCE_V1), false);
    assert.equal(drifted("00000000-0000-4000-8000-0000000000ff"), true);
    assert.equal(drifted(null), true, "ACTIVE disappeared since the snapshot");
  });

  it("classifies official LCSP-425 Vietnamese Cong bao documents vs synthetic/foreign document IDs", () => {
    assert.equal(
      classifyLegalSourceProvenance([
        "134-2025-QH15",
        "Luật số 71/2025/QH15",
        "142-2026-ND-CP",
      ]),
      LEGAL_PROVENANCE_STATES.OFFICIAL_CONG_BAO,
    );
    assert.equal(
      classifyLegalSourceProvenance(["134-2025-QH15", "GDPR-2016-679"]),
      LEGAL_PROVENANCE_STATES.UNVERIFIED_OR_SYNTHETIC,
    );
    assert.equal(
      classifyLegalSourceProvenance(["SYNTHETIC-TEST-DOC-01"]),
      LEGAL_PROVENANCE_STATES.UNVERIFIED_OR_SYNTHETIC,
    );
    assert.equal(classifyLegalSourceProvenance([]), LEGAL_PROVENANCE_STATES.UNKNOWN);
  });
});
