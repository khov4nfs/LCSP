import type { RuleAuditCatalog } from "@lcsp/contracts/assessment-domain";
import type { AssessmentReportV3Presentation } from "@lcsp/contracts/assessment-report";
import { legalDocumentDisplayName } from "@lcsp/contracts/legal-source";

import { isIdOrSha } from "@/features/admin/utils/legal-rule-formatter";

import { copy } from "./conversation-copy";
import {
  formatHumanReadableLocator,
  normalizeLegalExcerptForDisplay,
} from "./legal-rule-presentation";

export type CatalogRuleEntry = RuleAuditCatalog["rules"][number];
export type ObligationDetailEntry =
  AssessmentReportV3Presentation["obligationDetails"][number];

const TECHNICAL_METADATA_PATTERN =
  /(?:sha256|sha1|md5)\s*:|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[0-9a-f]{32,}\b|(?:LegalRequirement|AssessmentRule|Applicability mode|Applicability logic|Operative proposition\s*\d+|Operative source|Source binding|Content hash|Coverage state|Rule set|Repository snapshot|Decision trace)\s*[:{]|^(?:REQ|RULE|CRIT)-[A-Z0-9_-]+$/i;

const LEADING_INDEX_LABEL_PATTERN =
  /^(?:Qualifier|Condition|Investigation\s+goal|Goal)\s*\d*\s*:\s*/iu;

const ARTICLE_LOCATOR_SEGMENT = /(?:^|::)art-([0-9a-z]+)/iu;
const CLAUSE_LOCATOR_SEGMENT = /(?:^|::)cl-([0-9a-z]+)/iu;
const POINT_LOCATOR_SEGMENT = /(?:^|::)pt-([a-zđ0-9]+)/iu;

/**
 * Business purpose: Filter rule context items (qualifiers, investigation goals, excerpts) so customer reports display only natural, readable language without technical metadata, hashes, JSON blobs, or internal rule codes.
 *
 * Business rules:
 * - Reject empty entries, SHA/MD5/hex digests, UUIDs, serialized JSON snippets, internal `REQ-*`/`RULE-*` codes, and metadata key-value headers.
 * - Strip synthetic technical wrapper prefixes such as `Qualifier 1:` while preserving the underlying requirement text.
 * - Deduplicate normalized strings while retaining first-seen order.
 *
 * Execution flow:
 * 1. Trim whitespace and strip any leading synthetic wrapper prefix from each candidate string.
 * 2. Reject technical metadata patterns and any string referencing a forbidden internal rule/requirement ID.
 * 3. Sentence-case the leading letter cleanly and emit unique values in order.
 *
 * Failure cases:
 * - Nullish or empty inputs yield an empty array safely.
 *
 * Side effects:
 * - None: pure in-memory text projection.
 */
// Why: Customer-facing Report columns must explain qualifiers and investigation goals in plain business language rather than surfacing raw catalog metadata or hashes.
// How: Scrub SHA hashes, UUIDs, JSON snippets, internal IDs, and technical prefix wrappers before capitalization and deduplication.
// Invariant: Legitimate statutory qualifiers and investigation goals pass through unmodified in meaning.
export function filterReadableRuleContext(
  values: ReadonlyArray<string | null | undefined>,
  forbiddenIds: ReadonlyArray<string> = [],
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const stripped = raw.trim().replace(LEADING_INDEX_LABEL_PATTERN, "").trim();
    if (!stripped || isIdOrSha(stripped)) continue;
    if (TECHNICAL_METADATA_PATTERN.test(stripped)) continue;
    if (/^\s*[{[][\s\S]*[}\]]\s*$/u.test(stripped) && /["':]/u.test(stripped)) {
      continue;
    }
    if (forbiddenIds.some((id) => id && stripped.includes(id))) continue;

    const normalized = stripped.replace(/\p{L}/u, (letter) =>
      letter.toLocaleUpperCase(),
    );
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }

  return result;
}

/**
 * Business purpose: Merge and clean human-readable `qualifiers` and `investigationGoals` for a single rule displayed in the Report tab's `Bộ quy tắc` column.
 *
 * Business rules:
 * - Qualifiers combine linked requirement qualifiers stored on the immutable report with the pinned rule-audit catalog rule.
 * - Investigation goals come from the pinned rule-audit catalog entry when loaded, filtered of technical metadata.
 *
 * Execution flow:
 * 1. Collect forbidden internal rule and requirement identifiers for scrubbing.
 * 2. Filter combined `qualifiers` and catalog `investigationGoals` through `filterReadableRuleContext`.
 *
 * Failure cases:
 * - Missing `detail` or unloaded `catalogRule` returns empty arrays safely without breaking report rendering.
 *
 * Side effects:
 * - None: pure read-only projection.
 */
export function resolveReportRuleContext(
  detail: ObligationDetailEntry | undefined,
  catalogRule: CatalogRuleEntry | undefined,
): {
  qualifiers: string[];
  investigationGoals: string[];
} {
  const forbiddenIds = [
    detail?.assessmentRuleId ?? "",
    catalogRule?.assessmentRuleId ?? "",
    ...(detail?.legalRequirements.map((req) => req.id) ?? []),
    ...(catalogRule?.legalRequirements.map((req) => req.legalRequirementId) ??
      []),
  ].filter(Boolean);

  return {
    qualifiers: filterReadableRuleContext(
      [...(detail?.qualifiers ?? []), ...(catalogRule?.qualifiers ?? [])],
      forbiddenIds,
    ),
    investigationGoals: filterReadableRuleContext(
      catalogRule?.investigationGoals ?? [],
      forbiddenIds,
    ),
  };
}

export type ReportProvisionClauseItem = {
  label: string;
  content: string;
};

export type ReportProvisionDetailItem = {
  documentLabel: string | null;
  articleHeader: string;
  clauses: ReportProvisionClauseItem[];
};

/**
 * Business purpose: Format the Article header line cleanly as `Điều <N> - <Title>` without duplicated punctuation or trailing parenthetical references.
 *
 * Business rules:
 * - Prefer verified `articleHeading` from chunk hierarchy metadata when available, normalizing `Điều 10. Tiêu đề` to `Điều 10 - Tiêu đề`.
 * - Fall back to localized article number + stripped requirement title when chunk hierarchy heading is absent.
 *
 * Execution flow:
 * 1. Check whether `articleHeading` already states the article number and title.
 * 2. Otherwise compose the article label from `articleNumber` and fallback title text.
 *
 * Failure cases:
 * - Missing article number and heading falls back safely to the plain title.
 *
 * Side effects:
 * - None: pure formatting helper.
 */
function formatArticleHeader(
  articleNumber: string | null,
  articleHeading: string | null | undefined,
  fallbackTitle: string | null,
): string {
  const cleanHeading = articleHeading?.trim();
  if (cleanHeading) {
    return cleanHeading.replace(/^(Điều\s+[0-9a-z]+)[.:]\s*/iu, "$1 - ");
  }
  const cleanFallback = fallbackTitle
    ?.replace(/\s*\([^)]*(?:Điều|Khoản|Art)[^)]*\)\s*$/iu, "")
    .trim();
  if (articleNumber) {
    const artPrefix = copy("decision.locatorArticle", { value: articleNumber });
    return cleanFallback ? `${artPrefix} - ${cleanFallback}` : artPrefix;
  }
  return cleanFallback || copy("decision.missingProvisionLabel");
}

