import type {
  LegalRuleActivationRequest,
  LegalRuleListItem,
} from "@lcsp/contracts/legal-rule-catalog";
import { LEGAL_RULE_PREPARATION_STATES as RULE_STATES } from "@lcsp/contracts/legal-rule-catalog";
import { ASSESSMENT_RULE_IMPORT_FILE_ISSUES as ISSUES } from "../config/legal-rule-catalog.config";
import {
  parseAssessmentRuleImportDocument,
  type ParsedAssessmentRuleImportDocument,
} from "../schemas/assessment-rule-import-form.schema";
import type {
  AssessmentRuleImportFormValues,
  AssessmentRuleImportOutcome,
} from "../types/legal-rule-catalog.types";

type AssessmentRuleImportDocumentInput =
  AssessmentRuleImportFormValues["documents"][number];
type LegalRuleActivationResultInput =
  LegalRuleActivationRequest["results"][number];

export const IMPORT_PROVENANCE_STATUSES = {
  NONE: "NONE",
  UNVERIFIED_PENDING_SERVER: "UNVERIFIED_PENDING_SERVER",
  SERVER_VALIDATED: "SERVER_VALIDATED",
  SERVER_REJECTED: "SERVER_REJECTED",
} as const;

export type ImportProvenanceStatus =
  (typeof IMPORT_PROVENANCE_STATUSES)[keyof typeof IMPORT_PROVENANCE_STATUSES];

export interface ImportedActivationCandidate {
  ruleId: string;
  resultId: string | null;
  revision: number;
  assessmentRuleCount: number;
  replayed: boolean;
  eligible: boolean;
}

export interface ImportedCandidatesSummary {
  candidates: ImportedActivationCandidate[];
  eligibleCount: number;
  ineligibleCount: number;
  excludedCount: number;
  newRevisions: number;
  committedRevision: number | null;
}

export interface ImportActivationSnapshot {
  catalogId: string;
  preImportCatalogRevision: number;
  openedAtCatalogRevision: number;
  committedCatalogRevision: number;
  activeRuleSetVersionId: string | null;
  activeRuleSetVersion: string | null;
  resultsManifest: LegalRuleActivationResultInput[];
  totalAssessmentRules: number;
  idempotencyKey: string;
}

export interface WorkflowActivationSnapshot {
  catalogId: string;
  expectedRevision: number;
  activeRuleSetVersionId: string | null;
  items: LegalRuleActivationResultInput[];
}

/**
 * Business purpose: Parse multiple Assessment Rule JSON files and reject duplicate file names or duplicate document payloads before dry-run verification.
 *
 * Business rules:
 * - Each file must independently pass `parseAssessmentRuleImportDocument`.
 * - Duplicate file names (case-insensitive) or identical canonical document payloads are marked invalid with `DUPLICATE_FILE` so accidental duplicate uploads cannot run twice.
 *
 * Execution flow:
 * 1. Iterate selected documents in order and track seen normalized names and canonical JSON strings.
 * 2. Parse each unique document against target catalog and revision.
 * 3. Flag duplicates before dry-run requests can be submitted.
 *
 * Failure cases:
 * - Any duplicate file name or body yields `{ ok: false, issue: DUPLICATE_FILE }`.
 *
 * Side effects:
 * - Pure parser; no network or persistent state mutation.
 */
export function parseAssessmentRuleImportBatch(
  documents: readonly AssessmentRuleImportDocumentInput[],
  target: { catalogId: string; catalogRevision: number },
): ParsedAssessmentRuleImportDocument[] {
  const seenNames = new Set<string>();
  const seenPayloads = new Set<string>();

  return documents.map((document) => {
    const normalizedName = document.name.trim().toLowerCase();
    const canonicalBody = document.text.trim();
    if (seenNames.has(normalizedName) || seenPayloads.has(canonicalBody)) {
      return {
        ok: false,
        name: document.name,
        issue: ISSUES.DUPLICATE_FILE,
      };
    }
    seenNames.add(normalizedName);
    seenPayloads.add(canonicalBody);
    return parseAssessmentRuleImportDocument(document, target);
  });
}

