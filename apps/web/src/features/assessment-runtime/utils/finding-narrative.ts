import {
  RULE_DECISION_CRITERION_OUTCOMES,
  RULE_DECISION_REFERENCE_TYPES,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_EVIDENCE_TYPES,
  type AssessmentProvenanceArtifact,
} from "@lcsp/contracts/assessment-domain";
import { LOCALES } from "@lcsp/contracts/shared";

import { getAppLocaleSnapshot } from "@/lib/locale";

import type { LegalRuleEvidenceItem } from "../types/legal-rule-output.types";
import { copy } from "./conversation-copy";
import {
  buildEvidenceSourceLink,
  resolveSourceContextForEvidence,
  type LiveEvidenceSourceContext,
} from "./repository-source-context";

export interface FindingNarrativeContext {
  evidenceList: readonly LegalRuleEvidenceItem[];
  provenance?: AssessmentProvenanceArtifact | null;
  sourceContext?: LiveEvidenceSourceContext | null;
  sourceContextsByKey?: ReadonlyMap<string, LiveEvidenceSourceContext> | null;
}

/**
 * Business purpose: Keep the finding explanation readable when an agent copies citation metadata into its prose.
 * Business rules:
 * - Remove only a trailing serialized references field containing typed references. Inline citations remain meaningful.
 * Execution flow:
 * 1. Locate the boundary between the quoted rationale and the trailing references field.
 * 2. Validate the suffix as an array of evidence or fact references before removing it.
 * Failure cases:
 * - Unrecognized or malformed suffixes preserve the original wording.
 * Side effects:
 * - Pure display transformation. Authoritative evidence links and stored decisions are preserved.
 */
export function stripSerializedFindingReferences(text: string): string {
  const boundary = /",\s*"references"\s*:\s*(?=\[)/u.exec(text);
  if (!boundary) return text;

  try {
    // Parse the copied array so a discussion of references in normal prose stays visible.
    const references: unknown = JSON.parse(
      text
        .slice(boundary.index + boundary[0].length)
        .trim()
        .replace(/\s*\}$/u, ""),
    );
    if (
      Array.isArray(references) &&
      references.every(
        (reference) =>
          typeof reference?.id === "string" &&
          (reference.type ===
            RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE ||
            reference.type === RULE_DECISION_REFERENCE_TYPES.CONFIRMED_FACT),
      )
    ) {
      return text.slice(0, boundary.index).trimEnd();
    }
  } catch {
    // If the suffix is not structured metadata, keep the original explanation.
  }
  return text;
}

export type FindingNarrativeSegment =
  | { kind: "text"; value: string }
  | {
      kind: "evidence";
      evidenceId: string;
      label: string;
      href: string | null;
    };

interface ResolvedCitationEntry {
  evidenceId: string;
  label: string;
  href: string | null;
  prefix: string | null;
  path: string | null;
  isFact?: boolean;
}

const UUID_PATTERN =
  /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/giu;
const EVIDENCE_WORD_BEFORE_UUID =
  /\bevidence\s+(?=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b)/giu;

/**
 * Business purpose: Escape special regex characters in repository file paths before scanning narrative text.
 * Business rules:
 * - Preserves literal path characters without altering path segments or line markers.
 * Execution flow:
 * 1. Escape regex metacharacters in the supplied string.
 * Failure cases:
 * - Empty input returns an empty string without throwing.
 * Side effects:
 * - None; pure string utility.
 */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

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
 * Business purpose: Build a lookup map from internal evidence/fact UUIDs to human-readable labels and validated repository links.
 * Business rules:
 * - Numbers linked decision evidence sequentially (`E1`, `E2`, ...) so inline citations match the evidence cards in Step 3.
 * - Resolves each item's repository link through `resolveSourceContextForEvidence` and `buildEvidenceSourceLink` so multi-repo and single-repo runs link accurately and fail closed when provenance is incomplete.
 * Execution flow:
 * 1. Index `evidenceList` items with `E1`, `E2`, ... labels and validated `href`.
 * 2. Index remaining `provenance.acceptedEvidence` rows without `E`-numbers.
 * 3. Index `provenance.acceptedFacts` by factId.
 * Failure cases:
 * - Missing provenance or repository setup leaves `href` as null without fabricating links.
 * Side effects:
 * - None; pure map builder.
 */