/**
 * Business purpose: Strip duplicated leading clause numbering (`1. `, `2) `) and soft line wraps from verbatim legal excerpts so each `Khoản b - <Nội dung>` row reads naturally.
 *
 * Business rules:
 * - Preserve statutory meaning verbatim while removing only redundant numbering matching the explicit `Khoản` prefix and normalizing PDF line breaks into spaces.
 *
 * Execution flow:
 * 1. Normalize line breaks and strip gazette artifacts via `normalizeLegalExcerptForDisplay`.
 * 2. Join mid-sentence line breaks into clean single spaces.
 * 3. Remove redundant leading clause numbering when a `clauseNumber` prefix is rendered alongside.
 *
 * Failure cases:
 * - Empty text returns an empty string cleanly.
 *
 * Side effects:
 * - None: pure text normalization helper.
 */
function formatClauseBody(
  rawText: string,
  clauseNumber: string | null,
): string {
  const normalized = normalizeLegalExcerptForDisplay(rawText)
    .replace(/\s*\n+\s*/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  if (!clauseNumber) return normalized;
  const escapedClause = clauseNumber.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return normalized.replace(
    new RegExp(`^${escapedClause}\\s*[.)]\\s*`, "u"),
    "",
  );
}

/**
 * Business purpose: Format human-readable statutory provision content grouped by Article (`Điều a - <Nội dung>`) and ordered Clause rows (`Khoản b - <Nội dung>`) inside the Compliance Issue disclosure dropdown.
 *
 * Business rules:
 * - Group multiple clause sources belonging to the same document and Article under one clear `Điều a - <Nội dung>` heading.
 * - Display each clause on its own line starting with `Khoản b - <Nội dung>` (or `Khoản b, Điểm c - <Nội dung>`).
 * - Never expose raw SHA digests, chunk hashes, UUIDs, or unformatted `art-x::cl-y` locator strings.
 *
 * Execution flow:
 * 1. Parse Article, Clause, and Point segments from catalog provenance locators and group by document + Article.
 * 2. Format each grouped entry with readable document label, `Điều a - <Nội dung>`, and ordered `Khoản b - <Nội dung>` lines.
 * 3. Fall back cleanly to immutable report citations and requirement propositions when verbatim catalog chunks are unavailable.
 *
 * Failure cases:
 * - Unloaded catalog data or missing verbatim chunks still render clean `Điều` / `Khoản` or requirement proposition lines without throwing.
 *
 * Side effects:
 * - None: pure read-only presentation projection.
 */
// Why: End users inspecting a compliance issue need the exact legal Article heading and numbered Clause breakdown rather than raw blob paragraphs.
// How: Group chunk provenance by document and article locator segment, normalize PDF text, and emit Article header + per-clause items.
// Invariant: Canonical statutory text and hierarchy bindings remain authoritative without exposing hashes or technical IDs.
export function buildReportProvisionDetails(
  detail: ObligationDetailEntry | undefined,
  catalogRule: CatalogRuleEntry | undefined,
): ReportProvisionDetailItem[] {
  const groups = new Map<
    string,
    {
      documentLabel: string | null;
      articleHeader: string;
      clauses: ReportProvisionClauseItem[];
      seenClauses: Set<string>;
    }
  >();

  for (const req of catalogRule?.legalRequirements ?? []) {
    const matchingDetailReq = detail?.legalRequirements.find(
      (item) => item.id === req.legalRequirementId,
    );
    const fallbackTitle = matchingDetailReq?.title || req.title || null;
    const proposition = matchingDetailReq?.proposition?.trim() || null;

    for (const source of req.sources ?? []) {
      const artMatch = source.locator.match(ARTICLE_LOCATOR_SEGMENT);
      const clMatch = source.locator.match(CLAUSE_LOCATOR_SEGMENT);
      const ptMatch = source.locator.match(POINT_LOCATOR_SEGMENT);
      const articleNum = artMatch?.[1] ?? null;
      const clauseNum = clMatch?.[1] ?? null;
      const pointCode = ptMatch?.[1] ?? null;

      const bodySource = source.rawContent || proposition;
      if (!bodySource) continue;

      const body = formatClauseBody(bodySource, clauseNum);
      if (!body) continue;

      const docLabel = legalDocumentDisplayName(
        source.documentId,
        source.documentTitle,
      );
      const articleHeader = formatArticleHeader(
        articleNum,
        source.articleHeading,
        fallbackTitle,
      );
      const groupKey = `${source.documentId}::${articleNum ?? articleHeader}`;
      let group = groups.get(groupKey);
      if (!group) {
        group = {
          documentLabel: docLabel,
          articleHeader,
          clauses: [],
          seenClauses: new Set<string>(),
        };
        groups.set(groupKey, group);
      }

      const labelParts: string[] = [];
      if (clauseNum) {
        labelParts.push(copy("decision.locatorClause", { value: clauseNum }));
      }
      if (pointCode) {
        labelParts.push(copy("decision.locatorPoint", { value: pointCode }));
      }
      const clauseLabel =
        labelParts.join(", ") || formatHumanReadableLocator(source.locator);
      const clauseKey = `${clauseLabel}::${body}`;
      if (!group.seenClauses.has(clauseKey)) {
        group.seenClauses.add(clauseKey);
        group.clauses.push({ label: clauseLabel, content: body });
      }
    }
  }

  if (groups.size === 0 && detail) {
    for (const req of detail.legalRequirements) {
      const proposition = req.proposition?.trim();
      if (!proposition && detail.legalReferences.length === 0) continue;

      for (const ref of detail.legalReferences) {
        const artMatch = ref.locator.match(ARTICLE_LOCATOR_SEGMENT);
        const clMatch = ref.locator.match(CLAUSE_LOCATOR_SEGMENT);
        const ptMatch = ref.locator.match(POINT_LOCATOR_SEGMENT);
        const articleNum = artMatch?.[1] ?? null;
        const clauseNum = clMatch?.[1] ?? null;
        const pointCode = ptMatch?.[1] ?? null;

        const docLabel = legalDocumentDisplayName(
          ref.documentId,
          ref.documentTitle,
        );
        const articleHeader = formatArticleHeader(
          articleNum,
          null,
          req.title || null,
        );
        const groupKey = `${ref.documentId}::${articleNum ?? articleHeader}`;
        let group = groups.get(groupKey);
        if (!group) {
          group = {
            documentLabel: docLabel,
            articleHeader,
            clauses: [],
            seenClauses: new Set<string>(),
          };
          groups.set(groupKey, group);
        }

        const labelParts: string[] = [];
        if (clauseNum) {
          labelParts.push(copy("decision.locatorClause", { value: clauseNum }));
        }
        if (pointCode) {
          labelParts.push(copy("decision.locatorPoint", { value: pointCode }));
        }
        const clauseLabel = labelParts.join(", ");
        const clauseBody = proposition || "";
        const clauseKey = `${clauseLabel}::${clauseBody}`;
        if (clauseBody && !group.seenClauses.has(clauseKey)) {
          group.seenClauses.add(clauseKey);
          group.clauses.push({
            label: clauseLabel,
            content: clauseBody,
          });
        }
      }

      if (detail.legalReferences.length === 0 && proposition) {
        const articleHeader = formatArticleHeader(null, null, req.title);
        const groupKey = `fallback::${req.id}`;
        groups.set(groupKey, {
          documentLabel: null,
          articleHeader,
          clauses: [{ label: "", content: proposition }],
          seenClauses: new Set([proposition]),
        });
      }
    }
  }

  return [...groups.values()].map(
    ({ documentLabel, articleHeader, clauses }) => ({
      documentLabel,
      articleHeader,
      clauses,
    }),
  );
}