/**
 * Business purpose: Compute a deterministic fingerprint binding an import dry-run verification to the exact live catalog, source version, files, and self-attestation inputs.
 *
 * Business rules:
 * - Any change to catalog ID, catalog revision, legal source version ID, file sequence, file text, or self-attestation invalidates earlier dry-run approval.
 *
 * Execution flow:
 * 1. Serialize pinned catalog/source fields, normalized self-attestation fields, and document entries cleanly.
 * 2. Return the canonical fingerprint string for equality checks across background polls.
 *
 * Failure cases:
 * - Pure serialization; handles nullable `legalSourceVersionId`.
 *
 * Side effects:
 * - Pure computation; no side effects.
 */
export function buildImportCheckSnapshotKey(input: {
  catalogId: string;
  catalogRevision: number;
  legalSourceVersionId: string | null | undefined;
  documents: readonly AssessmentRuleImportDocumentInput[];
  selfAttest: boolean;
  selfAttestReason: string;
}): string {
  return JSON.stringify({
    catalogId: input.catalogId,
    catalogRevision: input.catalogRevision,
    legalSourceVersionId: input.legalSourceVersionId ?? null,
    selfAttest: input.selfAttest,
    selfAttestReason: input.selfAttestReason.trim(),
    documents: input.documents.map((doc) => ({
      name: doc.name,
      text: doc.text,
    })),
  });
}

/**
 * Business purpose: Aggregate committed non-dry-run import outcomes into an explicit selectable candidate list with exact server-committed revision tracking.
 *
 * Business rules:
 * - Never fabricates a revision with `Math.max`; records the exact latest `catalogRevision` returned by committed non-dry-run server responses.
 * - Preserves both eligible entries (`resultId` present and `assessmentRuleCount > 0`) and ineligible entries (`0 assessment rules` or null `resultId`) so Admins see why ineligible items cannot be activated.
 * - Callers keep selection explicitly empty until the Admin checks eligible items or uses Select all eligible.
 *
 * Execution flow:
 * 1. Walk outcomes in numeric index order, ignoring errors and dry-run previews.
 * 2. Track committed server `catalogRevision`, new revisions count, excluded count, and deduplicated per-rule candidates.
 * 3. Compute eligible and ineligible counts accurately.
 *
 * Failure cases:
 * - Outcomes containing only errors or dry runs yield empty candidates and `committedRevision: null`.
 *
 * Side effects:
 * - Pure aggregation; no mutations.
 */
export function collectImportedCandidates(
  outcomes: Record<number, AssessmentRuleImportOutcome>,
): ImportedCandidatesSummary {
  const byRule = new Map<string, ImportedActivationCandidate>();
  let excludedCount = 0;
  let newRevisions = 0;
  let committedRevision: number | null = null;

  const orderedIndexes = Object.keys(outcomes)
    .map((key) => Number(key))
    .filter((key) => Number.isFinite(key))
    .sort((a, b) => a - b);

  for (const index of orderedIndexes) {
    const outcome = outcomes[index];
    if (!outcome || outcome.kind !== "RESULT" || outcome.result.dryRun) {
      continue;
    }
    committedRevision = outcome.result.catalogRevision;
    excludedCount += outcome.result.excludedItems.length;
    for (const entry of outcome.result.imported) {
      if (!entry.replayed) newRevisions += 1;
      const eligible = Boolean(
        entry.resultId && entry.assessmentRuleCount > 0,
      );
      byRule.set(entry.ruleId, {
        ruleId: entry.ruleId,
        resultId: entry.resultId,
        revision: entry.revision,
        assessmentRuleCount: entry.assessmentRuleCount,
        replayed: entry.replayed,
        eligible,
      });
    }
  }

  const candidates = [...byRule.values()];
  const eligibleCount = candidates.filter((item) => item.eligible).length;
  return {
    candidates,
    eligibleCount,
    ineligibleCount: candidates.length - eligibleCount,
    excludedCount,
    newRevisions,
    committedRevision,
  };
}

/**
 * Business purpose: Build an activation payload containing strictly the Admin-selected eligible imported rule results.
 *
 * Business rules:
 * - Ineligible entries or entries missing `resultId` are never included even if present in `selectedRuleIds`.
 * - Total assessment rule count reflects strictly the selected subset.
 *
 * Execution flow:
 * 1. Filter `candidates` for eligible selected rules with persisted `resultId`.
 * 2. Map to `LegalRuleActivationResultInput` items and sum `assessmentRuleCount`.
 *
 * Failure cases:
 * - Empty or invalid selections produce an empty `resultsManifest` and `totalAssessmentRules: 0`.
 *
 * Side effects:
 * - Pure projection; no side effects.
 */
