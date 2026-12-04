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

/**
 * Approved Vietnamese Công báo corpus numbers synchronized with
 * `apps/api/src/modules/legal-source/domain/official-legal-authority.ts`.
 */
export const OFFICIAL_VN_CONG_BAO_DOCUMENT_NUMBERS = [
  "134-2025-QH15",
  "71-2025-QH15",
  "142-2026-ND-CP",
  "33-2026-QD-TTg",
  "05-2026-TT-BKHCN",
  "1671-QD-TTg",
  "91-2025-QH15",
  "356-2025-ND-CP",
  "116-2025-QH15",
] as const;

export const LEGAL_PROVENANCE_STATES = {
  OFFICIAL_CONG_BAO: "OFFICIAL_CONG_BAO",
  UNVERIFIED_OR_SYNTHETIC: "UNVERIFIED_OR_SYNTHETIC",
  UNKNOWN: "UNKNOWN",
} as const;

export type LegalProvenanceState =
  (typeof LEGAL_PROVENANCE_STATES)[keyof typeof LEGAL_PROVENANCE_STATES];

export interface ImportedActivationCandidate {
  ruleId: string;
  title?: string;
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
  openedAtCatalogRevision: number;
  committedCatalogRevision: number;
  activeRuleSetVersion: string | null;
  resultsManifest: LegalRuleActivationResultInput[];
  totalAssessmentRules: number;
  idempotencyKey: string;
}

export interface WorkflowActivationSnapshot {
  catalogId: string;
  // Omitted for an activation intentionally reviewed across the whole catalog.
  documentId?: string;
  expectedRevision: number;
  activeRuleSetVersionId: string | null;
  items: LegalRuleActivationResultInput[];
}

/**
 * Business purpose: Normalize legal document identifiers or citation strings for canonical matching against Công báo corpus document numbers.
 *
 * Business rules:
 * - Uppercases text and collapses spaces, slashes, and underscores into single hyphens so `134/2025/QH15` and `134-2025-QH15` normalize identically.
 *
 * Execution flow:
 * 1. Trim whitespace and convert to uppercase.
 * 2. Replace contiguous separators with hyphens.
 *
 * Failure cases:
 * - Empty input returns empty string cleanly.
 *
 * Side effects:
 * - Pure string transformation; no side effects.
 */
function normalizeLegalDocumentToken(value: string): string {
  return value.trim().toUpperCase().replace(/[\s/_]+/g, "-");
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
        ...(entry.title ? { title: entry.title } : {}),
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
 * Business purpose: Detect whether live catalog or Rule Set state drifted after the Admin opened import activation confirmation.
 *
 * Business rules:
 * - Changing `catalogId`, changing `activeRuleSetVersion`, or advancing `catalogRevision` past the committed import revision invalidates confirmation.
 *
 * Execution flow:
 * 1. Compare pinned snapshot fields against live props.
 * 2. Return true when any mismatch indicates concurrent background mutation.
 *
 * Failure cases:
 * - Pure comparison; never throws.
 *
 * Side effects:
 * - Pure predicate; no side effects.
 */
export function hasImportActivationSnapshotDrifted(
  snapshot: ImportActivationSnapshot | null,
  live: {
    catalogId: string;
    catalogRevision: number;
    activeRuleSetVersion: string | null;
  },
): boolean {
  if (!snapshot) return false;
  if (live.catalogId !== snapshot.catalogId) return true;
  if (live.activeRuleSetVersion !== snapshot.activeRuleSetVersion) return true;
  if (
    live.catalogRevision !== snapshot.openedAtCatalogRevision &&
    live.catalogRevision !== snapshot.committedCatalogRevision
  ) {
    return true;
  }
  return false;
}

/**
 * Business purpose: Detect whether catalog revision, active Rule Set version, or selected rule results changed while confirming activation from the catalog workflow.
 *
 * Business rules:
 * - Pinned activation confirmation must match live `catalogId`, `catalogRevision`, `activeRuleSetVersionId`, and every selected row's `lastResultId`, `lastResultRevision`, positive rule count, and `PREPARED` state.
 * - Once the server change preview has loaded, the ACTIVE version it was computed against must also equal the pinned one; otherwise the Admin reviewed removals against an out-of-date baseline.
 *
 * Execution flow:
 * 1. Compare live catalog ID, catalog revision, and active Rule Set version ID to the pinned snapshot, then the previewed ACTIVE version when a preview exists.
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
  previewActiveRuleSetVersionId?: string | null,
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
  // undefined means no preview has loaded yet, so there is nothing to compare.
  if (
    previewActiveRuleSetVersionId !== undefined &&
    previewActiveRuleSetVersionId !== snapshot.activeRuleSetVersionId
  ) {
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
 * Business purpose: Classify document identifiers in imported rules against the official LCSP-425 Vietnamese Công báo normative corpus.
 *
 * Business rules:
 * - Empty inputs return `UNKNOWN`.
 * - Every supplied document identifier must normalize to one of `OFFICIAL_VN_CONG_BAO_DOCUMENT_NUMBERS` to classify as `OFFICIAL_CONG_BAO`.
 * - Any unrecognized or synthetic/foreign identifier yields `UNVERIFIED_OR_SYNTHETIC`.
 *
 * Execution flow:
 * 1. Filter non-blank identifiers.
 * 2. Check whether every identifier matches an approved Công báo token.
 *
 * Failure cases:
 * - Blank list yields `UNKNOWN`; partial match yields `UNVERIFIED_OR_SYNTHETIC`.
 *
 * Side effects:
 * - Pure classification; backend official corpus validation stays authoritative.
 */
export function classifyLegalSourceProvenance(
  documentIds: readonly string[],
): LegalProvenanceState {
  const tokens = documentIds
    .map(normalizeLegalDocumentToken)
    .filter((token) => token.length > 0);
  if (tokens.length === 0) {
    return LEGAL_PROVENANCE_STATES.UNKNOWN;
  }
  const allMatchOfficial = tokens.every((token) =>
    OFFICIAL_VN_CONG_BAO_DOCUMENT_NUMBERS.some((official) =>
      token.includes(official),
    ),
  );
  return allMatchOfficial
    ? LEGAL_PROVENANCE_STATES.OFFICIAL_CONG_BAO
    : LEGAL_PROVENANCE_STATES.UNVERIFIED_OR_SYNTHETIC;
}
