import { RULE_DECISION_CRITERION_OUTCOMES } from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_EVIDENCE_TYPES,
  type AssessmentProvenanceArtifact,
} from "@lcsp/contracts/assessment-domain";
import { LOCALES } from "@lcsp/contracts/shared";

import { getAppLocaleSnapshot } from "@/lib/locale";

import type { LegalRuleEvidenceItem } from "../types/legal-rule-output.types";
import { copy } from "./conversation-copy";

export interface FindingNarrativeContext {
  evidenceList: readonly LegalRuleEvidenceItem[];
  provenance?: AssessmentProvenanceArtifact | null;
}

const UUID_PATTERN =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu;
const EVIDENCE_WORD_BEFORE_UUID =
  /\bevidence\s+(?=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b)/giu;

/**
 * Business purpose: Strip internal "Assumption:" marker prefixes from applicability basis rationales before displaying them to customers.
 * Business rules:
 * - Removes leading "Assumption:" markers (including repeated occurrences after semicolon separators) while preserving the explanatory clause starting from "hệ thống ..." or equivalent subject.
 * - Normalizes awkward ".; " transitions created when complete sentences are concatenated.
 * Execution flow:
 * 1. Return empty string if input is empty or whitespace.
 * 2. Strip leading and semicolon-preceded "Assumption:" prefixes case-insensitively.
 * 3. Normalize ".; " sentence joins to ". ".
 * Failure cases:
 * - Non-matching text is returned trimmed without altering substantive meaning.
 * Side effects:
 * - None; pure display formatter.
 */
export function stripApplicabilityAssumptionPrefix(text: string): string {
  if (!text) return "";
  return text
    .replace(/^\s*Assumption\s*(?::|—|-)?\s*/iu, "")
    .replace(/;\s*Assumption\s*(?::|—|-)?\s*/giu, "; ")
    .replace(/\.\s*;\s*/gu, ". ")
    .trim();
}

/**
 * Business purpose: Format a single evidence item's path and line range into a compact customer-readable reference.
 * Business rules:
 * - Prefers explicit line range when startLine is present and falls back to type labels for non-file evidence.
 * Execution flow:
 * 1. Format line range suffix if startLine exists.
 * 2. Combine label prefix (`E1`, etc.) with file path or localized evidence type label.
 * Failure cases:
 * - Missing path and unknown type fall back to the label prefix or generic evidence label.
 * Side effects:
 * - None; pure helper reading active locale.
 */
function formatEvidenceReferenceLabel(
  prefix: string | null,
  item: {
    type?: string;
    path?: string | null;
    startLine?: number | null;
    endLine?: number | null;
  },
): string {
  const lineSuffix = item.startLine
    ? item.endLine && item.endLine !== item.startLine
      ? `:${item.startLine}–${item.endLine}`
      : `:${item.startLine}`
    : "";

  let detail = "";
  if (item.path) {
    detail = `${item.path}${lineSuffix}`;
  } else if (item.type === ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE) {
    detail = copy("decision.evidenceTypeInspection");
  } else if (item.type === ASSESSMENT_EVIDENCE_TYPES.HUMAN_ANSWER) {
    detail = copy("provenance.evidenceTypes.HUMAN_ANSWER");
  } else if (item.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT) {
    detail = copy("provenance.evidenceTypes.REPOSITORY_DOCUMENT");
  }

  if (prefix && detail) return `${prefix} (${detail})`;
  if (prefix) return prefix;
  if (detail) return detail;
  return copy("decision.evidenceArtifact").toLowerCase();
}

/**
 * Business purpose: Build a lookup map from internal evidence/fact UUIDs to human-readable labels for customer narratives.
 * Business rules:
 * - Numbers linked decision evidence sequentially (`E1`, `E2`, ...) so inline citations match the evidence cards in Step 3.
 * - Falls back to accepted provenance evidence and confirmed facts when a cited ID is not in the primary list.
 * Execution flow:
 * 1. Index `evidenceList` items with `E1`, `E2`, ... labels.
 * 2. Index remaining `provenance.acceptedEvidence` rows without `E`-numbers.
 * 3. Index `provenance.acceptedFacts` by factId.
 * Failure cases:
 * - Missing provenance simply leaves fallback maps empty.
 * Side effects:
 * - None; pure map builder.
 */
function buildCitationLabelMap(
  context: FindingNarrativeContext,
): Map<string, string> {
  const labels = new Map<string, string>();

  context.evidenceList.forEach((item, index) => {
    if (!item.evidenceId) return;
    const prefix = `E${index + 1}`;
    labels.set(
      item.evidenceId.toLowerCase(),
      formatEvidenceReferenceLabel(prefix, item),
    );
  });

  for (const accepted of context.provenance?.acceptedEvidence ?? []) {
    const key = accepted.evidenceId?.toLowerCase();
    if (!key || labels.has(key)) continue;
    const payload = accepted.payload as {
      path?: string;
      startLine?: number;
      endLine?: number;
    };
    labels.set(
      key,
      formatEvidenceReferenceLabel(null, {
        type: accepted.type,
        path: payload?.path ?? null,
        startLine: payload?.startLine ?? null,
        endLine: payload?.endLine ?? null,
      }),
    );
  }

  for (const fact of context.provenance?.acceptedFacts ?? []) {
    const key = fact.factId?.toLowerCase();
    if (!key || labels.has(key)) continue;
    const summary = fact.statement?.trim();
    labels.set(
      key,
      summary && summary.length <= 80
        ? summary
        : copy("provenance.factAuthorities.HUMAN_PROVIDED").toLowerCase(),
    );
  }

  return labels;
}