export function buildSelectedActivationManifest(
  candidates: readonly ImportedActivationCandidate[],
  selectedRuleIds: ReadonlySet<string>,
): {
  resultsManifest: LegalRuleActivationResultInput[];
  totalAssessmentRules: number;
} {
  const chosen = candidates.filter(
    (item) =>
      item.eligible && item.resultId !== null && selectedRuleIds.has(item.ruleId),
  );
  return {
    resultsManifest: chosen.map((item) => ({
      ruleId: item.ruleId,
      resultId: item.resultId!,
      revision: item.revision,
    })),
    totalAssessmentRules: chosen.reduce(
      (sum, item) => sum + item.assessmentRuleCount,
      0,
    ),
  };
}

/**
 * Business purpose: Determine whether sequential multi-file import must halt before sending document `index` due to revision divergence.
 *
 * Business rules:
 * - Never rewrites `expectedCatalogRevision` locally when `runningRevision` diverges.
 * - Any explicit `expectedCatalogRevision` differing from `runningRevision` fails immediately.
 * - After the first file commits (`index > 0`), any shift in server `runningRevision` away from the dry-run `checkedCatalogRevision` halts remaining files (even portable files without `expectedCatalogRevision`) so Admin must re-verify against the updated catalog state.
 *
 * Execution flow:
 * 1. Check whether `itemExpectedCatalogRevision` conflicts with `runningRevision`.
 * 2. For subsequent files (`index > 0`), verify `runningRevision` still equals `checkedCatalogRevision`.
 *
 * Failure cases:
 * - Returns true to trigger clean `PARTIAL` / pre-flight halt without issuing further write requests.
 *
 * Side effects:
 * - Pure revision-safety predicate; no side effects.
 */
export function shouldHaltSequentialImportOnRevision(input: {
  fileIndex: number;
  checkedCatalogRevision: number;
  runningRevision: number;
  itemExpectedCatalogRevision?: number;
}): boolean {
  if (
    input.itemExpectedCatalogRevision !== undefined &&
    input.itemExpectedCatalogRevision !== input.runningRevision
  ) {
    return true;
  }
  if (
    input.fileIndex > 0 &&
    input.runningRevision !== input.checkedCatalogRevision
  ) {
    return true;
  }
  return false;
}

/**
 * Business purpose: Check whether live catalog or selected rule results became stale after import committed and before opening activation confirmation.
 *
 * Business rules:
 * - Blocks opening confirmation if `committedRevision` is missing or if live `catalogRevision` advanced past `committedCatalogRevision`.
 * - Allows a pending post-import refetch window only while `liveCatalogRevision === preImportCatalogRevision && preImportCatalogRevision <= committedCatalogRevision`.
 * - Revalidates visible live rows in `liveRules` so regenerated, reset, failed, or zero-rule items block opening confirmation immediately.
 *
 * Execution flow:
 * 1. Verify `committedCatalogRevision !== null`.
 * 2. Compare `liveCatalogRevision` against `committedCatalogRevision` and `preImportCatalogRevision`.
 * 3. Cross-check visible rows in `liveRules` against every selected entry in `resultsManifest`.
 *
 * Failure cases:
 * - Any conflict or live rule divergence returns true so activation confirmation cannot open.
 *
 * Side effects:
 * - Pure predicate; no side effects.
 */
/**
 * Business purpose: Detect whether live catalog rows genuinely invalidated or superseded any imported candidate result in `resultsManifest`.
 *
 * Business rules:
 * - Cached pre-import rows (`lastResultId === null` or `lastResultRevision < item.revision`) reflect an older catalog read that has not yet refetched the newly imported result, so they must not falsely block activation.
 * - Any row at `lastResultRevision > item.revision` OR matching `item.revision` with mismatched `lastResultId`, non-`PREPARED` state, or zero Assessment Rules proves live state diverged and blocks activation.
 *
 * Execution flow:
 * 1. Index visible `liveRules` by canonical rule ID.
 * 2. Ignore rules absent from the current page or still holding a pre-import revision (`< item.revision` / null result).
 * 3. Return true whenever a rule has moved past `item.revision` or its current revision is degraded/mismatched.
 *
 * Failure cases:
 * - Undefined `liveRules` returns false cleanly.
 *
 * Side effects:
 * - Pure predicate; no side effects.
 */