function buildCitationEntryMap(
  context: FindingNarrativeContext,
): Map<string, ResolvedCitationEntry> {
  const entries = new Map<string, ResolvedCitationEntry>();

  context.evidenceList.forEach((item, index) => {
    if (!item.evidenceId) return;
    const prefix = `E${index + 1}`;
    const itemContext = resolveSourceContextForEvidence({
      repositoryKey: item.repositoryKey,
      primarySourceContext: context.sourceContext,
      sourceContextsByKey: context.sourceContextsByKey,
    });
    entries.set(item.evidenceId.toLowerCase(), {
      evidenceId: item.evidenceId,
      prefix,
      path: item.path,
      label: formatEvidenceReferenceLabel(prefix, item),
      href: buildEvidenceSourceLink(item, itemContext),
    });
  });

  for (const accepted of context.provenance?.acceptedEvidence ?? []) {
    const key = accepted.evidenceId?.toLowerCase();
    if (!key || entries.has(key)) continue;
    const payload = accepted.payload as {
      path?: string;
      startLine?: number;
      endLine?: number;
    };
    const itemContext = resolveSourceContextForEvidence({
      repositoryKey: accepted.repositoryKey ?? null,
      primarySourceContext: context.sourceContext,
      sourceContextsByKey: context.sourceContextsByKey,
    });
    const path = payload?.path ?? null;
    entries.set(key, {
      evidenceId: accepted.evidenceId,
      prefix: null,
      path,
      label: formatEvidenceReferenceLabel(null, {
        type: accepted.type,
        path,
        startLine: payload?.startLine ?? null,
        endLine: payload?.endLine ?? null,
      }),
      href: buildEvidenceSourceLink(
        {
          type: accepted.type,
          path,
          startLine: payload?.startLine ?? null,
          endLine: payload?.endLine ?? null,
          repositoryCommit: accepted.repositoryCommit,
        },
        itemContext,
      ),
    });
  }

  for (const fact of context.provenance?.acceptedFacts ?? []) {
    const key = fact.factId?.toLowerCase();
    if (!key || entries.has(key)) continue;
    const summary = fact.statement?.trim();
    entries.set(key, {
      evidenceId: fact.factId,
      prefix: null,
      path: null,
      isFact: true,
      label:
        summary && summary.length <= 80
          ? summary
          : copy("provenance.factAuthorities.HUMAN_PROVIDED").toLowerCase(),
      href: null,
    });
  }

  return entries;
}

/**
 * Business purpose: Clarify internal snapshot/span jargon and raw criterion outcome enums inside plain-text segments.
 * Business rules:
 * - Preserves UUIDs and path citations while translating internal runtime terminology into plain customer language.
 * Execution flow:
 * 1. Replace locale-specific `Workflow snapshot`, `span`, and `snapshot` phrases.
 * 2. Replace standalone `NOT_DETERMINED`, `NOT_MET`, and `MET` enums using `@lcsp/i18n` labels.
 * Failure cases:
 * - Empty text returns empty string.
 * Side effects:
 * - None; pure string formatter.
 */
function clarifyInternalProse(text: string): string {
  if (!text) return "";
  const isVi = getAppLocaleSnapshot() === LOCALES[1];

  let formatted = text;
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

/**
 * Business purpose: Link inline `E1 (path:lines)` or plain `path:lines` references inside prose segments to their matching evidence items.
 * Business rules:
 * - Matches only paths belonging to accepted evidence items in `entries` (length >= 4 with `/` or `.`) so ordinary words are never mislinked.
 * - Matches longest paths first and preserves exact surrounding punctuation.
 * Execution flow:
 * 1. Collect unique path-bearing evidence entries ordered by descending path length.
 * 2. Build a bounded alternation pattern matching either `E<n> (<path>[:lines])` or bare `<path>[:lines]`.
 * 3. Split the text segment into alternating text and evidence segments.
 * Failure cases:
 * - When no path-bearing evidence exists or nothing matches, returns the original text as a single segment.
 * Side effects:
 * - None; pure tokenizer.
 */
function splitInlinePathCitations(
  text: string,
  entries: ReadonlyMap<string, ResolvedCitationEntry>,
): FindingNarrativeSegment[] {
  if (!text) return [];
  const pathCandidates = [...entries.values()]
    .filter(
      (entry): entry is ResolvedCitationEntry & { path: string } =>
        Boolean(entry.path) &&
        entry.path!.length >= 4 &&
        (entry.path!.includes("/") || entry.path!.includes(".")),
    )
    .sort((a, b) => b.path.length - a.path.length);

  if (pathCandidates.length === 0) {
    return [{ kind: "text", value: text }];
  }

  const byPath = new Map<string, ResolvedCitationEntry>();
  for (const candidate of pathCandidates) {
    if (!byPath.has(candidate.path)) {
      byPath.set(candidate.path, candidate);
    }
  }
  const byPrefixAndPath = new Map<string, ResolvedCitationEntry>();
  for (const candidate of pathCandidates) {
    if (candidate.prefix) {
      byPrefixAndPath.set(`${candidate.prefix}|${candidate.path}`, candidate);
    }
  }

  const escapedPaths = [...byPath.keys()].map(escapeRegExp).join("|");
  // Match either `E1 (.github/workflows/pr.yml:15–43)` or bare `.github/workflows/pr.yml[:15-43]`.
  const pattern = new RegExp(
    `(?:\\b(E\\d+)\\s*\\((${escapedPaths})(?::\\d+(?:[-–]\\d+)?)?\\)|(?<![A-Za-z0-9_./-])(${escapedPaths})(?::\\d+(?:[-–]\\d+)?)?(?![A-Za-z0-9_./-]))`,
    "gu",
  );

  const segments: FindingNarrativeSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) {
      segments.push({ kind: "text", value: text.slice(cursor, index) });
    }
    const prefix = match[1] ?? null;
    const matchedPath = match[2] ?? match[3] ?? "";
    const resolved =
      (prefix ? byPrefixAndPath.get(`${prefix}|${matchedPath}`) : undefined) ??
      byPath.get(matchedPath);
    if (resolved) {
      segments.push({
        kind: "evidence",
        evidenceId: resolved.evidenceId,
        label: match[0],
        href: resolved.href,
      });
    } else {
      segments.push({ kind: "text", value: match[0] });
    }
    cursor = index + match[0].length;
  }

  if (cursor < text.length) {
    segments.push({ kind: "text", value: text.slice(cursor) });
  }
  return segments;
}

