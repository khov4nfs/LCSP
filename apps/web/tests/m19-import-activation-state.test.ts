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
  collectImportedCandidates,
  hasImportActivationSnapshotDrifted,
  hasWorkflowActivationSnapshotDrifted,
  IMPORT_PROVENANCE_STATUSES,
  isPreOpenImportActivationStale,
  parseAssessmentRuleImportBatch,
  resolveImportProvenanceStatus,
  shouldHaltSequentialImportOnRevision,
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
          preImportCatalogRevision: 7,
          openedAtCatalogRevision: 7,
          committedCatalogRevision: 8,
          activeRuleSetVersionId: SOURCE_V1,
          activeRuleSetVersion: "2026.10.p1",
          resultsManifest: [{ ruleId: RULE_A, resultId: RESULT_A, revision: 1 }],
          totalAssessmentRules: 3,
          idempotencyKey: "k1",
        },
        {
          catalogId: CATALOG_ID,
          catalogRevision: 9,
          activeRuleSetVersionId: SOURCE_V1,
        },
      ),
      true,
    );

    // Rejects concurrent revision shift even when review opened at live rev 9 after commit at rev 8.
    assert.equal(
      hasImportActivationSnapshotDrifted(
        {
          catalogId: CATALOG_ID,
          preImportCatalogRevision: 8,
          openedAtCatalogRevision: 9,
          committedCatalogRevision: 8,
          activeRuleSetVersionId: SOURCE_V1,
          activeRuleSetVersion: "2026.10.p1",
          resultsManifest: [{ ruleId: RULE_A, resultId: RESULT_A, revision: 1 }],
          totalAssessmentRules: 3,
          idempotencyKey: "k1",
        },
        {
          catalogId: CATALOG_ID,
          catalogRevision: 9,
          activeRuleSetVersionId: SOURCE_V1,
        },
      ),
      true,
    );

    // Rejects canonical activeRuleSetVersionId change even when display version is absent/matching.
    assert.equal(
      hasImportActivationSnapshotDrifted(
        {
          catalogId: CATALOG_ID,
          preImportCatalogRevision: 8,
          openedAtCatalogRevision: 8,
          committedCatalogRevision: 8,
          activeRuleSetVersionId: SOURCE_V1,
          activeRuleSetVersion: "2026.10.p1",
          resultsManifest: [{ ruleId: RULE_A, resultId: RESULT_A, revision: 1 }],
          totalAssessmentRules: 3,
          idempotencyKey: "k1",
        },
        {
          catalogId: CATALOG_ID,
          catalogRevision: 8,
          activeRuleSetVersionId: SOURCE_V2,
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
      hasImportActivationSnapshotDrifted(
        {
          catalogId: CATALOG_ID,
          preImportCatalogRevision: 8,
          openedAtCatalogRevision: 8,
          committedCatalogRevision: 8,
          activeRuleSetVersionId: SOURCE_V1,
          activeRuleSetVersion: "2026.10.p1",
          resultsManifest: [{ ruleId: RULE_A, resultId: RESULT_A, revision: 1 }],
          totalAssessmentRules: 3,
          idempotencyKey: "k1",
        },
        {
          catalogId: CATALOG_ID,
          catalogRevision: 8,
          activeRuleSetVersionId: SOURCE_V1,
          liveRules,
        },
      ),
      true,
    );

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

  it("blocks opening import activation confirmation when live catalog or rule results diverged while preserving pending refetch window", () => {
    assert.equal(
      isPreOpenImportActivationStale({
        preImportCatalogRevision: 8,
        committedCatalogRevision: 8,
        liveCatalogRevision: 9,
        resultsManifest: [{ ruleId: RULE_A, resultId: RESULT_A, revision: 1 }],
      }),
      true,
    );

    // Valid pending post-import refetch even when liveRules still shows pre-import NOT_PREPARED row.
    assert.equal(
      isPreOpenImportActivationStale({
        preImportCatalogRevision: 7,
        committedCatalogRevision: 8,
        liveCatalogRevision: 7,
        liveRules: [
          {
            id: RULE_A,
            legalRuleId: "LR-01",
            title: "Log retention",
            description: "Keep access logs",
            citationLocatorRefs: [],
            state: LEGAL_RULE_PREPARATION_STATES.NOT_PREPARED,
            ineligibleReason: null,
            lastResultId: null,
            lastRunId: null,
            lastResultRevision: null,
            lastOutcome: null,
            assessmentRuleCount: 0,
          },
        ],
        resultsManifest: [{ ruleId: RULE_A, resultId: RESULT_A, revision: 1 }],
      }),
      false,
    );

    // Diverged rule revision in liveRules blocks opening review even when catalog revision matches.
    assert.equal(
      isPreOpenImportActivationStale({
        preImportCatalogRevision: 8,
        committedCatalogRevision: 8,
        liveCatalogRevision: 8,
        liveRules: [
          {
            id: RULE_A,
            legalRuleId: "LR-01",
            title: "Log retention",
            description: "Keep access logs",
            citationLocatorRefs: [],
            state: LEGAL_RULE_PREPARATION_STATES.STALE,
            ineligibleReason: null,
            lastResultId: RESULT_A,
            lastRunId: null,
            lastResultRevision: 1,
            lastOutcome: AGENT_EXECUTION_STATES.SUCCEEDED,
            assessmentRuleCount: 2,
          },
        ],
        resultsManifest: [{ ruleId: RULE_A, resultId: RESULT_A, revision: 1 }],
      }),
      true,
    );
  });

  it("halts sequential multi-file import cleanly when server revision diverges even on portable files", () => {
    assert.equal(
      shouldHaltSequentialImportOnRevision({
        fileIndex: 1,
        checkedCatalogRevision: 4,
        runningRevision: 5,
        itemExpectedCatalogRevision: undefined,
      }),
      true,
    );
    assert.equal(
      shouldHaltSequentialImportOnRevision({
        fileIndex: 1,
        checkedCatalogRevision: 4,
        runningRevision: 4,
        itemExpectedCatalogRevision: undefined,
      }),
      false,
    );
    assert.equal(
      shouldHaltSequentialImportOnRevision({
        fileIndex: 0,
        checkedCatalogRevision: 4,
        runningRevision: 4,
        itemExpectedCatalogRevision: 3,
      }),
      true,
    );
  });

  it("keeps client provenance unverified until server dry-run/import validation completes (never trusting document number substrings)", () => {
    assert.equal(
      resolveImportProvenanceStatus({
        hasParsedReady: false,
        hasServerValidatedResult: false,
        hasServerError: false,
      }),
      IMPORT_PROVENANCE_STATUSES.NONE,
    );
    assert.equal(
      resolveImportProvenanceStatus({
        hasParsedReady: true,
        hasServerValidatedResult: false,
        hasServerError: false,
      }),
      IMPORT_PROVENANCE_STATUSES.UNVERIFIED_PENDING_SERVER,
    );
    assert.equal(
      resolveImportProvenanceStatus({
        hasParsedReady: true,
        hasServerValidatedResult: true,
        hasServerError: false,
      }),
      IMPORT_PROVENANCE_STATUSES.SERVER_VALIDATED,
    );
    assert.equal(
      resolveImportProvenanceStatus({
        hasParsedReady: true,
        hasServerValidatedResult: true,
        hasServerError: true,
      }),
      IMPORT_PROVENANCE_STATUSES.SERVER_REJECTED,
    );
  });
});