/**
 * Business purpose: Transform internal auditor narratives containing raw UUIDs, "span"/"snapshot" jargon, and raw outcome codes into clear customer-readable prose.
 * Business rules:
 * - Replaces every recognized evidence or fact UUID with its numbered reference and file path/lines (e.g., `E1 (.github/workflows/pr.yml:15–43)`).
 * - Masks unrecognized UUIDs so raw technical identifiers never leak into the UI.
 * - Clarifies internal runtime phrases (`Workflow snapshot`, `các span được xác minh`, `ngoài snapshot`) and raw criterion outcome enums (`MET`, `NOT_MET`, `NOT_DETERMINED`) in the active locale.
 * Execution flow:
 * 1. Build citation lookup map from linked evidence and provenance.
 * 2. Localize `"evidence <uuid>"` prefixes and substitute all UUIDs with readable references.
 * 3. Clarify technical jargon phrases and standalone criterion outcome tokens for the active locale.
 * Failure cases:
 * - Empty text returns empty string; unmapped UUIDs degrade to a localized generic evidence label.
 * Side effects:
 * - None; pure display formatter.
 */
export function formatFindingNarrative(
  text: string,
  context: FindingNarrativeContext,
): string {
  if (!text) return "";

  const locale = getAppLocaleSnapshot();
  const isVi = locale === LOCALES[1];
  const citationMap = buildCitationLabelMap(context);
  const localizedEvidencePrefix = `${copy("decision.evidence").toLowerCase()} `;
  const fallbackEvidenceLabel = copy("decision.evidenceArtifact").toLowerCase();

  // Rationale: Resolve raw evidence/fact UUIDs to numbered E-labels with file paths so readers understand what each citation refers to.
  let formatted = text
    .replace(EVIDENCE_WORD_BEFORE_UUID, localizedEvidencePrefix)
    .replace(
      UUID_PATTERN,
      (uuid) => citationMap.get(uuid.toLowerCase()) ?? fallbackEvidenceLabel,
    );

  // Rationale: Replace internal snapshot/span jargon with plain business-friendly language for the customer's locale.
  if (isVi) {
    formatted = formatted
      .replace(/Workflow snapshot/gu, "Quy trình kiểm tra tự động (workflow)")
      .replace(/workflow snapshot/giu, "quy trình kiểm tra tự động (workflow)")
      .replace(/Các span được xác minh/gu, "Các đoạn mã đã kiểm tra")
      .replace(/các span được xác minh/giu, "các đoạn mã đã kiểm tra")
      .replace(/Span được xác minh/gu, "Đoạn mã đã kiểm tra")
      .replace(/span được xác minh/giu, "đoạn mã đã kiểm tra")
      .replace(/Các span này/gu, "Các đoạn mã này")
      .replace(/các span này/giu, "các đoạn mã này")
      .replace(/\bCác span\b/gu, "Các đoạn mã")
      .replace(/\bcác span\b/giu, "các đoạn mã")
      .replace(/ngoài phạm vi snapshot/giu, "ngoài phạm vi mã nguồn được kiểm tra")
      .replace(/ngoài snapshot/giu, "ngoài mã nguồn được kiểm tra")
      .replace(/trong snapshot/giu, "trong mã nguồn được kiểm tra")
      .replace(/snapshot hiện tại/giu, "mã nguồn hiện tại")
      .replace(/(?<![./_-])\bSnapshot\b(?![./_-])/gu, "Mã nguồn được kiểm tra")
      .replace(/(?<![./_-])\bsnapshot\b(?![./_-])/gu, "mã nguồn được kiểm tra");
  } else {
    formatted = formatted
      .replace(/Workflow snapshot/gu, "CI workflow")
      .replace(/workflow snapshot/giu, "CI workflow")
      .replace(/Verified spans/gu, "Inspected code excerpts")
      .replace(/verified spans/giu, "inspected code excerpts")
      .replace(/These spans/gu, "These code excerpts")
      .replace(/these spans/giu, "these code excerpts")
      .replace(/outside the snapshot/giu, "outside the inspected codebase")
      .replace(/(?:within|in) the snapshot/giu, "in the inspected codebase")
      .replace(/(?<![./_-])\bSnapshot\b(?![./_-])/gu, "The inspected codebase")
      .replace(/(?<![./_-])\bsnapshot\b(?![./_-])/gu, "the inspected codebase");
  }

  // Rationale: Never expose raw SCREAMING_SNAKE_CASE criterion outcome tokens in customer-facing gap explanations.
  const orderedOutcomes = [
    RULE_DECISION_CRITERION_OUTCOMES.NOT_DETERMINED,
    RULE_DECISION_CRITERION_OUTCOMES.NOT_MET,
    RULE_DECISION_CRITERION_OUTCOMES.MET,
  ] as const;
  for (const token of orderedOutcomes) {
    formatted = formatted.replace(
      new RegExp(`\\b${token}\\b`, "gu"),
      copy(`decision.outcomes.${token}`),
    );
  }

  return formatted;
}