/**
 * Business purpose: Parse customer-facing finding narratives into structured text and clickable evidence segments across all assessment runs.
 * Business rules:
 * - Resolves every recognized evidence/fact UUID to its numbered `E1`/`E2` label and validated repository hyperlink when provenance agrees.
 * - Also links inline `E1 (path:lines)` or `path:lines` references written directly by future runs without raw UUIDs.
 * - Masks unrecognized UUIDs so raw technical identifiers never leak into customer UI.
 * Execution flow:
 * 1. Build the citation entry map from `evidenceList`, `provenance`, and validated repository setup contexts.
 * 2. Localize `"evidence <uuid>"` prefixes and tokenize on UUID boundaries.
 * 3. Clarify opaque jargon in text segments and link inline path citations.
 * Failure cases:
 * - Empty text returns `[]`; incomplete repository provenance leaves `href: null` without inventing URLs.
 * Side effects:
 * - None; pure display formatter.
 */
export function formatFindingNarrativeParts(
  text: string,
  context: FindingNarrativeContext,
): FindingNarrativeSegment[] {
  if (!text) return [];

  const citationMap = buildCitationEntryMap(context);
  const localizedEvidencePrefix = `${copy("decision.evidence").toLowerCase()} `;
  const fallbackEvidenceLabel = copy("decision.evidenceArtifact").toLowerCase();
  const normalized = text.replace(
    EVIDENCE_WORD_BEFORE_UUID,
    localizedEvidencePrefix,
  );

  const uuidSegments: FindingNarrativeSegment[] = [];
  let cursor = 0;

  // Rationale: Split on raw UUIDs first so resolved E-citations retain exact ID and href metadata without double-processing.
  for (const match of normalized.matchAll(UUID_PATTERN)) {
    const index = match.index ?? 0;
    if (index > cursor) {
      const prose = clarifyInternalProse(normalized.slice(cursor, index));
      uuidSegments.push(...splitInlinePathCitations(prose, citationMap));
    }
    const uuid = match[1].toLowerCase();
    const resolved = citationMap.get(uuid);
    if (resolved && !resolved.isFact) {
      uuidSegments.push({
        kind: "evidence",
        evidenceId: resolved.evidenceId,
        label: resolved.label,
        href: resolved.href,
      });
    } else if (resolved?.isFact) {
      uuidSegments.push({ kind: "text", value: resolved.label });
    } else {
      uuidSegments.push({ kind: "text", value: fallbackEvidenceLabel });
    }
    cursor = index + match[0].length;
  }

  if (cursor < normalized.length) {
    const prose = clarifyInternalProse(normalized.slice(cursor));
    uuidSegments.push(...splitInlinePathCitations(prose, citationMap));
  }

  return uuidSegments;
}

/**
 * Business purpose: Transform internal auditor narratives containing raw UUIDs, "span"/"snapshot" jargon, and raw outcome codes into clear customer-readable text.
 * Business rules:
 * - Delegates tokenization to `formatFindingNarrativeParts` so text-only consumers and rich hyperlink renderers share one source of truth.
 * Execution flow:
 * 1. Tokenize via `formatFindingNarrativeParts`.
 * 2. Concatenate text and evidence labels into a single string.
 * Failure cases:
 * - Empty input returns empty string.
 * Side effects:
 * - None; pure display formatter.
 */
export function formatFindingNarrative(
  text: string,
  context: FindingNarrativeContext,
): string {
  if (!text) return "";
  return formatFindingNarrativeParts(text, context)
    .map((segment) => (segment.kind === "text" ? segment.value : segment.label))
    .join("");
}