function hasImportedManifestRowDiverged(
  liveRules: readonly LegalRuleListItem[] | undefined,
  resultsManifest: readonly LegalRuleActivationResultInput[],
): boolean {
  if (!liveRules) return false;
  const byId = new Map(liveRules.map((item) => [item.id, item]));
  for (const item of resultsManifest) {
    const liveRow = byId.get(item.ruleId);
    if (!liveRow) continue;
    if (liveRow.lastResultId === null || liveRow.lastResultRevision === null) {
      continue;
    }
    if (liveRow.lastResultRevision < item.revision) {
      continue;
    }
    if (
      liveRow.lastResultRevision > item.revision ||
      liveRow.state !== RULE_STATES.PREPARED ||
      liveRow.assessmentRuleCount <= 0 ||
      liveRow.lastResultId !== item.resultId
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Business purpose: Check whether live catalog or selected rule results became stale after import committed and before opening activation confirmation.
 *
 * Business rules:
 * - Blocks opening confirmation if `committedCatalogRevision` is missing or live `catalogRevision` moved past `committedCatalogRevision`.
 * - Allows a pending post-import refetch window only while `liveCatalogRevision === preImportCatalogRevision && preImportCatalogRevision <= committedCatalogRevision`.
 * - Delegates live row divergence verification to `hasImportedManifestRowDiverged`.
 *
 * Execution flow:
 * 1. Verify `committedCatalogRevision !== null`.
 * 2. Compare `liveCatalogRevision` against `committedCatalogRevision` and `preImportCatalogRevision`.
 * 3. Cross-check visible rows in `liveRules` against every selected entry in `resultsManifest`.
 *
 * Failure cases:
 * - Any conflict or live rule divergence returns true so activation confirmation cannot open.
 *
 * Side effects:
 * - Pure predicate; no side effects.
 */
export function isPreOpenImportActivationStale(input: {
  preImportCatalogRevision: number;
  committedCatalogRevision: number | null;
  liveCatalogRevision: number;
  liveRules?: readonly LegalRuleListItem[];
  resultsManifest: readonly LegalRuleActivationResultInput[];
}): boolean {
  if (input.committedCatalogRevision === null) return true;
  if (input.liveCatalogRevision > input.committedCatalogRevision) {
    return true;
  }
  if (
    input.liveCatalogRevision !== input.committedCatalogRevision &&
    input.liveCatalogRevision !== input.preImportCatalogRevision
  ) {
    return true;
  }
  return hasImportedManifestRowDiverged(input.liveRules, input.resultsManifest);
}

/**
 * Business purpose: Detect whether live catalog, Rule Set identity, or selected rule results drifted around or after opening import activation confirmation.
 *
 * Business rules:
 * - Uses canonical `activeRuleSetVersionId` identity instead of display labels alone.
 * - Rejects cases where `openedAtCatalogRevision` already exceeded `committedCatalogRevision` (e.g., concurrent mutation happened between import commit and modal open) as well as live `catalogRevision > committedCatalogRevision`.
 * - Revalidates visible `liveRules` rows via `hasImportedManifestRowDiverged` without false-positiving on cached pre-import `NOT_PREPARED` reads.
 *
 * Execution flow:
 * 1. Compare `catalogId` and canonical `activeRuleSetVersionId`.
 * 2. Check revision consistency across `preImportCatalogRevision`, `openedAtCatalogRevision`, `committedCatalogRevision`, and `live.catalogRevision`.
 * 3. Inspect any visible `liveRules` entries matching `snapshot.resultsManifest`.
 *
 * Failure cases:
 * - Pure comparison; any mismatch returns true.
 *
 * Side effects:
 * - Pure predicate; no side effects.
 */
export function hasImportActivationSnapshotDrifted(
  snapshot: ImportActivationSnapshot | null,
  live: {
    catalogId: string;
    catalogRevision: number;
    activeRuleSetVersionId: string | null;
    liveRules?: readonly LegalRuleListItem[];
  },
): boolean {
  if (!snapshot) return false;
  if (live.catalogId !== snapshot.catalogId) return true;
  if (live.activeRuleSetVersionId !== snapshot.activeRuleSetVersionId) {
    return true;
  }
  if (snapshot.openedAtCatalogRevision > snapshot.committedCatalogRevision) {
    return true;
  }
  if (
    snapshot.openedAtCatalogRevision !== snapshot.committedCatalogRevision &&
    snapshot.openedAtCatalogRevision !== snapshot.preImportCatalogRevision
  ) {
    return true;
  }
  if (live.catalogRevision > snapshot.committedCatalogRevision) {
    return true;
  }
  if (
    live.catalogRevision !== snapshot.openedAtCatalogRevision &&
    live.catalogRevision !== snapshot.committedCatalogRevision
  ) {
    return true;
  }
  return hasImportedManifestRowDiverged(
    live.liveRules,
    snapshot.resultsManifest,
  );
}

/**
 * Business purpose: Detect whether catalog revision, active Rule Set version, or selected rule results changed while confirming activation from the catalog workflow.
 *
 * Business rules:
 * - Pinned activation confirmation must match live `catalogId`, `catalogRevision`, `activeRuleSetVersionId`, and every selected row's `lastResultId`, `lastResultRevision`, positive rule count, and `PREPARED` state.
 *
 * Execution flow:
 * 1. Compare live catalog ID, catalog revision, and active Rule Set version ID to the pinned snapshot.
 * 2. For any row still visible in `liveRules`, verify `state === PREPARED`, `assessmentRuleCount > 0`, and matching result identity/revision.
 *
 * Failure cases:
 * - Any divergence returns true so confirmation is disabled until the Admin re-opens activation review.
 *
 * Side effects:
 * - Pure comparison; no side effects.
 */
export function hasWorkflowActivationSnapshotDrifted(
  snapshot: WorkflowActivationSnapshot | null,
  liveRules: readonly LegalRuleListItem[] | undefined,
  liveCatalogId: string,
  liveCatalogRevision: number | undefined,
  liveActiveRuleSetVersionId: string | null,
): boolean {
  if (!snapshot) return false;
  if (liveCatalogId !== snapshot.catalogId) return true;
  if (
    liveCatalogRevision !== undefined &&
    liveCatalogRevision !== snapshot.expectedRevision
  ) {
    return true;
  }
  if (liveActiveRuleSetVersionId !== snapshot.activeRuleSetVersionId) {
    return true;
  }
  if (!liveRules) return false;
  const byId = new Map(liveRules.map((item) => [item.id, item]));
  for (const item of snapshot.items) {
    const liveRow = byId.get(item.ruleId);
    if (!liveRow) continue;
    if (
      liveRow.state !== RULE_STATES.PREPARED ||
      liveRow.assessmentRuleCount <= 0 ||
      liveRow.lastResultId !== item.resultId ||
      liveRow.lastResultRevision !== item.revision
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Business purpose: Report honest server-validation provenance status for imported JSON rules without guessing official Công báo authenticity from client strings.
 *
 * Business rules:
 * - Client-side document numbers (`134-2025-QH15`, `FAKE-142-2026-ND-CP`, etc.) NEVER establish official Công báo verification; backend SHA-256 & source URL admission checks remain authoritative.
 * - Pre-check / pre-import files return `UNVERIFIED_PENDING_SERVER` until a server dry-run or import validates them cleanly.
 *
 * Execution flow:
 * 1. Return `NONE` when no valid parsed files exist.
 * 2. Return `SERVER_REJECTED` if any server dry-run or import error occurred.
 * 3. Return `SERVER_VALIDATED` when fresh dry-run passed or files imported without errors; otherwise return `UNVERIFIED_PENDING_SERVER`.
 *
 * Failure cases:
 * - Stale or unverified inputs always surface `UNVERIFIED_PENDING_SERVER` or `SERVER_REJECTED`, never a synthetic official green badge.
 *
 * Side effects:
 * - Pure provenance projection; no network requests or mutations.
 */
export function resolveImportProvenanceStatus(input: {
  hasParsedReady: boolean;
  hasServerValidatedResult: boolean;
  hasServerError: boolean;
}): ImportProvenanceStatus {
  if (!input.hasParsedReady) {
    return IMPORT_PROVENANCE_STATUSES.NONE;
  }
  if (input.hasServerError) {
    return IMPORT_PROVENANCE_STATUSES.SERVER_REJECTED;
  }
  if (input.hasServerValidatedResult) {
    return IMPORT_PROVENANCE_STATUSES.SERVER_VALIDATED;
  }
  return IMPORT_PROVENANCE_STATUSES.UNVERIFIED_PENDING_SERVER;
}
